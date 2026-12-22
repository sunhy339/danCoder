import fs from "node:fs";
import path from "node:path";
import type { ChatMessage, DanCoderConfig } from "../contracts/types.js";

export const IMAGE_TOKEN_ESTIMATE = 1800;

/**
 * Only compact verbose file/shell/search outputs — never erase structured plan/task or subagent summaries.
 */
export const MICRO_COMPACTABLE_TOOLS = new Set<string>([
  "read_file",
  "run_shell",
  "grep",
  "glob",
  "codebase_search",
  "web_fetch",
  "web_search",
  "edit_file",
  "write_file",
  "list_dir",
  "repo_map",
  "read_task_output",
]);

export interface AutoCompactBreakerState {
  consecutiveFailures: number;
  consecutiveRapidRefills: number;
  lastCompactStep: number;
  lastPostCompactTokens: number;
}

export const MAX_CONSECUTIVE_COMPACT_FAILURES = 3;
export const RAPID_REFILL_STEP_WINDOW = 3;
export const MAX_CONSECUTIVE_RAPID_REFILLS = 3;
export const RAPID_REFILL_POST_SHARE = 0.75;
/** Idle gap after which provider prompt cache (typically 5m TTL) is cold, allowing zero-penalty microcompact. */
export const DEFAULT_COLD_CACHE_IDLE_GAP_MS = 10 * 60 * 1000;
const MAX_SUMMARY_OUTPUT_RESERVE_TOKENS = 20_000;
const MAX_SUMMARY_RESERVE_FRACTION = 0.1;
const AUTOCOMPACT_HEADROOM_BUFFER_TOKENS = 13_000;
const AUTOCOMPACT_BUFFER_FRACTION = 0.065;

export const MAX_COMPACT_PTL_RETRIES = 3;
export const POST_COMPACT_MAX_FILES_TO_RESTORE = 5;
export const POST_COMPACT_MAX_CHARS_PER_FILE = 12_000;
export const POST_COMPACT_MAX_TOTAL_FILE_CHARS = 36_000;

/**
 * Computes the proactive auto-compact token threshold, honoring the user's configured ratio
 * while clamping to leave sufficient summary-output & buffer headroom (up to 33K on >=200K windows,
 * scaling proportionally at 16.5% on smaller 16K/32K/64K windows without starving them).
 */
export function computeAutoCompactThreshold(
  contextWindow: number,
  compactThresholdRatio: number,
): number {
  const safeWindow = Math.max(4_000, contextWindow);
  const summaryReserve = Math.min(
    MAX_SUMMARY_OUTPUT_RESERVE_TOKENS,
    Math.floor(safeWindow * MAX_SUMMARY_RESERVE_FRACTION),
  );
  const buffer = Math.min(
    AUTOCOMPACT_HEADROOM_BUFFER_TOKENS,
    Math.floor(safeWindow * AUTOCOMPACT_BUFFER_FRACTION),
  );
  const headroomThreshold = Math.max(1_500, safeWindow - summaryReserve - buffer);
  const ratioThreshold = Math.floor(safeWindow * compactThresholdRatio);
  return Math.min(ratioThreshold, headroomThreshold);
}

/**
 * Computes a safe micro-compact cutoff index that never slices through the middle of a
 * parallel `role="tool"` batch (preserving all tool results from the most recent batch intact).
 */
export function computeSafeMicroCompactCutoff(messages: ChatMessage[], keepRecent = 6): number {
  let cutoff = Math.max(0, messages.length - Math.max(1, keepRecent));
  while (
    cutoff > 0 &&
    messages[cutoff]?.role === "tool" &&
    messages[cutoff - 1]?.role === "tool"
  ) {
    cutoff -= 1;
  }
  return cutoff;
}

/**
 * Returns true when the time elapsed since the last assistant message exceeds the cold-cache threshold,
 * meaning the upstream prompt cache has expired and clearing stale tool outputs incurs zero cache penalty.
 */
export function isColdCacheIdleGap(
  messages: ChatMessage[],
  nowMs = Date.now(),
  thresholdMs = DEFAULT_COLD_CACHE_IDLE_GAP_MS,
): boolean {
  if (!Number.isFinite(thresholdMs) || thresholdMs <= 0) return false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "assistant") {
      if (typeof m.timestamp !== "number" || !Number.isFinite(m.timestamp)) return false;
      return nowMs - m.timestamp >= thresholdMs;
    }
  }
  return false;
}

/**
 * Groups messages at API-round boundaries so head-peeling during compaction PTL retries
 * drops whole assistant+tool rounds instead of slicing between tool_calls and tool_results.
 */
