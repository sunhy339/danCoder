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
import { buildAdaptedBasePrompt, type RuntimeToolManifest } from "./promptAdapter.js";
import { loadInstructionSections } from "./instructionLoader.js";
import { detectWorkspaceLayout } from "./workspaceBoundary.js";
import { resolveCanonicalToolName } from "../tools/toolCallAdapter.js";
import {
  buildPostCompactFileRestoreSection,
  computeAutoCompactThreshold,
  computeSafeMicroCompactCutoff,
  extractStructuredCompactSummary,
  getEffectiveMaxContextTokens,
  groupMessagesByApiRound,
  IMAGE_TOKEN_ESTIMATE,
  isColdCacheIdleGap,
  MAX_COMPACT_PTL_RETRIES,
  MICRO_COMPACTABLE_TOOLS,
  normalizeChatMessages,
  stripImagesFromMessages,
} from "./contextCompactionHelpers.js";

export {
  adjustSliceStartToPreserveToolPairs,
  buildPostCompactFileRestoreSection,
  computeAutoCompactThreshold,
  computeSafeMicroCompactCutoff,
  DEFAULT_COLD_CACHE_IDLE_GAP_MS,
  extractStructuredCompactSummary,
  getEffectiveMaxContextTokens,
  groupMessagesByApiRound,
  isColdCacheIdleGap,
  MAX_COMPACT_PTL_RETRIES,
  MAX_CONSECUTIVE_COMPACT_FAILURES,
  MAX_CONSECUTIVE_RAPID_REFILLS,
  POST_COMPACT_MAX_CHARS_PER_FILE,
  POST_COMPACT_MAX_FILES_TO_RESTORE,
  POST_COMPACT_MAX_TOTAL_FILE_CHARS,
  RAPID_REFILL_POST_SHARE,
  RAPID_REFILL_STEP_WINDOW,
  shouldTripCompactBreaker,
  stripImagesFromMessages,
  type AutoCompactBreakerState,
} from "./contextCompactionHelpers.js";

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
    const extraDirsNote =
      this.config.additionalDirs && this.config.additionalDirs.length > 0
        ? `\n- Additional Read-Only Reference Dirs: ${this.config.additionalDirs.join(", ")}`
        : "";
    const osInfo = `Runtime Environment:\n- OS: ${process.platform} (${process.arch})\n- Workspace Root: ${this.config.workspaceRoot}\n- Is Git Repository: ${layout.isGitRepo ? "Yes" : "No"}\n- Sandbox Mode: ${this.config.sandboxMode}${extraDirsNote}${layoutNote}${shellNote}${styleNote}`;
    sections.push(osInfo);

    // Discover global user rules (~/.dancoder/DANCODER.md, ~/.claude/CLAUDE.md, ~/.codex/AGENTS.md)
    // and workspace project rules (DANCODER.md, AGENTS.md, CLAUDE.md, .dancoder/RULES.md) with @import expansion
    for (const ruleSection of loadInstructionSections(this.config.workspaceRoot)) {
      sections.push(ruleSection);
    }

    for (const extra of extraStableSections) {
      if (extra.trim()) sections.push(extra.trim());
    }

    return sections.join("\n\n---\n\n");
  }

  getStablePrefix(modelOverride?: string, toolManifest?: RuntimeToolManifest): string {
    const activeModel = (modelOverride || this.config.model || "").trim();
    const manifestKey = toolManifest
      ? `${toolManifest.eagerNames.join(",")}|${toolManifest.deferredNames.join(",")}`
      : "";
    const cacheKey = `${activeModel}@@${this.config.baseUrl ?? ""}@@${manifestKey}`;
    const cached = this.stablePrefixByModel.get(cacheKey);
    if (cached !== undefined) return cached;
    const base = buildAdaptedBasePrompt({ model: activeModel, baseUrl: this.config.baseUrl, toolManifest });
    const full = this.stableEnvSuffix ? `${base}\n\n---\n\n${this.stableEnvSuffix}` : base;
    setBoundedMap(this.stablePrefixByModel, cacheKey, full, 32);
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
    const writeCallPathById = new Map<string, string>();
    const latestReadIdxByPath = new Map<string, number>();
    const latestWriteIdxByPath = new Map<string, number>();
    for (let i = 0; i < effectiveScanLimit; i++) {
      const m = messages[i];
      if (m.role === "assistant" && m.toolCalls) {
        for (const tc of m.toolCalls) {
          const canon = resolveCanonicalToolName(tc.name);
          if ((canon === "read_file" || canon === "write_file") && tc.arguments && typeof tc.arguments === "object") {
            const a = tc.arguments as Record<string, unknown>;
            const p = String(a.path ?? a.file_path ?? a.filepath ?? a.filePath ?? "").trim();
            if (p) (canon === "read_file" ? readCallPathById : writeCallPathById).set(tc.id, p);
          }
        }
      } else if (m.role === "tool" && m.toolCallId) {
        if (m.toolName === "read_file") {
          const p = readCallPathById.get(m.toolCallId);
          if (p) latestReadIdxByPath.set(p, i);
        } else if (m.toolName === "write_file" && !m.isError) {
          const p = writeCallPathById.get(m.toolCallId);
          if (p) latestWriteIdxByPath.set(p, i);
        }
      }
    }

    const out = messages.map((msg, idx) => {
      if (idx < cutoff && msg.role === "tool") {
        // Only compact verbose I/O tools; keep task/plan/subagent state intact
        if (msg.toolName && !MICRO_COMPACTABLE_TOOLS.has(msg.toolName)) {
          return msg;
        }
        // Deduplicate superseded read_file output when the same file was re-read or overwritten later
        if (msg.toolName === "read_file" && msg.toolCallId && msg.content.length > 200) {
          const p = readCallPathById.get(msg.toolCallId);
          const latestReadIdx = p ? latestReadIdxByPath.get(p) : undefined;
          const latestWriteIdx = p ? latestWriteIdxByPath.get(p) : undefined;
          if (p && ((latestReadIdx !== undefined && latestReadIdx > idx) || (latestWriteIdx !== undefined && latestWriteIdx > idx))) {
            const reason = latestWriteIdx !== undefined && latestWriteIdx > (latestReadIdx ?? -1) ? "overwritten" : "re-read";
            compactedCount += 1;
            return {
              ...msg,
              content: `[Superseded read_file(${p}): file was ${reason} later in this session (${msg.content.length} chars omitted)]`,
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

  normalizeMessages(raw: ChatMessage[]): ChatMessage[] {
    return normalizeChatMessages(raw);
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
          toolManifest?: RuntimeToolManifest;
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
    const toolManifest = typeof modelOrOptions === "object" ? modelOrOptions?.toolManifest : undefined;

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
        stablePrefix: this.getStablePrefix(modelOverride, toolManifest),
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

    const buildSummaryRequest = (transcriptText: string, summaryModel: string): LLMRequestPayload => ({
      model: summaryModel,
      reasoningEffort: "none",
      stablePrefix: [
        "CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.",
        "You are a precision technical session compactor for a coding agent.",
        "Up to 5 recently active workspace files, the durable plan state, and the full session transcript path on disk are preserved alongside your summary—use concise pointers (exact paths, symbols, commands) instead of copying large verbatim code blocks.",
        "First draft your chronological audit inside <analysis>...</analysis> (which will be stripped before injection), then emit a clean structured <summary>...</summary> containing exactly these 9 numbered sections:",
        "Keep the entire <summary> crisp and high-density (target <= 600 words / <= 60 concise bullets total; avoid redundant prose, code blocks, or long inventories; write 'None' for any empty section):",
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
    const summaryModels =
      this.config.fastModel && this.config.fastModel !== this.config.model
        ? [this.config.fastModel, this.config.model]
        : [this.config.model];
    let rawSummary = "";
    let lastCompactErr: unknown;

    for (let mIdx = 0; mIdx < summaryModels.length; mIdx++) {
      const summaryModel = summaryModels[mIdx];
      let currentSlice = active;
      rawSummary = "";
      lastCompactErr = undefined;
      for (let attempt = 0; attempt <= MAX_COMPACT_PTL_RETRIES; attempt++) {
        if (abortSignal?.aborted) throw new Error("Compaction aborted.");
        const perMsgLimit = perMsgLimits[Math.min(attempt, perMsgLimits.length - 1)];
        try {
          rawSummary = await streamSummary(buildSummaryRequest(buildTranscript(currentSlice, perMsgLimit), summaryModel));
          break;
        } catch (err) {
          if (abortSignal?.aborted) throw err;
          if (err instanceof ContextLengthExceededError && attempt < MAX_COMPACT_PTL_RETRIES) {
            const groups = groupMessagesByApiRound(currentSlice);
            if (groups.length >= 2) {
              const dropGroups = Math.min(groups.length - 1, Math.max(1, Math.floor(groups.length * 0.35)));
              currentSlice = groups.slice(dropGroups).flat();
              continue;
            }
            if (currentSlice.length > 2) {
              currentSlice = currentSlice.slice(Math.max(1, Math.floor(currentSlice.length * 0.35)));
              continue;
            }
          }
          lastCompactErr = err;
          break;
        }
      }
      if (extractStructuredCompactSummary(rawSummary)) break;
      if (mIdx === summaryModels.length - 1 && lastCompactErr) throw lastCompactErr;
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
