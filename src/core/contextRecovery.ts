import type { ChatMessage } from "../contracts/types.js";
import type { SessionStore } from "./sessionStore.js";
import {
  adjustSliceStartToPreserveToolPairs,
  buildPostCompactFileRestoreSection,
} from "./contextManager.js";

/**
 * Deterministic zero-LLM emergency truncation fallback when the summarizer model
 * fails (e.g. 429/5xx/empty summary/PTL exhaustion). Preserves tool-call pairs
 * and appends a compact summary anchor so the active turn can recover safely.
 */
export async function emergencyTruncateSession(params: {
  session: SessionStore;
  workspaceRoot: string;
  durableAnchor?: string;
  recentFilePaths?: string[];
  onResetMaskState?: () => void;
}): Promise<string> {
  const { session, workspaceRoot, durableAnchor, recentFilePaths, onResetMaskState } = params;
  const history = session.getActiveViewMessages();
  const keepTail = Math.min(history.length, 6);
  const tailStart = adjustSliceStartToPreserveToolPairs(
    history,
    Math.max(0, history.length - keepTail),
  );
  const tail = history.slice(tailStart);
  const recentUserNotes = tail
    .filter((m) => m.role === "user" && typeof m.content === "string" && m.content.trim())
    .map((m) => `- ${m.content.trim().slice(0, 240)}`)
    .slice(-3);

  const parts: string[] = [
    "[Deterministic Emergency Truncation — summarizer unavailable]",
    `Trimmed ${tailStart} earlier messages to recover from context overflow.`,
  ];
  if (recentUserNotes.length > 0) {
    parts.push(`Recent user instructions:\n${recentUserNotes.join("\n")}`);
  }
  if (durableAnchor && durableAnchor.trim()) {
    parts.push(durableAnchor.trim());
  }
  if (recentFilePaths && recentFilePaths.length > 0) {
    const restored = buildPostCompactFileRestoreSection(recentFilePaths, workspaceRoot);
    if (restored) parts.push(restored);
  }
  if (session.jsonlPath) {
    parts.push(`Full pre-truncation transcript on disk: ${session.jsonlPath}`);
  }
  parts.push("Resume directly from the latest state without greeting or recapping.");
  const anchor = parts.join("\n\n");
  await session.appendSummaryAnchorAsync(anchor);
  onResetMaskState?.();
  return anchor;
}

/**
 * Lightweight in-memory context trimmer for standalone local workflow nodes.
 * Keeps the initial user goal message + recent tool-call pairs intact while
 * masking older verbose tool outputs when total chars exceed `maxChars`.
 */
export function trimWorkflowMessages(messages: ChatMessage[], maxChars = 140_000): boolean {
  const totalChars = messages.reduce((sum, m) => sum + (m.content?.length ?? 0), 0);
  if (totalChars <= maxChars || messages.length <= 4) return false;

  let trimmed = false;
  // Pass 1: shrink older tool outputs (leave last 4 messages untouched)
  const protectFrom = Math.max(1, messages.length - 4);
  for (let i = 1; i < protectFrom; i++) {
    const m = messages[i];
    if (m.role === "tool" && m.content && m.content.length > 600) {
      m.content = `${m.content.slice(0, 420)}\n...[older tool output trimmed for workflow context budget]`;
      trimmed = true;
    }
  }

  // Pass 2: if still over budget, drop oldest middle turns while preserving tool-call pairs
  const afterPass1 = messages.reduce((sum, m) => sum + (m.content?.length ?? 0), 0);
  if (afterPass1 > maxChars && messages.length > 6) {
    const first = messages[0];
    const rest = messages.slice(1);
    const keepCount = Math.max(4, Math.floor(rest.length * 0.55));
    const sliceStart = adjustSliceStartToPreserveToolPairs(
      rest,
      Math.max(0, rest.length - keepCount),
    );
    const kept = rest.slice(sliceStart);
    messages.splice(0, messages.length, first, ...kept);
    trimmed = true;
  }
  return trimmed;
}
