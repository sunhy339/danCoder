import type { SubagentSummaryItem } from "./subagentPersistence.js";

/**
 * Builds a concise, factual dynamic reminder when the current session has
 * interrupted (`aborted`/`error`) subagents or unmerged isolated worktrees.
 * Injected into `<system-reminder>` at the tail of messages (100% KV-cache safe),
 * enabling the main ReActLoop to automatically recognize and revive/re-launch
 * failed or stopped teammates when the user asks to continue or restart.
 */
export function buildSubagentRecoveryReminder(
  summaries: readonly SubagentSummaryItem[],
  canRevive?: (agentId: string) => boolean,
): string | null {
  if (!summaries || summaries.length === 0) return null;

  const interrupted = summaries.filter((s) => s.status === "aborted" || s.status === "error");
  const unmergedDone = summaries.filter(
    (s) => s.status === "done" && Boolean(s.branchName) && !s.worktreeMerged,
  );

  if (interrupted.length === 0 && unmergedDone.length === 0) return null;

  const lines: string[] = [
    "[Subagent State Awareness] Current session has unfinished/unmerged subagent work:",
  ];

  for (const s of interrupted.slice(0, 8)) {
    const revivable = canRevive ? canRevive(s.id) : Boolean(s.sessionId);
    const wtPart = s.branchName
      ? s.worktreeMerged
        ? `, branch=${s.branchName} (merged)`
        : `, branch=${s.branchName} (unmerged worktree)`
      : "";
    const stepPart = s.lastStep ? `, lastStep="${s.lastStep.replace(/\s+/g, " ").slice(0, 80)}"` : "";
    lines.push(
      `- #${s.id} (role=${s.role}, status=${s.status}, revivable=${revivable ? "yes" : "no"}${wtPart}${stepPart})`,
    );
  }

  for (const s of unmergedDone.slice(0, 6)) {
    lines.push(
      `- #${s.id} (role=${s.role}, status=done, branch=${s.branchName} — unmerged worktree awaiting diff/merge/discard)`,
    );
  }

  lines.push(
    "Guidance: When the user asks to continue, retry, or restart this task, inspect/revive interrupted teammates via `send_subagent_message(agent_id, message, background=true)` (preserves their saved transcript & worktree) or re-delegate cleanly if a fresh start is needed, and merge/discard any unmerged worktrees via `manage_subagent_worktree`. Ignore this notice if the user has moved on to an unrelated topic.",
  );

  return lines.join("\n");
}
