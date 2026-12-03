import fs from "node:fs";
import path from "node:path";

export interface GuardedOutput {
  content: string;
  truncated: boolean;
  truncatedRef?: string;
}

/**
 * Node: tool_pipeline_out (Output Truncation & Spill-to-Disk Guard)
 * Preserves head + tail and spills full raw output to session outputs directory.
 */
export function guardToolOutput(
  rawText: string,
  callId: string,
  outputsDir: string,
  limits: { maxLines: number; maxBytes: number },
): GuardedOutput {
  const lines = rawText.split(/\r?\n/);
  const byteLen = Buffer.byteLength(rawText, "utf8");

  if (lines.length <= limits.maxLines && byteLen <= limits.maxBytes) {
    return { content: rawText, truncated: false };
  }

  fs.mkdirSync(outputsDir, { recursive: true });
  const safeId = callId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const fullPath = path.join(outputsDir, `${safeId}.log`);
  fs.writeFileSync(fullPath, rawText, "utf8");

  const headCount = Math.max(10, Math.floor(limits.maxLines * 0.4));
  const tailCount = Math.max(10, Math.floor(limits.maxLines * 0.4));

  let headText = lines.slice(0, headCount).join("\n");
  let tailText = lines.slice(-tailCount).join("\n");

  const halfBytes = Math.floor(limits.maxBytes * 0.42);
  if (Buffer.byteLength(headText, "utf8") > halfBytes) {
    headText = headText.slice(0, halfBytes);
  }
  if (Buffer.byteLength(tailText, "utf8") > halfBytes) {
    tailText = tailText.slice(-halfBytes);
  }

  const omittedLines = Math.max(0, lines.length - headCount - tailCount);
  const content = [
    headText,
    `\n... [Output truncated: ${lines.length} lines / ${byteLen} bytes total; ~${omittedLines} middle lines omitted. Full output saved to: ${fullPath}] ...\n`,
    tailText,
  ].join("\n");

  return {
    content,
    truncated: true,
    truncatedRef: fullPath,
  };
}
