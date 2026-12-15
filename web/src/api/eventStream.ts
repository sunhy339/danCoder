import type { ConnectionStatus } from "../stores/chatStore";

export interface EventStreamClientOptions {
  url: string;
  onEvent: (event: Record<string, any>) => void;
  onStatusChange?: (status: ConnectionStatus) => void;
  onReconnect?: () => void;
  baseRetryMs?: number;
  maxRetryMs?: number;
}

export class EventStreamClient {
  private es: EventSource | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdog?: ReturnType<typeof setTimeout>;
  private closed = true;
  private attempt = 0;
  private hasConnectedOnce = false;
  private lastSeq: number | null = null;
  private streamEpoch: string | null = null;
  private subscription = "";

  constructor(private readonly opts: EventStreamClientOptions) {}

  start(): void {
    if (!this.closed) return;
    this.closed = false;
    this.open();
  }

  stop(): void {
    this.closed = true;
    clearTimeout(this.watchdog);
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.es?.close();
    this.es = null;
  }

  // A single global cursor covers all open tabs. Do not restart backoff when
  // tabs change offline; the next attempt always reads the latest selection.
  setSessionIds(ids: readonly string[]): void {
    const params = new URLSearchParams();
    for (const id of [...new Set(ids.filter(Boolean))].sort()) params.append("sessionId", id);
    const next = params.toString();
    if (next === this.subscription) return;
    this.subscription = next;
    if (!this.es) return;
    this.es.close();
    this.es = null;
    clearTimeout(this.watchdog);
    this.open();
  }

  private buildStreamUrl(): string {
    const params = new URLSearchParams(this.subscription);
    params.set("checkpoints", "1");
    if (this.lastSeq !== null && this.streamEpoch) {
      params.set("after", String(this.lastSeq));
      params.set("epoch", this.streamEpoch);
    }
    const sep = this.opts.url.includes("?") ? "&" : "?";
    return `${this.opts.url}${sep}${params}`;
  }

  private open(): void {
    if (this.closed) return;
    this.opts.onStatusChange?.(this.hasConnectedOnce ? "reconnecting" : "connecting");
    const es = new EventSource(this.buildStreamUrl());
    this.es = es;
    let handshake = true;
    let checkpoints = false;
    let openedAt = Date.now();
    const retry = () => {
      if (this.closed || this.es !== es) return;
      clearTimeout(this.watchdog);
      es.close();
      this.es = null;
      if (Date.now() - openedAt >= 20_000) this.attempt = 0;
      this.opts.onStatusChange?.("reconnecting");
      this.scheduleReconnect();
    };
    es.onerror = retry;
    this.watchdog = setTimeout(retry, 60_000);
    es.onopen = () => {
      if (this.closed || this.es !== es) return;
      openedAt = Date.now();
      this.opts.onStatusChange?.("connected");
    };
    es.onmessage = (e) => {
      if (this.closed || this.es !== es) return;
      let parsed: Record<string, any>;
      try {
        parsed = JSON.parse(e.data);
      } catch {
        return retry();
      }
      if (typeof parsed?.type !== "string") return retry();
      const cold = parsed.type === "sync_state";
      const resumed = parsed.type === "stream_resumed";
      const refresh = handshake && this.hasConnectedOnce && cold;
      if (handshake) checkpoints = parsed.checkpoints === true;
      handshake = false;
      this.hasConnectedOnce = true;
      // Old bridges only send invisible SSE comments. Require a negotiated
      // checkpoint before timing out an otherwise quiet connection.
      clearTimeout(this.watchdog);
      if (checkpoints) this.watchdog = setTimeout(retry, 60_000);
      const { _epoch, _seq } = parsed;
      if (typeof _epoch === "string" && _epoch && Number.isSafeInteger(_seq) && _seq >= 0) {
        if (!cold && this.streamEpoch && this.streamEpoch !== _epoch) return retry();
        // Gaps are expected for filtered sessions. A cold snapshot can reset
        // the cursor, but duplicate deltas must never be appended twice.
        if (!cold && this.lastSeq !== null && _seq <= this.lastSeq) return;
        this.streamEpoch = _epoch;
        this.lastSeq = _seq;
      }
      if (resumed || parsed.type === "stream_checkpoint") return;
      if (parsed.type === "spatial_progress" && typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("dc-spatial-progress", { detail: parsed }));
      }
      if (parsed.type === "spatial_stream" && typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("dc-spatial-stream", { detail: parsed }));
      }
      this.opts.onEvent(parsed);
      if (refresh) this.opts.onReconnect?.();
    };
  }

  private scheduleReconnect(): void {
    if (this.closed || this.retryTimer !== null) return;
    const base = this.opts.baseRetryMs ?? 1000;
    const cap = this.opts.maxRetryMs ?? 15_000;
    const delay = Math.min(cap, base * Math.pow(2, this.attempt++));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.open();
    }, delay);
  }
}
