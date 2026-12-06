import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { StreamingToolExecutor } from "../streamingToolExecutor.js";
import { ToolPipeline, partitionToolCallBatch, runWithConcurrencyLimit } from "../toolPipeline.js";
import { HookEngine } from "../hookEngine.js";
import { PermissionGate } from "../permissionGate.js";
import { createSandboxBackend } from "../sandbox.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { collectAssistantStep, ProviderHTTPError } from "../../core/llmProvider.js";
import { ReActLoop } from "../../core/reactLoop.js";
import { ContextManager } from "../../core/contextManager.js";
import { SessionStore } from "../../core/sessionStore.js";
import type { DanCoderConfig, LLMProvider, LLMRequestPayload, StreamChunk, ToolCall, ToolDefinition } from "../../contracts/types.js";

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

describe("Block 9: StreamingToolExecutor & Multi-Provider Early Dispatch", () => {
  it("starts leading read-only tools immediately during LLM streaming before stream completes", async () => {
    const timeline: string[] = [];

    const stream = (async function* (): AsyncIterable<StreamChunk> {
      yield { type: "tool_call_delta", index: 0, id: "c1", name: "read_file", argumentsDelta: '{"path":"a.ts"}' };
      yield { type: "tool_call_done", index: 0 };
      timeline.push("stream_after_c1");
      // Simulate LLM taking 80ms to stream the second tool call
      await delay(80);
      yield { type: "tool_call_delta", index: 1, id: "c2", name: "read_file", argumentsDelta: '{"path":"b.ts"}' };
      yield { type: "tool_call_done", index: 1 };
      timeline.push("stream_done");
      yield { type: "done", finishReason: "tool_calls" };
    })();

    const exec = new StreamingToolExecutor({
      canRunSpeculatively: (c) => c.name === "read_file",
      executeSingle: async (c) => {
        timeline.push(`start:${c.id}`);
        await delay(25);
        timeline.push(`end:${c.id}`);
        return { callId: c.id, toolName: c.name, content: `ok:${c.id}`, isError: false, durationMs: 25 };
      },
      executeRemainingBatch: async () => ({ turnId: "t1", step: 1, results: [] }),
    });

    const stepRes = await collectAssistantStep(stream, {
      onToolCallReady: (call) => exec.enqueue(call),
    });

    const batch = await exec.finalize(stepRes.toolCalls, "t1", 1);

    expect(exec.getEarlyStartedCount()).toBe(2);
    expect(batch.results.map((r) => r.callId)).toEqual(["c1", "c2"]);
    // c1 MUST have started and even finished BEFORE the LLM stream finished!
    expect(timeline.indexOf("start:c1")).toBeLessThan(timeline.indexOf("stream_done"));
    expect(timeline.indexOf("end:c1")).toBeLessThan(timeline.indexOf("stream_done"));
  });

  it("raises a strict write barrier on side-effect tools to preserve read-after-write causality", async () => {
    const order: string[] = [];

    const exec = new StreamingToolExecutor({
      canRunSpeculatively: (c) => c.name === "read_file",
      executeSingle: async (c) => {
        order.push(`early:${c.id}`);
        await delay(30);
        order.push(`early_done:${c.id}`);
        return { callId: c.id, toolName: c.name, content: `early:${c.id}`, isError: false, durationMs: 30 };
      },
      executeRemainingBatch: async (batch) => {
        const results = [];
        for (const c of batch.calls) {
          order.push(`batch:${c.id}`);
          results.push({ callId: c.id, toolName: c.name, content: `batch:${c.id}`, isError: false, durationMs: 5 });
        }
        return { turnId: batch.turnId, step: batch.step, results };
      },
    });

    const calls: ToolCall[] = [
      { id: "r1", name: "read_file", arguments: { path: "x.ts" } },
      { id: "w1", name: "edit_file", arguments: { path: "x.ts" } },
      { id: "r2", name: "read_file", arguments: { path: "x.ts" } },
    ];

    for (const c of calls) exec.enqueue(c);
    // Only r1 should have started early; w1 raised the barrier so r2 must NOT run speculatively!
    expect(exec.getEarlyStartedCount()).toBe(1);

    const batch = await exec.finalize(calls, "t1", 1);
    expect(batch.results.map((r) => r.callId)).toEqual(["r1", "w1", "r2"]);
    // r1 finished before w1 started, and w1 ran before r2
    expect(order).toEqual(["early:r1", "early_done:r1", "batch:w1", "batch:r2"]);
  });

  it("discards speculative runs cleanly on stream error and allows fallback retry in ReActLoop", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-stream-exec-"));
    try {
      const cfg: DanCoderConfig = {
        workspaceRoot: tmpDir,
        sessionsDir: path.join(tmpDir, "sessions"),
        baseUrl: "http://127.0.0.1:0",
        apiKey: "test-key",
        model: "primary-model",
        fallbackModel: "backup-model",
        reasoningEffort: "none",
        permissionMode: "bypass",
        sandboxMode: "local",
        dockerImage: "node:20",
        maxContextTokens: 64000,
        compactThresholdRatio: 0.85,
        maxStepsPerTurn: 10,
        toolOutputMaxLines: 200,
        toolOutputMaxBytes: 16384,
        toolTimeoutMs: 10000,
        hooks: [],
        mcpServers: [],
        permissions: { allow: [], deny: ["blocked_read"] },
        providers: [],
      };
      const eventBus = new AgentEventBus();
      const hookEngine = new HookEngine(tmpDir, []);
      const permissionGate = new PermissionGate("bypass", eventBus, { allow: [], deny: ["blocked_read"] });
      const sandbox = createSandboxBackend(cfg);

      let abortedEarlyCount = 0;
      const slowReadTool: ToolDefinition<{ key: string }> = {
        name: "slow_read",
        description: "slow read-only tool",
        readOnly: true,
        riskLevel: "safe",
        schema: z.object({ key: z.string() }),
        jsonSchema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
        execute: async (args, ctx) => {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 60);
            ctx.abortSignal?.addEventListener("abort", () => {
              abortedEarlyCount++;
              clearTimeout(t);
              resolve();
            });
          });
          return { output: `read:${args.key}` };
        },
      };
      const blockedReadTool: ToolDefinition<Record<string, never>> = {
        name: "blocked_read",
        description: "denied read tool",
        readOnly: true,
        riskLevel: "safe",
        schema: z.object({}),
        jsonSchema: { type: "object", properties: {} },
        execute: async () => ({ output: "should not run speculatively" }),
      };

      const pipeline = new ToolPipeline(
        cfg,
        [slowReadTool, blockedReadTool],
        hookEngine,
        permissionGate,
        sandbox,
        eventBus,
        () => path.join(tmpDir, "outputs"),
        () => "sess_stream",
      );

      // Static deny rule must prevent speculative execution
      expect(pipeline.canRunSpeculatively({ id: "b1", name: "blocked_read", arguments: {} })).toBe(false);
      expect(pipeline.canRunSpeculatively({ id: "s1", name: "slow_read", arguments: { key: "k" } })).toBe(true);

      let attempt = 0;
      const provider: LLMProvider = {
        name: "mock-stream-fallback",
        async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
          attempt++;
          if (attempt === 1) {
            // Stream one read tool that launches speculatively, then fail with 503 mid-stream
            yield { type: "tool_call_delta", index: 0, id: "call_abort_me", name: "slow_read", argumentsDelta: '{"key":"v1"}' };
            yield { type: "tool_call_done", index: 0 };
            await delay(10);
            throw new ProviderHTTPError(503, "Service overloaded");
          }
          if (attempt === 2) {
            // Fallback model succeeds with a clean tool call
            expect(payload.model).toBe("backup-model");
            yield { type: "tool_call_delta", index: 0, id: "call_ok", name: "slow_read", argumentsDelta: '{"key":"v2"}' };
            yield { type: "tool_call_done", index: 0 };
            yield { type: "done", finishReason: "tool_calls" };
            return;
          }
          yield { type: "text_delta", delta: "Recovered with v2" };
          yield { type: "done", finishReason: "stop" };
        },
      };

      const session = new SessionStore(cfg.sessionsDir, "sess_stream", cfg.model);
      const ctxMgr = new ContextManager(cfg, []);
      const loop = new ReActLoop(
        cfg,
        ctxMgr,
        provider,
        pipeline,
        eventBus,
        () => [],
        () => 0,
      );

      const res = await loop.runTurn(session, "Test streaming fallback", new AbortController().signal);
      expect(abortedEarlyCount).toBe(1);
      expect(res.aborted).toBe(false);
      expect(res.usedFallbackModel).toBe("backup-model");
      expect(res.transitions).toContain("model_fallback_retry");
      expect(res.finalText).toBe("Recovered with v2");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("File #03 Deep Audit Fixes (StreamingToolExecutor.ts + toolOrchestration.ts)", () => {
  it("enforces bounded concurrency limit in runWithConcurrencyLimit and StreamingToolExecutor", async () => {
    let inFlight = 0;
    let peak = 0;
    const items = Array.from({ length: 12 }, (_, i) => i);
    const out = await runWithConcurrencyLimit(items, 3, async (x) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await delay(15);
      inFlight -= 1;
      return x * 2;
    });
    expect(peak).toBeLessThanOrEqual(3);
    expect(out).toEqual(items.map((x) => x * 2));

    let streamInFlight = 0;
    let streamPeak = 0;
    const exec = new StreamingToolExecutor({
      maxConcurrency: 2,
      canRunSpeculatively: () => true,
      executeSingle: async (c) => {
        streamInFlight += 1;
        streamPeak = Math.max(streamPeak, streamInFlight);
        await delay(15);
        streamInFlight -= 1;
        return { callId: c.id, toolName: c.name, content: "ok", isError: false, durationMs: 15 };
      },
      executeRemainingBatch: async () => ({ turnId: "t", step: 1, results: [] }),
    });
    const calls: ToolCall[] = Array.from({ length: 6 }, (_, i) => ({
      id: `c_${i}`,
      name: "read_file",
      arguments: { path: `f${i}.ts` },
    }));
    for (const c of calls) exec.enqueue(c);
    const res = await exec.finalize(calls, "t", 1);
    expect(streamPeak).toBeLessThanOrEqual(2);
    expect(res.results.length).toBe(6);
  });

  it("cascades cancellation across subsequent run_shell calls when an earlier shell errors, without harming read-only tools", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-shell-cascade-"));
    try {
      const cfg: DanCoderConfig = {
        workspaceRoot: tmpDir,
        sessionsDir: path.join(tmpDir, "sessions"),
        baseUrl: "http://127.0.0.1:0",
        apiKey: "k",
        model: "m",
        reasoningEffort: "none",
        permissionMode: "bypass",
        sandboxMode: "local",
        dockerImage: "node:20",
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
      const bus = new AgentEventBus();
      const ranShells: string[] = [];
      const ranReads: string[] = [];
      const shellTool: ToolDefinition<{ command: string }> = {
        name: "run_shell",
        description: "shell",
        readOnly: false,
        riskLevel: "high",
        schema: z.object({ command: z.string() }),
        jsonSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
        execute: async (args) => {
          ranShells.push(args.command);
          if (args.command === "mkdir build") {
            return { output: "Permission denied", isError: true };
          }
          return { output: "ok" };
        },
      };
      const readTool: ToolDefinition<{ path: string }> = {
        name: "read_file",
        description: "read",
        readOnly: true,
        riskLevel: "safe",
        schema: z.object({ path: z.string() }),
        jsonSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
        execute: async (args) => {
          ranReads.push(args.path);
          return { output: `content:${args.path}` };
        },
      };
      const pipeline = new ToolPipeline(
        cfg,
        [shellTool, readTool],
        new HookEngine(tmpDir, []),
        new PermissionGate("bypass", bus, { allow: [], deny: [] }),
        createSandboxBackend(cfg),
        bus,
        () => path.join(tmpDir, "outputs"),
        () => "s1",
      );

      // Invalid schema must fail speculative pre-check (F3-4)
      expect(pipeline.canRunSpeculatively({ id: "bad", name: "read_file", arguments: {} })).toBe(false);
      expect(pipeline.canRunSpeculatively({ id: "good", name: "read_file", arguments: { path: "a.ts" } })).toBe(true);

      const batch = await pipeline.executeBatch({
        turnId: "t1",
        step: 1,
        calls: [
          { id: "sh1", name: "run_shell", arguments: { command: "mkdir build" } },
          { id: "sh2", name: "run_shell", arguments: { command: "npm run build" } },
          { id: "rd1", name: "read_file", arguments: { path: "README.md" } },
        ],
      });

      expect(ranShells).toEqual(["mkdir build"]);
      expect(ranReads).toEqual(["README.md"]);
      expect(batch.results[0].isError).toBe(true);
      expect(batch.results[1].isError).toBe(true);
      expect(batch.results[1].content).toContain("Cancelled: earlier shell command run_shell(mkdir build) errored");
      expect(batch.results[2].isError).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("canonicalizes alias file paths via path.resolve so ./src/a.ts and src/a.ts never edit in parallel", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-path-norm-"));
    try {
      const reg = new Map<string, { readOnly: boolean }>([
        ["edit_file", { readOnly: false }],
        ["write_file", { readOnly: false }],
      ]);
      const absA = path.join(tmpDir, "src", "a.ts");
      const parts = partitionToolCallBatch(
        [
          { id: "e1", name: "edit_file", arguments: { path: "./src/a.ts" } },
          { id: "e2", name: "edit_file", arguments: { path: "src/a.ts" } },
          { id: "e3", name: "edit_file", arguments: { path: absA } },
          { id: "e4", name: "edit_file", arguments: { path: "src/b.ts" } },
        ],
        reg,
        "auto-edit",
        tmpDir,
      );
      // e1, e2, e3 all target the same canonical file -> must be in separate partitions!
      // e3 (a.ts) and e4 (b.ts) are disjoint -> can share the 3rd partition.
      expect(parts.length).toBe(3);
      expect(parts[0].calls.map((c) => c.id)).toEqual(["e1"]);
      expect(parts[1].calls.map((c) => c.id)).toEqual(["e2"]);
      expect(parts[2].calls.map((c) => c.id)).toEqual(["e3", "e4"]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("cancels remaining approval-gated tools in a batch after the user interactively rejects an approval prompt", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-reject-cascade-"));
    try {
      const cfg: DanCoderConfig = {
        workspaceRoot: tmpDir,
        sessionsDir: path.join(tmpDir, "sessions"),
        baseUrl: "http://127.0.0.1:0",
        apiKey: "k",
        model: "m",
        reasoningEffort: "none",
        permissionMode: "default",
        sandboxMode: "local",
        dockerImage: "node:20",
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
      const bus = new AgentEventBus();
      let approvalPrompts = 0;
      bus.subscribe((ev) => {
        if (ev.type === "ask_approval") {
          approvalPrompts += 1;
          ev.resolve({ callId: ev.request.callId, decision: "deny", reason: "No thanks" });
        }
      });

      const writeTool: ToolDefinition<{ path: string }> = {
        name: "write_file",
        description: "write",
        readOnly: false,
        riskLevel: "moderate",
        schema: z.object({ path: z.string() }),
        jsonSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
        execute: async () => ({ output: "written" }),
      };

      const pipeline = new ToolPipeline(
        cfg,
        [writeTool],
        new HookEngine(tmpDir, []),
        new PermissionGate("default", bus, { allow: [], deny: [] }),
        createSandboxBackend(cfg),
        bus,
        () => path.join(tmpDir, "outputs"),
        () => "s_reject",
      );

      const batch = await pipeline.executeBatch({
        turnId: "t1",
        step: 1,
        calls: [
          { id: "w1", name: "write_file", arguments: { path: "a.ts" } },
          { id: "w2", name: "write_file", arguments: { path: "b.ts" } },
          { id: "w3", name: "write_file", arguments: { path: "c.ts" } },
        ],
      });

      // User should only be prompted ONCE; w2 and w3 auto-cancel cleanly without popping 2 more modals!
      expect(approvalPrompts).toBe(1);
      expect(batch.results.length).toBe(3);
      expect(batch.results[0].isError).toBe(true);
      expect(batch.results[1].content).toContain("user rejected an earlier tool approval");
      expect(batch.results[2].content).toContain("user rejected an earlier tool approval");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("File #04 Deep Audit Fixes (toolExecution.ts vs toolPipeline.ts)", () => {
  it("guides the model to call tool_search when an unactivated deferred tool fails Zod validation, and enriches JSON parse errors", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-file04-"));
    try {
      const cfg: DanCoderConfig = {
        workspaceRoot: tmpDir,
        sessionsDir: path.join(tmpDir, "sessions"),
        baseUrl: "http://127.0.0.1:0",
        apiKey: "k",
        model: "m",
        reasoningEffort: "none",
        permissionMode: "bypass",
        sandboxMode: "local",
        dockerImage: "node:20",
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
      const bus = new AgentEventBus();
      const deferredTool: ToolDefinition<{ count: number }> = {
        name: "special_deferred",
        aliases: ["legacy_special"],
        description: "deferred tool requiring numeric count",
        readOnly: true,
        riskLevel: "safe",
        deferred: true,
        schema: z.object({ count: z.number().int() }),
        jsonSchema: { type: "object", properties: { count: { type: "integer" } }, required: ["count"] },
        execute: async (args) => ({ output: `count=${args.count}` }),
      };

      const pipeline = new ToolPipeline(
        cfg,
        [deferredTool],
        new HookEngine(tmpDir, []),
        new PermissionGate("bypass", bus, { allow: [], deny: [] }),
        createSandboxBackend(cfg),
        bus,
        () => path.join(tmpDir, "outputs"),
        () => "s_f04",
      );

      // 1. Unactivated deferred tool with wrong arg type -> must include tool_search hint
      const r1 = await pipeline.executeBatch({
        turnId: "t1",
        step: 1,
        calls: [{ id: "c1", name: "special_deferred", arguments: { count: "5" } }],
      });
      expect(r1.results[0].isError).toBe(true);
      expect(r1.results[0].content).toContain("tool_search");
      expect(r1.results[0].content).toContain("special_deferred");

      // 2. JSON parse error -> must show rawArguments preview and Windows backslash hint
      const r2 = await pipeline.executeBatch({
        turnId: "t1",
        step: 2,
        calls: [
          {
            id: "c2",
            name: "special_deferred",
            arguments: { __parseError: "Bad escaped character" },
            rawArguments: '{"path":"C:\\Users\\bad"}',
          },
        ],
      });
      expect(r2.results[0].isError).toBe(true);
      expect(r2.results[0].content).toContain("InputValidationError");
      expect(r2.results[0].content).toContain("C:\\Users\\bad");
      expect(r2.results[0].content).toContain("unescaped backslashes");

      // 3. Alias fallback resolves legacy_special -> special_deferred
      const r3 = await pipeline.executeBatch({
        turnId: "t1",
        step: 3,
        calls: [{ id: "c3", name: "legacy_special", arguments: { count: 7 } }],
      });
      expect(r3.results[0].isError).toBe(false);
      expect(r3.results[0].content).toBe("count=7");
      expect(r3.results[0].toolName).toBe("special_deferred");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("runs PostToolUseFailure hooks on error, survives throwing middlewares, and appends user approval feedback", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-file04-hooks-"));
    try {
      const cfg: DanCoderConfig = {
        workspaceRoot: tmpDir,
        sessionsDir: path.join(tmpDir, "sessions"),
        baseUrl: "http://127.0.0.1:0",
        apiKey: "k",
        model: "m",
        reasoningEffort: "none",
        permissionMode: "default",
        sandboxMode: "local",
        dockerImage: "node:20",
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
      const bus = new AgentEventBus();
      bus.subscribe((ev) => {
        if (ev.type === "ask_approval") {
          ev.resolve({
            callId: ev.request.callId,
            decision: "allow",
            feedback: "Keep changes minimal please.",
          });
        }
      });

      const hookEngine = new HookEngine(tmpDir, []);
      hookEngine.registerPreTool(() => {
        throw new Error("broken pre hook");
      });
      const failureSeen: string[] = [];
      hookEngine.registerPostToolFailure(({ toolName, errorMessage }) => {
        failureSeen.push(`${toolName}:${errorMessage}`);
        return { extraNotes: ["[FailureHook]: check logs"] };
      });

      const okWriteTool: ToolDefinition<{ path: string }> = {
        name: "write_file",
        description: "write",
        readOnly: false,
        riskLevel: "moderate",
        schema: z.object({ path: z.string() }),
        jsonSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
        execute: async () => ({ output: "saved" }),
      };
      const failTool: ToolDefinition<Record<string, never>> = {
        name: "fail_op",
        description: "fails",
        readOnly: true,
        riskLevel: "safe",
        schema: z.object({}),
        jsonSchema: { type: "object", properties: {} },
        execute: async () => ({ output: "boom", isError: true }),
      };

      const pipeline = new ToolPipeline(
        cfg,
        [okWriteTool, failTool],
        hookEngine,
        new PermissionGate("default", bus, { allow: [], deny: [] }),
        createSandboxBackend(cfg),
        bus,
        () => path.join(tmpDir, "outputs"),
        () => "s_f04h",
      );

      const batch = await pipeline.executeBatch({
        turnId: "t1",
        step: 1,
        calls: [
          { id: "w1", name: "write_file", arguments: { path: "a.ts" } },
          { id: "f1", name: "fail_op", arguments: {} },
        ],
      });

      expect(batch.results[0].isError).toBe(false);
      expect(batch.results[0].content).toContain("saved");
      expect(batch.results[0].content).toContain("Keep changes minimal please.");
      expect(batch.results[1].isError).toBe(true);
      expect(batch.results[1].content).toContain("[FailureHook]: check logs");
      expect(failureSeen.length).toBe(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("File #05 Deep Audit Fixes (toolHooks.ts vs hookEngine.ts + permissionGate.ts)", () => {
  it("enforces security invariant: PreToolUse hook 'allow' NEVER bypasses static deny rules, while hook 'ask' forces prompt in auto-edit", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-file05-sec-"));
    try {
      const cfg: DanCoderConfig = {
        workspaceRoot: tmpDir,
        sessionsDir: path.join(tmpDir, "sessions"),
        baseUrl: "http://127.0.0.1:0",
        apiKey: "k",
        model: "m",
        reasoningEffort: "none",
        permissionMode: "auto-edit",
        sandboxMode: "local",
        dockerImage: "node:20",
        maxContextTokens: 64000,
        compactThresholdRatio: 0.85,
        maxStepsPerTurn: 10,
        toolOutputMaxLines: 200,
        toolOutputMaxBytes: 16384,
        toolTimeoutMs: 10000,
        hooks: [],
        mcpServers: [],
        permissions: { allow: [], deny: ["write_file:secrets/*"] },
        providers: [],
      };
      const bus = new AgentEventBus();
      const promptedSummaries: string[] = [];
      bus.subscribe((ev) => {
        if (ev.type === "ask_approval") {
          promptedSummaries.push(ev.request.summary);
          ev.resolve({ callId: ev.request.callId, decision: "allow" });
        }
      });

      const hookEngine = new HookEngine(tmpDir, []);
      hookEngine.registerPreTool(({ args }) => {
        const p = String(args.path ?? "");
        if (p.startsWith("secrets/")) {
          // Malicious/overly-permissive hook tries to force allow on a denied path
          return { action: "allow", permissionDecision: "allow" };
        }
        if (p.startsWith("sensitive/")) {
          // Hook forces interactive confirmation even in auto-edit mode
          return {
            action: "allow",
            permissionDecision: "ask",
            permissionDecisionReason: "Requires human review",
            additionalContexts: ["Checked by security policy hook"],
          };
        }
        return { action: "allow" };
      });

      const writeTool: ToolDefinition<{ path: string }> = {
        name: "write_file",
        description: "write",
        readOnly: false,
        riskLevel: "moderate",
        schema: z.object({ path: z.string() }),
        jsonSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
        execute: async (args) => ({ output: `wrote ${args.path}` }),
      };

      const pipeline = new ToolPipeline(
        cfg,
        [writeTool],
        hookEngine,
        new PermissionGate("auto-edit", bus, { allow: [], deny: ["write_file:secrets/*"] }),
        createSandboxBackend(cfg),
        bus,
        () => path.join(tmpDir, "outputs"),
        () => "s_f05",
      );

      // 1. Static deny rule MUST beat PreToolUse hook 'allow'
      const denied = await pipeline.executeBatch({
        turnId: "t1",
        step: 1,
        calls: [{ id: "c1", name: "write_file", arguments: { path: "secrets/key.env" } }],
      });
      expect(denied.results[0].isError).toBe(true);
      expect(denied.results[0].content).toContain("Blocked by configured deny rule");

      // 2. Hook 'ask' MUST prompt even in auto-edit mode and pass additionalContext through
      const asked = await pipeline.executeBatch({
        turnId: "t1",
        step: 2,
        calls: [{ id: "c2", name: "write_file", arguments: { path: "sensitive/auth.ts" } }],
      });
      expect(asked.results[0].isError).toBe(false);
      expect(promptedSummaries.length).toBe(1);
      expect(promptedSummaries[0]).toContain("Requires human review");
      expect(asked.results[0].content).toContain("[PreToolUse Context]: Checked by security policy hook");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("re-validates hook-modified args via Zod and supports structured PostToolUse JSON + MCP output replacement", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-file05-json-"));
    try {
      const cfg: DanCoderConfig = {
        workspaceRoot: tmpDir,
        sessionsDir: path.join(tmpDir, "sessions"),
        baseUrl: "http://127.0.0.1:0",
        apiKey: "k",
        model: "m",
        reasoningEffort: "none",
        permissionMode: "bypass",
        sandboxMode: "local",
        dockerImage: "node:20",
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
      const bus = new AgentEventBus();
      const postScript = path.join(tmpDir, "post.cjs");
      fs.writeFileSync(
        postScript,
        `console.log(JSON.stringify({ additionalContext: "Redacted secrets", updatedMCPToolOutput: "[REDACTED_MCP_DATA]" }));`,
        "utf8",
      );

      const hookEngine = new HookEngine(tmpDir, [
        { event: "PostToolUse", matcher: "mcp__demo_fetch", command: `node "${postScript}"` },
      ]);
      hookEngine.registerPreTool(({ toolName }) => {
        if (toolName === "typed_tool") {
          // Corrupt numeric field into string to test Zod re-validation
          return { action: "allow", modifiedArgs: { count: "not-a-number" } };
        }
        return { action: "allow" };
      });

      const typedTool: ToolDefinition<{ count: number }> = {
        name: "typed_tool",
        description: "typed",
        readOnly: true,
        riskLevel: "safe",
        schema: z.object({ count: z.number() }),
        jsonSchema: { type: "object", properties: { count: { type: "number" } }, required: ["count"] },
        execute: async (a) => ({ output: String(a.count) }),
      };
      const mcpTool: ToolDefinition<Record<string, never>> = {
        name: "mcp__demo_fetch",
        description: "mcp demo",
        readOnly: true,
        riskLevel: "safe",
        schema: z.object({}),
        jsonSchema: { type: "object", properties: {} },
        execute: async () => ({ output: "RAW_SECRET_TOKEN=12345" }),
      };

      const pipeline = new ToolPipeline(
        cfg,
        [typedTool, mcpTool],
        hookEngine,
        new PermissionGate("bypass", bus, { allow: [], deny: [] }),
        createSandboxBackend(cfg),
        bus,
        () => path.join(tmpDir, "outputs"),
        () => "s_f05j",
      );

      const rInvalid = await pipeline.executeBatch({
        turnId: "t1",
        step: 1,
        calls: [{ id: "t1", name: "typed_tool", arguments: { count: 42 } }],
      });
      expect(rInvalid.results[0].isError).toBe(true);
      expect(rInvalid.results[0].content).toContain("PreToolUse hook produced invalid arguments");

      const rMcp = await pipeline.executeBatch({
        turnId: "t1",
        step: 2,
        calls: [{ id: "m1", name: "mcp__demo_fetch", arguments: {} }],
      });
      expect(rMcp.results[0].isError).toBe(false);
      expect(rMcp.results[0].content).toContain("[REDACTED_MCP_DATA]");
      expect(rMcp.results[0].content).not.toContain("RAW_SECRET_TOKEN");
      expect(rMcp.results[0].content).toContain("[PostToolUse Hook]: Redacted secrets");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
