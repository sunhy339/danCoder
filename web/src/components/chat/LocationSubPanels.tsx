import React from "react";
import { Check, ChevronLeft, Folder, FolderPlus } from "lucide-react";
import { isPlainEnter } from "../../lib/keyboard";
import type { WorkspaceEntry } from "../../types";

export const LocationDirPanel: React.FC<{
  workspaces: WorkspaceEntry[];
  workspaceRoot: string;
  newFolderName: string;
  setNewFolderName: (v: string) => void;
  onBack: () => void;
  onClose: () => void;
  onSwitchWorkspace?: (path: string) => void;
  onAddWorkspace?: () => void;
  onCreateWorkspace?: (name: string) => void;
}> = ({
  workspaces,
  workspaceRoot,
  newFolderName,
  setNewFolderName,
  onBack,
  onClose,
  onSwitchWorkspace,
  onAddWorkspace,
  onCreateWorkspace,
}) => (
  <div>
    <button
      type="button"
      onClick={onBack}
      className="mb-2 inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
    >
      <ChevronLeft className="h-3.5 w-3.5" />
      <span>选择项目目录</span>
    </button>
    <div className="max-h-44 space-y-0.5 overflow-y-auto">
      {workspaces.map((ws) => {
        const isCur = ws.path.toLowerCase() === workspaceRoot.toLowerCase();
        return (
          <button
            key={ws.path}
            type="button"
            onClick={() => {
              onClose();
              if (!isCur) onSwitchWorkspace?.(ws.path);
            }}
            className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12px] cursor-pointer ${
              isCur ? "bg-[var(--dc-active)] font-medium text-[var(--dc-text)]" : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
            }`}
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              <Folder className={`h-3.5 w-3.5 shrink-0 ${isCur ? "text-[var(--dc-brand)]" : "text-[var(--dc-subtle)]"}`} />
              <span className="truncate">{ws.name}</span>
              {ws.gitBranch && (
                <span className="shrink-0 rounded bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--dc-muted)]">
                  {ws.gitBranch}
                </span>
              )}
            </span>
            {isCur && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--dc-brand)]" />}
          </button>
        );
      })}
    </div>
    <div className="mt-2 space-y-2 border-t border-[var(--dc-border)] pt-2">
      <button
        type="button"
        onClick={() => {
          onClose();
          onAddWorkspace?.();
        }}
        className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
      >
        <FolderPlus className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
        <span>选择本地文件夹...</span>
      </button>
      <div className="flex items-center gap-1.5 px-0.5">
        <input
          value={newFolderName}
          onChange={(e) => setNewFolderName(e.target.value)}
          onKeyDown={(e) => {
            if (isPlainEnter(e) && newFolderName.trim()) {
              e.preventDefault();
              onCreateWorkspace?.(newFolderName.trim());
              setNewFolderName("");
              onClose();
            }
          }}
          placeholder="新建文件夹名称并选中..."
          className="min-w-0 flex-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2.5 py-1 text-[12px] text-[var(--dc-text)] placeholder:text-[var(--dc-subtle)] outline-none focus:border-[var(--dc-brand)] focus:bg-[var(--dc-surface)]"
        />
        <button
          type="button"
          disabled={!newFolderName.trim()}
          onClick={() => {
            if (!newFolderName.trim()) return;
            onCreateWorkspace?.(newFolderName.trim());
            setNewFolderName("");
            onClose();
          }}
          className="shrink-0 rounded-lg bg-[var(--dc-text)] px-2.5 py-1 text-[11px] font-medium text-[var(--dc-bg)] hover:opacity-90 disabled:bg-[var(--dc-surface-2)] disabled:text-[var(--dc-subtle)] cursor-pointer"
        >
          新建
        </button>
      </div>
    </div>
  </div>
);

export const LocationBranchPanel: React.FC<{
  branches: string[];
  gitBranch?: string;
  newBranchName: string;
  setNewBranchName: (v: string) => void;
  creatingBranch: boolean;
  onBack: () => void;
  onCheckout: (branch: string) => void;
  onCreateBranch: () => void;
}> = ({
  branches,
  gitBranch,
  newBranchName,
  setNewBranchName,
  creatingBranch,
  onBack,
  onCheckout,
  onCreateBranch,
}) => (
  <div>
    <button
      type="button"
      onClick={onBack}
      className="mb-2 inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
    >
      <ChevronLeft className="h-3.5 w-3.5" />
      <span>切换或新建分支</span>
    </button>
    <div className="max-h-40 space-y-0.5 overflow-y-auto">
      {branches.length === 0 ? (
        <div className="px-2 py-2 text-[11.5px] text-[var(--dc-muted)]">暂无其他本地分支</div>
      ) : (
        branches.map((b) => (
          <button
            key={b}
            type="button"
            onClick={() => onCheckout(b)}
            className={`flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-left font-mono text-[12px] cursor-pointer ${
              b === gitBranch
                ? "bg-[var(--dc-active)] font-semibold text-[var(--dc-text)]"
                : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
            }`}
          >
            <span className="truncate">{b}</span>
            {b === gitBranch && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--dc-brand)]" />}
          </button>
        ))
      )}
    </div>
    <div className="mt-2 flex items-center gap-1.5 border-t border-[var(--dc-border)] pt-2">
      <input
        value={newBranchName}
        onChange={(e) => setNewBranchName(e.target.value)}
        onKeyDown={(e) => {
          if (isPlainEnter(e) && newBranchName.trim()) {
            e.preventDefault();
            onCreateBranch();
          }
        }}
        placeholder="新建分支名（如 feat/xxx）..."
        className="min-w-0 flex-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2.5 py-1 font-mono text-[11.5px] text-[var(--dc-text)] placeholder:text-[var(--dc-subtle)] outline-none focus:border-[var(--dc-brand)] focus:bg-[var(--dc-surface)]"
      />
      <button
        type="button"
        disabled={!newBranchName.trim() || creatingBranch}
        onClick={onCreateBranch}
        className="shrink-0 rounded-lg bg-[var(--dc-text)] px-2.5 py-1 text-[11px] font-medium text-[var(--dc-bg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
      >
        {creatingBranch ? "..." : "创建"}
      </button>
    </div>
  </div>
);
