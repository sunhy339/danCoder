import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BUILTIN_AGENT_ROLES, listAllAgentRoles } from "../../desktop/routes/studioExtrasRoutes.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { HookEngine } from "../../tools/hookEngine.js";
import { PermissionGate } from "../../tools/permissionGate.js";
import { SubagentRunner } from "../subagentRunner.js";
import type { DanCoderConfig, LLMProvider, SandboxBackend } from "../../contracts/types.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("built-in agent roles & SubagentRunner discovery", () => {
  it("defines Verification as adversarial verify-only (forbids file edits while allowing run_shell)", () => {
    const verify = BUILTIN_AGENT_ROLES.find((r) => r.id === "verification");
    expect(verify).toBeDefined();
    expect(verify!.tools).toContain("run_shell");
    expect(verify!.tools).not.toContain("write_file");
    expect(verify!.tools).not.toContain("edit_file");
    expect(verify!.disallowedTools).toEqual(
      expect.arrayContaining(["write_file", "edit_file", "delete_file"]),
    );
    expect(verify!.systemPrompt).toMatch(/adversarial/i);
    expect(verify!.systemPrompt).toContain("Surface Inventory");
    expect(verify!.systemPrompt).toContain("NO-OP CLICK");
    expect(verify!.systemPrompt).toContain("[no-handler?]");
    const reviewer = BUILTIN_AGENT_ROLES.find((r) => r.id === "code-reviewer");
    expect(reviewer?.systemPrompt).toContain("dead chrome");
  });

  it("exposes all enabled built-in roles in delegate_subagent tool description", () => {
    const root = makeTempDir("dc-agents-");
    const bus = new AgentEventBus();
    const config: DanCoderConfig = {
      apiKey: "test",
      baseUrl: "http://127.0.0.1:9",
      model: "gpt-test",
      workspaceRoot: root,
      sessionsDir: path.join(root, "sessions"),
      maxContextTokens: 64_000,
      compactThresholdRatio: 0.75,
      maxStepsPerTurn: 10,
      permissionMode: "default",
      sandboxMode: "os-sandbox",
      dockerImage: "node:22-slim",
      toolTimeoutMs: 5000,
      toolOutputMaxLines: 200,
      toolOutputMaxBytes: 32_768,
      reasoningEffort: "none",
      permissions: { allow: [], deny: [] },
      hooks: [],
      mcpServers: [],
      providers: [],
      outputStyle: "default",
    };
    const dummyProvider = {} as LLMProvider;
    const dummySandbox = {} as SandboxBackend;
    const runner = new SubagentRunner({
      config,
      getProvider: () => dummyProvider,
      getSandbox: () => dummySandbox,
      hookEngine: new HookEngine(root, []),
      parentPermissionGate: new PermissionGate("default", bus, config.permissions),
      parentEventBus: bus,
      getParentSessionDir: () => path.join(root, "sessions", "s1"),
    });

    const delegateTool = runner.createTools().find((t) => t.name === "delegate_subagent");
    expect(delegateTool).toBeDefined();
    const roles = listAllAgentRoles(root).filter((r) => r.enabled !== false);
    for (const r of roles) {
      expect(delegateTool!.description).toContain(`- ${r.name}`);
    }
  });
});
