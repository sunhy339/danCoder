import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { locateEditMatches } from "../editFileMatcher.js";
import { createBuiltinTools } from "../builtinTools.js";
import { rescueTextEmbeddedToolCalls } from "../../core/toolCallTextFallback.js";
import { ToolPipeline } from "../toolPipeline.js";
import { HookEngine } from "../hookEngine.js";
import { PermissionGate } from "../permissionGate.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { buildAdaptedBasePrompt } from "../../core/promptAdapter.js";
import {
  buildLocalRuleSessionTitle,
  isCompactLocalExecution,
  isLoopbackBaseUrl,
} from "../../core/localModelProfile.js";
import type { DanCoderConfig, SandboxBackend, ToolDefinition } from "../../contracts/types.js";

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

describe("editFileMatcher 6-tier progressive cascade", () => {
  it("matches Tier-4 internal whitespace drift uniquely", () => {
    const file = "function add(a,   b) {\n  return a  +  b;\n}\n";
    const res = locateEditMatches(file, "function add(a, b) {\n  return a + b;\n}", false);
    expect(res.status).toBe("ok");
    if (res.status === "ok") {
      expect(res.matches[0]!.tier).toBe("whitespace-normalized");
      expect(res.matches[0]!.actualOld).toContain("function add(a,   b)");
    }
  });

  it("matches Tier-5 double-escaped newline literals", () => {
    const file = "const a = 1;\nconst b = 2;\n";
    const res = locateEditMatches(file, "const a = 1;\\nconst b = 2;", false);
    expect(res.status).toBe("ok");
    if (res.status === "ok") {
      expect(res.matches[0]!.tier).toContain("escape-normalized");
    }
  });

  it("matches Tier-6 BlockAnchorReplacer with minor middle-line drift and rejects ambiguous anchors", () => {
    const file = [
      "export function calcTotal(items) {",
      "  let subtotal = 0;",
      "  for (const item of items) subtotal += item.price * item.qty;",
      "  return Math.round(subtotal * 100) / 100;",
      "}",
    ].join("\n");
    const drifted = [
      "export function calcTotal(items) {",
      "  let subtotal = 0;",
      "  for (const item of items) subtotal += item.price * item.quantity;",
      "  return Math.round(subtotal * 100) / 100;",
      "}",
    ].join("\n");
    const res = locateEditMatches(file, drifted, false);
    expect(res.status).toBe("ok");
    if (res.status === "ok") {
      expect(res.matches[0]!.tier).toBe("block-anchor");
      expect(res.matches[0]!.actualOld).toBe(file);
    }

    // Ambiguous duplicate blocks must NOT fuzzy-apply
    const dup = `${file}\n\n${file}`;
    const dupRes = locateEditMatches(dup, drifted, false);
    expect(dupRes.status).toBe("multiple");
  });

  it("suggests write_file fallback after 2 consecutive edit_file failures on small files", async () => {
    const dir = makeTempDir("dc-edit-tip-");
    const filePath = path.join(dir, "small.js");
    fs.writeFileSync(filePath, "export const x = 1;\nexport const y = 2;\n", "utf8");
    const editTool = createBuiltinTools().find((t) => t.name === "edit_file")!;
    const ctx = {
      workspaceRoot: dir,
      sessionId: "s1",
      abortSignal: new AbortController().signal,
      sandbox: {} as SandboxBackend,
    };
    const r1 = await editTool.execute({ path: "small.js", old_str: "nonexistent_block_1", new_str: "z" }, ctx);
    expect(r1.isError).toBe(true);
    expect(r1.output).not.toContain("using write_file");

    const r2 = await editTool.execute({ path: "small.js", old_str: "nonexistent_block_2", new_str: "z" }, ctx);
    expect(r2.isError).toBe(true);
    expect(r2.output).toContain("using write_file");
  });
});

describe("rescueTextEmbeddedToolCalls strict allowlist fallback", () => {
  const known = new Set(["read_file", "edit_file", "run_shell"]);

  it("rescues <tool_call> and [TOOL_CALLS] with canonical alias resolution", () => {
    const text = `Let me inspect that.\n<tool_call>{"name": "Read", "arguments": {"path": "src/a.ts"}}</tool_call>`;
    const res = rescueTextEmbeddedToolCalls(text, known);
    expect(res.toolCalls).toHaveLength(1);
    expect(res.toolCalls[0]!.name).toBe("read_file");
    expect(res.toolCalls[0]!.arguments).toEqual({ path: "src/a.ts" });
    expect(res.cleanedText).toBe("Let me inspect that.");

    const mistral = `[TOOL_CALLS][{"name": "run_shell", "arguments": {"command": "node -v"}}]`;
    const res2 = rescueTextEmbeddedToolCalls(mistral, known);
    expect(res2.toolCalls).toHaveLength(1);
    expect(res2.toolCalls[0]!.name).toBe("run_shell");
  });

  it("ignores unknown tool names in prose so documentation examples never execute", () => {
    const prose = `Example: <tool_call>{"name": "fake_example_tool", "arguments": {}}</tool_call>`;
    const res = rescueTextEmbeddedToolCalls(prose, known);
    expect(res.toolCalls).toHaveLength(0);
    expect(res.cleanedText).toBe(prose);
  });
});

