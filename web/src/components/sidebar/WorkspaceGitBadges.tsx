import React from "react";
import { GitBranch, GitFork } from "lucide-react";
import { readSessionEngine } from "../../features/chat/useRuntimeModels";

export const WorkspaceBranchBadgeRow: React.FC<{
  gitBranch?: string;
  isWorktree?: boolean;
}> = ({ gitBranch, isWorktree }) => {
  if (!gitBranch) return null;
  return (
    <div className="flex items-center gap-1.5 px-2.5 pb-1 pt-0.5">
      {isWorktree && (
        <span className="inline-flex items-center gap-1 rounded-md border border-[var(--dc-border)] bg-[var(--dc-surface)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--dc-text-2)]">
          <GitFork className="h-2.5 w-2.5 shrink-0 text-[var(--dc-muted)]" />
          worktree
        </span>
      )}
      <span
        title={`当前分支: ${gitBranch}`}
        className="inline-flex max-w-[160px] items-center gap-1 rounded-md border border-[var(--dc-border)] bg-[var(--dc-surface)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--dc-muted)]"
      >
        <GitBranch className="h-2.5 w-2.5 shrink-0 text-[var(--dc-subtle)]" />
        <span className="truncate">{gitBranch}</span>
      </span>
    </div>
  );
};

export const SessionEngineBadge: React.FC<{
  sessionId: string;
  engine?: string;
}> = ({ sessionId, engine }) => {
  const local = readSessionEngine(sessionId);
  const resolved = engine || (local && local !== "dancoder" ? local.id : "");
  if (!resolved || resolved === "dancoder") return null;
  const label = resolved === "antigravity" ? "G" : resolved.slice(0, 1).toUpperCase();
  const title = resolved === "antigravity" ? "Antigravity 会话" : `${resolved} 会话`;
  return (
    <span
      title={title}
      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[10px] font-bold text-[var(--dc-text-2)]"
    >
      {label}
    </span>
  );
};