export function groupMessagesByApiRound(messages: ChatMessage[]): ChatMessage[][] {
  const groups: ChatMessage[][] = [];
  let current: ChatMessage[] = [];
  for (const msg of messages) {
    if (msg.role === "assistant" && current.length > 0) {
      groups.push(current);
      current = [msg];
    } else {
      current.push(msg);
    }
  }
  if (current.length > 0) {
    groups.push(current);
  }
  return groups;
}

/**
 * Builds a bounded post-compaction working-set restoration section from recently accessed
 * workspace files so the model can resume editing immediately without re-reading every file.
 */
export function buildPostCompactFileRestoreSection(
  filePaths: readonly string[],
  workspaceRoot: string,
  options?: {
    maxFiles?: number;
    maxCharsPerFile?: number;
    maxTotalChars?: number;
  },
): string {
  if (!filePaths || filePaths.length === 0) return "";
  const maxFiles = options?.maxFiles ?? POST_COMPACT_MAX_FILES_TO_RESTORE;
  const maxCharsPerFile = options?.maxCharsPerFile ?? POST_COMPACT_MAX_CHARS_PER_FILE;
  const maxTotalChars = options?.maxTotalChars ?? POST_COMPACT_MAX_TOTAL_FILE_CHARS;

  const excludedBaseNames = new Set(["dancoder.md", "agents.md", "claude.md", "memory.md", "rules.md"]);
  const isSensitiveSecret = (base: string, relLower: string): boolean =>
    base === ".env" || base.startsWith(".env.") || base.endsWith(".pem") || base.endsWith(".key") ||
    base === "id_rsa" || base === "id_ed25519" || base.startsWith("id_rsa.") || base.startsWith("id_ed25519.") ||
    base.includes("credentials") || relLower.includes("credentials");
  const blocks: string[] = [];
  let totalChars = 0;

  for (const rawPath of filePaths) {
    if (blocks.length >= maxFiles || totalChars >= maxTotalChars) break;
    const abs = path.resolve(workspaceRoot, rawPath);
    const base = path.basename(abs).toLowerCase();
    const rel = path.relative(workspaceRoot, abs).replace(/\\/g, "/");
    if (excludedBaseNames.has(base) || isSensitiveSecret(base, rel.toLowerCase())) continue;
    if (rel.startsWith(".dancoder/plans/") || rel.startsWith(".dancoder/memory/")) continue;

    let stat: fs.Stats;
    try {
      stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size === 0 || stat.size > 512_000) continue;
    } catch {
      continue;
    }

    let content: string;
    try {
      const buf = fs.readFileSync(abs);
      if (buf.subarray(0, Math.min(buf.length, 4096)).includes(0)) continue;
      content = buf.toString("utf8");
    } catch {
      continue;
    }

    const remaining = maxTotalChars - totalChars;
    const cap = Math.min(maxCharsPerFile, remaining);
    if (cap < 400) break;

    const snippet =
      content.length > cap
        ? `${content.slice(0, cap)}\n... [truncated after ${cap} chars; use read_file for more]`
        : content;
    const displayPath = rel && !rel.startsWith("..") ? rel : abs.replace(/\\/g, "/");
    blocks.push(`<restored-file path="${displayPath}">\n${snippet}\n</restored-file>`);
    totalChars += snippet.length;
  }

  if (blocks.length === 0) return "";
  return `Recently Active Workspace Files (restored after compaction to avoid redundant re-reads):\n${blocks.join("\n\n")}`;
}

/**
 * Adjusts a tail-slice `startIndex` backwards whenever the kept range contains a `role="tool"`
 * message whose originating `assistant.toolCalls` sits before `startIndex`, guaranteeing no
 * orphaned `tool_result` blocks ever reach strict provider APIs.
 */
export function adjustSliceStartToPreserveToolPairs(
  messages: readonly ChatMessage[],
  startIndex: number,
): number {
  if (startIndex <= 0 || startIndex >= messages.length) {
    return startIndex;
  }
  let adjusted = startIndex;
  const neededIds = new Set<string>();
  const presentUseIds = new Set<string>();

  for (let i = startIndex; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "assistant" && m.toolCalls) {
      for (const tc of m.toolCalls) presentUseIds.add(tc.id);
    } else if (m.role === "tool" && m.toolCallId) {
      neededIds.add(m.toolCallId);
    }
  }
  for (const id of presentUseIds) neededIds.delete(id);

  for (let i = adjusted - 1; i >= 0 && neededIds.size > 0; i--) {
    const m = messages[i];
    if (m.role === "assistant" && m.toolCalls) {
      let matched = false;
      for (const tc of m.toolCalls) {
        if (neededIds.has(tc.id)) {
          neededIds.delete(tc.id);
          matched = true;
        }
      }
      if (matched) {
        adjusted = i;
      }
    }
  }
  return adjusted;
}

/**
 * Strips the model's <analysis> drafting scratchpad, normalizes excessive blank lines,
 * and extracts the structured <summary> body.
 */
