import { beforeEach, expect, it, vi } from "vitest";
import { AnthropicNativeProvider } from "../anthropicProvider.js";
import { GeminiNativeProvider } from "../geminiProvider.js";
import { OpenAICompatProvider } from "../llmProvider.js";
import { OpenAIResponsesProvider } from "../responsesProvider.js";
import { providerFetch, PROVIDER_CONCURRENCY } from "../providerFetch.js";
import { proxyFetch } from "../proxyFetch.js";

vi.mock("../proxyFetch.js", () => ({ proxyFetch: vi.fn() }));
const http = vi.mocked(proxyFetch);
const options = { baseUrl: "https://mock.invalid", apiKey: "mock", maxRetries: 0 };
const providers = [new OpenAICompatProvider(options), new GeminiNativeProvider(options),
  new AnthropicNativeProvider(options), new OpenAIResponsesProvider(options)];
const payload = { model: "mock", stablePrefix: "", messages: [], tools: [] };
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
beforeEach(() => { http.mockReset(); });

it("shares slots across four streams and model lists until body completion", async () => {
  const bodies: ReadableStreamDefaultController<Uint8Array>[] = [];
  http.mockImplementation(async () => new Response(new ReadableStream({
    start(controller) { bodies.push(controller); },
  })));
  const streams = providers.map(async provider => {
    for await (const _ of provider.stream(payload)) { /* drain */ }
  });
  const models = providers.map(provider => provider.listModels());
  await tick();
  expect(bodies).toHaveLength(4);
  expect(http.mock.calls.map(call => call[1]?.method)).toEqual(Array(4).fill("POST"));
  bodies[0].close();
  await tick();
  expect(bodies).toHaveLength(5);
  bodies[4].enqueue(new TextEncoder().encode('{"data":[]}'));
  await tick();
  expect(bodies).toHaveLength(5);
  bodies[4].close();
  await tick();
  expect(bodies).toHaveLength(6);
  bodies.slice(1, 4).forEach(body => body.close());
  await Promise.all(streams);
  await tick();
  bodies.slice(5).forEach(body => {
    body.enqueue(new TextEncoder().encode("{}"));
    body.close();
  });
  await Promise.all(models);
});

it("removes aborted waiters and releases a paused SSE stream exactly once", async () => {
  const cancel = vi.fn();
  http.mockImplementation(async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n'));
    }, cancel,
  })));
  const active = new AbortController();
  const streams = Array.from({ length: PROVIDER_CONCURRENCY }, (_, i) => providers[0]
    .stream({ ...payload, abortSignal: i === 0 ? active.signal : undefined })[Symbol.asyncIterator]());
  await Promise.all(streams.map(stream => stream.next()));
  const queued = new AbortController();
  const skipped = providerFetch("skip", { signal: queued.signal });
  const first = providerFetch("first");
  const second = providerFetch("second");
  queued.abort();
  await expect(skipped).rejects.toMatchObject({ name: "AbortError" });
  active.abort();
  const res = await first;
  await streams[0].return?.();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(http.mock.calls.slice(PROVIDER_CONCURRENCY).map(call => call[0])).toEqual(["first"]);
  await streams[1].return?.();
  await (await second).body?.cancel();
  await res.body?.cancel();
  await Promise.all(streams.slice(2).map(stream => stream.return?.()));
});

it("releases during retry backoff and requeues the next attempt behind active bodies", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    http.mockResolvedValueOnce(new Response("busy", { status: 429, headers: { "Retry-After": "1" } }))
      .mockImplementation(async () => new Response("data: [DONE]\n"));
    const provider = new OpenAICompatProvider({ ...options, maxRetries: 1 });
    const drain = (async () => {
      for await (const _ of provider.stream(payload)) { /* drain */ }
    })();
    await tick();
    const held = await Promise.all(Array.from({ length: PROVIDER_CONCURRENCY }, () => providerFetch("held")));
    await vi.advanceTimersByTimeAsync(1500);
    expect(http).toHaveBeenCalledTimes(PROVIDER_CONCURRENCY + 1);
    await held[0].body?.cancel();
    await drain;
    expect(http).toHaveBeenCalledTimes(PROVIDER_CONCURRENCY + 2);
    await Promise.all(held.slice(1).map(response => response.body?.cancel()));
  } finally {
    vi.useRealTimers();
  }
});

it('bounds waiters, expires the queue and releases stalled streams', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    http.mockImplementation(async () => new Response(new ReadableStream()));
    const held = await Promise.all(Array.from({ length: 4 }, () => providerFetch('held')));
    const queued = Promise.allSettled(Array.from({ length: 32 }, () => providerFetch('waiting')));
    await expect(providerFetch('overflow')).rejects.toThrow('队列已满');
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await queued).every(r => r.status === 'rejected' && r.reason.message.includes('排队'))).toBe(true);
    expect(http).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(60_000);
    for (const res of held) await expect(res.text()).rejects.toThrow('无响应');
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it('renews the idle deadline when bytes arrive', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    let body!: ReadableStreamDefaultController<Uint8Array>;
    http.mockResolvedValueOnce(new Response(new ReadableStream({ start(c) { body = c; } })));
    const reader = (await providerFetch('active')).body!.getReader();
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(90_000);
      body.enqueue(new Uint8Array([i]));
      expect((await reader.read()).value?.[0]).toBe(i);
    }
    await reader.cancel();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("recovers all slots after fetch failures, empty bodies, read failures and fallback", async () => {
  http.mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(new ReadableStream({ start(c) { c.error(new Error("broken")); } })))
    .mockResolvedValueOnce(new Response("failure", { status: 403 }))
    .mockImplementation(async () => new Response("ok"));
  await expect(providerFetch("offline")).rejects.toThrow("offline");
  expect((await providerFetch("empty")).body).toBeNull();
  await expect((await providerFetch("broken")).text()).rejects.toThrow("broken");
  expect((await providers[2].listModels()).length).toBeGreaterThan(0);
  const batch = await Promise.all(Array.from({ length: PROVIDER_CONCURRENCY }, () => providerFetch("ok")));
  await Promise.all(batch.map(response => response.text()));
});
