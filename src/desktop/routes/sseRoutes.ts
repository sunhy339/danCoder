import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { SseWriter } from "../sseWriter.js";

// Only timeline traffic is scoped. Prompts, completion, errors, notifications,
// state and workflow events must reach background tabs even with an inferred sid.
const scoped = new Set(["text_delta", "thinking_delta", "stream_reset", "tool_start", "tool_output_delta", "tool_end", "prompt_suggestion"]);
type Frame = { seq: number; line: string; bytes: number; scope: string | null };
type Subscription = { ids: Set<string>; checkpoints: boolean };

function accepts({ ids }: Subscription, { scope }: Frame): boolean {
  return !scope || !ids.size || ids.has(scope);
}

export class SseRoutes {
  private readonly clients = new Map<SseWriter, Subscription>();
  private readonly epoch = randomBytes(8).toString("hex");
  private readonly ring: Frame[] = [];
  private bytes = 0;
  private seq = 0;

  private control(type: string, seq: number, extra = {}): string {
    return `id: ${seq}\ndata: ${JSON.stringify({ type, _epoch: this.epoch, _seq: seq, ...extra })}\n\n`;
  }

  heartbeat(): void {
    // Ordered behind all delivered frames, so even a quiet subscriber can
    // checkpoint skipped traffic without acknowledging an unfinished replay.
    const checkpoint = this.control("stream_checkpoint", this.seq);
    const comment = `: heartbeat ${Date.now()}\n\n`;
    for (const [writer, sub] of this.clients) writer.write(sub.checkpoints ? checkpoint : comment);
  }

  broadcast(payload: Record<string, unknown>, fallback: string): void {
    const sessionId = typeof payload.sessionId === "string" && payload.sessionId || fallback;
    const seq = this.seq + 1;
    const line = `id: ${seq}\ndata: ${JSON.stringify({ ...payload, sessionId, _seq: seq, _epoch: this.epoch })}\n\n`;
    const bytes = Buffer.byteLength(line);
    const scope = scoped.has(String(payload.type)) ? sessionId : null;
    const frame = { seq, line, bytes, scope };
    this.seq = seq;
    this.ring.push(frame);
    this.bytes += bytes;
    while (this.ring.length > 2000 || this.bytes > 2 * 1024 * 1024) this.bytes -= this.ring.shift()!.bytes;
    for (const [writer, sub] of this.clients) if (accepts(sub, frame)) writer.write(line, bytes);
  }

  connect(req: IncomingMessage, res: ServerResponse, params: URLSearchParams, snapshot: () => unknown): void {
    if (res.destroyed || res.writableEnded) return;
    const ids = new Set(params.getAll("sessionId").map(id => id.trim()).filter(Boolean));
    const checkpoints = params.get("checkpoints") === "1";
    const sub = { ids, checkpoints };
    const raw = params.get("after") ?? req.headers["last-event-id"];
    const after = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : -1;
    const epoch = params.get("epoch");
    const floor = this.ring.length ? this.ring[0]!.seq - 1 : this.seq;
    const resume = (!epoch || epoch === this.epoch) && after >= floor && after <= this.seq;
    const missed = resume ? this.ring.filter(f => f.seq > after && accepts(sub, f)) : [];
    const features = checkpoints ? { checkpoints: true } : {};
    const handshake = resume
      ? this.control("stream_resumed", after, { ...features, replayed: missed.length })
      : this.control("sync_state", this.seq, { ...features, state: snapshot() });
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });
    const writer = new SseWriter(res, () => this.clients.delete(writer));
    this.clients.set(writer, sub);
    writer.write(`: connected\n\n${handshake}`);
    for (const frame of missed) writer.write(frame.line, frame.bytes);
    if (resume && checkpoints && (missed.at(-1)?.seq ?? after) < this.seq) {
      writer.write(this.control("stream_checkpoint", this.seq));
    }
  }

  close(): void {
    for (const writer of this.clients.keys()) writer.end();
    this.clients.clear();
  }
}