export function extractStructuredCompactSummary(raw: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  const summaryMatch = trimmed.match(/<summary>([\s\S]*?)<\/summary>/i);
  const body =
    summaryMatch && summaryMatch[1].trim()
      ? summaryMatch[1].trim()
      : trimmed.replace(/<analysis>[\s\S]*?<\/analysis>/gi, "").trim() || trimmed;
  return body.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Strips attached images from messages (preserving all text) to recover from 413/media-size rejections.
 */
export function stripImagesFromMessages(
  messages: ChatMessage[],
  keepLatestUserImages = false,
): { messages: ChatMessage[]; strippedCount: number } {
  let latestImageUserIdx = -1;
  if (keepLatestUserImages) {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "user" && messages[i].images && messages[i].images!.length > 0) {
        latestImageUserIdx = i;
        break;
      }
    }
  }
  let strippedCount = 0;
  const out = messages.map((m, idx) => {
    if (!m.images || m.images.length === 0) return m;
    if (keepLatestUserImages && idx === latestImageUserIdx) return m;
    const count = m.images.length;
    strippedCount += count;
    const marker = `[${count} image attachment(s) omitted to fit context window]`;
    return {
      ...m,
      content: m.content ? `${m.content}\n${marker}` : marker,
      images: undefined,
    };
  });
  return { messages: out, strippedCount };
}

/**
 * Evaluates whether auto-compaction should be skipped due to repeated failures or rapid-refill thrashing.
 */
export function shouldTripCompactBreaker(
  breaker: AutoCompactBreakerState,
  currentStep: number,
  thresholdTokens: number,
): { tripped: boolean; reason?: "consecutive_failures" | "rapid_refill_thrashing" } {
  if (breaker.consecutiveFailures >= MAX_CONSECUTIVE_COMPACT_FAILURES) {
    return { tripped: true, reason: "consecutive_failures" };
  }
  const stepsSinceCompact = currentStep - breaker.lastCompactStep;
  const freedTooLittle =
    breaker.lastPostCompactTokens > 0 &&
    breaker.lastPostCompactTokens >= thresholdTokens * RAPID_REFILL_POST_SHARE;
  if (
    breaker.lastCompactStep > 0 &&
    stepsSinceCompact <= RAPID_REFILL_STEP_WINDOW &&
    freedTooLittle &&
    breaker.consecutiveRapidRefills + 1 >= MAX_CONSECUTIVE_RAPID_REFILLS
  ) {
    return { tripped: true, reason: "rapid_refill_thrashing" };
  }
  return { tripped: false };
}

/**
 * Returns the effective context window limit for the currently active model,
 * preferring per-model overrides (`modelContextLimits[model]`) over global `maxContextTokens`.
 */
export function getEffectiveMaxContextTokens(
  config: Pick<DanCoderConfig, "model" | "maxContextTokens" | "modelContextLimits">,
  modelOverride?: string,
): number {
  const activeModel = (modelOverride || config.model || "").trim();
  const override = activeModel ? config.modelContextLimits?.[activeModel] : undefined;
  if (typeof override === "number" && Number.isFinite(override) && override >= 4000) {
    return override;
  }
  return config.maxContextTokens;
}

/**
 * Normalizes message role transitions so strict upstream gateways never reject payloads:
 * 1. Merges consecutive role=user messages.
 * 2. Bridges tool -> user transitions (e.g. after an empty/aborted assistant turn) with a synthetic assistant turn.
 * 3. Deduplicates duplicate toolCallId results within the same tool-result block.
 */
export function normalizeChatMessages(raw: ChatMessage[]): ChatMessage[] {
  const result: ChatMessage[] = [];
  const seenToolIdsInBlock = new Set<string>();
  for (const msg of raw) {
    const prev = result[result.length - 1];
    if (msg.role === "tool") {
      if (msg.toolCallId && seenToolIdsInBlock.has(msg.toolCallId)) continue;
      if (msg.toolCallId) seenToolIdsInBlock.add(msg.toolCallId);
      result.push({ ...msg });
      continue;
    }
    seenToolIdsInBlock.clear();

    const isInternalToolFollowup =
      msg.content.includes("<tool-image-attachment>") ||
      msg.content.trimStart().startsWith("<system-reminder>");
    if (prev && prev.role === "tool" && msg.role === "user" && !isInternalToolFollowup) {
      result.push({ role: "assistant", content: "(previous turn interrupted before assistant response)" });
    }

    const latest = result[result.length - 1];
    if (latest && latest.role === "user" && msg.role === "user") {
      latest.content = `${latest.content}\n\n${msg.content}`;
      if (msg.images && msg.images.length > 0) latest.images = [...(latest.images ?? []), ...msg.images];
    } else {
      result.push({ ...msg, ...(msg.images ? { images: [...msg.images] } : {}) });
    }
  }
  return result;
}
