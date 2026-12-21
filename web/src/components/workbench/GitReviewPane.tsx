import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  Columns2,
  GitBranch,
  History,
  Loader2,
  Plus,
  RefreshCw,
  Rows2,
  Wand2,
} from "lucide-react";
import type { AppState, GitChange } from "../../types";
import { chatStore } from "../../stores/chatStore";
import { Dropdown } from "../Dropdown";
import { DiffView } from "../MarkdownView";
import { ConfirmModal, InlineFeedbackBanner } from "../ui/ConfirmModal";
import { GitCommitHistoryList, GitStagedFileLists, type GitCommitItem } from "./GitChangeList";

interface GitReviewPaneProps {
  isGitRepo: boolean;
  gitChanges: GitChange[];
  reviewDiffs: Array<{ path: string; status: string; diff: string }>;
  reviewLoading: boolean;
  onRefresh: () => Promise<void>;
}

/**
 * Full-featured Git Review, Branch, Stash & Commit workbench pane.
 * Uses pure `--dc-*` semantic tokens (light/dark native), separates Staged vs Unstaged files,
 * prevents silent `git add -A`, and uses ConfirmModal before destructive discards.
 */
export const GitReviewPane: React.FC<GitReviewPaneProps> = ({
  isGitRepo,
  gitChanges,
  reviewDiffs,
  reviewLoading,
  onRefresh,
}) => {
  const [subTab, setSubTab] = useState<"changes" | "history">("changes");
  const [reviewLayout, setReviewLayout] = useState<"inline" | "split">("inline");
  const [selectedReviewPath, setSelectedReviewPath] = useState<string | null>(null);
  const [commitMsg, setCommitMsg] = useState("");
  const [stageAllOnCommit, setStageAllOnCommit] = useState(false);
  const [generatingCommit, setGeneratingCommit] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [discardTarget, setDiscardTarget] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "error" | "success"; text: string } | null>(null);

  // Branch, staged set & commit history state loaded from /api/git/log
  const [currentBranch, setCurrentBranch] = useState("");
  const [branches, setBranches] = useState<string[]>([]);
  const [stagedSet, setStagedSet] = useState<Set<string>>(() => new Set());
  const [commits, setCommits] = useState<GitCommitItem[]>([]);
  const [creatingBranch, setCreatingBranch] = useState(false);
  const [newBranchName, setNewBranchName] = useState("");
  const [branchBusy, setBranchBusy] = useState(false);
  const [initingGit, setInitingGit] = useState(false);

  const loadGitMeta = useCallback(async () => {
    if (!isGitRepo) return;
    try {
      const res = await fetch("/api/git/log?limit=20");
      if (!res.ok) return;
      const data = (await res.json()) as {
        currentBranch?: string;
        branches?: string[];
        stagedPaths?: string[];
        commits?: GitCommitItem[];
      };
      setCurrentBranch(data.currentBranch ?? "");
      setBranches(Array.isArray(data.branches) ? data.branches : []);
      setStagedSet(new Set(Array.isArray(data.stagedPaths) ? data.stagedPaths : []));
      setCommits(Array.isArray(data.commits) ? data.commits : []);
    } catch {
      // ignore transient errors
    }
  }, [isGitRepo]);

  useEffect(() => {
    void loadGitMeta();
  }, [loadGitMeta, gitChanges.length]);

  const refreshAll = async () => {
    await onRefresh();
    await loadGitMeta();
  };

  const stagedChanges = useMemo(
    () => gitChanges.filter((c) => stagedSet.has(c.path)),
    [gitChanges, stagedSet],
  );
  const unstagedChanges = useMemo(
    () => gitChanges.filter((c) => !stagedSet.has(c.path)),
    [gitChanges, stagedSet],
  );

  const runGitFileAction = async (action: "stage" | "unstage" | "discard", relPath?: string, all = false) => {
    setFeedback(null);
    if (action === "discard") setDiscarding(true);
    try {
      const res = await fetch(`/api/git/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(all ? { all: true } : { path: relPath }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        setFeedback({ tone: "error", text: d.error || "Git 操作失败" });
        return;
      }
      if (action === "discard") {
        setDiscardTarget(null);
        if (selectedReviewPath === relPath) setSelectedReviewPath(null);
      }
      await refreshAll();
    } catch (err) {
      setFeedback({ tone: "error", text: `Git 操作失败: ${(err as Error).message}` });
    } finally {
      if (action === "discard") setDiscarding(false);
    }
  };

  const switchBranch = async (branch: string) => {
    if (!branch || branch === currentBranch || branchBusy) return;
    setBranchBusy(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/git-checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; state?: AppState; error?: string };
      if (!res.ok) {
        setFeedback({ tone: "error", text: data.error || "切换分支失败" });
        return;
      }
      if (data.state) chatStore.applyAuthoritativeState(data.state);
      window.dispatchEvent(new Event("dc-workspaces-refresh"));
      setFeedback({ tone: "success", text: `已切换到分支 ${branch}` });
      await refreshAll();
    } catch (err) {
      setFeedback({ tone: "error", text: `切换分支失败: ${(err as Error).message}` });
    } finally {
      setBranchBusy(false);
    }
  };

  const createBranch = async () => {
    const name = newBranchName.trim();
    if (!name || branchBusy) return;
    setBranchBusy(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/git-branch/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch: name }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; state?: AppState; error?: string };
      if (!res.ok) {
        setFeedback({ tone: "error", text: data.error || "创建分支失败" });
        return;
      }
      if (data.state) chatStore.applyAuthoritativeState(data.state);
      window.dispatchEvent(new Event("dc-workspaces-refresh"));
      setNewBranchName("");
      setCreatingBranch(false);
      setFeedback({ tone: "success", text: `已创建并切换到分支 ${name}` });
      await refreshAll();
    } catch (err) {
      setFeedback({ tone: "error", text: `创建分支失败: ${(err as Error).message}` });
    } finally {
      setBranchBusy(false);
    }
  };

  const initGitRepo = async () => {
    if (initingGit) return;
    setInitingGit(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/git/init", { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; state?: AppState; error?: string };
      if (!res.ok || !data.ok) {
        setFeedback({ tone: "error", text: data.error || "初始化 Git 失败" });
        return;
      }
      if (data.state) chatStore.applyAuthoritativeState(data.state);
      window.dispatchEvent(new Event("dc-workspaces-refresh"));
      setFeedback({ tone: "success", text: "已初始化 Git 仓库" });
      await refreshAll();
    } catch (err) {
      setFeedback({ tone: "error", text: `初始化 Git 失败: ${(err as Error).message}` });
    } finally {
      setInitingGit(false);
    }
  };

  const runStash = async (action: "push" | "pop") => {
    setFeedback(null);
    try {
      const res = await fetch("/api/git/stash", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json().catch(() => ({}))) as { output?: string; error?: string };
      if (!res.ok) {
        setFeedback({ tone: "error", text: data.error || "Stash 操作失败" });
        return;
      }
      setFeedback({
        tone: "success",
        text: action === "push" ? "已暂存当前改动到 Stash" : "已弹出最近一条 Stash",
      });
      await refreshAll();
    } catch (err) {
      setFeedback({ tone: "error", text: `Stash 操作失败: ${(err as Error).message}` });
    }
  };

  const generateCommitMessage = async () => {
    if (generatingCommit) return;
    setFeedback(null);
    setGeneratingCommit(true);
    try {
      const res = await fetch("/api/git/generate-commit", { method: "POST" });
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok || !data.message) {
        setFeedback({ tone: "error", text: data.error || "生成提交信息失败" });
        return;
      }
      setCommitMsg(data.message);
    } catch (err) {
      setFeedback({ tone: "error", text: `生成失败: ${(err as Error).message}` });
    } finally {
      setGeneratingCommit(false);
    }
  };

  const submitGitCommit = async () => {
    const msg = commitMsg.trim();
    if (!msg || committing) return;
    setFeedback(null);
    setCommitting(true);
    try {
      const res = await fetch("/api/git/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: msg, stageAll: stageAllOnCommit }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setFeedback({ tone: "error", text: data.error || "提交失败" });
        return;
      }
      setCommitMsg("");
      setSelectedReviewPath(null);
      setFeedback({ tone: "success", text: "已提交到本地仓库" });
      await refreshAll();
    } catch (err) {
      setFeedback({ tone: "error", text: `提交失败: ${(err as Error).message}` });
    } finally {
      setCommitting(false);
    }
  };

  const branchOptions = useMemo(
    () => branches.map((b) => ({ value: b, label: b })),
    [branches],
  );

  return (
    <div className="flex h-full flex-col bg-[var(--dc-bg)]">
      {/* Top Toolbar: Branch + Sub-Tabs + Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-border)] px-3 py-2 text-[12px]">
        <div className="flex min-w-0 items-center gap-1.5">
          {isGitRepo && currentBranch && (
            <div className="flex items-center gap-1">
              <Dropdown
                value={currentBranch}
                options={branchOptions.length > 0 ? branchOptions : [{ value: currentBranch, label: currentBranch }]}
                onChange={(b) => void switchBranch(b)}
                disabled={branchBusy}
                searchable={branches.length > 6}
                maxWidthClass="max-w-[150px]"
                triggerPrefix={<GitBranch className="h-3.5 w-3.5 text-[var(--dc-ok)]" />}
                triggerClassName="rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2 py-1 text-[12px] font-medium text-[var(--dc-text)] hover:border-[var(--dc-border-strong)]"
              />
              <button
                type="button"
                onClick={() => setCreatingBranch((v) => !v)}
                title="新建分支"
                className="rounded-md p-1 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <div className="inline-flex rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setSubTab("changes")}
              className={`rounded-md px-2 py-0.5 transition-colors cursor-pointer ${
                subTab === "changes"
                  ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-[var(--dc-shadow-sm)]"
                  : "text-[var(--dc-muted)] hover:text-[var(--dc-text)]"
              }`}
            >
              变更 ({gitChanges.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab("history")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 transition-colors cursor-pointer ${
                subTab === "history"
                  ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-[var(--dc-shadow-sm)]"
                  : "text-[var(--dc-muted)] hover:text-[var(--dc-text)]"
              }`}
            >
              <History className="h-3 w-3" />
              <span>历史 ({commits.length})</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1">
          {isGitRepo && (
            <>
              <button
                type="button"
                onClick={() => void runStash("push")}
                disabled={gitChanges.length === 0}
                title="暂存当前改动到 Stash"
                className="rounded-md p-1.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] disabled:opacity-40 cursor-pointer"
              >
                <Archive className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void runStash("pop")}
                title="弹出最近一条 Stash"
                className="rounded-md p-1.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
              >
                <ArchiveRestore className="h-3.5 w-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setReviewLayout("inline")}
            title="行内视图"
            className={`rounded-md p-1.5 cursor-pointer ${
              reviewLayout === "inline"
                ? "bg-[var(--dc-active)] text-[var(--dc-text)]"
                : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)]"
            }`}
          >
            <Rows2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setReviewLayout("split")}
            title="分栏对比视图"
            className={`rounded-md p-1.5 cursor-pointer ${
              reviewLayout === "split"
                ? "bg-[var(--dc-active)] text-[var(--dc-text)]"
                : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)]"
            }`}
          >
            <Columns2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void refreshAll()}
            title="刷新改动"
            className="rounded-md p-1.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${reviewLoading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Inline New Branch Creator */}
      {creatingBranch && (
        <div className="flex items-center gap-1.5 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-2">
          <input
            autoFocus
            value={newBranchName}
            onChange={(e) => setNewBranchName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void createBranch();
              if (e.key === "Escape") setCreatingBranch(false);
            }}
            placeholder="输入新分支名（例如 feat/auth）..."
            className="min-w-0 flex-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 font-mono text-[12px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-brand-border)]"
          />
          <button
            type="button"
            disabled={!newBranchName.trim() || branchBusy}
            onClick={() => void createBranch()}
            className="rounded-lg bg-[var(--dc-brand)] px-2.5 py-1 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-40 cursor-pointer"
          >
            创建并切换
          </button>
        </div>
      )}

      {feedback && (
        <div className="px-3 pt-2.5">
          <InlineFeedbackBanner
            message={feedback.text}
            tone={feedback.tone}
            onDismiss={() => setFeedback(null)}
          />
        </div>
      )}

      {subTab === "history" ? (
        <GitCommitHistoryList isGitRepo={isGitRepo} commits={commits} />
      ) : (
        <>
          {isGitRepo && gitChanges.length > 0 && (
            <div className="border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-2.5 space-y-2">
              <div className="flex items-center gap-1.5">
                <input
                  value={commitMsg}
                  onChange={(e) => setCommitMsg(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      void submitGitCommit();
                    }
                  }}
                  placeholder="输入 Commit 信息（Ctrl+Enter 提交）..."
                  className="min-w-0 flex-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1.5 text-[12px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-brand-border)]"
                />
                <button
                  type="button"
                  onClick={() => void generateCommitMessage()}
                  disabled={generatingCommit}
                  title="AI 根据当前 Diff 生成规范 Commit 信息"
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] disabled:opacity-50 cursor-pointer"
                >
                  {generatingCommit ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Wand2 className="h-3.5 w-3.5 text-[var(--dc-brand)]" />
                  )}
                  <span>AI 生成</span>
                </button>
                <button
                  type="button"
                  onClick={() => void submitGitCommit()}
                  disabled={!commitMsg.trim() || committing}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--dc-accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-40 cursor-pointer"
                >
                  {committing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  <span>提交{stagedChanges.length > 0 ? ` (${stagedChanges.length})` : ""}</span>
                </button>
              </div>

              {stagedChanges.length === 0 && (
                <label className="flex items-center gap-1.5 text-[11px] text-[var(--dc-muted)] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={stageAllOnCommit}
                    onChange={(e) => setStageAllOnCommit(e.target.checked)}
                    className="rounded accent-[var(--dc-brand)]"
                  />
                  <span>暂存区为空时允许自动暂存全部安全文件（默认关闭，防误提交敏感/未追踪文件）</span>
                </label>
              )}

              <GitStagedFileLists
                stagedChanges={stagedChanges}
                unstagedChanges={unstagedChanges}
                selectedPath={selectedReviewPath}
                onSelectPath={setSelectedReviewPath}
                onStage={(p, all) => void runGitFileAction("stage", p, Boolean(all))}
                onUnstage={(p, all) => void runGitFileAction("unstage", p, Boolean(all))}
                onRequestDiscard={setDiscardTarget}
              />
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
            {reviewLoading ? (
              <div className="flex items-center justify-center py-20 text-[var(--dc-muted)]">
                <Loader2 className="h-5 w-5 animate-spin" />
              </div>
            ) : !isGitRepo ? (
              <div className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-6 text-center space-y-2.5">
                <div className="text-[12.5px] text-[var(--dc-muted)]">当前工作区尚未初始化 Git 仓库</div>
                <button
                  type="button"
                  disabled={initingGit}
                  onClick={() => void initGitRepo()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--dc-text)] px-3 py-1.5 text-[12px] font-medium text-[var(--dc-bg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {initingGit ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitBranch className="h-3.5 w-3.5" />}
                  <span>初始化 Git 仓库</span>
                </button>
              </div>
            ) : reviewDiffs.length === 0 ? (
              <div className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-6 text-center text-[12px] text-[var(--dc-muted)]">
                工作区干净，暂无未提交改动
              </div>
            ) : (
              reviewDiffs
                .filter((item) => !selectedReviewPath || item.path === selectedReviewPath)
                .map((item) => (
                  <DiffView
                    key={item.path}
                    diff={item.diff}
                    filePath={item.path}
                    maxLines={400}
                    viewMode={reviewLayout}
                  />
                ))
            )}
          </div>
        </>
      )}

      <ConfirmModal
        open={Boolean(discardTarget)}
        title="撤销未提交修改?"
        confirmLabel={discarding ? "撤销中..." : "确认撤销"}
        cancelLabel="取消"
        variant="danger"
        busy={discarding}
        onCancel={() => setDiscardTarget(null)}
        onConfirm={() => {
          if (discardTarget) void runGitFileAction("discard", discardTarget);
        }}
      >
        <p className="text-[13px] leading-relaxed text-[var(--dc-text-2)]">
          此操作将永久丢弃以下文件的本地未提交更改，且无法撤销：
        </p>
        {discardTarget && (
          <div className="mt-3 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-2 font-mono text-[12px] text-[var(--dc-text)] break-all">
            {discardTarget}
          </div>
        )}
      </ConfirmModal>
    </div>
  );
};