describe("localModelProfile, lean tool surface, and compact prompt", () => {
  it("detects loopback URLs, compact-local models, and builds zero-LLM local titles", () => {
    expect(isLoopbackBaseUrl("http://127.0.0.1:8080/v1")).toBe(true);
    expect(isLoopbackBaseUrl("http://localhost:11434/v1")).toBe(true);
    expect(isLoopbackBaseUrl("https://api.openai.com/v1")).toBe(false);

    expect(isCompactLocalExecution({ model: "Muse-Glimmer-1.5-30B-Coder393", baseUrl: "https://remote/v1" })).toBe(true);
    expect(isCompactLocalExecution({ model: "local-gguf-q4_k_m", baseUrl: "http://127.0.0.1:8080/v1" })).toBe(true);
    expect(isCompactLocalExecution({ model: "gpt-6.2-sol", baseUrl: "https://api.example.com/v1" })).toBe(false);
    expect(isCompactLocalExecution({ model: "claude-opus-5.5", baseUrl: "http://127.0.0.1:8080/v1" })).toBe(false);

    const title = buildLocalRuleSessionTitle([
      { role: "user", content: "请帮我写一个零依赖的 Node.js CSV 统计命令行工具并跑测试" },
    ]);
    expect(title).toBeTruthy();
    expect(title!.length).toBeLessThanOrEqual(28);
    expect(title!.startsWith("写一个零依赖")).toBe(true);
  });

  it("demotes orchestration tools to deferred on compact-local while keeping them searchable via tool_search", () => {
    const dir = makeTempDir("dc-lean-tools-");
    const dummyTool = (name: string): ToolDefinition<any> => ({
      name,
      description: `Tool ${name}`,
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({}),
      jsonSchema: { type: "object", properties: {} },
      execute: async () => ({ output: "ok" }),
    });
    const tools = [
      dummyTool("read_file"),
      dummyTool("edit_file"),
      dummyTool("web_search"),
      dummyTool("delegate_subagent"),
      dummyTool("task_create"),
      dummyTool("memory_write"),
    ];
    const makePipeline = (model: string, baseUrl: string) => {
      const cfg = {
        workspaceRoot: dir,
        model,
        baseUrl,
        apiKey: "test",
        sessionsDir: path.join(dir, "s"),
        maxContextTokens: 64000,
        compactThresholdRatio: 0.75,
        maxStepsPerTurn: 10,
        permissionMode: "default",
        sandboxMode: "local",
        dockerImage: "node:22",
        toolTimeoutMs: 5000,
        toolOutputMaxLines: 200,
        toolOutputMaxBytes: 32768,
        reasoningEffort: "none",
        permissions: { allow: [], deny: [] },
        hooks: [],
        mcpServers: [],
        providers: [],
        outputStyle: "default",
      } as DanCoderConfig;
      const bus = new AgentEventBus();
      return new ToolPipeline(
        cfg,
        tools,
        new HookEngine(dir, []),
        new PermissionGate("default", bus, { allow: [], deny: [] }),
        {} as SandboxBackend,
        bus,
        () => dir,
        () => "s1",
      );
    };

    const localPipe = makePipeline("Muse-Glimmer-1.5-30B-Coder393", "http://127.0.0.1:8080/v1");
    const localNames = localPipe.getToolSchemas().map((t) => t.name);
    expect(localNames).toEqual(expect.arrayContaining(["read_file", "edit_file", "web_search", "tool_search", "call_deferred_tool"]));
    expect(localNames).not.toContain("delegate_subagent");
    expect(localNames).not.toContain("task_create");
    expect(localNames).not.toContain("memory_write");

    // Demoted tools remain 100% discoverable via tool_search!
    const found = localPipe.searchAndActivateDeferred("subagent", 5).map((t) => t.name);
    expect(found).toContain("delegate_subagent");

    // Frontier cloud model keeps full eager surface
    const cloudPipe = makePipeline("gpt-6.2-sol", "https://api.example.com/v1");
    const cloudNames = cloudPipe.getToolSchemas().map((t) => t.name);
    expect(cloudNames).toEqual(expect.arrayContaining(["delegate_subagent", "task_create", "memory_write", "web_search"]));

    // Compact prompt is substantially leaner than frontier prompt
    const compactPrompt = buildAdaptedBasePrompt({ model: "Muse-Glimmer-1.5-30B-Coder393", baseUrl: "http://127.0.0.1:8080/v1" });
    const frontierPrompt = buildAdaptedBasePrompt({ model: "gpt-6.2-sol", baseUrl: "https://api.example.com/v1" });
    expect(compactPrompt.length).toBeLessThan(frontierPrompt.length * 0.65);
    expect(compactPrompt).toContain("local single-slot");
  });
});
