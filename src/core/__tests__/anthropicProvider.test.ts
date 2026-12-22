import { afterEach, describe, expect, it, vi } from "vitest";
import { AnthropicNativeProvider } from "../anthropicProvider.js";
import { ProviderHTTPError } from "../llmProvider.js";

function makeSseResponse(text: string): Response {
  const sse = [
    `data: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 100, cache_read_input_tokens: 80 } } })}`,
    `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text } })}`,
    `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 12 } })}`,
    `data: ${JSON.stringify({ type: "message_stop" })}`,
  ].join("\n\n") + "\n\n";
  return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

describe("AnthropicNativeProvider adaptive thinking fallback", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("learns adaptive thinking on HTTP 400 and reuses it on subsequent calls without extra retries", async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      seenBodies.push(body);
      if ((body.thinking as { type?: string } | undefined)?.type === "enabled") {
        return new Response(JSON.stringify({ error: { type: "invalid_request_error", message: "use adaptive" } }), { status: 400 });
      }
      return makeSseResponse("adaptive-ok");
    });
    vi.stubGlobal("fetch", fetchMock);

    const provider = new AnthropicNativeProvider({ apiKey: "k", baseUrl: "https://relay.invalid/v1", maxRetries: 0 });
    const req = {
      model: "claude-opus-adaptive",
      reasoningEffort: "high" as const,
      stablePrefix: "sys",
      messages: [{ role: "user" as const, content: "hi" }],
      tools: [],
    };

    let out1 = "";
    for await (const ch of provider.stream(req)) {
      if (ch.type === "text_delta") out1 += ch.delta;
    }
    expect(out1).toBe("adaptive-ok");
    expect(seenBodies).toHaveLength(2);
    expect(seenBodies[0]?.thinking).toMatchObject({ type: "enabled" });
    expect(seenBodies[1]?.thinking).toEqual({ type: "adaptive" });
    expect(seenBodies[1]?.output_config).toEqual({ effort: "high" });

    // Second turn uses learned adaptive mode immediately (1 fetch, no 400 roundtrip)
    let out2 = "";
    for await (const ch of provider.stream(req)) {
      if (ch.type === "text_delta") out2 += ch.delta;
    }
    expect(out2).toBe("adaptive-ok");
    expect(seenBodies).toHaveLength(3);
    expect(seenBodies[2]?.thinking).toEqual({ type: "adaptive" });
  });

  it("falls back to no-thinking if both enabled and adaptive return 400, and propagates 529 without mutating learned mode", async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      seenBodies.push(body);
      if (body.model === "overload-model") {
        return new Response("overloaded", { status: 529 });
      }
      if (body.thinking) {
        return new Response("unsupported thinking", { status: 400 });
      }
      return makeSseResponse("plain-ok");
    });
    vi.stubGlobal("fetch", fetchMock);

    const provider = new AnthropicNativeProvider({ apiKey: "k", baseUrl: "https://relay.invalid/v1", maxRetries: 0 });
    let out = "";
    for await (const ch of provider.stream({
      model: "legacy-claude",
      reasoningEffort: "medium",
      stablePrefix: "sys",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
    })) {
      if (ch.type === "text_delta") out += ch.delta;
    }
    expect(out).toBe("plain-ok");
    expect(seenBodies[2]?.thinking).toBeUndefined();

    await expect(async () => {
      for await (const _ of provider.stream({
        model: "overload-model",
        reasoningEffort: "high",
        stablePrefix: "sys",
        messages: [{ role: "user", content: "hi" }],
        tools: [],
      })) { /* consume */ }
    }).rejects.toBeInstanceOf(ProviderHTTPError);
  });
});
