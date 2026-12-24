import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isPlainEnter } from "../../lib/keyboard";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderGit2,
  GitBranch,
  GitFork,
  GitMerge,
  Loader2,
  Plus,
  Trash2,
} from "lucide-react";
import type { AppState, WorkspaceEntry } from "../../types";
import { chatStore } from "../../stores/chatStore";
import { LocationBranchPanel, LocationDirPanel } from "./LocationSubPanels";

interface WorkspaceBranchBarProps {
  wsName: string;
  workspaceRoot: string;
  gitBranch?: string;
  isWorktree?: boolean;
  workspaces: WorkspaceEntry[];
  isEmptyTimeline: boolean;
  onSwitchWorkspace?: (path: string) => void;
  onAddWorkspace?: () => void;
  onCreateWorkspace?: (name: string) => void;
  onQuickCommand: (cmd: string) => void;
  onError?: (msg: string) => void;
  rightSlot?: React.ReactNode;
}

interface WorktreeEntry {
  path: string;
  head: string;
  branch: string;
  isMain: boolean;
}

export const WorkspaceBranchBar: React.FC<WorkspaceBranchBarProps> = ({
  wsName,
  workspaceRoot,
  gitBranch,
  isWorktree = false,
  workspaces,
  isEmptyTimeline,
  onSwitchWorkspace,
  onAddWorkspace,
  onCreateWorkspace,
  onQuickCommand,
  onError,
  rightSlot,
}) => {
  const [open, setOpen] = useState(false);
  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties>({});
  const [panel, setPanel] = useState<"main" | "dir" | "branch">("main");
  const [showWorktreeCreator, setShowWorktreeCreator] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [branches, setBranches] = useState<string[]>([]);
  const [newBranchName, setNewBranchName] = useState("");
  const [creatingBranch, setCreatingBranch] = useState(false);
  const [worktrees, setWorktrees] = useState<WorktreeEntry[]>([]);
  const [newWorktreeName, setNewWorktreeName] = useState("");
  const [creatingWorktree, setCreatingWorktree] = useState(false);
  const [mergingWorktree, setMergingWorktree] = useState(false);
  const [initingGit, setInitingGit] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const computePopoverStyle = (): React.CSSProperties => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return { left: 16, bottom: 72 };
    const width = 340;
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const preferUp = !isEmptyTimeline || (spaceBelow < 380 && spaceAbove >= spaceBelow);
    if (preferUp) {
      return {
        left,
        bottom: Math.max(12, window.innerHeight - rect.top + 6),
        maxHeight: Math.max(200, Math.min(480, spaceAbove - 8)),
      };
    }
    return {
      left,
      top: Math.max(12, rect.bottom + 6),
      maxHeight: Math.max(200, Math.min(480, spaceBelow - 8)),
    };
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onResize = () => setPopoverStyle(computePopoverStyle());
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [open, isEmptyTimeline]);

  const loadGitData = async () => {
    try {
      const [brRes, wtRes] = await Promise.all([fetch("/api/git-branches"), fetch("/api/git-worktrees")]);
      const brData = (await brRes.json()) as { branches?: string[] };
      const wtData = (await wtRes.json()) as { worktrees?: WorktreeEntry[] };
      setBranches(brData.branches ?? []);
      setWorktrees(wtData.worktrees ?? []);
    } catch {
      setBranches([]);
      setWorktrees([]);
    }
  };

  const openPopover = (initialPanel: "main" | "dir" | "branch" = "main") => {
    if (open && panel === initialPanel) {
      setOpen(false);
      return;
    }
    setPopoverStyle(computePopoverStyle());
    setPanel(initialPanel);
    setShowWorktreeCreator(false);
    setOpen(true);
    if (gitBranch) void loadGitData();
  };

  const initGitRepo = async () => {
    if (initingGit) return;
    setInitingGit(true);
    try {
      const res = await fetch("/api/git/init", { method: "POST" });
      const data = (await res.json()) as { ok?: boolean; state?: AppState; error?: string };
      if (!res.ok || !data.ok) {
        onError?.(data.error || "初始化 Git 仓库失败");
        return;
      }
      if (data.state) chatStore.applyAuthoritativeState(data.state);
      window.dispatchEvent(new Event("dc-workspaces-refresh"));
      await loadGitData();
      setOpen(false);
    } catch (err) {
      onError?.(`初始化 Git 仓库失败: ${(err as Error).message}`);
    } finally {
      setInitingGit(false);
    }
  };

  const checkoutBranch = async (branch: string) => {
    if (branch === gitBranch) {
      setOpen(false);
      return;
    }
    try {
      const res = await fetch("/api/git-checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; state?: AppState; error?: string };
      if (!res.ok) {
        onError?.(data.error || "切换分支失败");
        return;
      }
      if (data.state) chatStore.applyAuthoritativeState(data.state);
      else onQuickCommand("/status");
      window.dispatchEvent(new Event("dc-workspaces-refresh"));
      setOpen(false);
    } catch (err) {
      onError?.(`切换分支失败: ${(err as Error).message}`);
    }
  };

  const createBranch = async () => {
    const clean = newBranchName.trim();
    if (!clean || creatingBranch) return;
    setCreatingBranch(true);
    try {
      const res = await fetch("/api/git-branch/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch: clean }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; state?: AppState; error?: string };
      if (!res.ok) {
        onError?.(data.error || "创建分支失败");
        return;
      }
      if (data.state) chatStore.applyAuthoritativeState(data.state);
      window.dispatchEvent(new Event("dc-workspaces-refresh"));
      setNewBranchName("");
      setOpen(false);
    } catch (err) {
      onError?.(`创建分支失败: ${(err as Error).message}`);
    } finally {
      setCreatingBranch(false);
    }
  };

  const createWorktree = async () => {
    if (creatingWorktree) return;
    setCreatingWorktree(true);
    try {
      const res = await fetch("/api/git-worktrees/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newWorktreeName.trim() }),
      });
      const data = (await res.json()) as { ok?: boolean; path?: string; error?: string };
      if (!res.ok || !data.path) {
        onError?.(data.error || "创建独立工作树失败");
        return;
      }
      setNewWorktreeName("");
      setOpen(false);
      onSwitchWorkspace?.(data.path);
    } catch (err) {
      onError?.(`创建独立工作树失败: ${(err as Error).message}`);
    } finally {
      setCreatingWorktree(false);
    }
  };

  const removeWorktree = async (wtPath: string) => {
    try {
      const res = await fetch("/api/git-worktrees/remove", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: wtPath }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        onError?.(data.error || "移除 Worktree 失败");
        return;
      }
      setWorktrees((prev) => prev.filter((w) => w.path !== wtPath));
      window.dispatchEvent(new Event("dc-workspaces-refresh"));
    } catch (err) {
      onError?.(`移除 Worktree 失败: ${(err as Error).message}`);
    }
  };

  const mergeWorktreeToMain = async () => {
    if (mergingWorktree) return;
    setMergingWorktree(true);
    try {
      const res = await fetch("/api/git-worktrees/merge", { method: "POST" });
      const data = (await res.json()) as { ok?: boolean; mainPath?: string; error?: string };
      if (!res.ok || !data.ok) {
        onError?.(data.error || "合并回主分支失败");
        return;
      }
      setOpen(false);
      window.dispatchEvent(new Event("dc-workspaces-refresh"));
      if (data.mainPath) onSwitchWorkspace?.(data.mainPath);
    } catch (err) {
      onError?.(`合并回主分支失败: ${(err as Error).message}`);
    } finally {
      setMergingWorktree(false);
    }
  };

  const mainWorktree = worktrees.find((w) => w.isMain);
  const isolatedWorktrees = worktrees.filter((w) => !w.isMain);

  return (
    <div className="relative mt-2 flex items-center justify-between px-1.5 text-[12px] text-[var(--dc-muted)]">
      <div ref={rootRef} className="relative flex min-w-0 items-center gap-1">
        <button
          type="button"
          onClick={() => openPopover("main")}
          title="查看运行位置、切换目录或分支"
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
        >
          <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--dc-subtle)]" />
          <span className="max-w-[160px] truncate font-medium">{wsName}</span>
        </button>

        <span className="text-[var(--dc-subtle)]">/</span>

        {gitBranch ? (
          <button
            type="button"
            onClick={() => openPopover("main")}
            title="运行位置、分支与独立工作树"
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
          >
            {isWorktree ? (
              <GitFork className="h-3.5 w-3.5 shrink-0 text-[var(--dc-brand)]" />
            ) : (
              <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--dc-subtle)]" />
            )}
            <span className="max-w-[140px] truncate">{gitBranch}</span>
            <ChevronDown className="h-3 w-3 text-[var(--dc-subtle)]" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => openPopover("main")}
            title="当前目录尚未初始化 Git 仓库"
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
          >
            <GitBranch className="h-3 w-3 shrink-0 text-[var(--dc-subtle)]" />
            <span>未初始化 Git</span>
            <ChevronDown className="h-3 w-3 text-[var(--dc-subtle)]" />
          </button>
        )}

        {open &&
          createPortal(
            <div
              ref={popoverRef}
              style={popoverStyle}
              className="dc-pop fixed z-[95] w-[340px] overflow-y-auto rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-3 shadow-[var(--dc-shadow-popover)]"
            >
            {panel === "main" && (
              <div>
                <div className="px-1.5 pb-2 text-[11.5px] font-medium text-[var(--dc-muted)]">运行位置</div>

                <div className="space-y-0.5">
                  <button
                    type="button"
                    onClick={() => setPanel("dir")}
                    className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left hover:bg-[var(--dc-hover)] transition-colors cursor-pointer"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <FolderGit2 className="h-4 w-4 shrink-0 text-[var(--dc-text-2)]" />
                      <span className="min-w-0">
                        <span className="block text-[13px] font-medium text-[var(--dc-text)]">目录</span>
                        <span className="block truncate text-[12px] text-[var(--dc-muted)]">{wsName}</span>
                      </span>
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--dc-subtle)]" />
                  </button>

                  {gitBranch ? (
                    <button
                      type="button"
                      onClick={() => setPanel("branch")}
                      className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left hover:bg-[var(--dc-hover)] transition-colors cursor-pointer"
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <GitBranch className="h-4 w-4 shrink-0 text-[var(--dc-text-2)]" />
                        <span className="min-w-0">
                          <span className="block text-[13px] font-medium text-[var(--dc-text)]">分支</span>
                          <span className="block truncate text-[12px] text-[var(--dc-muted)]">
                            {gitBranch} · 当前分支
                          </span>
                        </span>
                      </span>
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--dc-subtle)]" />
                    </button>
                  ) : (
                    <div className="flex items-center justify-between gap-2 px-2 py-2.5">
                      <span className="flex min-w-0 items-center gap-2.5">
                        <GitBranch className="h-4 w-4 shrink-0 text-[var(--dc-subtle)]" />
                        <span className="min-w-0">
                          <span className="block text-[12.5px] font-medium text-[var(--dc-text)]">Git 版本控制</span>
                          <span className="block text-[11px] text-[var(--dc-muted)]">当前目录尚无 .git 仓库</span>
                        </span>
                      </span>
                      <button
                        type="button"
                        disabled={initingGit}
                        onClick={() => void initGitRepo()}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--dc-text)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-bg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        {initingGit ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
                        <span>初始化 Git</span>
                      </button>
                    </div>
                  )}
                </div>

                {gitBranch && (
                  <div className="mt-2.5 space-y-2 border-t border-[var(--dc-border)] pt-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setShowWorktreeCreator(false);
                        if (isWorktree && mainWorktree) {
                          setOpen(false);
                          onSwitchWorkspace?.(mainWorktree.path);
                        }
                      }}
                      className={`flex w-full items-start gap-2.5 rounded-xl border p-2.5 text-left transition-colors cursor-pointer ${
                        !isWorktree && !showWorktreeCreator
                          ? "border-[1.5px] border-[var(--dc-brand)] bg-[var(--dc-brand-soft)]/60"
                          : "border-[var(--dc-border)] hover:bg-[var(--dc-hover)]"
                      }`}
                    >
                      <span
                        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                          !isWorktree && !showWorktreeCreator
                            ? "border-[var(--dc-brand)] bg-[var(--dc-brand)]"
                            : "border-[var(--dc-border-strong)]"
                        }`}
                      >
                        {!isWorktree && !showWorktreeCreator && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[13px] font-medium text-[var(--dc-text)]">当前工作树</span>
                        <span className="mt-0.5 block text-[11.5px] leading-relaxed text-[var(--dc-muted)]">
                          直接在项目目录中工作，改动立即出现在 {mainWorktree?.branch || gitBranch} 上。
                        </span>
                      </span>
                    </button>

                    <div
                      className={`rounded-xl border transition-colors ${
                        isWorktree || showWorktreeCreator
                          ? "border-[1.5px] border-[var(--dc-brand)] bg-[var(--dc-brand-soft)]/60"
                          : "border-[var(--dc-border)] hover:bg-[var(--dc-hover)]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setShowWorktreeCreator((v) => !v)}
                        className="flex w-full items-start gap-2.5 p-2.5 text-left cursor-pointer"
                      >
                        <span
                          className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                            isWorktree || showWorktreeCreator
                              ? "border-[var(--dc-brand)] bg-[var(--dc-brand)]"
                              : "border-[var(--dc-border-strong)]"
                          }`}
                        >
                          {(isWorktree || showWorktreeCreator) && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                        </span>
                        <span className="min-w-0">
                          <span className="block text-[13px] font-medium text-[var(--dc-text)]">独立工作树</span>
                          <span className="mt-0.5 block text-[11.5px] leading-relaxed text-[var(--dc-muted)]">
                            为本会话创建隔离 worktree，安全实验，合并前不影响 {mainWorktree?.branch || gitBranch}。
                          </span>
                        </span>
                      </button>

                      {(showWorktreeCreator || isWorktree) && (
                        <div className="space-y-2 border-t border-[var(--dc-border)]/70 px-2.5 pb-2.5 pt-2">
                          {isWorktree && (
                            <button
                              type="button"
                              disabled={mergingWorktree}
                              onClick={() => void mergeWorktreeToMain()}
                              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--dc-brand)] px-2.5 py-1.5 text-[11.5px] font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                            >
                              {mergingWorktree ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitMerge className="h-3.5 w-3.5" />}
                              <span>{mergingWorktree ? "正在合并回主分支..." : `将 ${gitBranch} 合并回主分支 (${mainWorktree?.branch || "主分支"})`}</span>
                            </button>
                          )}
                          {isolatedWorktrees.length > 0 && (
                            <div className="max-h-24 space-y-1 overflow-y-auto">
                              {isolatedWorktrees.map((wt) => {
                                const isCur = wt.path.toLowerCase() === workspaceRoot.toLowerCase();
                                return (
                                  <div
                                    key={wt.path}
                                    className={`flex items-center justify-between gap-1 rounded-lg px-2 py-1 text-[11.5px] ${
                                      isCur ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-brand-ink)]" : "hover:bg-[var(--dc-surface)]/80 text-[var(--dc-text-2)]"
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpen(false);
                                        if (!isCur) onSwitchWorkspace?.(wt.path);
                                      }}
                                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
                                      title={wt.path}
                                    >
                                      <GitFork className="h-3 w-3 shrink-0 text-[var(--dc-muted)]" />
                                      <span className="truncate font-mono">{wt.branch}</span>
                                    </button>
                                    {!isCur && (
                                      <button
                                        type="button"
                                        onClick={() => void removeWorktree(wt.path)}
                                        title="清理此 Worktree"
                                        className="rounded p-0.5 text-[var(--dc-subtle)] hover:bg-[var(--dc-er-soft)] hover:text-[var(--dc-er)] cursor-pointer"
                                      >
                                        <Trash2 className="h-3 w-3" />
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                          <div className="flex items-center gap-1.5">
                            <input
                              value={newWorktreeName}
                              onChange={(e) => setNewWorktreeName(e.target.value)}
                              onKeyDown={(e) => {
                                if (isPlainEnter(e)) {
                                  e.preventDefault();
                                  void createWorktree();
                                }
                              }}
                              placeholder="隔离分支名（留空自动生成）..."
                              className="min-w-0 flex-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2 py-1 text-[11.5px] text-[var(--dc-text)] placeholder:text-[var(--dc-subtle)] outline-none focus:border-[var(--dc-brand)]"
                            />
                            <button
                              type="button"
                              disabled={creatingWorktree}
                              onClick={() => void createWorktree()}
                              className="shrink-0 rounded-lg bg-[var(--dc-text)] px-2.5 py-1 text-[11px] font-medium text-[var(--dc-bg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                            >
                              {creatingWorktree ? "创建中..." : "创建并进入"}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {panel === "dir" && (
              <LocationDirPanel
                workspaces={workspaces}
                workspaceRoot={workspaceRoot}
                newFolderName={newFolderName}
                setNewFolderName={setNewFolderName}
                onBack={() => setPanel("main")}
                onClose={() => setOpen(false)}
                onSwitchWorkspace={onSwitchWorkspace}
                onAddWorkspace={onAddWorkspace}
                onCreateWorkspace={onCreateWorkspace}
              />
            )}

            {panel === "branch" && (
              <LocationBranchPanel
                branches={branches}
                gitBranch={gitBranch}
                newBranchName={newBranchName}
                setNewBranchName={setNewBranchName}
                creatingBranch={creatingBranch}
                onBack={() => setPanel("main")}
                onCheckout={(b) => void checkoutBranch(b)}
                onCreateBranch={() => void createBranch()}
              />
            )}
          </div>,
            document.body,
          )}
      </div>
      {rightSlot}
    </div>
  );
};
