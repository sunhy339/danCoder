import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, ArrowLeft, Bot, CheckCircle2, ChevronDown, ChevronRight, Code2,
  GitBranch, GitMerge, Loader2, RefreshCw, Send, Sparkles, Square, Trash2, XCircle,
} from "lucide-react";
import { formatSubagentDisplayName, formatSubagentPermissionLabel, formatSubagentRoleLabel } from "../../lib/activityModel";
import { MarkdownView } from "../MarkdownView";
import { AgentTurnRichView } from "../chat/AgentTurnRichView";
import { Badge, StatusDot } from "../ui/Badge";
import { Hint } from "../ui/tooltip";

interface SubagentMessage {
  role: string;
  content: string;
  toolName?: string;
}

interface SubagentDetailData {
  id: string;
  role: string;
  task: string;
  status: string;
  readOnly: boolean;
  worktreePath?: string;
  branchName?: string;
  worktreeMerged?: boolean;
  canFollowUp?: boolean;
  startedAt: number;
  finishedAt?: number;
  tokens: number;
  trace: string[];
  lastOutput: string;
  messages: SubagentMessage[];
}

type SubagentMessageBlock =
  | { kind: "message"; entry: SubagentMessage; index: number }
  | { kind: "tools"; entries: SubagentMessage[]; index: number };

function groupSubagentMessages(messages: SubagentMessage[]): SubagentMessageBlock[] {
  const blocks: SubagentMessageBlock[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role === "user" && i === 0) continue;
    if (m.role === "assistant" && !m.content.trim()) continue;
    if (m.role !== "assistant" && m.role !== "tool" && m.role !== "user") continue;
    if (m.role === "tool") {
      const prev = blocks[blocks.length - 1];
      if (prev && prev.kind === "tools") prev.entries.push(m);
      else blocks.push({ kind: "tools", entries: [m], index: i });
    } else {
      blocks.push({ kind: "message", entry: m, index: i });
    }
  }
  return blocks;
}

interface SubagentWorktreeDiffData {
  available: boolean;
  merged?: boolean;
  branchName?: string;
  worktreePath?: string;
  changedFiles: Array<{ path: string; status: string }>;
  diff: string;
  hasChanges: boolean;
  error?: string;
}

