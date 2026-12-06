import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { StreamingToolExecutor } from "../streamingToolExecutor.js";
import { ToolPipeline } from "../toolPipeline.js";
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
