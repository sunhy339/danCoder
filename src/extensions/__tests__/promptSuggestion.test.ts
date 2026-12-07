import { describe, expect, it } from "vitest";
import type { LLMProvider, StreamChunk } from "../../contracts/types.js";
import {
  generatePromptSuggestion,
  sanitizePromptSuggestion,
  shouldSkipSuggestionForCache,
} from "../promptSuggestion.js";

describe("promptSuggestion side-channel service", () => {
  it("sanitizes valid short suggestions and suppresses noise, AI voice, and questions", () => {
    expect(sanitizePromptSuggestion("  「跑一下测试」  ")).toBe("跑一下测试");
    expect(sanitizePromptSuggestion("- run the tests\nextra explanation")).toBe("run the tests");
    expect(sanitizePromptSuggestion("谢谢")).toBeNull();
    expect(sanitizePromptSuggestion("looks good")).toBeNull();
    expect(sanitizePromptSuggestion("我来帮你运行测试")).toBeNull();
    expect(sanitizePromptSuggestion("Let me run the tests")).toBeNull();
    expect(sanitizePromptSuggestion("要不要跑一下测试？")).toBeNull();
    expect(sanitizePromptSuggestion("none")).toBeNull();
  });

  it("skips generation when parent turn had cold cache", async () => {
    let called = false;
    const provider: LLMProvider = {
      name: "mock",
      async *stream(): AsyncIterable<StreamChunk> {
        called = true;
        yield { type: "text_delta", delta: "run tests" };
        yield { type: "done", finishReason: "stop" };
      },
    };
    expect(shouldSkipSuggestionForCache(15_000)).toBe(true);
    const res = await generatePromptSuggestion({
      provider,
      basePayload: {
        model: "mock",
        stablePrefix: "sys",
        messages: [
          { role: "user", content: "fix bug" },
          { role: "assistant", content: "fixed" },
        ],
        tools: [],
      },
      abortSignal: new AbortController().signal,
      lastTurnUncachedTokens: 15_000,
    });
    expect(res).toBeNull();
    expect(called).toBe(false);
  });

  it("reuses identical tool schemas for cache warmth and aborts if model tries tool call", async () => {
    let seenToolCount = -1;
    const okProvider: LLMProvider = {
      name: "mock",
      async *stream(req): AsyncIterable<StreamChunk> {
        seenToolCount = req.tools.length;
        yield { type: "text_delta", delta: "提交这次改动" };
        yield { type: "done", finishReason: "stop" };
      },
    };
    const tools = [{ name: "read_file", description: "read", parameters: { type: "object", properties: {} } }];
    const sug = await generatePromptSuggestion({
      provider: okProvider,
      basePayload: {
        model: "mock",
        stablePrefix: "sys",
        messages: [
          { role: "user", content: "fix bug" },
          { role: "assistant", content: "fixed" },
        ],
        tools,
        promptCacheKey: "sess-1",
      },
      abortSignal: new AbortController().signal,
      lastTurnUncachedTokens: 500,
    });
    expect(seenToolCount).toBe(1);
    expect(sug).toBe("提交这次改动");

    const toolCallingProvider: LLMProvider = {
      name: "mock",
      async *stream(): AsyncIterable<StreamChunk> {
        yield { type: "tool_call_delta", index: 0, id: "tc1", name: "read_file", argumentsDelta: "{}" };
        yield { type: "done", finishReason: "tool_calls" };
      },
    };
    const suppressed = await generatePromptSuggestion({
      provider: toolCallingProvider,
      basePayload: {
        model: "mock",
        stablePrefix: "sys",
        messages: [
          { role: "user", content: "fix bug" },
          { role: "assistant", content: "fixed" },
        ],
        tools,
      },
      abortSignal: new AbortController().signal,
    });
    expect(suppressed).toBeNull();
  });
});
