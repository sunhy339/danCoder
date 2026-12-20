import React from "react";
import { GitCommitHorizontal, Minus, Plus, Undo2 } from "lucide-react";
import type { GitChange } from "../../types";

export interface GitCommitItem {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  relTime: string;
}

export const GitCommitHistoryList: React.FC<{
  isGitRepo: boolean;
  commits: GitCommitItem[];
}> = ({ isGitRepo, commits }) => (
  <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
    {!isGitRepo ? (
      <div className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-6 text-center text-[12px] text-[var(--dc-muted)]">
        当前工作区不是 Git 仓库
      </div>
    ) : commits.length === 0 ? (
      <div className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-6 text-center text-[12px] text-[var(--dc-muted)]">
        尚无提交记录
      </div>
    ) : (
      commits.map((c) => (
        <div
          key={c.hash}
          className="flex items-start justify-between gap-2 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-2"
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--dc-brand)]" />
              <span className="font-mono text-[11px] font-medium text-[var(--dc-brand-ink)]">{c.shortHash}</span>
              <span className="truncate text-[12px] font-medium text-[var(--dc-text)]">{c.subject}</span>
            </div>
            <div className="mt-0.5 pl-5 text-[11px] text-[var(--dc-muted)]">
              {c.author} · {c.relTime}
            </div>
          </div>
        </div>
      ))
    )}
  </div>
);

export const GitStagedFileLists: React.FC<{
  stagedChanges: GitChange[];
  unstagedChanges: GitChange[];
  selectedPath: string | null;
  onSelectPath: (path: string | null) => void;
  onStage: (path?: string, all?: boolean) => void;
  onUnstage: (path?: string, all?: boolean) => void;
  onRequestDiscard: (path: string) => void;
}> = ({
  stagedChanges,
  unstagedChanges,
  selectedPath,
  onSelectPath,
  onStage,
  onUnstage,
  onRequestDiscard,
}) => (
  <>
    {stagedChanges.length > 0 && (
      <div className="space-y-0.5">
        <div className="flex items-center justify-between px-1 text-[11px] font-medium text-[var(--dc-ok-ink)]">
          <span>已暂存 ({stagedChanges.length})</span>
          <button
            type="button"
            onClick={() => onUnstage(undefined, true)}
            className="text-[11px] text-[var(--dc-muted)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            全部取消暂存
          </button>
        </div>
        <div className="max-h-24 overflow-y-auto space-y-0.5">
          {stagedChanges.map((ch) => {
            const isSel = selectedPath === ch.path;
            return (
              <div
                key={`staged:${ch.path}`}
                onClick={() => onSelectPath(isSel ? null : ch.path)}
                className={`group flex items-center justify-between gap-2 rounded-md px-2 py-1 text-[12px] cursor-pointer ${
                  isSel
                    ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] ring-1 ring-[var(--dc-border)]"
                    : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
                }`}
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="w-5 shrink-0 font-mono text-[11px] font-semibold text-[var(--dc-ok)]">
                    {ch.status}
                  </span>
                  <span className="truncate font-mono">{ch.path}</span>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onUnstage(ch.path);
                  }}
                  title="取消暂存 (git reset HEAD)"
                  className="rounded p-0.5 text-[var(--dc-muted)] hover:bg-[var(--dc-wn-soft)] hover:text-[var(--dc-wn-ink)] cursor-pointer"
                >
                  <Minus className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    )}

    {unstagedChanges.length > 0 && (
      <div className="space-y-0.5">
        <div className="flex items-center justify-between px-1 text-[11px] font-medium text-[var(--dc-muted)]">
          <span>未暂存 ({unstagedChanges.length})</span>
          <button
            type="button"
            onClick={() => onStage(undefined, true)}
            className="text-[11px] text-[var(--dc-brand)] hover:opacity-80 cursor-pointer"
          >
            全部暂存
          </button>
        </div>
        <div className="max-h-28 overflow-y-auto space-y-0.5">
          {unstagedChanges.map((ch) => {
            const isSel = selectedPath === ch.path;
            return (
              <div
                key={`unstaged:${ch.path}`}
                onClick={() => onSelectPath(isSel ? null : ch.path)}
                className={`group flex items-center justify-between gap-2 rounded-md px-2 py-1 text-[12px] cursor-pointer ${
                  isSel
                    ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] ring-1 ring-[var(--dc-border)]"
                    : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
                }`}
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="w-5 shrink-0 font-mono text-[11px] font-semibold text-[var(--dc-wn)]">
                    {ch.status}
                  </span>
                  <span className="truncate font-mono">{ch.path}</span>
                </div>
                <div
                  className="flex shrink-0 items-center gap-1 opacity-75 group-hover:opacity-100"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => onStage(ch.path)}
                    title="暂存此文件 (git add)"
                    className="rounded p-0.5 text-[var(--dc-muted)] hover:bg-[var(--dc-ok-soft)] hover:text-[var(--dc-ok-ink)] cursor-pointer"
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onRequestDiscard(ch.path)}
                    title="撤销此文件未提交修改"
                    className="rounded p-0.5 text-[var(--dc-muted)] hover:bg-[var(--dc-er-soft)] hover:text-[var(--dc-er-ink)] cursor-pointer"
                  >
                    <Undo2 className="h-3 w-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    )}
  </>
);
