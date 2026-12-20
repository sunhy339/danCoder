import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AgentEventBus } from "../eventBus.js";
import { SessionStore } from "../sessionStore.js";
import { ContextManager } from "../contextManager.js";
import {
  ReActLoop,
  MAX_OUTPUT_TOKENS_RECOVERY_LIMIT,
  TASK_REMINDER_TURN_INTERVAL,
  isHandingBackToUser,
} from "../reactLoop.js";
import {
  ContextLengthExceededError,
  ProviderHTTPError,
  isFallbackEligibleError,
  isMaxOutputTokensFinish,
  parseProviderContextLimit,
  serializeToolCallArgumentsForHistory,
  toOpenAIMessages,
} from "../llmProvider.js";
import { enforceBatchToolResultBudget } from "../../tools/outputGuard.js";
import type {
  AgentEvent,
  DanCoderConfig,
  LLMProvider,
  LLMRequestPayload,
  StreamChunk,
  ToolCallBatch,
} from "../../contracts/types.js";

function makeTempConfig(overrides?: Partial<DanCoderConfig>): {
  root: string;
  sessionsDir: string;
  config: DanCoderConfig;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-loop-test-"));
  const sessionsDir = path.join(root, "sessions");
  const config: DanCoderConfig = {
    workspaceRoot: root,
    sessionsDir,
    baseUrl: "http://127.0.0.1:0",
    apiKey: "test-key",
    model: "primary-model",
    reasoningEffort: "none",
    permissionMode: "auto-edit",
    sandboxMode: "local",
    dockerImage: "node:20",
    maxContextTokens: 64000,
    compactThresholdRatio: 0.85,
    maxStepsPerTurn: 12,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 16384,
    toolTimeoutMs: 10000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
    ...overrides,
  };
  return { root, sessionsDir, config };
}

const noopPipeline = {
  getToolSchemas: () => [],
  executeBatch: async (b: { turnId: string; step: number }) => ({
    turnId: b.turnId,
    step: b.step,
    results: [],
  }),
};

