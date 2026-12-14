import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";

const CHUNK = 256 * 1024;

export function replaceSessionLines(file: string, temp: string, records: readonly unknown[]): void {
  const fd = fs.openSync(temp, "wx");
  try {
    try {
      let block = "";
      let bytes = 0;
      for (const record of records) {
        const line = JSON.stringify(record) + "\n";
        const size = Buffer.byteLength(line);
        if (block && bytes + size > CHUNK) {
          fs.writeFileSync(fd, block);
          block = "";
          bytes = 0;
        }
        block += line;
        bytes += size;
      }
      if (block) fs.writeFileSync(fd, block);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

export async function* sessionLineBatches(file: string, size: number, signal: AbortSignal) {
  const stream = fs.createReadStream(file, { encoding: 'utf8', end: size - 1, highWaterMark: CHUNK });
  let tail = '';
  for await (const chunk of stream) {
    if (signal.aborted) return;
    const lines: string[] = chunk.split('\n');
    lines[0] = tail + lines[0];
    tail = lines.pop()!;
    yield lines;
  }
  yield [tail];
}

export function* sessionLines(file: string, size = fs.statSync(file).size): Generator<string> {
  if (size <= CHUNK) {
    yield* fs.readFileSync(file, "utf8").split(/\r?\n/);
    return;
  }
  const buffer = Buffer.allocUnsafe(CHUNK);
  const decoder = new StringDecoder("utf8");
  const fd = fs.openSync(file, "r");
  try {
    let tail = "";
    while (size > 0) {
      const n = fs.readSync(fd, buffer, 0, Math.min(size, CHUNK), null);
      if (!n) break;
      size -= n;
      const lines = decoder.write(buffer.subarray(0, n)).split("\n");
      lines[0] = tail + lines[0];
      tail = lines.pop()!;
      yield* lines;
    }
    tail += decoder.end();
    // Match split() for small files: an empty final item means a terminating newline.
    yield tail;
  } finally {
    fs.closeSync(fd);
  }
}