export const SubagentDetailView: React.FC<{
  subagentId: string;
  parentSessionId: string;
  onBack: () => void;
}> = ({ subagentId, parentSessionId, onBack }) => {
  const [detail, setDetail] = useState<SubagentDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState<"conversation" | "trace">("conversation");
  const [wtDiff, setWtDiff] = useState<SubagentWorktreeDiffData | null>(null);
  const [wtBusy, setWtBusy] = useState<"merge" | "discard" | null>(null);
  const [wtNotice, setWtNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [showDiffBody, setShowDiffBody] = useState(false);
  const [followUpText, setFollowUpText] = useState("");
  const [followUpSending, setFollowUpSending] = useState(false);
  const [followUpError, setFollowUpError] = useState<string | null>(null);
  const [isComposing, setIsComposing] = useState(false);
  const [pollTrigger, setPollTrigger] = useState(0);

  const fetchWorktreeDiff = async () => {
    try {
      const res = await fetch(`/api/subagents/${encodeURIComponent(subagentId)}/worktree-diff`);
      if (!res.ok) return;
      const data = (await res.json()) as { worktree?: SubagentWorktreeDiffData };
      if (data.worktree) setWtDiff(data.worktree);
    } catch {
      // ignore
    }
  };

  const fetchDetail = async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const res = await fetch(`/api/subagents/${encodeURIComponent(subagentId)}`);
      const data = (await res.json()) as { detail?: SubagentDetailData };
      if (data.detail) {
        setDetail(data.detail);
        if (data.detail.worktreePath || data.detail.branchName) {
          void fetchWorktreeDiff();
        }
      }
    } finally {
      setLoading(false);
      if (manual) setRefreshing(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const load = async () => {
      try {
        const res = await fetch(`/api/subagents/${encodeURIComponent(subagentId)}`);
        if (!res.ok) {
          if (!cancelled) {
            setLoading(false);
            if (timer) {
              clearInterval(timer);
              timer = null;
            }
          }
          return;
        }
        const data = (await res.json()) as { detail?: SubagentDetailData };
        if (!cancelled) {
          setLoading(false);
          if (data.detail) {
            setDetail(data.detail);
            if (data.detail.worktreePath || data.detail.branchName) {
              void fetchWorktreeDiff();
            }
            if (data.detail.status !== "running" && timer) {
              clearInterval(timer);
              timer = null;
            }
          } else if (timer) {
            clearInterval(timer);
            timer = null;
          }
        }
      } catch {
        if (!cancelled) setLoading(false);
      }
    };
    setLoading(true);
    void load();
    timer = setInterval(() => void load(), 2000);
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [subagentId, pollTrigger]);

  const handleMergeWorktree = async () => {
    setWtBusy("merge");
    setWtNotice(null);
    setConfirmDiscard(false);
    try {
      const res = await fetch(`/api/subagents/${encodeURIComponent(subagentId)}/worktree-merge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cleanup: true }),
      });
      const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      if (data.ok) {
        setWtNotice({ ok: true, text: data.message || "已成功合入当前主分支。" });
      } else {
        setWtNotice({ ok: false, text: data.error || "合流失败。" });
      }
      await fetchDetail(false);
      await fetchWorktreeDiff();
    } catch (err) {
      setWtNotice({ ok: false, text: (err as Error).message });
    } finally {
      setWtBusy(null);
    }
  };

  const handleDiscardWorktree = async () => {
    if (!confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    setWtBusy("discard");
    setWtNotice(null);
    setConfirmDiscard(false);
    try {
      const res = await fetch(`/api/subagents/${encodeURIComponent(subagentId)}/worktree-discard`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      setWtNotice({ ok: Boolean(data.ok), text: data.ok ? data.message || "已丢弃 Worktree。" : data.error || "丢弃失败。" });
      await fetchDetail(false);
      await fetchWorktreeDiff();
    } catch (err) {
      setWtNotice({ ok: false, text: (err as Error).message });
    } finally {
      setWtBusy(null);
    }
  };

  const handleSendFollowUp = async () => {
    const trimmed = followUpText.trim();
    if (!trimmed || followUpSending || detail?.status === "running") return;
    setFollowUpSending(true);
    setFollowUpError(null);
    try {
      const res = await fetch(`/api/subagents/${encodeURIComponent(subagentId)}/followup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: trimmed }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setFollowUpError(data.error || "发送追问失败");
        return;
      }
      setFollowUpText("");
      setDetail((prev) => (prev ? { ...prev, status: "running" } : prev));
      setPollTrigger((n) => n + 1);
    } catch (err) {
      setFollowUpError((err as Error).message);
    } finally {
      setFollowUpSending(false);
    }
  };

  const messageBlocks = useMemo(() => groupSubagentMessages(detail?.messages ?? []), [detail?.messages]);
  const durSec = detail ? (((detail.finishedAt ?? Date.now()) - detail.startedAt) / 1000).toFixed(1) : "—";
  const statusLabel = detail?.status === "running" ? "运行中" : detail?.status === "done" ? "已完成" : "已停止";

  return (
    <div className="flex h-full flex-col bg-[var(--dc-bg)]">
      {/* Top Bar */}
      <div className="flex items-start justify-between gap-4 border-b border-[var(--dc-border)] px-6 py-3.5">
        <div className="flex items-start gap-4 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="mt-0.5 inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[12.5px] font-medium text-zinc-600 hover:bg-[var(--dc-hover)] hover:text-zinc-900 cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>返回父级会话</span>
          </button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-semibold text-zinc-900 truncate">
                {formatSubagentDisplayName(detail?.role, detail?.task, subagentId)}
              </h2>
              {detail && (
                <span
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                    detail.status === "running"
                      ? "border-blue-200 bg-blue-50 text-blue-700"
                      : detail.status === "done"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                        : "border-rose-200 bg-rose-50 text-rose-700"
                  }`}
                >
                  {detail.status === "running" && <Loader2 className="h-3 w-3 animate-spin" />}
                  {statusLabel}
                </span>
              )}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[11.5px] text-zinc-400">
              <span>{parentSessionId} / {subagentId}</span>
              {detail && (
                <>
                  <span>·</span>
                  <span>{detail.readOnly ? "只读" : "读写"}</span>
                  <span>·</span>
                  <span>{detail.tokens.toLocaleString()} tokens</span>
                  <span>·</span>
                  <span>{durSec}s</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className={`flex items-center gap-2 shrink-0 ${window.dancoderDesktop?.isElectron ? "pr-36" : ""}`}>
          <div className="inline-flex rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-0.5 text-[12px]">
            <button
              type="button"
              onClick={() => setTab("conversation")}
              className={`rounded-lg px-2.5 py-1 cursor-pointer ${
                tab === "conversation" ? "bg-white font-medium text-zinc-900 shadow-2xs" : "text-zinc-500 hover:text-zinc-800"
              }`}
            >
              对话记录
            </button>
            <button
              type="button"
              onClick={() => setTab("trace")}
              className={`rounded-lg px-2.5 py-1 cursor-pointer ${
                tab === "trace" ? "bg-white font-medium text-zinc-900 shadow-2xs" : "text-zinc-500 hover:text-zinc-800"
              }`}
            >
              轨迹 ({detail?.trace.length ?? 0})
            </button>
          </div>
          <Hint label="刷新子代理记录">
            <button
              type="button"
              onClick={() => void fetchDetail(true)}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-500 hover:bg-[var(--dc-hover)] hover:text-zinc-900 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            </button>
          </Hint>
        </div>
      </div>

      {/* Main Scrollable Content */}
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[820px] space-y-4">
          {loading ? (
            <div className="flex items-center justify-center py-20 text-[13px] text-zinc-400 gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> 加载子代理对话记录...
            </div>
          ) : !detail ? (
            <div className="py-20 text-center text-[13px] text-zinc-400">未找到该 SubAgent 的运行记录</div>
          ) : tab === "conversation" ? (
            <>
              <div className="rounded-2xl bg-[var(--dc-bubble)] px-5 py-4">
                <div className="mb-1.5 text-[11px] font-medium text-zinc-400">委派任务 (Prompt)</div>
                <div className="text-[13.5px] text-zinc-800 whitespace-pre-wrap leading-relaxed">
                  <MarkdownView content={detail.task} />
                </div>
              </div>

              {/* Worktree Review & Merge Card */}
              {(detail.worktreePath || detail.branchName || detail.worktreeMerged || wtNotice) && (
                <div className="rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-4 py-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <GitBranch className="h-4 w-4 text-zinc-500 shrink-0" />
                      <span className="text-[12.5px] font-medium text-zinc-800">独立 Git Worktree</span>
                      {detail.branchName && (
                        <span className="rounded-md bg-[var(--dc-surface-2)] px-2 py-0.5 font-mono text-[11px] text-zinc-600 truncate">
                          {detail.branchName}
                        </span>
                      )}
                      {(detail.worktreeMerged || wtDiff?.merged) && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                          <CheckCircle2 className="h-3 w-3" />
                          已合入主分支
                        </span>
                      )}
                    </div>

                    {wtDiff?.available && detail.status !== "running" && (
                      <div className="flex items-center gap-2">
                        {wtDiff.hasChanges && (
                          <button type="button" onClick={() => setShowDiffBody((v) => !v)} className="rounded-lg border border-[var(--dc-border)] px-2.5 py-1 text-[11.5px] font-medium text-zinc-600 hover:bg-[var(--dc-hover)] cursor-pointer">
                            {showDiffBody ? "收起 Diff" : `查看 Diff (${wtDiff.changedFiles.length})`}
                          </button>
                        )}
                        <button type="button" disabled={wtBusy !== null} onClick={() => void handleMergeWorktree()} className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer">
                          {wtBusy === "merge" ? <Loader2 className="h-3 w-3 animate-spin" /> : <GitMerge className="h-3 w-3" />}
                          <span>一键合入主分支</span>
                        </button>
                        <button
                          type="button"
                          disabled={wtBusy !== null}
                          onClick={() => void handleDiscardWorktree()}
                          onMouseLeave={() => setConfirmDiscard(false)}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium cursor-pointer disabled:opacity-50 ${confirmDiscard ? "border-rose-300 bg-rose-50 text-rose-700" : "border-[var(--dc-border)] text-zinc-500 hover:bg-[var(--dc-hover)] hover:text-rose-600"}`}
                        >
                          {wtBusy === "discard" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                          <span>{confirmDiscard ? "确认丢弃？" : "丢弃"}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {wtDiff?.available && wtDiff.changedFiles.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {wtDiff.changedFiles.slice(0, 16).map((f) => (
                        <span key={f.path} className="inline-flex items-center gap-1 rounded-md border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2 py-0.5 font-mono text-[11px] text-zinc-600">
                          <span className={f.status === "A" ? "text-emerald-600 font-semibold" : f.status === "D" ? "text-rose-600 font-semibold" : "text-amber-600 font-semibold"}>
                            {f.status}
                          </span>
                          <span>{f.path}</span>
                        </span>
                      ))}
                      {wtDiff.changedFiles.length > 16 && (
                        <span className="text-[11px] text-zinc-400">+{wtDiff.changedFiles.length - 16} 个文件</span>
                      )}
                    </div>
                  )}

                  {showDiffBody && wtDiff?.diff && (
                    <pre className="max-h-72 overflow-auto rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-3 font-mono text-[11.5px] leading-relaxed text-zinc-700 whitespace-pre-wrap break-words">
                      {wtDiff.diff}
                    </pre>
                  )}

                  {wtNotice && (
                    <div className={`rounded-xl px-3 py-2 text-[12px] ${wtNotice.ok ? "bg-emerald-50 text-emerald-700 border border-emerald-200" : "bg-rose-50 text-rose-700 border border-rose-200"}`}>
                      {wtNotice.text}
                    </div>
                  )}
                </div>
              )}

              {messageBlocks.length > 0 ? (
                <div className="space-y-4">
                  {messageBlocks.map((block) =>
                    block.kind === "tools" ? (
                      <AgentTurnRichView
                        key={`tools-${block.index}`}
                        toolSteps={block.entries.map((entry, idx) => ({
                          callId: `sub-${block.index}-${idx}`,
                          toolName: entry.toolName || "tool",
                          status: "done" as const,
                          outputPreview: entry.content.slice(0, 4000),
                        }))}
                      />
                    ) : block.entry.role === "user" ? (
                      <div key={`msg-${block.index}`} className="flex justify-end">
                        <div className="max-w-[88%] rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-bubble)] px-4 py-3 text-[13px] leading-relaxed text-zinc-800">
                          <div className="mb-1 text-[11px] font-medium text-zinc-400">定向追问</div>
                          <div className="whitespace-pre-wrap">{block.entry.content}</div>
                        </div>
                      </div>
                    ) : (
                      <div key={`msg-${block.index}`} className="px-1 py-1 text-[13.5px] leading-relaxed text-zinc-900">
                        <MarkdownView content={block.entry.content} />
                      </div>
                    ),
                  )}
                </div>
              ) : detail.lastOutput ? (
                <div className="px-1 py-1">
                  <MarkdownView content={detail.lastOutput} />
                </div>
              ) : (
                <div className="flex items-center justify-center py-12 text-[13px] text-zinc-400 gap-2">
                  <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                  <span>子代理正在思考与执行中，结果将实时更新...</span>
                </div>
              )}
            </>
          ) : (
            <div className="space-y-1.5">
              {detail.trace.length === 0 ? (
                <div className="py-16 text-center text-[13px] text-zinc-400">暂无工具执行记录</div>
              ) : (
                detail.trace.map((line, i) => (
                  <div
                    key={i}
                    className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3.5 py-2 font-mono text-[12px] text-zinc-700 break-all"
                  >
                    {line}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>

      {/* Follow-up composer footer */}
      <div className="border-t border-[var(--dc-border)] bg-[var(--dc-surface)] px-6 py-3">
        <div className="mx-auto max-w-[820px]">
          {followUpError && (
            <div className="mb-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-[12px] text-rose-700">
              {followUpError}
            </div>
          )}
          {detail?.canFollowUp ? (
            <div className="flex items-center gap-2 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-bg)] px-3 py-1.5 focus-within:border-zinc-400">
              <input
                type="text"
                value={followUpText}
                onChange={(e) => setFollowUpText(e.target.value)}
                onCompositionStart={() => setIsComposing(true)}
                onCompositionEnd={() => setIsComposing(false)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !isComposing && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSendFollowUp();
                  }
                }}
                disabled={detail.status === "running" || followUpSending}
                placeholder={
                  detail.status === "running"
                    ? "子代理正在执行中，完成后可直接定向追问..."
                    : "继续向该子代理定向追问（完整保留当前上下文，按 Enter 发送）"
                }
                className="flex-1 bg-transparent text-[13px] text-zinc-800 placeholder:text-zinc-400 outline-none disabled:opacity-60"
              />
              <button
                type="button"
                disabled={!followUpText.trim() || detail.status === "running" || followUpSending}
                onClick={() => void handleSendFollowUp()}
                className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              >
                {followUpSending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                <span>追问</span>
              </button>
            </div>
          ) : (
            <div className="text-center text-[12px] text-zinc-400">
              该子代理来自历史进程快照，仅支持只读查看。
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

