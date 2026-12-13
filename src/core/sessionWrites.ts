import fs from "node:fs";
import path from "node:path";

// Only active paths are retained. A rejection belongs to its caller, not the next write.
interface Queue { tail: Promise<unknown>; pending: Set<Promise<unknown>> }
const queues = new Map<string, Queue>();

export class SessionWriteError extends Error {
  constructor(cause: unknown) {
    super(`Session write failed: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}
function key(file: string): string {
  const absolute = path.resolve(file);
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

export function assertIdle(file: string): void {
  if (queues.has(key(file))) throw new Error("Pending session writes; await flush() first");
}

export function enqueue<T>(file: string, task: () => T | Promise<T>): Promise<T> {
  const id = key(file);
  const queue: Queue = queues.get(id) ?? { tail: Promise.resolve(), pending: new Set() };
  queues.set(id, queue);
  const result = queue.tail.then(task, task).catch(error => {
    throw new SessionWriteError(error);
  }).finally(() => {
    queue.pending.delete(result);
    if (!queue.pending.size) queues.delete(id);
  });
  queue.tail = result;
  queue.pending.add(result);
  return result;
}

export async function drain(file?: string): Promise<void> {
  const failures: unknown[] = [];
  while (true) {
    const pending = file ? Array.from(queues.get(key(file))?.pending ?? []) : Array.from(queues.values()).flatMap(q => [...q.pending]);
    if (!pending.length) break;
    for (const result of await Promise.allSettled(pending)) {
      if (result.status === "rejected") failures.push(result.reason);
    }
  }
  if (failures.length) throw failures[0];
}

export class SessionWriter {
  private knownSize = -1;
  constructor(private readonly file: string) {}

  reset(size = -1): void { this.knownSize = size; }

  changedSize(): number | undefined {
    const stat = fs.statSync(this.file, { throwIfNoEntry: false });
    return stat && stat.size !== this.knownSize ? stat.size : undefined;
  }

  sync(lines: string, outputs: string, persisted: boolean) {
    assertIdle(this.file);
    if (!persisted) {
      fs.mkdirSync(outputs, { recursive: true });
      fs.writeFileSync(this.file, lines, "utf8");
      this.knownSize = Buffer.byteLength(lines);
      return {};
    }
    const before = fs.statSync(this.file);
    if (before.size !== this.knownSize) lines = separatorSync(this.file, before.size) + lines;
    try {
      fs.appendFileSync(this.file, lines, "utf8");
    } catch (error) {
      if (fs.statSync(this.file).size > before.size) fs.truncateSync(this.file, before.size);
      throw error;
    }
    this.knownSize = before.size + Buffer.byteLength(lines);
    const after = fs.statSync(this.file, { throwIfNoEntry: false });
    return { before, after: after?.size === this.knownSize ? after : undefined };
  }

  async write(outputs: string, persisted: boolean, refresh: (text: string) => void, serialize: () => string) {
    const before = await fs.promises.stat(this.file).catch(error => {
      if (!persisted && error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!before) {
      const lines = serialize();
      await fs.promises.mkdir(outputs, { recursive: true });
      const temp = `${this.file}.${process.pid}.tmp`;
      try {
        await fs.promises.writeFile(temp, lines, "utf8");
        await fs.promises.rename(temp, this.file);
      } catch (error) {
        await fs.promises.rm(temp, { force: true });
        throw error;
      }
      this.knownSize = Buffer.byteLength(lines);
      return {};
    }
    let prefix = "";
    if (before.size !== this.knownSize) {
      // A second store may have committed while this operation waited in the queue.
      const text = await fs.promises.readFile(this.file, "utf8");
      refresh(text);
      if (text && !text.endsWith("\n")) prefix = "\n";
    }
    const lines = prefix + serialize();
    const after = await appendLines(this.file, lines, before.size);
    this.knownSize = before.size + Buffer.byteLength(lines);
    return { before, after: after?.size === this.knownSize ? after : undefined };
  }
}

function separatorSync(file: string, size: number): string {
  if (!size) return "";
  const fd = fs.openSync(file, "r");
  try {
    const last = Buffer.alloc(1);
    fs.readSync(fd, last, 0, 1, size - 1);
    return last[0] === 10 ? "" : "\n";
  } finally {
    fs.closeSync(fd);
  }
}

export async function appendLines(file: string, lines: string, size: number): Promise<fs.Stats | undefined> {
  try {
    await fs.promises.appendFile(file, lines, "utf8");
  } catch (error) {
    // A failed multi-line write may have persisted a complete prefix.
    const current = await fs.promises.stat(file).catch(() => undefined);
    if (current && current.size > size) await fs.promises.truncate(file, size);
    throw error;
  }
  return fs.promises.stat(file).catch(() => undefined);
}
