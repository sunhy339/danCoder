import type { ServerResponse } from "node:http";

export class SseWriter {
  private blocked = false;
  private closed = false;
  private pending: string[] = [];
  private bytes = 0;

  constructor(private readonly res: ServerResponse, private readonly remove: () => void) {
    res.once("close", this.dispose);
    res.once("error", this.abort);
  }

  write(line: string, size?: number): void {
    if (this.closed) return;
    if (this.blocked) {
      this.bytes += size ?? Buffer.byteLength(line);
      if (this.bytes > 2 * 1024 * 1024 || this.pending.length >= 2000) return this.abort();
      this.pending.push(line);
      return;
    }
    try {
      // A false return still accepts this frame; only queue subsequent frames.
      if (!this.res.write(line)) {
        this.blocked = true;
        this.res.once("drain", this.drain);
      }
    } catch {
      this.abort();
    }
  }

  private drain = () => {
    this.blocked = false;
    while (!this.blocked && this.pending.length) {
      const line = this.pending.shift()!;
      this.bytes -= Buffer.byteLength(line);
      this.write(line);
    }
  };

  private dispose = () => {
    if (this.closed) return;
    this.closed = true;
    this.res.off("drain", this.drain);
    this.res.off("close", this.dispose);
    this.res.off("error", this.abort);
    this.pending = [];
    this.remove();
  };

  private abort = () => {
    this.dispose();
    this.res.destroy();
  };

  end(): void {
    if (this.blocked) return this.abort();
    this.dispose();
    this.res.end();
  }
}
