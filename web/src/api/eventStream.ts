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

  private open(): void {
    if (this.closed) return;
    this.opts.onStatusChange?.(this.hasConnectedOnce ? "reconnecting" : "connecting");

    const es = new EventSource(this.opts.url);
    this.es = es;

    es.onopen = () => {
      if (this.closed || this.es !== es) return;
      const isReconnect = this.hasConnectedOnce;
      this.hasConnectedOnce = true;
      this.attempt = 0;
      this.opts.onStatusChange?.("connected");
      if (isReconnect) {
        this.opts.onReconnect?.();
      }
    };

    es.onmessage = (e) => {
      if (this.closed || this.es !== es) return;
      try {
        const parsed = JSON.parse(e.data) as Record<string, any>;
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
