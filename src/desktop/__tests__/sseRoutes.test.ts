import { createServer } from "node:http";
import { once } from "node:events";
import { expect, it } from "vitest";
import { SseRoutes } from "../routes/sseRoutes.js";

it("filters concurrent live and replay streams identically on loopback without renumbering legacy traffic", async () => {
  const routes = new SseRoutes();
  const server = createServer((req, res) => {
    routes.connect(req, res, new URL(req.url!, "http://localhost").searchParams, () => ({ sessionId: "a" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Missing loopback port");
  const connect = async (query: string, headers = {}, signal = AbortSignal.timeout(4000)) => {
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/events?${query}`, {
      headers, signal,
    });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    return async () => {
      for (;;) {
        const end = buf.indexOf("\n\n");
        if (end < 0) {
          const { done, value } = await reader.read();
          if (done) throw new Error("Unexpected EOF");
          buf += decoder.decode(value, { stream: true });
          continue;
        }
        const block = buf.slice(0, end);
        buf = buf.slice(end + 2);
        if (block.startsWith(":")) continue;
        const event = JSON.parse(block.split("data: ")[1]!);
        expect(block.startsWith(`id: ${event._seq}\n`)).toBe(true);
        return event;
      }
    };
  };
  try {
    const filter = "sessionId=a&sessionId=c&checkpoints=1";
    const live = await connect(filter);
    const legacy = await connect("");
    const initial = await live();
    expect(initial).toMatchObject({ type: "sync_state", _seq: 0, checkpoints: true });
    expect(await legacy()).not.toHaveProperty("checkpoints");
    routes.broadcast({ type: "text_delta", sessionId: "b" }, "a");
    routes.broadcast({ type: "thinking_delta", sessionId: "c" }, "a");
    routes.broadcast({ type: "text_delta" }, "a");
    for (const type of ["workflow_progress", "state_snapshot", "notification", "ask_approval", "agent_status", "turn_end", "error"]) {
      routes.broadcast({ type }, "b");
    }
    routes.broadcast({ type: "tool_output_delta" }, "b");
    routes.heartbeat();
    const replay = await connect(`${filter}&after=0&epoch=${initial._epoch}`);
    expect(await replay()).toMatchObject({ type: "stream_resumed", _seq: 0, replayed: 9 });
    for (let seq = 1; seq <= 11; seq++) {
      const full = await legacy();
      expect(full._seq).toBe(seq);
      if (seq === 1 || seq === 11) continue;
      expect(await live()).toEqual(full);
      expect(await replay()).toEqual(full);
    }
    for (const next of [live, replay]) expect(await next()).toMatchObject({ type: "stream_checkpoint", _seq: 11 });
    const header = await connect("sessionId=b", { "Last-Event-ID": "10" });
    expect(await header()).toMatchObject({ type: "stream_resumed", _seq: 10, replayed: 1 });
    expect(await header()).toMatchObject({ type: "tool_output_delta", _seq: 11 });
    for (const query of ["after=11&epoch=stale", "after=12", "after=-1"]) {
      expect(await (await connect(query))()).toMatchObject({ type: "sync_state", _seq: 11 });
    }
    const ac = new AbortController();
    const interrupted = await connect(`${filter}&after=11`, {}, AbortSignal.any([ac.signal, AbortSignal.timeout(4000)]));
    const cursor = await interrupted();
    expect(cursor).toMatchObject({ type: "stream_resumed", _seq: 11 });
    const pending = interrupted();
    ac.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    for (const sessionId of ["a", "b", "c"]) routes.broadcast({ type: "text_delta", sessionId }, "a");
    const recovered = await connect(`${filter}&epoch=${cursor._epoch}`, { "Last-Event-ID": String(cursor._seq) });
    expect(await recovered()).toMatchObject({ type: "stream_resumed", replayed: 2 });
    expect(await recovered()).toMatchObject({ sessionId: "a", _seq: 12 });
    expect(await recovered()).toMatchObject({ sessionId: "c", _seq: 14 });
    routes.broadcast({ type: "text_delta" }, "a");
    expect(await recovered()).toMatchObject({ sessionId: "a", _seq: 15 });
    for (let i = 0; i < 2001; i++) routes.broadcast({ type: "text_delta" }, "b");
    expect(await (await connect("after=15"))()).toMatchObject({ type: "sync_state", _seq: 2016 });
  } finally {
    routes.close();
    server.closeAllConnections();
    server.close();
  }
});
