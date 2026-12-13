import { afterEach, expect, it, vi } from "vitest";
import { EventStreamClient } from "./eventStream";

function setup() {
  vi.useFakeTimers();
  const sources: Source[] = [];
  class Source {
    close = vi.fn();
    onopen = () => {};
    onerror = () => {};
    onmessage = (_e: { data: string }) => {};
    params: URLSearchParams;
    constructor(url: string) {
      sources.push(this);
      this.params = new URL(url, "http://localhost").searchParams;
    }
    send(type: string, seq: number, extra = {}) {
      this.onmessage({ data: JSON.stringify({ type, _seq: seq, _epoch: "one", ...extra }) });
    }
  }
  vi.stubGlobal("EventSource", Source);
  const onEvent = vi.fn();
  const onReconnect = vi.fn();
  const client = new EventStreamClient({ url: "/api/events?keep=1", onEvent, onReconnect });
  client.setSessionIds(["b&c", "a", "a"]);
  client.start();
  sources[0]!.onopen();
  return { client, sources, onEvent, onReconnect };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("continues partial replay across flaps and tab changes, skipping stale and duplicate frames", () => {
  const { client, sources, onEvent, onReconnect } = setup();
  const first = sources[0]!;
  first.send("sync_state", 0);
  expect(first.params.getAll("sessionId")).toEqual(["a", "b&c"]);
  client.setSessionIds(["a", "b&c"]);
  expect(sources).toHaveLength(1);
  first.onerror();
  client.setSessionIds(["b"]);
  vi.advanceTimersByTime(1000);
  const second = sources[1]!;
  expect(Object.fromEntries(second.params)).toMatchObject({ keep: "1", sessionId: "b", after: "0", epoch: "one" });
  second.onopen();
  second.send("stream_resumed", 0, { replayed: 2 });
  second.send("text_delta", 3);
  second.send("text_delta", 3);
  second.onerror();
  first.send("text_delta", 100);
  vi.advanceTimersByTime(1999);
  expect(sources).toHaveLength(2);
  vi.advanceTimersByTime(1);
  expect(sources[2]!.params.get("after")).toBe("3");
  sources[2]!.send("stream_resumed", 3);
  sources[2]!.send("text_delta", 7);
  expect(onEvent).toHaveBeenCalledTimes(3);
  expect(onReconnect).not.toHaveBeenCalled();
  client.setSessionIds(["d"]);
  expect(sources[2]!.close).toHaveBeenCalledOnce();
  expect(sources[3]!.params.get("after")).toBe("7");
  sources[3]!.send("sync_state", 1, { _epoch: "two" });
  expect(onReconnect).toHaveBeenCalledOnce();
  sources[3]!.onerror();
  client.stop();
  vi.advanceTimersByTime(100000);
  expect(sources).toHaveLength(4);
});

it("times out a silent negotiated connection and resumes from its last ordered checkpoint", () => {
  const { client, sources, onEvent } = setup();
  sources[0]!.send("sync_state", 1, { checkpoints: true });
  vi.advanceTimersByTime(20000);
  sources[0]!.send("stream_checkpoint", 8);
  vi.advanceTimersByTime(59000);
  expect(sources[0]!.close).not.toHaveBeenCalled();
  vi.advanceTimersByTime(2000);
  expect(sources[1]!.params.get("after")).toBe("8");
  expect(onEvent).toHaveBeenCalledOnce();
  sources[1]!.send("stream_resumed", 8);
  vi.advanceTimersByTime(120000);
  expect(sources).toHaveLength(2);
  client.stop();
});
