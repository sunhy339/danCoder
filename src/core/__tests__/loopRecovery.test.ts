import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AgentEventBus } from "../eventBus.js";
import { SessionStore } from "../sessionStore.js";
import { ContextManager } from "../contextManager.js";
import { ReActLoop, MAX_OUTPUT_TOKENS_RECOVERY_LIMIT } from "../reactLoop.js";
import {
  ContextLengthExceededError,
  ProviderHTTPError,
  isFallbackEligibleError,
  isMaxOutputTokensFinish,
} from "../llmProvider.js";
import type { DanCoderConfig, LLMProvider, LLMRequestPayload, StreamChunk } from "../../contracts/types.js";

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
