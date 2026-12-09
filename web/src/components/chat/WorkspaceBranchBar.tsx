import React, { useEffect, useRef, useState } from "react";
import { isPlainEnter } from "../../lib/keyboard";
import { Check, ChevronDown, Folder, FolderPlus, GitBranch, Trash2 } from "lucide-react";
import type { WorkspaceEntry } from "../../types";

interface WorkspaceBranchBarProps {
  wsName: string;
  workspaceRoot: string;
  gitBranch?: string;
  workspaces: WorkspaceEntry[];
  isEmptyTimeline: boolean;
  onSwitchWorkspace?: (path: string) => void;
  onAddWorkspace?: () => void;
  onCreateWorkspace?: (name: string) => void;
  onQuickCommand: (cmd: string) => void;
  onError?: (msg: string) => void;
}

export const WorkspaceBranchBar: React.FC<WorkspaceBranchBarProps> = ({
  wsName,
  workspaceRoot,
  gitBranch,
  workspaces,
  isEmptyTimeline,
  onSwitchWorkspace,
  onAddWorkspace,
  onCreateWorkspace,
  onQuickCommand,
  onError,
}) => {
  const [showWsMenu, setShowWsMenu] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const wsMenuRef = useRef<HTMLDivElement>(null);

  const [showBranchMenu, setShowBranchMenu] = useState(false);
  const [branches, setBranches] = useState<string[]>([]);
  const [worktrees, setWorktrees] = useState<Array<{ path: string; head: string; branch: string; isMain: boolean }>>([]);
  const [newWorktreeName, setNewWorktreeName] = useState("");
  const [creatingWorktree, setCreatingWorktree] = useState(false);
  const branchMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showWsMenu) return;
    const onDown = (e: MouseEvent) => {
      if (wsMenuRef.current && !wsMenuRef.current.contains(e.target as Node)) setShowWsMenu(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowWsMenu(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [showWsMenu]);

  useEffect(() => {
    if (!showBranchMenu) return;
    const onDown = (e: MouseEvent) => {
      if (branchMenuRef.current && !branchMenuRef.current.contains(e.target as Node)) setShowBranchMenu(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowBranchMenu(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [showBranchMenu]);

  const openBranchPicker = async () => {
    const next = !showBranchMenu;
    setShowBranchMenu(next);
    if (next) {
      try {
        const [brRes, wtRes] = await Promise.all([
          fetch("/api/git-branches"),
          fetch("/api/git-worktrees"),
        ]);
        const brData = (await brRes.json()) as { branches?: string[] };
        setBranches(brData.branches ?? []);
        const wtData = (await wtRes.json()) as {
          worktrees?: Array<{ path: string; head: string; branch: string; isMain: boolean }>;
        };
        setWorktrees(wtData.worktrees ?? []);
      } catch {
        setBranches([]);
        setWorktrees([]);
      }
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
      const data = (await res.json()) as { ok?: boolean; path?: string; branch?: string; error?: string };
      if (!res.ok || !data.path) {
        onError?.(data.error || "创建 Worktree 失败");
        return;
      }
      setNewWorktreeName("");
      setShowBranchMenu(false);
      onSwitchWorkspace?.(data.path);
    } catch (err) {
      onError?.(`创建 Worktree 失败: ${(err as Error).message}`);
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
    } catch (err) {
      onError?.(`移除 Worktree 失败: ${(err as Error).message}`);
    }
  };

  const checkoutBranch = async (branch: string) => {
    setShowBranchMenu(false);
    if (branch === gitBranch) return;
    try {
      const res = await fetch("/api/git-checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch }),
      });
      if (res.ok) {
        onQuickCommand("/status");
      } else {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        onError?.(d.error || "切换分支失败");
      }
    } catch (err) {
      onError?.(`切换分支失败: ${(err as Error).message}`);
    }
  };

  return (
    <div className="relative mt-2 flex items-center justify-between px-1.5 text-[11.5px] text-zinc-400">
      <div className="flex items-center gap-2 min-w-0">
        <div ref={wsMenuRef} className="relative">
          <button
            type="button"
            onClick={() => setShowWsMenu((v) => !v)}
            title="选择项目目录或新建文件夹"
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 transition-colors cursor-pointer"
          >
            <Folder className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            <span className="max-w-[160px] truncate font-medium">{wsName}</span>
            <ChevronDown className="h-3 w-3 text-zinc-400" />
          </button>

          {showWsMenu && (
            <div
              className={`dc-pop absolute left-0 z-50 w-[300px] rounded-2xl border border-zinc-200/90 bg-white p-2.5 shadow-[0_14px_40px_rgba(0,0,0,0.12)] ${
                isEmptyTimeline ? "top-full mt-1.5" : "bottom-full mb-1.5"
              }`}
            >
              <div className="px-2 pb-1.5 text-[11.5px] font-medium text-zinc-400">运行位置</div>
              <div className="max-h-44 overflow-y-auto space-y-0.5">
                {workspaces.map((ws) => {
                  const isCur = ws.path.toLowerCase() === workspaceRoot.toLowerCase();
                  return (
                    <button
                      key={ws.path}
                      type="button"
                      onClick={() => {
                        setShowWsMenu(false);
                        if (!isCur) onSwitchWorkspace?.(ws.path);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] cursor-pointer ${
                        isCur ? "bg-zinc-100 font-medium text-zinc-900" : "text-zinc-700 hover:bg-zinc-50"
                      }`}
                    >
                      <span className="inline-flex min-w-0 items-center gap-2">
                        <Folder className={`h-3.5 w-3.5 shrink-0 ${isCur ? "text-blue-600" : "text-zinc-400"}`} />
                        <span className="truncate">{ws.name}</span>
                      </span>
                      {isCur && <Check className="h-3.5 w-3.5 shrink-0 text-blue-600" />}
                    </button>
                  );
                })}
              </div>

              <div className="my-2 border-t border-zinc-100 pt-2 space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowWsMenu(false);
                    onAddWorkspace?.();
                  }}
                  className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                >
                  <FolderPlus className="h-3.5 w-3.5 text-zinc-500" />
                  <span>选择本地文件夹...</span>
                </button>

                <div className="flex items-center gap-1.5 px-1">
                  <input
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    onKeyDown={(e) => {
                      if (isPlainEnter(e) && newFolderName.trim()) {
                        e.preventDefault();
                        onCreateWorkspace?.(newFolderName.trim());
                        setNewFolderName("");
                        setShowWsMenu(false);
                      }
                    }}
                    placeholder="新建文件夹名称并选中..."
                    className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-[#FAFAFA] px-2.5 py-1 text-[12px] text-zinc-800 outline-none focus:border-blue-500 focus:bg-white"
                  />
                  <button
                    type="button"
                    disabled={!newFolderName.trim()}
                    onClick={() => {
                      if (!newFolderName.trim()) return;
                      onCreateWorkspace?.(newFolderName.trim());
                      setNewFolderName("");
                      setShowWsMenu(false);
                    }}
                    className="shrink-0 rounded-lg bg-zinc-900 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-zinc-800 disabled:bg-zinc-200 disabled:text-zinc-400 cursor-pointer"
                  >
                    新建
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {gitBranch && (
          <>
            <span>/</span>
            <div ref={branchMenuRef} className="relative">
              <button
                onClick={() => void openBranchPicker()}
                title="点击切换本地 Git 分支"
                className="inline-flex items-center gap-1 rounded px-1 py-0.5 font-mono text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 cursor-pointer"
              >
                <GitBranch className="h-3 w-3 shrink-0" />
                <span>{gitBranch}</span>
                <ChevronDown className="h-3 w-3 text-zinc-400" />
              </button>
              {showBranchMenu && (
                <div className="absolute bottom-7 left-0 z-40 w-64 rounded-2xl border border-[var(--dc-border)] bg-white p-2 shadow-[var(--dc-shadow-lg)] text-[12px]">
                  <div className="px-2 pb-1 text-[10.5px] font-medium text-zinc-400">本地分支</div>
                  <div className="max-h-36 overflow-y-auto space-y-0.5">
                    {branches.length === 0 ? (
                      <div className="px-2 py-1 text-zinc-400">暂无其他分支</div>
                    ) : (
                      branches.map((b) => (
                        <button
                          key={b}
                          onClick={() => void checkoutBranch(b)}
                          className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left font-mono cursor-pointer ${
                            b === gitBranch
                              ? "bg-zinc-100 font-semibold text-zinc-900"
                              : "text-zinc-600 hover:bg-zinc-50"
                          }`}
                        >
                          <span className="truncate">{b}</span>
                          {b === gitBranch && <Check className="h-3 w-3 shrink-0 text-blue-600" />}
                        </button>
                      ))
                    )}
                  </div>

                  <div className="my-2 border-t border-zinc-100 pt-2">
                    <div className="px-2 pb-1 text-[10.5px] font-medium text-zinc-400">
                      独立 Worktree 工作树
                    </div>
                    {worktrees.length > 0 && (
                      <div className="mb-2 max-h-28 overflow-y-auto space-y-0.5">
                        {worktrees.map((wt) => {
                          const isCur = wt.path.toLowerCase() === workspaceRoot.toLowerCase();
                          return (
                            <div
                              key={wt.path}
                              className={`group flex items-center justify-between gap-1 rounded-lg px-2 py-1 ${
                                isCur ? "bg-blue-50/70 text-blue-900" : "hover:bg-zinc-50 text-zinc-700"
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setShowBranchMenu(false);
                                  if (!isCur) onSwitchWorkspace?.(wt.path);
                                }}
                                className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
                                title={wt.path}
                              >
                                <span className="truncate font-mono text-[11.5px]">{wt.branch}</span>
                                {wt.isMain && (
                                  <span className="shrink-0 rounded bg-zinc-100 px-1 py-0.2 text-[9.5px] text-zinc-500">
                                    主树
                                  </span>
                                )}
                              </button>
                              {!wt.isMain && !isCur && (
                                <button
                                  type="button"
                                  onClick={() => void removeWorktree(wt.path)}
                                  title="清理此 Worktree"
                                  className="rounded p-0.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <div className="flex items-center gap-1 px-1">
                      <input
                        value={newWorktreeName}
                        onChange={(e) => setNewWorktreeName(e.target.value)}
                        onKeyDown={(e) => {
                          if (isPlainEnter(e)) {
                            e.preventDefault();
                            void createWorktree();
                          }
                        }}
                        placeholder="隔离分支名（可选）..."
                        className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-[#FAFAFA] px-2 py-1 text-[11.5px] text-zinc-800 outline-none focus:border-blue-500 focus:bg-white"
                      />
                      <button
                        type="button"
                        disabled={creatingWorktree}
                        onClick={() => void createWorktree()}
                        className="shrink-0 rounded-lg bg-zinc-900 px-2 py-1 text-[11px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
                      >
                        {creatingWorktree ? "..." : "新建"}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
