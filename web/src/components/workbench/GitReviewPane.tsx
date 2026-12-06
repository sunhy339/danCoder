import React, { useState } from "react";
import { Columns2, GitBranch, Loader2, Plus, RefreshCw, Rows2, Undo2, Wand2 } from "lucide-react";
import type { GitChange } from "../../types";
import { DiffView } from "../MarkdownView";
import { ConfirmModal, InlineFeedbackBanner } from "../ui/ConfirmModal";

interface GitReviewPaneProps {
  isGitRepo: boolean;
  gitChanges: GitChange[];
  reviewDiffs: Array<{ path: string; status: string; diff: string }>;
  reviewLoading: boolean;
  onRefresh: () => Promise<void>;
  onChangesMutated: () => void;
}

/**
 * Independent Git Review & Commit workbench pane.
 * Uses a centered ConfirmModal before destructive `git discard` operations and
 * surfaces real errors via InlineFeedbackBanner instead of silent toasts.
 */
export const GitReviewPane: React.FC<GitReviewPaneProps> = ({
  isGitRepo,
  gitChanges,
  reviewDiffs,
  reviewLoading,
  onRefresh,
  onChangesMutated,
}) => {
  const [reviewLayout, setReviewLayout] = useState<"inline" | "split">("inline");
  const [selectedReviewPath, setSelectedReviewPath] = useState<string | null>(null);
  const [commitMsg, setCommitMsg] = useState("");
  const [generatingCommit, setGeneratingCommit] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [discardTarget, setDiscardTarget] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "error" | "success"; text: string } | null>(null);

  const runGitFileAction = async (action: "stage" | "discard", relPath: string) => {
    setFeedback(null);
    if (action === "discard") setDiscarding(true);
    try {
      const res = await fetch(`/api/git/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: relPath }),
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
      await onRefresh();
      onChangesMutated();
    } catch (err) {
      setFeedback({ tone: "error", text: `Git 操作失败: ${(err as Error).message}` });
    } finally {
      if (action === "discard") setDiscarding(false);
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
        body: JSON.stringify({ message: msg }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setFeedback({ tone: "error", text: data.error || "提交失败" });
        return;
      }
      setCommitMsg("");
      setSelectedReviewPath(null);
      setFeedback({ tone: "success", text: "已提交到本地仓库" });
      await onRefresh();
      onChangesMutated();
    } catch (err) {
      setFeedback({ tone: "error", text: `提交失败: ${(err as Error).message}` });
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="flex h-full flex-col bg-white">
      <div className="flex items-center justify-between border-b border-[#EAEAEA] px-3 py-2 text-[12px]">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 font-medium text-zinc-700">
            <GitBranch className="h-3.5 w-3.5 text-emerald-600" />
            未提交改动 ({gitChanges.length})
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={() => setReviewLayout("inline")}
            title="行内视图"
            className={`rounded-md p-1.5 cursor-pointer ${
              reviewLayout === "inline" ? "bg-zinc-200/70 text-zinc-900" : "text-zinc-400 hover:bg-zinc-100"
            }`}
          >
            <Rows2 className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => setReviewLayout("split")}
            title="分栏对比视图"
            className={`rounded-md p-1.5 cursor-pointer ${
              reviewLayout === "split" ? "bg-zinc-200/70 text-zinc-900" : "text-zinc-400 hover:bg-zinc-100"
            }`}
          >
            <Columns2 className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => void onRefresh()}
            title="刷新改动"
            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${reviewLoading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {feedback && (
        <div className="px-3 pt-2.5">
          <InlineFeedbackBanner
            message={feedback.text}
            tone={feedback.tone}
            onDismiss={() => setFeedback(null)}
          />
        </div>
      )}

      {isGitRepo && gitChanges.length > 0 && (
        <div className="border-b border-[#EFEFEF] bg-[#FAFAFA] px-3 py-2.5 space-y-2">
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
              placeholder="输入 Commit 信息（或点击右侧 AI 自动生成）..."
              className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[12px] text-zinc-800 outline-none focus:border-blue-500"
            />
            <button
              onClick={() => void generateCommitMessage()}
              disabled={generatingCommit}
              title="AI 根据当前 Diff 生成规范 Commit 信息"
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
            >
              {generatingCommit ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Wand2 className="h-3.5 w-3.5 text-blue-600" />
              )}
              <span>AI 生成</span>
            </button>
            <button
              onClick={() => void submitGitCommit()}
              disabled={!commitMsg.trim() || committing}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-zinc-900 px-3 py-1.5 text-[11.5px] font-medium text-white hover:bg-zinc-800 disabled:bg-zinc-200 disabled:text-zinc-400 cursor-pointer"
            >
              {committing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              <span>提交</span>
            </button>
          </div>

          <div className="max-h-28 overflow-y-auto space-y-0.5">
            {gitChanges.map((ch) => {
              const isSel = selectedReviewPath === ch.path;
              return (
                <div
                  key={ch.path}
                  onClick={() => setSelectedReviewPath(isSel ? null : ch.path)}
                  className={`group flex items-center justify-between gap-2 rounded-md px-2 py-1 text-[11.5px] cursor-pointer ${
                    isSel ? "bg-white font-medium text-zinc-900 ring-1 ring-zinc-200" : "text-zinc-600 hover:bg-zinc-200/50"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="w-5 shrink-0 font-mono text-[10.5px] font-semibold text-amber-600">
                      {ch.status}
                    </span>
                    <span className="truncate font-mono">{ch.path}</span>
                  </div>
                  <div
                    className="flex shrink-0 items-center gap-1 opacity-70 group-hover:opacity-100"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      onClick={() => void runGitFileAction("stage", ch.path)}
                      title="暂存此文件 (git add)"
                      className="rounded p-0.5 text-zinc-500 hover:bg-emerald-50 hover:text-emerald-700 cursor-pointer"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                    <button
                      onClick={() => setDiscardTarget(ch.path)}
                      title="撤销此文件未提交修改"
                      className="rounded p-0.5 text-zinc-500 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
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

      <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
        {reviewLoading ? (
          <div className="flex items-center justify-center py-20 text-zinc-400">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : !isGitRepo ? (
          <div className="rounded-xl border border-zinc-200 bg-[#FAFAFA] p-6 text-center text-[12.5px] text-zinc-500">
            当前工作区不是 Git 仓库
          </div>
        ) : reviewDiffs.length === 0 ? (
          <div className="rounded-xl border border-zinc-200 bg-[#FAFAFA] p-6 text-center text-[12.5px] text-zinc-500">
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
        <p className="text-[13px] leading-relaxed text-zinc-600">
          此操作将永久丢弃以下文件的本地未提交更改，且无法撤销：
        </p>
        {discardTarget && (
          <div className="mt-3 rounded-xl border border-zinc-200 bg-[#FAFAFA] px-3 py-2 font-mono text-[12.5px] text-zinc-800 break-all">
            {discardTarget}
          </div>
        )}
      </ConfirmModal>
    </div>
  );
};
