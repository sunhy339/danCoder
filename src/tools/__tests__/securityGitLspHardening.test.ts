import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { AgentEventBus } from "../../core/eventBus.js";
import { PermissionGate } from "../permissionGate.js";
import {
  buildSafeLocalShellEnv,
  getHardBlockedShellReason,
  getProtectedWritePathReason,
} from "../securityPolicies.js";
import {
  getLspInitTimeoutMs,
  LspRestartPolicy,
  resolveLspServerLaunch,
} from "../../extensions/lspDiscovery.js";
import { PersistentLspManager } from "../../extensions/persistentLsp.js";
import { AgentController } from "../../input/agentController.js";
import { startDesktopBridgeServer } from "../../desktop/bridgeServer.js";
import type { DanCoderConfig, ToolDefinition } from "../../contracts/types.js";

const tmpDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function makeTool(name: string, riskLevel: "safe" | "moderate" | "high", readOnly = false): ToolDefinition<any> {
  return {
    name,
    description: name,
    readOnly,
    riskLevel,
    schema: z.any(),
    jsonSchema: { type: "object", properties: {} },
    execute: async () => ({ output: "ok" }),
  };
}

function makeConfig(root: string): DanCoderConfig {
  return {
    workspaceRoot: root,
    sessionsDir: path.join(root, "sessions"),
    baseUrl: "http://127.0.0.1:0",
    apiKey: "test-key",
    model: "test-model",
    reasoningEffort: "none",
    permissionMode: "bypass",
    sandboxMode: "local",
    dockerImage: "node:22-alpine",
    maxContextTokens: 64000,
    compactThresholdRatio: 0.85,
    maxStepsPerTurn: 10,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 16384,
    toolTimeoutMs: 10000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
  };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("v0.2.11 Security, Git Management & LSP Hardening", () => {
  it("enforces protected write paths, hard git safety invariants, destructive non-auto-allow, and local env redaction", async () => {
    expect(getProtectedWritePathReason(".env")).toContain("secrets");
    expect(getProtectedWritePathReason(".env.local")).toContain("secrets");
    expect(getProtectedWritePathReason(".env.example")).toBeNull();
    expect(getProtectedWritePathReason(".git/hooks/pre-commit")).toContain("git hook");
    expect(getProtectedWritePathReason(".dancoder/settings.json")).toContain("DanCoder security");
    expect(getProtectedWritePathReason("certs/server.key")).toContain("private key");
    expect(getProtectedWritePathReason("src/app.ts")).toBeNull();

    expect(getHardBlockedShellReason("git commit -m 'x' --no-verify")).toContain("--no-verify");
    expect(getHardBlockedShellReason("git push --force origin main")).toContain("Force-pushing");
    expect(getHardBlockedShellReason("git push --force-with-lease origin feat")).toBeNull();

    const bus = new AgentEventBus();
    const editTool = makeTool("edit_file", "moderate");
    const shellTool = makeTool("run_shell", "high");

    // 1. auto-edit must NOT auto-allow protected files
    const autoEditGate = new PermissionGate("auto-edit", bus, { allow: ["edit_file"], deny: [] });
    expect(autoEditGate.wouldAutoAllow(editTool, { path: "src/app.ts" })).toBe(true);
    expect(autoEditGate.wouldAutoAllow(editTool, { path: ".env" })).toBe(false);
    expect(autoEditGate.wouldAutoAllow(editTool, { path: ".dancoder/settings.json" })).toBe(false);

    // 2. bypass mode STILL blocks --no-verify & force-push
    const bypassGate = new PermissionGate("bypass", bus);
    const noVerifyRes = await bypassGate.authorize(
      { id: "c1", name: "run_shell", arguments: { command: "git commit -m 'wip' --no-verify" } },
      shellTool,
      { command: "git commit -m 'wip' --no-verify" },
    );
    expect(noVerifyRes.decision).toBe("deny");

    // 3. Coarse prefix allow-rule must NOT auto-allow destructive git reset --hard
    const defaultGate = new PermissionGate("default", bus, { allow: ["run_shell:git reset"], deny: [] });
    expect(defaultGate.wouldAutoAllow(shellTool, { command: "git reset HEAD app.ts" })).toBe(true);
    expect(defaultGate.wouldAutoAllow(shellTool, { command: "git reset --hard HEAD~1" })).toBe(false);

    // 4. Local shell env redacts provider API keys while preserving normal vars
    const safeEnv = buildSafeLocalShellEnv({
      PATH: "/usr/bin",
      MY_APP_PORT: "3000",
      OPENAI_API_KEY: "sk-secret",
      DANCODER_API_KEY: "dc-secret",
    });
    expect(safeEnv.MY_APP_PORT).toBe("3000");
    expect(safeEnv.OPENAI_API_KEY).toBeUndefined();
    expect(safeEnv.DANCODER_API_KEY).toBeUndefined();

    const passThroughEnv = buildSafeLocalShellEnv({
      DANCODER_PASS_LLM_KEYS: "1",
      OPENAI_API_KEY: "sk-kept",
    });
    expect(passThroughEnv.OPENAI_API_KEY).toBe("sk-kept");
  });

  it("resolves local/venv LSP candidates, applies restart backoff, and avoids redundant tsc when TS engine succeeds", async () => {
    const ws = makeTmpDir("dc-lsp-disc-");
    const win = process.platform === "win32";
    const localTsBin = path.join(ws, "node_modules", ".bin", win ? "typescript-language-server.cmd" : "typescript-language-server");
    fs.mkdirSync(path.dirname(localTsBin), { recursive: true });
    fs.writeFileSync(localTsBin, "", "utf8");

    const tsLaunch = resolveLspServerLaunch(
      { languageId: "typescript", extensions: [".ts"], command: "typescript-language-server", args: ["--stdio"] },
      ws,
    );
    expect(tsLaunch.available).toBe(true);
    expect(tsLaunch.source).toBe("local");
    expect(tsLaunch.command).toBe(localTsBin);

    const venvPyBin = path.join(ws, ".venv", win ? "Scripts" : "bin", win ? "basedpyright-langserver.exe" : "basedpyright-langserver");
    fs.mkdirSync(path.dirname(venvPyBin), { recursive: true });
    fs.writeFileSync(venvPyBin, "", "utf8");
    const pyLaunch = resolveLspServerLaunch(
      { languageId: "python", extensions: [".py"], command: "nonexistent-py-lsp-xyz", args: ["--stdio"] },
      ws,
    );
    expect(pyLaunch.available).toBe(true);
    expect(pyLaunch.source).toBe("venv");

    expect(getLspInitTimeoutMs("java")).toBe(15_000);
    expect(getLspInitTimeoutMs("rust")).toBe(15_000);
    expect(getLspInitTimeoutMs("typescript")).toBe(8_000);

    const policy = new LspRestartPolicy(2, 5000);
    expect(policy.canAttempt(1000)).toBe(true);
    policy.recordFailure(1000);
    expect(policy.canAttempt(2000)).toBe(false);
    expect(policy.canAttempt(7000)).toBe(true);
    policy.recordFailure(7000);
    expect(policy.canAttempt(99999)).toBe(false);

    // PersistentLspManager: read-only tool slice + clean TS file returns ts-language-service engine
    fs.writeFileSync(path.join(ws, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }), "utf8");
    fs.writeFileSync(path.join(ws, "ok.ts"), "export const sum = (a: number, b: number): number => a + b;\n", "utf8");
    const mgr = new PersistentLspManager(ws, [
      { languageId: "typescript", extensions: [".ts"], command: "definitely-missing-ts-lsp-bin", args: ["--stdio"] },
    ]);
    try {
      const roTools = mgr.createReadOnlyTools();
      expect(roTools.every((t) => t.readOnly)).toBe(true);
      expect(roTools.some((t) => t.name === "lsp_rename")).toBe(false);
      expect(roTools.some((t) => t.name === "lsp_diagnostics")).toBe(true);

      const diag = await mgr.diagnoseFileWithEngine("ok.ts");
      expect(diag.engine).toBe("ts-language-service");
      expect(diag.notes).toEqual([]);
    } finally {
      mgr.dispose();
    }
  });

  it("blocks silent git add -A & secret commits and serves /api/git/log, /api/git-branch/create, and /api/lsp/status", async () => {
    const repo = makeTmpDir("dc-git-routes-");
    execFileSync("git", ["init"], { cwd: repo, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["config", "user.email", "dev@example.com"], { cwd: repo, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["config", "user.name", "Dev"], { cwd: repo, stdio: "ignore", windowsHide: true });
    fs.writeFileSync(path.join(repo, "README.md"), "# demo\n", "utf8");
    execFileSync("git", ["add", "README.md"], { cwd: repo, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["commit", "-m", "chore: init"], { cwd: repo, stdio: "ignore", windowsHide: true });

    const controller = new AgentController(makeConfig(repo));
    const bridge = await startDesktopBridgeServer(controller, { port: 0 });
    try {
      fs.writeFileSync(path.join(repo, "app.ts"), "export const v = 1;\n", "utf8");
      fs.writeFileSync(path.join(repo, ".env"), "SECRET=123\n", "utf8");

      // 1. Empty staging area without stageAll must be rejected (no silent git add -A)
      const emptyCommit = await fetch(`${bridge.url}/api/git/commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "feat: add app" }),
      });
      expect(emptyCommit.status).toBe(400);

      // 2. stageAll: true with untracked .env must be rejected
      const secretCommit = await fetch(`${bridge.url}/api/git/commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "feat: add all", stageAll: true }),
      });
      expect(secretCommit.status).toBe(400);

      // 3. Explicit stage of safe file app.ts -> log reflects stagedPaths -> commit succeeds
      const stageRes = await fetch(`${bridge.url}/api/git/stage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "app.ts" }),
      });
      expect(stageRes.status).toBe(200);

      const logBefore = (await (await fetch(`${bridge.url}/api/git/log`)).json()) as {
        stagedPaths: string[];
        commits: Array<{ subject: string }>;
      };
      expect(logBefore.stagedPaths).toContain("app.ts");

      const okCommit = await fetch(`${bridge.url}/api/git/commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "feat: add app" }),
      });
      expect(okCommit.status).toBe(200);

      const logAfter = (await (await fetch(`${bridge.url}/api/git/log`)).json()) as {
        stagedPaths: string[];
        commits: Array<{ subject: string }>;
      };
      expect(logAfter.stagedPaths).toEqual([]);
      expect(logAfter.commits[0]?.subject).toBe("feat: add app");

      // 4. Create & switch branch
      const brRes = await fetch(`${bridge.url}/api/git-branch/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch: "feat/security-check" }),
      });
      expect(brRes.status).toBe(200);

      // 5. /api/lsp/status endpoint
      const lspRes = await fetch(`${bridge.url}/api/lsp/status`);
      expect(lspRes.status).toBe(200);
      const lspJson = (await lspRes.json()) as { ok: boolean; servers: unknown[] };
      expect(lspJson.ok).toBe(true);
      expect(Array.isArray(lspJson.servers)).toBe(true);
    } finally {
      await bridge.close();
      controller.dispose();
    }
  }, 20_000);
});
