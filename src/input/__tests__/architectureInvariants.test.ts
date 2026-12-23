import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { resolveExecutionProfile } from "../../core/executionProfile.js";
import { estimateUsageCostUsd } from "../../core/costEstimator.js";
import { buildAdaptedBasePrompt } from "../../core/promptAdapter.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { createBuiltinTools } from "../../tools/builtinTools.js";
import { createWebTools } from "../../tools/webTools.js";
import { ToolPipeline } from "../../tools/toolPipeline.js";
import { HookEngine } from "../../tools/hookEngine.js";
import { PermissionGate } from "../../tools/permissionGate.js";
import { BUILTIN_AGENT_ROLES } from "../../extensions/agentRoleStore.js";
import type { DanCoderConfig, SandboxBackend, ToolDefinition } from "../../contracts/types.js";

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function makeConfig(workspaceRoot: string, overrides: Partial<DanCoderConfig> = {}): DanCoderConfig {
  return {
    apiKey: "test",
    baseUrl: "https://api.example.com/v1",
    model: "gpt-6.2-sol",
    workspaceRoot,
    sessionsDir: path.join(workspaceRoot, "sessions"),
    maxContextTokens: 128_000,
    compactThresholdRatio: 0.75,
    maxStepsPerTurn: 15,
    maxConcurrentSubagents: 4,
    permissionMode: "default",
    sandboxMode: "local",
    dockerImage: "node:22",
    toolTimeoutMs: 5000,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 32_768,
    reasoningEffort: "none",
    permissions: { allow: [], deny: [] },
    hooks: [],
    mcpServers: [],
    providers: [],
    outputStyle: "default",
    ...overrides,
  };
}

function makeDummyTool(name: string, deferred = false): ToolDefinition<any> {
  return {
    name,
    description: `Dummy ${name}`,
    readOnly: true,
    riskLevel: "safe",
    deferred,
    schema: z.object({}),
    jsonSchema: { type: "object", properties: {} },
    execute: async () => ({ output: "ok" }),
  };
}

describe("Cross-Module Architecture Invariants (Single Source of Truth)", () => {
  it("Invariant 1: ExecutionProfile enforces single-slot KV protection & zero cost on all loopback endpoints", () => {
    for (const url of [
      "http://127.0.0.1:8080/v1",
      "http://localhost:11434/v1",
      "http://[::1]:8000/v1",
    ]) {
      const profile = resolveExecutionProfile({
        model: "Muse-Glimmer-1.5-30B-Coder393",
        baseUrl: url,
        maxConcurrentSubagents: 4,
      });
      expect(profile.isLocalLoopback).toBe(true);
      expect(profile.isCompactMode).toBe(true);
      expect(profile.isZeroCostLocal).toBe(true);
      expect(profile.allowBackgroundSideCalls).toBe(false);
      expect(profile.subagentConcurrencyLimit).toBe(1);

      const teamProfile = resolveExecutionProfile(
        { model: "Muse-Glimmer-1.5-30B-Coder393", baseUrl: url, maxConcurrentSubagents: 4 },
        { teamMode: true },
      );
      expect(teamProfile.subagentConcurrencyLimit).toBe(4);

      const usd = estimateUsageCostUsd(
        "Muse-Glimmer-1.5-30B-Coder393",
        { promptTokens: 50_000, completionTokens: 10_000, totalTokens: 60_000, cachedTokens: 40_000 },
        { baseUrl: url },
      );
      expect(usd).toBe(0);
    }
  });

  it("Invariant 2: Prompt tool-availability instructions strictly match ToolPipeline runtime manifest", () => {
    const dir = makeTmp("dc-inv-manifest-");
    const bus = new AgentEventBus();
    const tools: ToolDefinition<any>[] = [
      ...createBuiltinTools(),
      ...createWebTools(),
      makeDummyTool("delegate_subagent"),
      makeDummyTool("task_create"),
      makeDummyTool("memory_write"),
      makeDummyTool("web_browser_open", true),
    ];

    // Cloud frontier mode
    const cloudCfg = makeConfig(dir, { model: "gpt-6.2-sol", baseUrl: "https://api.example.com/v1" });
    const cloudPipe = new ToolPipeline(
      cloudCfg,
      tools,
      new HookEngine(dir, []),
      new PermissionGate("default", bus, { allow: [], deny: [] }),
      {} as SandboxBackend,
      bus,
      () => dir,
      () => "s-cloud",
    );
    const cloudManifest = cloudPipe.getRuntimeToolManifest();
    const cloudPrompt = buildAdaptedBasePrompt({
      model: cloudCfg.model,
      baseUrl: cloudCfg.baseUrl,
      toolManifest: cloudManifest,
    });
    expect(cloudManifest.eagerNames).toEqual(expect.arrayContaining(["web_search", "web_fetch", "read_file", "edit_file"]));
    expect(cloudPrompt).toContain("web_search and web_fetch are directly available");
    expect(cloudPrompt).toContain("web_browser_open");

    // Compact-local mode: lean eager surface <= 14 tools, demoted tools discoverable via tool_search
    const localCfg = makeConfig(dir, { model: "Muse-Glimmer-1.5-30B-Coder393", baseUrl: "http://127.0.0.1:8080/v1" });
    const localPipe = new ToolPipeline(
      localCfg,
      tools,
      new HookEngine(dir, []),
      new PermissionGate("default", bus, { allow: [], deny: [] }),
      {} as SandboxBackend,
      bus,
      () => dir,
      () => "s-local",
    );
    const localManifest = localPipe.getRuntimeToolManifest();
    const localPrompt = buildAdaptedBasePrompt({
      model: localCfg.model,
      baseUrl: localCfg.baseUrl,
      toolManifest: localManifest,
    });
    expect(localManifest.eagerNames.length).toBeLessThanOrEqual(14);
    expect(localManifest.eagerNames).toEqual(expect.arrayContaining(["read_file", "write_file", "edit_file", "run_shell", "web_search", "web_fetch"]));
    expect(localManifest.deferredNames).toEqual(expect.arrayContaining(["delegate_subagent", "task_create", "memory_write"]));
    expect(localPrompt).toContain(`Direct tools: ${localManifest.eagerNames.join(", ")}`);
    for (const demoted of ["delegate_subagent", "task_create", "memory_write"]) {
      const searched = localPipe.searchAndActivateDeferred(demoted, 5).map((t) => t.name);
      expect(searched).toContain(demoted);
    }
  });

  it("Invariant 3: Built-in agent role tool allowlists only reference real DanCoder tools", () => {
    const knownSubagentToolPool = new Set([
      "*",
      ...createBuiltinTools().map((t) => t.name),
      ...createWebTools().map((t) => t.name),
      "load_skill",
      "lsp_diagnostics",
      "verify_work",
      "codebase_search",
      "tool_search",
      "call_deferred_tool",
      "web_smoke_check",
      "web_browser_open",
      "web_browser_snapshot",
      "web_browser_act",
      "web_browser_close",
      "delete_file",
    ]);
    for (const role of BUILTIN_AGENT_ROLES) {
      for (const toolName of role.tools) {
        expect(knownSubagentToolPool.has(toolName), `Role ${role.id} references unknown tool ${toolName}`).toBe(true);
      }
      if (role.readOnly) {
        expect(role.tools).not.toContain("write_file");
        expect(role.tools).not.toContain("edit_file");
        expect(role.tools).not.toContain("run_shell");
      }
    }
  });
});
