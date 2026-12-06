import fs from "node:fs";
import path from "node:path";
import type { ToolResult } from "../contracts/types.js";

export interface GuardedOutput {
  content: string;
  truncated: boolean;
  truncatedRef?: string;
}

export interface BatchBudgetOptions {
  /** Total UTF-8 byte ceiling across all tool results in one assistant turn. */
  maxBatchBytes: number;
  /** Minimum bytes preserved per trimmed oversized tool result. */
  minPerEntryBytes?: number;
}

const PROTECTED_BUDGET_TOOLS = new Set<string>([
  "update_plan",
  "task_create",
  "task_update",
  "task_list",
  "ask_user_question",
]);

/**
 * Enforces an aggregate byte budget across all parallel tool results emitted in a single turn.
 * Keeps small results and structured plan/task tools intact, while spilling the largest verbose
 * outputs to disk and replacing them with a head+tail preview pointing to the persisted log file.
 */
export function enforceBatchToolResultBudget(
  results: ToolResult[],
  outputsDir: string,
  options: BatchBudgetOptions,
): { results: ToolResult[]; trimmedCount: number; originalTotalBytes: number; finalTotalBytes: number } {
  const maxBatchBytes = Math.max(4_096, options.maxBatchBytes);
  const minPerEntryBytes = Math.max(512, options.minPerEntryBytes ?? 1_500);

  const byteLens = results.map((r) => Buffer.byteLength(r.content ?? "", "utf8"));
  const originalTotalBytes = byteLens.reduce((acc, n) => acc + n, 0);
  if (originalTotalBytes <= maxBatchBytes || results.length === 0) {
    return {
      results,
      trimmedCount: 0,
      originalTotalBytes,
      finalTotalBytes: originalTotalBytes,
    };
  }

  const out = results.map((r) => ({ ...r }));
  const candidates = out
    .map((r, idx) => ({ idx, bytes: byteLens[idx], toolName: r.toolName }))
    .filter((c) => c.bytes > minPerEntryBytes && !PROTECTED_BUDGET_TOOLS.has(c.toolName))
    .sort((a, b) => b.bytes - a.bytes);

  if (candidates.length === 0) {
    return {
      results: out,
      trimmedCount: 0,
      originalTotalBytes,
      finalTotalBytes: originalTotalBytes,
    };
  }

  let runningTotal = originalTotalBytes;
  let trimmedCount = 0;

  // Allocate a fair per-entry share among oversized candidates, bounded by minPerEntryBytes
  const protectedBytes = originalTotalBytes - candidates.reduce((s, c) => s + c.bytes, 0);
  const availableForOversized = Math.max(minPerEntryBytes * candidates.length, maxBatchBytes - protectedBytes);
  const targetPerCandidate = Math.max(
    minPerEntryBytes,
    Math.floor(availableForOversized / Math.max(1, candidates.length)),
  );

  for (const cand of candidates) {
    if (runningTotal <= maxBatchBytes) break;
    const item = out[cand.idx];
    const currentBytes = Buffer.byteLength(item.content ?? "", "utf8");
    if (currentBytes <= targetPerCandidate) continue;

    let spillPath = item.truncatedRef;
    if (!spillPath) {
      fs.mkdirSync(outputsDir, { recursive: true });
      const safeId = item.callId.replace(/[^a-zA-Z0-9_-]/g, "_");
      spillPath = path.join(outputsDir, `${safeId}_batch.log`);
      fs.writeFileSync(spillPath, item.content, "utf8");
    }

    const headBudget = Math.max(256, Math.floor(targetPerCandidate * 0.55));
    const tailBudget = Math.max(200, Math.floor(targetPerCandidate * 0.3));
    const raw = item.content;
    const head = raw.slice(0, headBudget);
    const tail = raw.slice(-tailBudget);
    const omittedBytes = Math.max(0, currentBytes - Buffer.byteLength(head + tail, "utf8"));
    const trimmedContent = [
      head,
      `\n... [Batch aggregate budget trim: ${currentBytes} bytes (~${omittedBytes} bytes omitted to keep this turn's parallel tool results within ${maxBatchBytes} bytes). Full output saved to: ${spillPath}] ...\n`,
      tail,
    ].join("\n");

    const nextBytes = Buffer.byteLength(trimmedContent, "utf8");
    if (nextBytes < currentBytes) {
      item.content = trimmedContent;
      item.truncatedRef = spillPath;
      runningTotal -= currentBytes - nextBytes;
      trimmedCount += 1;
    }
  }

  return {
    results: out,
    trimmedCount,
    originalTotalBytes,
    finalTotalBytes: runningTotal,
  };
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
