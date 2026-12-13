type Result = { output: string; isError?: boolean };
type Options = { source?: string; nested?: boolean; ready?: () => boolean };
type Waiter = { ready: () => boolean; start: () => void; cancel: (reason: string) => void };
const cancelled = 'Subagent request cancelled.';
const error = (output: string): Result => ({ isError: true, output });

export class SubagentQueue {
  private readonly sources = new Map<string, Set<Waiter>>();
  private lastSource?: string;
  private waiting = 0;
  private draining = false;

  constructor(private readonly available: () => boolean) {}

  async run(signal: AbortSignal | undefined, start: () => Promise<Result>, options: Options = {}): Promise<Result> {
    const { source = 'default', ready = () => true, nested } = options;
    if (signal?.aborted) return error(cancelled);
    if (!this.waiting && this.available() && ready()) {
      this.lastSource = source;
      return start();
    }
    // A caller holding a slot must never queue behind work that needs that slot.
    if (nested) return error('Nested subagent cannot wait for a slot or another active turn.');
    if (this.waiting >= 32) return error('Subagent queue full (32 waiting).');
    return new Promise<Result>((resolve, reject) => {
      const lane = this.sources.get(source) ?? new Set<Waiter>();
      const abort = () => waiter.cancel(cancelled);
      const timer = setTimeout(() => waiter.cancel('Subagent queue timeout after 60s.'), 60_000);
      const cleanup = () => {
        lane.delete(waiter);
        if (!lane.size) this.sources.delete(source);
        this.waiting--;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      };
      const waiter: Waiter = {
        ready,
        start: () => {
          cleanup();
          try { resolve(start()); } catch (err) { reject(err); }
        },
        cancel: reason => {
          cleanup();
          resolve(error(reason));
        },
      };
      lane.add(waiter);
      this.sources.set(source, lane);
      this.waiting++;
      signal?.addEventListener('abort', abort, { once: true });
      this.drain();
    });
  }

  // Start registers a running record synchronously. Only terminal cleanup frees it.
  drain(): void {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.waiting && this.available()) {
        if (this.lastSource !== undefined) {
          const previous = this.sources.get(this.lastSource);
          if (previous) {
            this.sources.delete(this.lastSource);
            this.sources.set(this.lastSource, previous);
          }
        }
        let next: Waiter | undefined;
        for (const [source, lane] of this.sources) {
          // A mailbox waiting for its previous turn doesn't block unrelated work.
          next = [...lane].find(job => job.ready());
          if (next) {
            this.lastSource = source;
            break;
          }
        }
        if (!next) break;
        next.start();
      }
    } finally {
      this.draining = false;
    }
  }

  cancelAll(): void {
    for (const lane of this.sources.values()) {
      for (const waiter of lane) waiter.cancel(cancelled);
    }
  }
}
