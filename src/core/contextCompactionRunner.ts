import type { ChatMessage, DanCoderConfig, LLMProvider, LLMRequestPayload } from "../contracts/types.js";
import { ContextLengthExceededError } from "./llmProvider.js";
import type { SessionStore } from "./sessionStore.js";
import {
  buildPostCompactFileRestoreSection,
  extractStructuredCompactSummary,
  groupMessagesByApiRound,
  MAX_COMPACT_PTL_RETRIES,
} from "./contextCompactionHelpers.js";

export interface RunSessionCompactionParams {
  config: DanCoderConfig;
  session: SessionStore;
  provider: LLMProvider;
  failures: readonly string[];
  focusHint?: string;
  abortSignal?: AbortSignal;
  durableAnchor?: string | null;
  recentFilePaths?: readonly string[];
  isAutoCompact?: boolean;
}

/**
 * Executes non-destructive LLM session compaction with:
 * - structured 9-section `<analysis>` + `<summary>` extraction (capped for conciseness)
 * - API-round-aligned head-peeling retries if the summary call itself hits PTL
 * - automatic fallback from `fastModel` to primary `model` if fastModel returns empty or errors
 * - post-compact restoration of durable progress anchors, up to 5 recent workspace files, and disk transcript pointer
 */
export async function runSessionCompaction(params: RunSessionCompactionParams): Promise<string> {
  const {
    config,
    session,
    provider,
    failures,
    focusHint,
    abortSignal,
    durableAnchor,
    recentFilePaths,
    isAutoCompact = false,
  } = params;

  const active = session.getActiveViewMessages();
  if (active.length <= 2) {
    return "Context is already compact; nothing to summarize.";
  }

  const focusLine = focusHint ? `\nPay special attention to preserving: ${focusHint}` : "";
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
    config.fastModel && config.fastModel !== config.model
      ? [config.fastModel, config.model]
      : [config.model];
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
    const restored = buildPostCompactFileRestoreSection(recentFilePaths, config.workspaceRoot);
    if (restored) finalSummary = `${finalSummary}\n\n${restored}`;
  }
  if (session.jsonlPath) {
    finalSummary = `${finalSummary}\n\nFull pre-compaction transcript on disk (readable if exact earlier wording or output is needed): ${session.jsonlPath}`;
  }
  if (isAutoCompact) {
    finalSummary = `${finalSummary}\n\nAuto-compaction completed mid-turn: resume directly from where you left off without greeting, recapping the summary, or asking the user whether to continue.`;
  }
  await session.appendSummaryAnchorAsync(finalSummary);
  return finalSummary;
}
