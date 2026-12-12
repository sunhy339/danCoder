type Result = { output: string; isError?: boolean };
type Waiter = { start: () => void; cancel: (reason: string) => void };

export class SubagentQueue {
  private readonly waiting = new Set<Waiter>();

  constructor(private readonly available: () => boolean) {}

  run(signal: AbortSignal | undefined, start: () => Promise<Result>): Promise<Result> {
    const error = (output: string) => ({ isError: true, output });
    if (signal?.aborted) return Promise.resolve(error('Subagent request cancelled.'));
    if (!this.waiting.size && this.available()) return start();
    if (this.waiting.size >= 32) return Promise.resolve(error('Subagent queue full (32 waiting).'));
    return new Promise((resolve, reject) => {
      const abort = () => waiter.cancel('Subagent request cancelled.');
      const timer = setTimeout(() => waiter.cancel('Subagent queue timeout after 60s.'), 60_000);
      const cleanup = () => {
        this.waiting.delete(waiter);
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      };
      const waiter: Waiter = {
        start: () => {
          cleanup();
          start().then(resolve, reject);
        },
        cancel: reason => {
          cleanup();
          resolve(error(reason));
        },
      };
      this.waiting.add(waiter);
      signal?.addEventListener('abort', abort, { once: true });
      this.drain();
    });
  }

  // The runner registers a running record synchronously, before its first await.
  drain(): void {
    for (const waiter of this.waiting) {
      if (!this.available()) break;
      waiter.start();
    }
  }

  cancelAll(): void {
    for (const waiter of this.waiting) waiter.cancel('Subagent request cancelled.');
  }
}
