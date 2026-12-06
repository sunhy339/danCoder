import type { ConnectionStatus } from "../stores/chatStore";

export interface EventStreamClientOptions {
  url: string;
  onEvent: (event: Record<string, any>) => void;
  onStatusChange?: (status: ConnectionStatus) => void;
  onReconnect?: () => void;
  baseRetryMs?: number;
  maxRetryMs?: number;
}

/**
 * Resilient SSE event stream client with exponential backoff reconnection
 * and authoritative state synchronization upon reconnect.
 */
export class EventStreamClient {
  private es: EventSource | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private attempt = 0;
  private hasConnectedOnce = false;
  private lastSeq: number | null = null;
  private streamEpoch: string | null = null;

  constructor(private readonly opts: EventStreamClientOptions) {}

  start(): void {
    this.closed = false;
    this.open();
  }

  stop(): void {
    this.closed = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.es) {
      this.es.close();
      this.es = null;
    }
  }

  private buildStreamUrl(): string {
    if (this.lastSeq === null || !this.streamEpoch) {
      return this.opts.url;
    }
    const sep = this.opts.url.includes("?") ? "&" : "?";
    return `${this.opts.url}${sep}after=${this.lastSeq}&epoch=${encodeURIComponent(this.streamEpoch)}`;
  }

  private open(): void {
    if (this.closed) return;
    this.opts.onStatusChange?.(this.hasConnectedOnce ? "reconnecting" : "connecting");

    const es = new EventSource(this.buildStreamUrl());
    this.es = es;
    let awaitingReconnectHandshake = this.hasConnectedOnce;

    es.onopen = () => {
      if (this.closed || this.es !== es) return;
      this.hasConnectedOnce = true;
      this.attempt = 0;
      this.opts.onStatusChange?.("connected");
    };

    es.onmessage = (e) => {
      if (this.closed || this.es !== es) return;
      try {
        const parsed = JSON.parse(e.data) as Record<string, any>;
        if (typeof parsed._epoch === "string" && parsed._epoch) {
          this.streamEpoch = parsed._epoch;
        }
        if (typeof parsed._seq === "number" && Number.isFinite(parsed._seq)) {
          this.lastSeq = parsed._seq;
        }
        if (parsed.type === "stream_resumed") {
          // Seamless server-side replay succeeded; no cold state reload needed
          awaitingReconnectHandshake = false;
          return;
        }
        if (parsed.type === "sync_state" && awaitingReconnectHandshake) {
          awaitingReconnectHandshake = false;
          this.opts.onEvent(parsed);
          this.opts.onReconnect?.();
          return;
        }
        awaitingReconnectHandshake = false;
        this.opts.onEvent(parsed);
      } catch {
        // Ignore malformed SSE payload
      }
    };

    es.onerror = () => {
      if (this.closed || this.es !== es) return;
      es.close();
      this.es = null;
      this.opts.onStatusChange?.("reconnecting");
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.closed || this.retryTimer) return;
    const base = this.opts.baseRetryMs ?? 1000;
    const cap = this.opts.maxRetryMs ?? 15_000;
    const delay = Math.min(cap, base * Math.pow(2, this.attempt));
    this.attempt += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.open();
    }, delay);
  }
}
