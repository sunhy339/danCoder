import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { estimateUsageCostUsd } from "../../core/costEstimator.js";
import { expandInstructionImports, loadInstructionSections } from "../../core/instructionLoader.js";
import {
  isTrackedCodeFilePath,
  isVerificationShellCommand,
  isVerificationToolResult,
} from "../../core/verificationGates.js";
import { createBuiltinTools } from "../../tools/builtinTools.js";
import { LocalGuardedSandbox, NativeOsSandbox } from "../../tools/sandbox.js";
import { inferAgentRoleKind, listAllAgentRoles, parseMarkdownAgentRole } from "../agentRoleStore.js";
import {
  buildSubagentDynamicReminders,
  formatSubagentHeartbeat,
  resolveEffectiveUpstreamAgentIds,
} from "../subagentCoordinationHelpers.js";
import type { SubagentRecord } from "../subagentRunner.js";

function mkTmp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("End-to-end extensibility & un-hardcoding wiring", () => {
  it("loads global user rules and expands @path imports safely with cycle protection", () => {
    const fakeHome = mkTmp("dc-ext-home-");
    const ws = mkTmp("dc-ext-ws-");
    try {
      fs.mkdirSync(path.join(fakeHome, ".claude"), { recursive: true });
      fs.writeFileSync(path.join(fakeHome, ".claude", "CLAUDE.md"), "Global style: concise", "utf8");

      fs.mkdirSync(path.join(ws, "docs"), { recursive: true });
      fs.writeFileSync(path.join(ws, "docs", "arch.md"), "Layered architecture\n@../CLAUDE.md", "utf8");
      fs.writeFileSync(path.join(ws, "CLAUDE.md"), "Project intro\n@docs/arch.md", "utf8");

      const sections = loadInstructionSections(ws, fakeHome);
      expect(sections.some((s) => s.includes("Global style: concise"))).toBe(true);
      expect(sections.some((s) => s.includes("Layered architecture"))).toBe(true);

      // Traversal outside allowedBaseDir is refused and left unexpanded
      const escaped = expandInstructionImports("@../../../../Windows/win.ini", path.join(ws, "CLAUDE.md"), ws);
      expect(escaped).toBe("@../../../../Windows/win.ini");
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true });
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("discovers Claude-Code/OpenCode .claude/agents/*.md frontmatter roles and infers capability-driven role kinds", () => {
    const ws = mkTmp("dc-ext-agents-");
    try {
      const agentsDir = path.join(ws, ".claude", "agents");
      fs.mkdirSync(agentsDir, { recursive: true });
      fs.writeFileSync(
        path.join(agentsDir, "architect.md"),
        [
          "---",
          "name: System-Architect",
          "description: Read-only architecture planner",
          "roleKind: planner",
          "readOnly: true",
          "tools: read_file, glob, grep",
          "disallowedTools: write_file, edit_file",
          "---",
          "Produce clear API contracts.",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(agentsDir, "qa-auditor.md"),
        [
          "---",
          "name: QA-Auditor",
          "description: Runs tests without editing code",
          "readOnly: false",
          "tools: read_file, run_shell",
          "disallowedTools: write_file, edit_file",
          "---",
          "Verify behavior adversarially.",
        ].join("\n"),
        "utf8",
      );

      const parsed = parseMarkdownAgentRole(fs.readFileSync(path.join(agentsDir, "architect.md"), "utf8"), "architect");
      expect(parsed?.disallowedTools).toEqual(["write_file", "edit_file"]);

      const allRoles = listAllAgentRoles(ws);
      const arch = allRoles.find((r) => r.name === "System-Architect");
      const qa = allRoles.find((r) => r.name === "QA-Auditor");
      expect(arch).toBeDefined();
      expect(qa).toBeDefined();
      expect(inferAgentRoleKind("System-Architect", arch)).toBe("planner");
      expect(inferAgentRoleKind("QA-Auditor", qa)).toBe("verifier");

      // Custom planner role automatically blocks writable worktree jump-start
      const agents = new Map<string, SubagentRecord>([
        [
          "arch_1",
          {
            id: "arch_1",
            role: "System-Architect",
            status: "running",
          } as unknown as SubagentRecord,
        ],
      ]);
      const dep = resolveEffectiveUpstreamAgentIds({
        useWorktree: true,
        selfId: "backend",
        agents,
        workspaceRoot: ws,
      });
      expect(dep.autoLinkedPlan).toBe(true);
      expect(dep.ids).toEqual(["arch_1"]);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("recognizes configured verifyCommands, polyglot extensions, custom verifier roles, and additionalDirs read_file", async () => {
    expect(isTrackedCodeFilePath("infra/main.tf")).toBe(true);
    expect(isTrackedCodeFilePath("db/migration.sql")).toBe(true);
    expect(isTrackedCodeFilePath("scripts/deploy.sh")).toBe(true);
    expect(isTrackedCodeFilePath("schema/api.proto")).toBe(true);

    // Custom project verifyCommands recognized by Verification Gate!
    expect(isVerificationShellCommand("./scripts/verify-all.sh", ["./scripts/verify-all.sh"])).toBe(true);
    expect(
      isVerificationToolResult(
        "run_shell",
        { command: "./scripts/verify-all.sh" },
        false,
        { configuredVerifyCommands: ["./scripts/verify-all.sh"] },
      ),
    ).toBe(true);
    expect(isVerificationShellCommand("terraform validate")).toBe(true);
    expect(isVerificationShellCommand("uv run pytest")).toBe(true);
    expect(isVerificationToolResult("delegate_subagent", { role: "QA-Auditor" }, false)).toBe(true);

    // additionalDirs allows read_file to inspect cross-repo reference files while still blocking arbitrary escapes
    const ws = mkTmp("dc-ext-main-");
    const extra = mkTmp("dc-ext-ref-");
    const forbidden = mkTmp("dc-ext-forbid-");
    try {
      const refFile = path.join(extra, "contract.ts");
      const forbidFile = path.join(forbidden, "secret.ts");
      fs.writeFileSync(refFile, "export interface SharedDto { id: string; }\n", "utf8");
      fs.writeFileSync(forbidFile, "SECRET\n", "utf8");

      const readTool = createBuiltinTools().find((t) => t.name === "read_file")!;
      const ok = await readTool.execute(
        { path: refFile },
        { workspaceRoot: ws, additionalDirs: [extra], sessionId: "s1", sandbox: new LocalGuardedSandbox() },
      );
      expect(ok.isError).not.toBe(true);
      expect(ok.output).toContain("SharedDto");

      await expect(
        readTool.execute(
          { path: forbidFile },
          { workspaceRoot: ws, additionalDirs: [extra], sessionId: "s1", sandbox: new LocalGuardedSandbox() },
        ),
      ).rejects.toThrow(/Path escape blocked/i);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
      fs.rmSync(extra, { recursive: true, force: true });
      fs.rmSync(forbidden, { recursive: true, force: true });
    }
  });

  it("supports zero-cost local endpoints, custom pricing overrides, configurable subagent budgets, and writable dist/ in Windows sandbox", async () => {
    const usage = { promptTokens: 1_000_000, completionTokens: 500_000, totalTokens: 1_500_000 };
    expect(estimateUsageCostUsd("custom-local-7b", usage, { baseUrl: "http://127.0.0.1:11434/v1" })).toBe(0);
    expect(
      estimateUsageCostUsd("my-gateway-model", usage, {
        pricingOverrides: { "my-gateway-model": { inputPerMillion: 1, outputPerMillion: 2 } },
      }),
    ).toBeCloseTo(2.0, 4);

    // Configurable subagent budget overrides default 600k / 60s thresholds
    const rec = {
      id: "sub_big",
      role: "general-purpose",
      status: "running",
      startedAt: 0,
      lastTraceAt: 0,
      tokens: 700_000,
      trace: [],
      childConfig: { model: "test" },
    } as unknown as SubagentRecord;
    const hbRaised = formatSubagentHeartbeat(rec, {
      nowMs: 90_000,
      thresholds: { tokenBudget: 1_200_000, stallWarnSec: 120 },
    });
    expect(hbRaised).not.toContain("TOKEN BUDGET WARNING");
    expect(hbRaised).not.toContain("STALL WARNING");
    expect(buildSubagentDynamicReminders(rec, { tokenBudget: 1_200_000 })).toEqual([]);

    // On Windows, pre-existing dist/ folder inside workspace must be writable under NativeOsSandbox
    if (process.platform === "win32") {
      const ws = mkTmp("dc-ext-dist-");
      const distDir = path.join(ws, "dist");
      fs.mkdirSync(distDir, { recursive: true });
      fs.writeFileSync(path.join(distDir, "app.js"), "// old", "utf8");
      const sb = new NativeOsSandbox(() => false);
      try {
        const res = await sb.exec(`node -e "require('fs').writeFileSync('dist/app.js', '// rebuilt')"`, {
          cwd: ws,
          timeoutMs: 15_000,
        });
        expect(res.exitCode).toBe(0);
        expect(fs.readFileSync(path.join(distDir, "app.js"), "utf8")).toBe("// rebuilt");
      } finally {
        sb.dispose();
        fs.rmSync(ws, { recursive: true, force: true });
      }
    }
  }, 25_000);
});
