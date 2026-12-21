import fs from "node:fs";
import path from "node:path";
import type {
  ChatMessage,
  DanCoderConfig,
  LLMProvider,
  LLMRequestPayload,
  LLMToolSchema,
} from "../contracts/types.js";
import type { SessionStore } from "./sessionStore.js";
import { ContextLengthExceededError } from "./llmProvider.js";
import { buildAdaptedBasePrompt } from "./promptAdapter.js";
import { detectWorkspaceLayout } from "./workspaceBoundary.js";
import { resolveCanonicalToolName } from "../tools/toolCallAdapter.js";

const IMAGE_TOKEN_ESTIMATE = 1800;

/**
 * Only compact verbose file/shell/search outputs — never erase structured plan/task or subagent summaries.
 */
const MICRO_COMPACTABLE_TOOLS = new Set<string>([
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

export const MAX_COMPACT_PTL_RETRIES = 3;
export const POST_COMPACT_MAX_FILES_TO_RESTORE = 5;
export const POST_COMPACT_MAX_CHARS_PER_FILE = 12_000;
export const POST_COMPACT_MAX_TOTAL_FILE_CHARS = 36_000;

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
      // Skip binary files containing NUL bytes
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

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, maxSize = 64): void {
  if (!map.has(key) && map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

/**
 * Node: core_transform_perceive
 * Cache-First Context Assembler & Non-Destructive Anchor Compactor.
 */
export class ContextManager {
  private readonly stableEnvSuffix: string;
  private readonly stablePrefixByModel = new Map<string, string>();
  private calibrationFactor = 1.0;
  /** Per-session frozen observation-masking state (cutoff + scanLimit at freeze time) to keep KV-cache prefix byte-identical. */
  private frozenMaskStates = new Map<string, { cutoff: number; scanLimit: number }>();
  /** Per-session failure ledger ("Tried & Failed") preserved across compactions. */
  private failureLedgers = new Map<string, string[]>();
  /** Runtime provider-reported context token ceilings learned from confirmed 400/413 recoveries. */
  private learnedContextLimits = new Map<string, number>();

  constructor(
    private readonly config: DanCoderConfig,
    extraStableSections: string[] = [],
    private readonly promptCacheKeyOverride?: string,
  ) {
    this.stableEnvSuffix = this.buildStableEnvSuffix(extraStableSections);
  }

  /**
   * Records a provider-reported context window ceiling after a compacted retry confirms it.
   */
  learnProviderContextLimit(model: string, limitTokens: number): void {
    const key = model.trim();
    if (!key || !Number.isFinite(limitTokens) || limitTokens < 4_000 || limitTokens > 2_000_000) {
      return;
    }
    const existing = this.learnedContextLimits.get(key);
    setBoundedMap(this.learnedContextLimits, key, existing ? Math.min(existing, limitTokens) : limitTokens);
  }

  getLearnedContextLimit(model?: string): number | undefined {
    const key = (model || this.config.model || "").trim();
    return key ? this.learnedContextLimits.get(key) : undefined;
  }

  getEffectiveMaxContextTokens(modelOverride?: string): number {
    const configured = getEffectiveMaxContextTokens(this.config, modelOverride);
    const learned = this.getLearnedContextLimit(modelOverride);
    if (typeof learned === "number" && learned >= 4_000) {
      return Math.min(configured, learned);
    }
    return configured;
  }

  recordFailure(sessionId: string, entry: string): void {
    const clean = entry.trim().slice(0, 180);
    if (!clean) return;
    const list = this.failureLedgers.get(sessionId) ?? [];
    if (!list.includes(clean)) {
      list.push(clean);
      if (list.length > 12) list.shift();
      setBoundedMap(this.failureLedgers, sessionId, list);
    }
  }

  getFailureLedger(sessionId: string): string[] {
    return [...(this.failureLedgers.get(sessionId) ?? [])];
  }

  getFrozenMaskCutoff(sessionId: string): number {
    return this.frozenMaskStates.get(sessionId)?.cutoff ?? 0;
  }

  /**
   * Calibrates future token estimates using real promptTokens reported by the LLM API.
   */
  calibrateFromUsage(estimatedTokens: number, actualPromptTokens: number): void {
    if (estimatedTokens <= 200 || actualPromptTokens <= 200) return;
    const ratio = actualPromptTokens / estimatedTokens;
    // Smooth EMA update clamped to sensible bounds
    const clamped = Math.max(0.5, Math.min(2.5, ratio));
    this.calibrationFactor = this.calibrationFactor * 0.6 + clamped * 0.4;
  }

  getCalibrationFactor(): number {
    return this.calibrationFactor;
  }

  private buildStableEnvSuffix(extraStableSections: string[]): string {
    const sections: string[] = [];
    const layout = detectWorkspaceLayout(this.config.workspaceRoot);
    const layoutNote = layout.isContainer
      ? "\n- Workspace Layout: Multi-project container directory (root has no project manifest; create a new independent subdirectory for any new standalone app rather than modifying unrelated existing subprojects)."
      : "";
    const shellNote = this.config.customShellPath
      ? `\n- Custom Shell Binary: ${this.config.customShellPath}`
      : "";
    const styleNote =
      this.config.outputStyle === "concise"
        ? "\n- Output Style: Concise — keep final replies brief, bulleted, and focused on outcomes."
        : this.config.outputStyle === "detailed"
          ? "\n- Output Style: Detailed — include clear step-by-step explanations and architectural rationale in final replies."
          : "";
    const osInfo = `Runtime Environment:\n- OS: ${process.platform} (${process.arch})\n- Workspace Root: ${this.config.workspaceRoot}\n- Is Git Repository: ${layout.isGitRepo ? "Yes" : "No"}\n- Sandbox Mode: ${this.config.sandboxMode}${layoutNote}${shellNote}${styleNote}`;
    sections.push(osInfo);

    // Discover project instruction files (DANCODER.md, AGENTS.md, CLAUDE.md)
    const ruleFiles = ["DANCODER.md", "AGENTS.md", "CLAUDE.md", ".dancoder/RULES.md"];
    for (const rel of ruleFiles) {
      const full = path.join(this.config.workspaceRoot, rel);
      if (fs.existsSync(full)) {
        try {
          const content = fs.readFileSync(full, "utf8").trim();
          if (content) {
            sections.push(`Project Rules (${rel}):\n${content.slice(0, 8000)}`);
          }
        } catch {
          // Ignore unreadable rule file
        }
      }
    }

    for (const extra of extraStableSections) {
      if (extra.trim()) sections.push(extra.trim());
    }

    return sections.join("\n\n---\n\n");
  }

  getStablePrefix(modelOverride?: string): string {
    const activeModel = (modelOverride || this.config.model || "").trim();
    const cached = this.stablePrefixByModel.get(activeModel);
    if (cached !== undefined) return cached;
    const base = buildAdaptedBasePrompt({ model: activeModel });
    const full = this.stableEnvSuffix ? `${base}\n\n---\n\n${this.stableEnvSuffix}` : base;
    setBoundedMap(this.stablePrefixByModel, activeModel, full, 32);
    return full;
  }

  /**
   * Rough token estimator (~3.5 chars per token for mixed English/Chinese/code).
   */
  estimateTokens(text: string): number {
    if (!text) return 0;
    return Math.ceil(text.length / 3.5);
  }

  estimatePayloadTokens(
    messages: ChatMessage[],
    tools: LLMToolSchema[],
    modelOverride?: string,
  ): number {
    let chars = this.getStablePrefix(modelOverride).length;
    chars += JSON.stringify(tools).length;
    let imageTokens = 0;
    for (const m of messages) {
      // Historical m.thinking is not serialized back to any provider, so only count sent content + toolCalls + images
      chars += (m.content ?? "").length;
      if (m.toolCalls) chars += JSON.stringify(m.toolCalls).length;
      if (m.images && m.images.length > 0) {
        imageTokens += m.images.length * IMAGE_TOKEN_ESTIMATE;
      }
    }
    return Math.ceil((chars / 3.5) * this.calibrationFactor) + imageTokens;
  }

  /**
   * Tier-1 Cache-Aware Observation Masking (zero LLM cost):
   * 1) Collapses older oversized tool_result bodies strictly before `explicitCutoff` (or `length - keepRecent`)
   * 2) Deduplicates superseded `read_file` outputs before cutoff when the same path was re-read later
   * Using a frozen cutoff boundary preserves the prompt prefix byte-for-byte across subsequent turns for KV-cache hits.
   */
  microCompactMessages(
    messages: ChatMessage[],
    keepRecent = 6,
    minToolChars = 600,
    explicitCutoff?: number,
    scanLimit?: number,
  ): { messages: ChatMessage[]; compactedCount: number; cutoffUsed: number } {
    const cutoff =
      typeof explicitCutoff === "number"
        ? Math.max(0, Math.min(explicitCutoff, messages.length))
        : computeSafeMicroCompactCutoff(messages, keepRecent);
    const effectiveScanLimit =
      typeof scanLimit === "number"
        ? Math.max(cutoff, Math.min(scanLimit, messages.length))
        : messages.length;
    let compactedCount = 0;

    // Map toolCallId -> file path for read_file calls within `[0, effectiveScanLimit)` so that
    // reusing a frozen cutoff on later turns never retroactively mutates an already-cached prefix
    // when a file is re-read later in the session.
    const readCallPathById = new Map<string, string>();
    const latestReadIdxByPath = new Map<string, number>();
    for (let i = 0; i < effectiveScanLimit; i++) {
      const m = messages[i];
      if (m.role === "assistant" && m.toolCalls) {
        for (const tc of m.toolCalls) {
          if (
            resolveCanonicalToolName(tc.name) === "read_file" &&
            tc.arguments &&
            typeof tc.arguments === "object"
          ) {
            const a = tc.arguments as Record<string, unknown>;
            const p = String(a.path ?? a.file_path ?? a.filepath ?? a.filePath ?? "").trim();
            if (p) readCallPathById.set(tc.id, p);
          }
        }
      } else if (m.role === "tool" && m.toolName === "read_file" && m.toolCallId) {
        const p = readCallPathById.get(m.toolCallId);
        if (p) latestReadIdxByPath.set(p, i);
      }
    }

    const out = messages.map((msg, idx) => {
      if (idx < cutoff && msg.role === "tool") {
        // Only compact verbose I/O tools; keep task/plan/subagent state intact
        if (msg.toolName && !MICRO_COMPACTABLE_TOOLS.has(msg.toolName)) {
          return msg;
        }
        // Deduplicate superseded read_file output when the same file was read again later
        if (msg.toolName === "read_file" && msg.toolCallId && msg.content.length > 200) {
          const p = readCallPathById.get(msg.toolCallId);
          const latestIdx = p ? latestReadIdxByPath.get(p) : undefined;
          if (p && latestIdx !== undefined && latestIdx > idx) {
            compactedCount += 1;
            return {
              ...msg,
              content: `[Superseded read_file(${p}): file was re-read later in this session (${msg.content.length} chars omitted)]`,
            };
          }
        }
        if (msg.content.length > minToolChars) {
          compactedCount += 1;
          const firstLine = msg.content.split(/\r?\n/)[0]?.slice(0, 100) ?? "";
          const refPart = msg.truncatedRef ? ` Full log: ${msg.truncatedRef}` : "";
          return {
            ...msg,
            content: `[Micro-compacted ${msg.toolName ?? "tool"} output (${msg.content.length} chars): ${firstLine}...${refPart}]`,
          };
        }
      }
      return msg;
    });

    return { messages: out, compactedCount, cutoffUsed: cutoff };
  }

  shouldMicroCompact(estimatedTokens: number, modelOverride?: string): boolean {
    return estimatedTokens >= this.getEffectiveMaxContextTokens(modelOverride) * 0.65;
  }

  /**
   * Normalizes message role transitions so strict upstream gateways never reject payloads:
   * 1. Merges consecutive role=user messages.
   * 2. Bridges tool -> user transitions (e.g. after an empty/aborted assistant turn) with a synthetic assistant turn.
   * 3. Deduplicates duplicate toolCallId results within the same tool-result block.
   */
  normalizeMessages(raw: ChatMessage[]): ChatMessage[] {
    const result: ChatMessage[] = [];
    const seenToolIdsInBlock = new Set<string>();
    for (const msg of raw) {
      const prev = result[result.length - 1];
      if (msg.role === "tool") {
        if (msg.toolCallId && seenToolIdsInBlock.has(msg.toolCallId)) {
          continue;
        }
        if (msg.toolCallId) seenToolIdsInBlock.add(msg.toolCallId);
        result.push({ ...msg });
        continue;
      }
      seenToolIdsInBlock.clear();

      const isInternalToolFollowup =
        msg.content.includes("<tool-image-attachment>") ||
        msg.content.trimStart().startsWith("<system-reminder>");
      if (prev && prev.role === "tool" && msg.role === "user" && !isInternalToolFollowup) {
        result.push({
          role: "assistant",
          content: "(previous turn interrupted before assistant response)",
        });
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

  buildPayload(
    session: SessionStore,
    tools: LLMToolSchema[],
    dynamicReminders: string[] = [],
    abortSignal?: AbortSignal,
    modelOrOptions?:
      | string
      | {
          modelOverride?: string;
          stripImages?: boolean;
          stripThinking?: boolean;
          nowMs?: number;
          coldCacheIdleGapMs?: number;
        },
  ): {
    payload: LLMRequestPayload;
    estimatedTokens: number;
    microCompactedCount: number;
    hasImages: boolean;
  } {
    const modelOverride =
      typeof modelOrOptions === "string" ? modelOrOptions : modelOrOptions?.modelOverride;
    const stripImages =
      typeof modelOrOptions === "object" && Boolean(modelOrOptions?.stripImages);
    const stripThinking =
      typeof modelOrOptions === "object" && Boolean(modelOrOptions?.stripThinking);
    const nowMs = typeof modelOrOptions === "object" ? modelOrOptions?.nowMs : undefined;
    const coldCacheIdleGapMs =
      typeof modelOrOptions === "object" ? modelOrOptions?.coldCacheIdleGapMs : undefined;

    const active = session.getActiveViewMessages();
    if (dynamicReminders.length > 0) {
      active.push({
        role: "user",
        content: `<system-reminder>\n${dynamicReminders.join("\n\n")}\n</system-reminder>`,
      });
    }

    let normalized = this.normalizeMessages(active);
    if (stripImages) {
      normalized = stripImagesFromMessages(normalized, false).messages;
    }
    if (stripThinking) {
      normalized = normalized.map((m) => (m.thinking ? { ...m, thinking: undefined } : m));
    }
    let estimatedTokens = this.estimatePayloadTokens(normalized, tools, modelOverride);
    let microCompactedCount = 0;

    // Tier-1 Cache-Aware Observation Masking:
    // Reuse frozen cutoff across turns so the masked prefix stays byte-identical for KV-cache hits;
    // advance the frozen cutoff either when the prompt cache is already cold (idle gap >= 10m)
    // or when token budget crosses the 65% watermark.
    let frozenState = this.frozenMaskStates.get(session.sessionId);
    if (frozenState && frozenState.cutoff > normalized.length) {
      frozenState = undefined;
      this.frozenMaskStates.delete(session.sessionId);
    }
    const frozenCutoff = frozenState?.cutoff ?? 0;

    if (frozenState && frozenState.cutoff > 0) {
      const reused = this.microCompactMessages(
        normalized,
        6,
        600,
        frozenState.cutoff,
        frozenState.scanLimit,
      );
      if (reused.compactedCount > 0) {
        normalized = reused.messages;
        microCompactedCount = reused.compactedCount;
        estimatedTokens = this.estimatePayloadTokens(normalized, tools, modelOverride);
      }
    }

    const coldCache = isColdCacheIdleGap(normalized, nowMs, coldCacheIdleGapMs);
    if (coldCache || this.shouldMicroCompact(estimatedTokens, modelOverride)) {
      const candidateCutoff = computeSafeMicroCompactCutoff(normalized, coldCache ? 4 : 6);
      const emergencyRatio = estimatedTokens >= this.getEffectiveMaxContextTokens(modelOverride) * 0.76;
      const canAdvance = candidateCutoff > frozenCutoff && (coldCache || frozenCutoff === 0 || candidateCutoff - frozenCutoff >= 12 || emergencyRatio);
      if (canAdvance) {
        const micro = this.microCompactMessages(
          normalized,
          coldCache ? 4 : 6,
          coldCache ? 300 : 600,
          candidateCutoff,
          normalized.length,
        );
        if (micro.compactedCount > 0) {
          setBoundedMap(this.frozenMaskStates, session.sessionId, { cutoff: candidateCutoff, scanLimit: normalized.length });
          normalized = micro.messages;
          microCompactedCount = micro.compactedCount;
          estimatedTokens = this.estimatePayloadTokens(normalized, tools, modelOverride);
        }
      }
    }

    const hasImages = normalized.some((m) => Boolean(m.images && m.images.length > 0));

    return {
      payload: {
        model: modelOverride || this.config.model,
        reasoningEffort: this.config.reasoningEffort,
        promptCacheKey: this.promptCacheKeyOverride || session.sessionId,
        stablePrefix: this.getStablePrefix(modelOverride),
        messages: normalized,
        tools,
        abortSignal,
      },
      estimatedTokens,
      microCompactedCount,
      hasImages,
    };
  }

  getAutoCompactThresholdTokens(modelOverride?: string): number {
    return computeAutoCompactThreshold(
      this.getEffectiveMaxContextTokens(modelOverride),
      this.config.compactThresholdRatio,
    );
  }

  shouldCompact(estimatedTokens: number, modelOverride?: string): boolean {
    return estimatedTokens >= this.getAutoCompactThresholdTokens(modelOverride);
  }

  /**
   * Non-destructive compaction: asks LLM to summarize active history and appends a summary_anchor.
   * Supports up to 3 API-round-aligned head-peeling retries if the summary call itself overflows,
   * refuses to persist empty/aborted summaries, and optionally restores recently active files.
   */
  async compact(
    session: SessionStore,
    provider: LLMProvider,
    focusHint?: string,
    abortSignal?: AbortSignal,
    durableAnchor?: string | null,
    recentFilePaths?: readonly string[],
    isAutoCompact = false,
  ): Promise<string> {
    const active = session.getActiveViewMessages();
    if (active.length <= 2) {
      return "Context is already compact; nothing to summarize.";
    }

    const focusLine = focusHint ? `\nPay special attention to preserving: ${focusHint}` : "";
    const failures = this.getFailureLedger(session.sessionId);
    const failureBlock =
      failures.length > 0
        ? `\n\nRecorded Failed Attempts (MUST preserve under section 4 so we never repeat dead ends):\n${failures.map((f) => `- ${f}`).join("\n")}`
        : "";
    const anchorBlock =
      durableAnchor && durableAnchor.trim()
        ? `\n\nAuthoritative Structured Progress State (MUST stay aligned with this state):\n${durableAnchor.trim()}`
        : "";

    const buildTranscript = (slice: ChatMessage[], perMsgLimit: number): string =>
      slice
        .map((m) => {
          const prefix = m.role.toUpperCase() + (m.toolName ? `(${m.toolName})` : "");
          const body = (m.content ?? "").slice(0, perMsgLimit);
          const imgTag =
            m.images && m.images.length > 0
              ? `\n[${m.images.length} image attachment(s) shared]`
              : "";
          return `[${prefix}]: ${body}${imgTag}`;
        })
        .join("\n\n");

    const buildSummaryRequest = (transcriptText: string): LLMRequestPayload => ({
      model: this.config.fastModel || this.config.model,
      reasoningEffort: "none",
      stablePrefix: [
        "CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.",
        "You are a precision technical session compactor for a coding agent.",
        "Up to 5 recently active workspace files, the durable plan state, and the full session transcript path on disk are preserved alongside your summary—use concise pointers (exact paths, symbols, commands) instead of copying large verbatim code blocks.",
        "First draft your chronological audit inside <analysis>...</analysis> (which will be stripped before injection), then emit a clean structured <summary>...</summary> containing exactly these 9 numbered sections:",
        "1. Primary Request & Intent",
        "2. Key Technical Stack, Constraints & Conventions",
        "3. Files Examined, Created or Modified (with exact paths & key symbols)",
        "4. Errors Encountered, Fixes & Tried-and-Failed Dead Ends",
        "5. Problem Solving & Verification Status",
        "6. All Non-Tool User Messages & Explicit Feedback",
        "7. Pending Tasks & Unfinished Milestones",
        "8. Immediate Current Work State",
        "9. Exact Next Step (verbatim alignment with latest user intent)",
      ].join("\n"),
      messages: [
        {
          role: "user",
          content: `Produce <analysis>...</analysis> followed by <summary>...</summary> without losing exact file paths, error details, failed approaches, or user constraints.${focusLine}${failureBlock}${anchorBlock}\n\n${transcriptText}`,
        },
      ],
      tools: [],
      abortSignal,
    });

    const streamSummary = async (req: LLMRequestPayload): Promise<string> => {
      let out = "";
      for await (const chunk of provider.stream(req)) {
        if (abortSignal?.aborted) {
          throw new Error("Compaction aborted.");
        }
        if (chunk.type === "text_delta") out += chunk.delta;
      }
      return out;
    };

    const perMsgLimits = [1500, 900, 500, 300];
    let currentSlice = active;
    let rawSummary = "";

    for (let attempt = 0; attempt <= MAX_COMPACT_PTL_RETRIES; attempt++) {
      if (abortSignal?.aborted) {
        throw new Error("Compaction aborted.");
      }
      const perMsgLimit = perMsgLimits[Math.min(attempt, perMsgLimits.length - 1)];
      try {
        rawSummary = await streamSummary(
          buildSummaryRequest(buildTranscript(currentSlice, perMsgLimit)),
        );
        break;
      } catch (err) {
        if (abortSignal?.aborted) {
          throw err;
        }
        if (err instanceof ContextLengthExceededError && attempt < MAX_COMPACT_PTL_RETRIES) {
          const groups = groupMessagesByApiRound(currentSlice);
          if (groups.length >= 2) {
            const dropGroups = Math.min(
              groups.length - 1,
              Math.max(1, Math.floor(groups.length * 0.35)),
            );
            currentSlice = groups.slice(dropGroups).flat();
            continue;
          }
          if (currentSlice.length > 2) {
            const dropCount = Math.max(1, Math.floor(currentSlice.length * 0.35));
            currentSlice = currentSlice.slice(dropCount);
            continue;
          }
        }
        throw err;
      }
    }

    if (abortSignal?.aborted) throw new Error("Compaction aborted.");
    let finalSummary = extractStructuredCompactSummary(rawSummary);
    if (!finalSummary) throw new Error("Compaction failed: summary model returned empty text.");
    if (durableAnchor?.trim()) finalSummary = `${finalSummary}\n\n${durableAnchor.trim()}`;
    if (recentFilePaths && recentFilePaths.length > 0) {
      const restored = buildPostCompactFileRestoreSection(recentFilePaths, this.config.workspaceRoot);
      if (restored) finalSummary = `${finalSummary}\n\n${restored}`;
    }
    if (session.jsonlPath) finalSummary = `${finalSummary}\n\nFull pre-compaction transcript on disk (readable if exact earlier wording or output is needed): ${session.jsonlPath}`;
    if (isAutoCompact) finalSummary = `${finalSummary}\n\nAuto-compaction completed mid-turn: resume directly from where you left off without greeting, recapping the summary, or asking the user whether to continue.`;
    await session.appendSummaryAnchorAsync(finalSummary);
    this.frozenMaskStates.delete(session.sessionId);
    return finalSummary;
  }

  resetMaskState(sessionId: string): void { this.frozenMaskStates.delete(sessionId); }
}