describe("Block 2: Loop State Machine & Fault Recovery", () => {
  it("detects max-output-tokens finish reasons and fallback-eligible errors accurately", () => {
    expect(isMaxOutputTokensFinish("length")).toBe(true);
    expect(isMaxOutputTokensFinish("max_tokens")).toBe(true);
    expect(isMaxOutputTokensFinish("max_output_tokens")).toBe(true);
    expect(isMaxOutputTokensFinish("stop")).toBe(false);

    expect(isFallbackEligibleError(new ProviderHTTPError(503, "model_not_available"))).toBe(true);
    expect(isFallbackEligibleError(new ProviderHTTPError(529, "overloaded"))).toBe(true);
    expect(isFallbackEligibleError(new Error("当前模型暂时不可用"))).toBe(true);
    expect(isFallbackEligibleError(new ContextLengthExceededError("too long"))).toBe(false);
    expect(isFallbackEligibleError(new ProviderHTTPError(401, "invalid_api_key"))).toBe(false);
  });

  it("auto-continues when responses hit max_output_tokens and caps retries cleanly", async () => {
    const { root, sessionsDir, config } = makeTempConfig();
    const bus = new AgentEventBus();
    const session = new SessionStore(sessionsDir, root, config.model);
    const cm = new ContextManager(config);

    let calls = 0;
    const provider: LLMProvider = {
      name: "mock-trunc",
      async *stream(): AsyncIterable<StreamChunk> {
        calls += 1;
        if (calls <= 2) {
          yield { type: "text_delta", delta: `Part ${calls} truncated...` };
          yield { type: "done", finishReason: calls === 1 ? "length" : "max_tokens" };
        } else {
          yield { type: "text_delta", delta: "Final complete part." };
          yield { type: "done", finishReason: "stop" };
        }
      },
    };

    const loop = new ReActLoop(config, cm, provider, noopPipeline, bus, () => [], () => 0);
    const res = await loop.runTurn(session, "Write a long module", new AbortController().signal);
    expect(calls).toBe(3);
    expect(res.finalText).toBe("Final complete part.");
    expect(res.transitions).toEqual(["max_output_tokens_recovery", "max_output_tokens_recovery"]);

    // Verify hard cap prevents infinite continuation
    const session2 = new SessionStore(sessionsDir, root, config.model);
    let cappedCalls = 0;
    const alwaysTruncProvider: LLMProvider = {
      name: "mock-always-trunc",
      async *stream(): AsyncIterable<StreamChunk> {
        cappedCalls += 1;
        yield { type: "text_delta", delta: `Chunk ${cappedCalls}` };
        yield { type: "done", finishReason: "length" };
      },
    };
    const loop2 = new ReActLoop(config, cm, alwaysTruncProvider, noopPipeline, bus, () => [], () => 0);
    const res2 = await loop2.runTurn(session2, "Infinite output", new AbortController().signal);
    expect(cappedCalls).toBe(MAX_OUTPUT_TOKENS_RECOVERY_LIMIT + 1);
    expect(res2.transitions.filter((t) => t === "max_output_tokens_recovery").length).toBe(
      MAX_OUTPUT_TOKENS_RECOVERY_LIMIT,
    );
  });

  it("automatically falls back to fallbackModel on 503 model_not_available without mutating config.model", async () => {
    const { root, sessionsDir, config } = makeTempConfig({ fallbackModel: "backup-luna" });
    const bus = new AgentEventBus();
    const session = new SessionStore(sessionsDir, root, config.model);
    const cm = new ContextManager(config);

    const seenModels: string[] = [];
    const provider: LLMProvider = {
      name: "mock-fallback",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        seenModels.push(payload.model);
        if (payload.model === "primary-model") {
          throw new ProviderHTTPError(503, '{"error":{"code":"model_not_available"}}');
        }
        yield { type: "text_delta", delta: "Recovered via backup-luna" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const loop = new ReActLoop(config, cm, provider, noopPipeline, bus, () => [], () => 0);
    const res = await loop.runTurn(session, "Run check", new AbortController().signal);
    expect(seenModels).toEqual(["primary-model", "backup-luna"]);
    expect(res.finalText).toBe("Recovered via backup-luna");
    expect(res.usedFallbackModel).toBe("backup-luna");
    expect(res.transitions).toContain("model_fallback_retry");
    expect(config.model).toBe("primary-model");
  });

  it("runs Stop Hook inside a single turn with single-fire loop guard", async () => {
    const { root, sessionsDir, config } = makeTempConfig();
    const bus = new AgentEventBus();
    const session = new SessionStore(sessionsDir, root, config.model);
    const cm = new ContextManager(config);

    let turnEnds = 0;
    bus.subscribe((ev) => {
      if (ev.type === "turn_end") turnEnds += 1;
    });

    let llmCalls = 0;
    const provider: LLMProvider = {
      name: "mock-stop-hook",
      async *stream(): AsyncIterable<StreamChunk> {
        llmCalls += 1;
        yield { type: "text_delta", delta: llmCalls === 1 ? "Draft reply" : "Reply with checklist" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    let hookCalls = 0;
    const loop = new ReActLoop(
      config,
      cm,
      provider,
      noopPipeline,
      bus,
      () => [],
      () => 0,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => {
        hookCalls += 1;
        // Always tries to block — loop guard must stop after 1 continuation
        return { block: true, reason: "Please include verification checklist." };
      },
    );

    const res = await loop.runTurn(session, "Ship feature", new AbortController().signal);
    expect(llmCalls).toBe(2);
    expect(hookCalls).toBe(1);
    expect(turnEnds).toBe(1);
    expect(res.finalText).toBe("Reply with checklist");
    expect(res.transitions).toEqual(["stop_hook_blocking"]);
  });
});

describe("File #01 Deep Audit Fixes (query.ts vs reactLoop.ts)", () => {
  it("parses provider-reported context limits across OpenAI/Anthropic/Gemini formats", () => {
    expect(parseProviderContextLimit("This model's maximum context length is 128000 tokens.")).toBe(128000);
    expect(parseProviderContextLimit("prompt is too long: 215400 tokens > 200000 maximum")).toBe(200000);
    expect(parseProviderContextLimit("Request exceeds the maximum number of tokens allowed (131,072)")).toBe(131072);
    expect(parseProviderContextLimit("HTTP 413 Request Entity Too Large")).toBeNull();
    expect(parseProviderContextLimit("max context length: 500 tokens")).toBeNull();
  });

  it("learns provider context ceiling only after compacted retry succeeds and resets emergencyCompacted across forward tool turns", async () => {
    const { root, sessionsDir, config } = makeTempConfig({ maxContextTokens: 200000 });
    const bus = new AgentEventBus();
    const session = new SessionStore(sessionsDir, root, config.model);
    const cm = new ContextManager(config);
    // Pre-populate enough messages so ContextManager.compact() summarizes (> 2 messages)
    session.appendMessage({ role: "user", content: "Prior prompt 1" });
    session.appendMessage({ role: "assistant", content: "Prior answer 1" });

    let streamCalls = 0;
    const provider: LLMProvider = {
      name: "mock-learn-and-reset",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        // Compaction summarization calls have tools.length === 0 and prompt asking for <summary>
        if (payload.tools.length === 0 && payload.stablePrefix.includes("session compactor")) {
          yield { type: "text_delta", delta: "<summary>Compacted state</summary>" };
          yield { type: "done", finishReason: "stop" };
          return;
        }
        streamCalls += 1;
        if (streamCalls === 1) {
          throw new ContextLengthExceededError("maximum context length is 64000 tokens");
        }
        if (streamCalls === 2) {
          // After 1st emergency compact, emit a tool call so the loop advances a forward tool turn
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "call_1",
            name: "read_file",
            argumentsDelta: '{"path":"a.ts"}',
          };
          yield { type: "tool_call_done", index: 0 };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (streamCalls === 3) {
          // Second overflow AFTER forward tool turn must still be recoverable (emergencyCompacted reset!)
          throw new ContextLengthExceededError("maximum context length is 48000 tokens");
        }
        yield { type: "text_delta", delta: "Completed after two recoveries" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const toolPipeline = {
      getToolSchemas: () => [{ name: "read_file", description: "read", parameters: {} }],
      executeBatch: async (b: ToolCallBatch) => ({
        turnId: b.turnId,
        step: b.step,
        results: b.calls.map((c) => ({
          callId: c.id,
          toolName: c.name,
          content: "file contents",
          isError: false,
          durationMs: 5,
        })),
      }),
    };

    const loop = new ReActLoop(config, cm, provider, toolPipeline, bus, () => [], () => 0);
    const res = await loop.runTurn(session, "Run long multi-step job", new AbortController().signal);
    expect(res.finalText).toBe("Completed after two recoveries");
    expect(res.transitions.filter((t) => t === "reactive_compact_retry").length).toBe(2);
    expect(cm.getLearnedContextLimit("primary-model")).toBe(48000);
    expect(cm.getEffectiveMaxContextTokens("primary-model")).toBe(48000);
  });

  it("emits stream_reset tombstone on mid-stream 503 fallback and strips prior thinking on fallback payload", async () => {
    const { root, sessionsDir, config } = makeTempConfig({ fallbackModel: "backup-model" });
    const bus = new AgentEventBus();
    const events: AgentEvent[] = [];
    bus.subscribe((ev) => events.push(ev));

    const session = new SessionStore(sessionsDir, root, config.model);
    session.appendMessage({ role: "user", content: "hi" });
    session.appendMessage({ role: "assistant", content: "hello", thinking: "secret primary reasoning" });

    const cm = new ContextManager(config);
    const seenPayloads: LLMRequestPayload[] = [];
    const provider: LLMProvider = {
      name: "mock-midstream-503",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        seenPayloads.push(payload);
        if (payload.model === "primary-model") {
          yield { type: "thinking_delta", delta: "partial primary thought" };
          yield { type: "text_delta", delta: "halfway broken..." };
          throw new ProviderHTTPError(503, "overloaded");
        }
        yield { type: "text_delta", delta: "clean backup answer" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const loop = new ReActLoop(config, cm, provider, noopPipeline, bus, () => [], () => 0);
    const res = await loop.runTurn(session, "continue", new AbortController().signal);
    expect(res.finalText).toBe("clean backup answer");
    expect(events.some((e) => e.type === "stream_reset" && e.reason === "model_fallback")).toBe(true);
    // Fallback payload must have thinking stripped from historical messages
    expect(seenPayloads.length).toBe(2);
    expect(seenPayloads[1].messages.some((m) => Boolean(m.thinking))).toBe(false);
  });

  it("does NOT mark verifiedAfterEdit when run_shell test command fails (isError=true)", async () => {
    const { root, sessionsDir, config } = makeTempConfig();
    const bus = new AgentEventBus();
    const session = new SessionStore(sessionsDir, root, config.model);
    const cm = new ContextManager(config);

    let llmStep = 0;
    const provider: LLMProvider = {
      name: "mock-failed-test",
      async *stream(): AsyncIterable<StreamChunk> {
        llmStep += 1;
        if (llmStep === 1) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "c_edit",
            name: "edit_file",
            argumentsDelta: '{"path":"src/app.ts"}',
          };
          yield { type: "tool_call_done", index: 0 };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (llmStep === 2) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "c_test",
            name: "run_shell",
            argumentsDelta: '{"command":"npm test"}',
          };
          yield { type: "tool_call_done", index: 0 };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        yield { type: "text_delta", delta: llmStep === 3 ? "All done!" : "Actually fixed and verified." };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const toolPipeline = {
      getToolSchemas: () => [
        { name: "edit_file", description: "edit", parameters: {} },
        { name: "run_shell", description: "shell", parameters: {} },
      ],
      executeBatch: async (b: ToolCallBatch) => ({
        turnId: b.turnId,
        step: b.step,
        results: b.calls.map((c) => ({
          callId: c.id,
          toolName: c.name,
          content: c.name === "run_shell" ? "FAIL: 1 test failed" : "Edited src/app.ts",
          isError: c.name === "run_shell",
          durationMs: 10,
        })),
      }),
    };

    const loop = new ReActLoop(config, cm, provider, toolPipeline, bus, () => [], () => 0);
    const res = await loop.runTurn(session, "Fix app.ts", new AbortController().signal);
    expect(res.transitions).toContain("verification_gate");
    // Hard Verification Gate blocks twice when the model keeps replying with prose only after a failed test
    expect(llmStep).toBe(5);
  });

  it("enforces aggregate batch tool result budget by spilling oversized parallel outputs to disk", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-batch-budget-"));
    const big = "X".repeat(25_000);
    const results = [
      { callId: "c1", toolName: "read_file", content: big, isError: false, durationMs: 5 },
      { callId: "c2", toolName: "read_file", content: big, isError: false, durationMs: 5 },
      { callId: "c3", toolName: "read_file", content: big, isError: false, durationMs: 5 },
      { callId: "c4", toolName: "task_list", content: "T".repeat(3_000), isError: false, durationMs: 1 },
      { callId: "c5", toolName: "grep", content: "small match", isError: false, durationMs: 1 },
    ];

    const budgeted = enforceBatchToolResultBudget(results, tmpDir, { maxBatchBytes: 20_000 });
    expect(budgeted.trimmedCount).toBeGreaterThan(0);
    expect(budgeted.finalTotalBytes).toBeLessThanOrEqual(20_000);
    // Protected task_list & small grep remain untouched
    expect(budgeted.results[3].content).toBe("T".repeat(3_000));
    expect(budgeted.results[4].content).toBe("small match");
    // Trimmed outputs were spilled to disk with valid paths
    const refPath = budgeted.results[0].truncatedRef;
    expect(refPath).toBeTruthy();
    expect(fs.existsSync(refPath!)).toBe(true);
    expect(fs.readFileSync(refPath!, "utf8")).toBe(big);
  });

  it("terminates cleanly without calling provider when rapid-refill compact circuit breaker trips", async () => {
    // Huge stable prefix (~6000 tokens) vs tiny 4000-token context window ensures compaction can't shrink below threshold
    const { root, sessionsDir, config } = makeTempConfig({
      maxContextTokens: 4000,
      compactThresholdRatio: 0.5,
      maxStepsPerTurn: 10,
    });
    const bus = new AgentEventBus();
    const events: AgentEvent[] = [];
    bus.subscribe((ev) => events.push(ev));

    const session = new SessionStore(sessionsDir, root, config.model);
    // Seed > 2 messages so compact() actually runs each step
    session.appendMessage({ role: "user", content: "Seed 1" });
    session.appendMessage({ role: "assistant", content: "Seed 2" });
    const cm = new ContextManager(config, ["STABLE_BLOCK ".repeat(800)]);

    let normalModelCalls = 0;
    const provider: LLMProvider = {
      name: "mock-rapid-refill",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        if (payload.tools.length === 0 && payload.stablePrefix.includes("session compactor")) {
          yield { type: "text_delta", delta: "<summary>Short summary</summary>" };
          yield { type: "done", finishReason: "stop" };
          return;
        }
        normalModelCalls += 1;
        // Emit a tool call on each step so the loop continues and triggers rapid-refill compaction again
        yield {
          type: "tool_call_delta",
          index: 0,
          id: `c_${normalModelCalls}`,
          name: "read_file",
          argumentsDelta: '{"path":"a.ts"}',
        };
        yield { type: "tool_call_done", index: 0 };
        yield { type: "done", finishReason: "tool_calls" };
      },
    };

    const toolPipeline = {
      getToolSchemas: () => [{ name: "read_file", description: "read", parameters: {} }],
      executeBatch: async (b: ToolCallBatch) => ({
        turnId: b.turnId,
        step: b.step,
        results: b.calls.map((c) => ({
          callId: c.id,
          toolName: c.name,
          content: "ok",
          isError: false,
          durationMs: 1,
        })),
      }),
    };

    const loop = new ReActLoop(config, cm, provider, toolPipeline, bus, () => [], () => 0);
    await loop.runTurn(session, "Run", new AbortController().signal);
    // Should trip on step 4 (after 3 rapid-refill compactions) and stop BEFORE making a 4th LLM call
    expect(normalModelCalls).toBe(3);
    expect(events.some((e) => e.type === "error" && e.message.includes("熔断"))).toBe(true);
  });

  it("allows Plan Completion Gate handback when assistant asks user to confirm or reports a blocker", () => {
    expect(TASK_REMINDER_TURN_INTERVAL).toBe(10);
    expect(isHandingBackToUser("已完成第 1 阶段，要不要继续实现支付模块？")).toBe(true);
    expect(isHandingBackToUser("架构方案已整理好，请确认后我再开始写代码。")).toBe(true);
    expect(isHandingBackToUser("Currently blocked by missing API key. Please confirm how to proceed.")).toBe(true);
    expect(isHandingBackToUser("已修改 src/app.ts 并完成了登录接口。")).toBe(false);
  });

  it("never silently downgrades main turns to fastModel when fallbackModel is unset", async () => {
    const { root, sessionsDir, config } = makeTempConfig({
      model: "primary-sol",
      fastModel: "fast-luna",
      fallbackModel: undefined,
    });
    const bus = new AgentEventBus();
    const events: AgentEvent[] = [];
    bus.subscribe((ev) => events.push(ev));
    const session = new SessionStore(sessionsDir, root, config.model);
    const cm = new ContextManager(config);
    const seenModels: string[] = [];

    const provider: LLMProvider = {
      name: "mock-no-fast-fallback",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        seenModels.push(payload.model);
        throw new ProviderHTTPError(503, "primary overloaded");
      },
    };

    const loop = new ReActLoop(config, cm, provider, noopPipeline, bus, () => [], () => 0);
    await expect(
      loop.runTurn(session, "Implement feature", new AbortController().signal),
    ).rejects.toThrow("primary overloaded");
    expect(seenModels).toEqual(["primary-sol"]);
  });

  it("sanitizes malformed tool_call arguments in OpenAI history while preserving valid rawArguments", () => {
    const malformedCall = {
      id: "call_bad_1",
      name: "write_file",
      arguments: {
        __raw: '{"path":"a.js","content":"unterminated...',
        __parseError: "Unterminated string in JSON",
      },
      rawArguments: '{"path":"a.js","content":"unterminated...',
    };
    const validCall = {
      id: "call_ok_1",
      name: "read_file",
      arguments: { path: "a.js" },
      rawArguments: '{"path": "a.js"}',
    };
    expect(serializeToolCallArgumentsForHistory(malformedCall)).toBe('{"_malformed":true}');
    expect(serializeToolCallArgumentsForHistory(validCall)).toBe('{"path": "a.js"}');

    const serialized = toOpenAIMessages("sys", [
      { role: "user", content: "go" },
      { role: "assistant", content: "", toolCalls: [malformedCall, validCall] },
    ]);
    const assistantMsg = serialized[2];
    expect(assistantMsg.tool_calls?.[0]?.function.arguments).toBe('{"_malformed":true}');
    expect(assistantMsg.tool_calls?.[1]?.function.arguments).toBe('{"path": "a.js"}');
  });

  it("resumes in place without duplicating user message when skipAppendUserMessage is true", async () => {
    const { root, sessionsDir, config } = makeTempConfig();
    const bus = new AgentEventBus();
    const session = new SessionStore(sessionsDir, root, config.model);
    session.appendMessage({ role: "user", content: "Original task prompt" });
    const cm = new ContextManager(config);

    const provider: LLMProvider = {
      name: "mock-in-place-retry",
      async *stream(): AsyncIterable<StreamChunk> {
        yield { type: "text_delta", delta: "Resumed cleanly" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const loop = new ReActLoop(config, cm, provider, noopPipeline, bus, () => [], () => 0);
    const res = await loop.runTurn(session, "", new AbortController().signal, undefined, {
      skipAppendUserMessage: true,
    });
    expect(res.finalText).toBe("Resumed cleanly");
    const msgs = session.getAllMessages();
    expect(msgs.filter((m) => m.role === "user")).toHaveLength(1);
    expect(msgs.filter((m) => m.role === "assistant")).toHaveLength(1);
  });
});
