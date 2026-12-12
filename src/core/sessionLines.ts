import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";

const CHUNK = 256 * 1024;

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
    if (tail) yield tail;
  } finally {
    fs.closeSync(fd);
  }
}
