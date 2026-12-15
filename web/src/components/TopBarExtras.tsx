import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, ArrowLeft, Bot, CheckCircle2, ChevronDown, ChevronRight, Circle, Code2,
  Cpu, FolderOpen, GitBranch, GitMerge, History, ListChecks, Loader2, RefreshCw,
  RotateCcw, Send, Sparkles, Square, Terminal, Trash2, X, XCircle,
} from "lucide-react";
import type { AppState } from "../types";
import { computePlanProgress, getBlockingStepIds } from "../lib/workbenchUtils";
import { formatSubagentDisplayName, formatSubagentRoleLabel, formatSubagentStep } from "../lib/activityModel";
import { MarkdownView } from "./MarkdownView";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Hint } from "./ui/tooltip";
import { Badge, StatusDot } from "./ui/Badge";
import { ModelBrandIcon } from "./ui/ModelBrandIcon";
import { useUIStore } from "../stores/uiStore";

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

const SUBAGENT_TOOL_LABELS: Record<string, string> = {
  read_file: "读取文件", edit_file: "编辑文件", write_file: "写入文件", list_dir: "查看目录",
  glob: "查找文件", grep: "搜索内容", search_files: "搜索文件", run_command: "运行命令",
  run_shell: "运行命令", bash: "运行命令", powershell: "PowerShell",
  team_task_board: "管理任务", team_post_message: "发送消息", team_read_messages: "读取消息",
  delegate_subagent: "派发子代理",
};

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

const SubagentToolSummaryRow: React.FC<{ entries: SubagentMessage[] }> = ({ entries }) => {
  const [expanded, setExpanded] = useState(false);
  const summary = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of entries) {
      const label = SUBAGENT_TOOL_LABELS[(e.toolName || "tool").toLowerCase()] ?? e.toolName ?? "调用工具";
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return [...counts.entries()].map(([label, n]) => (n > 1 ? `${label} (${n})` : label)).join("、");
  }, [entries]);

  return (
    <div className="my-1.5">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="group inline-flex max-w-full items-center gap-1.5 rounded-lg px-1 py-0.5 text-left text-[12px] text-zinc-500 hover:bg-[var(--dc-hover)] hover:text-zinc-800 cursor-pointer"
      >
        <span className="truncate">{summary}</span>
        <span className="shrink-0 text-[11px] text-zinc-400 tabular-nums">· {entries.length} 步</span>
        {expanded ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" />}
      </button>
      {expanded && (
        <div className="mt-2 space-y-2 border-l-2 border-zinc-200 pl-3">
          {entries.map((entry, idx) => (
            <div key={idx} className="rounded-lg border border-zinc-200/70 bg-zinc-50/80 px-3 py-2 font-mono text-[11px] text-zinc-600">
              <div className="mb-1 text-[10.5px] font-semibold text-zinc-500">
                {SUBAGENT_TOOL_LABELS[(entry.toolName || "").toLowerCase()] ?? entry.toolName ?? "tool"}
                {entry.toolName ? ` · ${entry.toolName}` : ""}
              </div>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed">
                {entry.content.length > 4000 ? `${entry.content.slice(0, 4000)}\n...(已截断，共 ${entry.content.length} 字)` : entry.content}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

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
        const data = (await res.json()) as { detail?: SubagentDetailData };
        if (!cancelled && data.detail) {
          setDetail(data.detail);
          setLoading(false);
          if (data.detail.worktreePath || data.detail.branchName) {
            void fetchWorktreeDiff();
          }
          if (data.detail.status !== "running" && timer) {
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

        <div className="flex items-center gap-2 shrink-0">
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
                      <SubagentToolSummaryRow key={`tools-${block.index}`} entries={block.entries} />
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

interface DetectedOpenTargetItem {
  id: string;
  label: string;
  kind: "ide" | "file_manager" | "terminal";
}

const FALLBACK_OPEN_TARGETS: DetectedOpenTargetItem[] = [
  { id: "vscode", label: "VS Code", kind: "ide" },
  { id: "explorer", label: "文件资源管理器", kind: "file_manager" },
  { id: "terminal", label: "系统终端", kind: "terminal" },
];

export const OpenInEditorButton: React.FC = () => {
  const [targets, setTargets] = useState<DetectedOpenTargetItem[]>(FALLBACK_OPEN_TARGETS);
  const [preferredId, setPreferredId] = useState<string>(() => {
    try {
      return localStorage.getItem("dc_default_editor") || "vscode";
    } catch {
      return "vscode";
    }
  });

  useEffect(() => {
    let cancelled = false;
    const loadTargets = async () => {
      try {
        const res = await fetch("/api/open-in-editor/targets");
        if (!res.ok) return;
        const data = (await res.json()) as { targets?: DetectedOpenTargetItem[] };
        if (!cancelled && Array.isArray(data.targets) && data.targets.length > 0) {
          setTargets(data.targets);
        }
      } catch {
        // keep fallback targets
      }
    };
    void loadTargets();

    const onCfg = (ev: Event) => {
      const d = (ev as CustomEvent<{ defaultEditor?: string }>).detail;
      if (d?.defaultEditor) setPreferredId(d.defaultEditor);
    };
    window.addEventListener("dc-general-config-changed", onCfg);
    return () => {
      cancelled = true;
      window.removeEventListener("dc-general-config-changed", onCfg);
    };
  }, []);

  const primaryTarget =
    targets.find((t) => t.id === preferredId) ??
    targets.find((t) => t.kind === "ide") ??
    targets[0] ??
    FALLBACK_OPEN_TARGETS[0];

  const launch = async (targetId: string) => {
    try {
      const res = await fetch("/api/open-in-editor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: targetId }),
      });
      if (res.ok && targetId !== "terminal") {
        setPreferredId(targetId);
        try {
          localStorage.setItem("dc_default_editor", targetId);
        } catch {
          // ignore storage failure
        }
      }
    } catch {
      // ignore launch error silently
    }
  };

  const renderTargetIcon = (item: DetectedOpenTargetItem) => {
    if (item.kind === "terminal") return <Terminal className="h-3.5 w-3.5 text-[var(--dc-muted)]" />;
    if (item.kind === "file_manager") return <FolderOpen className="h-3.5 w-3.5 text-[var(--dc-wn)]" />;
    if (item.id === "vscode") return <Code2 className="h-3.5 w-3.5 text-[var(--dc-brand)]" />;
    if (item.id === "windsurf") return <Code2 className="h-3.5 w-3.5 text-[var(--dc-ok)]" />;
    return <Code2 className="h-3.5 w-3.5 text-[var(--dc-text-2)]" />;
  };

  const orderedTargets = [
    ...targets.filter((t) => t.id === primaryTarget.id),
    ...targets.filter((t) => t.id !== primaryTarget.id && t.kind !== "terminal"),
    ...targets.filter((t) => t.id !== primaryTarget.id && t.kind === "terminal"),
  ];

  return (
    <div className="inline-flex h-7 items-center overflow-hidden rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[var(--dc-shadow-sm)]">
      <Hint label={`在 ${primaryTarget.label} 中打开工作区`}>
        <button
          type="button"
          onClick={() => void launch(primaryTarget.id)}
          className="inline-flex h-full items-center gap-1.5 px-2 text-[12px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer outline-none"
        >
          {renderTargetIcon(primaryTarget)}
        </button>
      </Hint>
      <DropdownMenu>
        <Hint label="选择其他已安装的编辑器或终端">
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="inline-flex h-full items-center border-l border-[var(--dc-border)] px-1 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer outline-none"
            >
              <ChevronDown className="h-3 w-3" />
            </button>
          </DropdownMenuTrigger>
        </Hint>
        <DropdownMenuContent align="end" className="w-52">
          {orderedTargets.map((item) => (
            <DropdownMenuItem key={item.id} onSelect={() => void launch(item.id)}>
              {renderTargetIcon(item)}
              <span className="flex-1 truncate">
                {item.kind === "ide" ? `在 ${item.label} 中打开` : item.label}
              </span>
              {item.id === primaryTarget.id && (
                <Badge tone="neutral">默认</Badge>
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
};

export const ActivityPopoverButton: React.FC<{
  state: AppState;
  onRefreshState: () => void;
  onQuickCommand: (cmd: string) => void;
  onOpenSubagent: (id: string) => void;
}> = ({ state, onRefreshState, onQuickCommand, onOpenSubagent }) => {
  const [open, setOpen] = useState(false);
  const [stoppingTaskId, setStoppingTaskId] = useState<string | null>(null);

  const steps = state.plan?.steps ?? [];
  const planProgress = computePlanProgress(steps);
  const doneSteps = planProgress.done;
  const subagents = state.subagents ?? [];
  const bgTasks = state.backgroundTasks ?? [];
  const hasRunning =
    planProgress.inProgress > 0 ||
    subagents.some((a) => a.status === "running") ||
    bgTasks.some((t) => t.status === "running");

  const clearDoneTasks = async () => {
    try {
      const res = await fetch("/api/tasks/clear-done", { method: "POST" });
      if (res.ok) {
        onRefreshState();
      }
    } catch {
      // ignore
    }
  };

  const stopBackgroundTask = async (taskId: string) => {
    if (stoppingTaskId) return;
    setStoppingTaskId(taskId);
    try {
      const res = await fetch(`/api/background-tasks/${encodeURIComponent(taskId)}/stop`, {
        method: "POST",
      });
      if (res.ok) onRefreshState();
    } catch {
      // ignore
    } finally {
      setStoppingTaskId(null);
    }
  };

  const statusMeta = (status: string) => {
    if (status === "running") return { dot: "bg-blue-500", label: "运行中" };
    if (status === "completed" || status === "done" || status === "exited") {
      return { dot: "bg-emerald-500", label: "已完成" };
    }
    if (status === "failed" || status === "error") return { dot: "bg-rose-500", label: "已停止" };
    return { dot: "bg-zinc-400", label: status };
  };

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) onRefreshState();
        }}
      >
        <Hint label="活动：任务、SubAgent 与时光机">
          <PopoverTrigger asChild>
            <button
              type="button"
              className={`relative flex h-7 w-7 items-center justify-center rounded-lg cursor-pointer outline-none ${
                open ? "bg-[var(--dc-active)] text-zinc-900" : "text-zinc-500 hover:bg-[var(--dc-hover)] hover:text-zinc-900"
              }`}
            >
              <ListChecks className="h-4 w-4" />
              {hasRunning && (
                <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-blue-600 animate-pulse" />
              )}
            </button>
          </PopoverTrigger>
        </Hint>

        <PopoverContent align="end" className="w-[344px] max-h-[75vh] overflow-y-auto p-0">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-[var(--dc-border)] px-4 py-3">
            <span className="text-[13.5px] font-semibold text-zinc-900">活动</span>
            <button
              onClick={() => setOpen(false)}
              className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="divide-y divide-zinc-100">
            {/* Section 1: Plan Tasks */}
            <div className="px-4 py-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-[12.5px]">
                <div className="inline-flex items-center gap-2 font-medium text-zinc-700">
                  <span>任务</span>
                  <span className="rounded-md bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-500">
                    {steps.length}
                  </span>
                </div>
                {steps.length > 0 && (
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 w-16 overflow-hidden rounded-full bg-zinc-100">
                      <div
                        className="h-full rounded-full bg-emerald-500 transition-all"
                        style={{ width: `${Math.round((doneSteps / steps.length) * 100)}%` }}
                      />
                    </div>
                    <span className="font-mono text-[11.5px] text-zinc-400">
                      {doneSteps}/{steps.length}
                    </span>
                  </div>
                )}
              </div>

              {steps.length === 0 ? (
                <div className="text-[12px] text-zinc-400">暂无活动计划步骤（可输入 /plan 拆解任务）</div>
              ) : (
                <div className="space-y-2">
                  {steps.map((s) => {
                    const blockedBy = getBlockingStepIds(s, steps);
                    return (
                      <div key={s.id} className="flex items-start gap-2.5 text-[12.5px]">
                        {s.status === "done" ? (
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
                        ) : s.status === "in_progress" ? (
                          <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-blue-600" />
                        ) : s.status === "failed" ? (
                          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
                        ) : (
                          <Circle className="mt-0.5 h-4 w-4 shrink-0 text-zinc-300" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`truncate ${
                                s.status === "done" ? "text-zinc-400 line-through" : "text-zinc-800"
                              }`}
                            >
                              {s.title}
                            </span>
                            {blockedBy.length > 0 && (
                              <span className="shrink-0 rounded bg-amber-50 px-1.5 py-0.2 font-mono text-[10px] text-amber-700">
                                等待 {blockedBy.join(",")}
                              </span>
                            )}
                          </div>
                          {s.description && s.status !== "done" && (
                            <div className="mt-0.5 truncate text-[11px] text-zinc-400">{s.description}</div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Section 2: SubAgents */}
            <div className="px-4 py-3.5 space-y-2.5">
              <div className="inline-flex items-center gap-2 text-[12.5px] font-medium text-zinc-700">
                <span>SubAgent</span>
                <span className="rounded-md bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-500">
                  {subagents.length}
                </span>
              </div>

              {subagents.length === 0 ? (
                <div className="text-[12px] text-zinc-400">当前会话尚未派发子代理</div>
              ) : (
                <div className="space-y-1">
                  {subagents.map((a) => {
                    const m = statusMeta(a.status);
                    const ringCls =
                      a.status === "running"
                        ? "border-blue-300 bg-blue-50/70 text-blue-700"
                        : a.status === "done" || a.status === "completed"
                          ? "border-emerald-300 bg-emerald-50/70 text-emerald-700"
                          : "border-rose-300 bg-rose-50/70 text-rose-700";
                    return (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() => {
                          setOpen(false);
                          onOpenSubagent(a.id);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-xl px-2 py-2 text-left hover:bg-[var(--dc-hover)] cursor-pointer"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 ${ringCls}`}
                          >
                            <Bot className="h-3.5 w-3.5" />
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-[13px] font-medium text-[var(--dc-text)]">
                                {formatSubagentDisplayName(a.role, a.task, a.id)}
                              </span>
                              <Badge tone={a.readOnly ? "neutral" : "warning"}>
                                {formatSubagentRoleLabel(a.role)} · {a.readOnly ? "只读" : "读写"}
                              </Badge>
                            </div>
                            {(a.lastStep || a.tokens > 0) && (
                              <div className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-[var(--dc-muted)]">
                                {a.tokens > 0 && (
                                  <span className="shrink-0 font-mono tabular-nums">
                                    {(a.tokens / 1000).toFixed(1)}k tok
                                  </span>
                                )}
                                {a.lastStep && <span className="truncate">{formatSubagentStep(a.lastStep)}</span>}
                              </div>
                            )}
                          </div>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1.5 text-[11.5px] text-zinc-500">
                          {a.status === "running" ? (
                            <StatusDot tone="brand" pulse />
                          ) : (
                            <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
                          )}
                          <span>{m.label}</span>
                          <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Section 3: Background Tasks */}
            <div className="px-4 py-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-[12.5px]">
                <div className="inline-flex items-center gap-2 font-medium text-zinc-700">
                  <span>后台任务</span>
                  <span className="rounded-md bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-500">
                    {bgTasks.length}
                  </span>
                </div>
                {bgTasks.some((t) => t.status !== "running") && (
                  <button
                    onClick={() => void clearDoneTasks()}
                    className="text-[11.5px] text-zinc-400 hover:text-zinc-700 cursor-pointer"
                  >
                    清除已完成
                  </button>
                )}
              </div>

              {bgTasks.length === 0 ? (
                <div className="text-[12px] text-zinc-400">暂无后台守护任务</div>
              ) : (
                <div className="space-y-1.5">
                  {bgTasks.map((t) => {
                    const m = statusMeta(t.status);
                    return (
                      <div
                        key={t.id}
                        className="flex w-full items-center justify-between gap-2 rounded-xl px-2 py-1.5 text-left"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-zinc-200 bg-[#FAFAFA] text-zinc-500">
                            <Terminal className="h-3.5 w-3.5" />
                          </span>
                          <span className="truncate font-mono text-[12px] text-zinc-800">{t.label || t.id}</span>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1.5 text-[11.5px] text-zinc-500">
                          <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
                          <span>{m.label}</span>
                          {t.status === "running" && (
                            <button
                              type="button"
                              disabled={stoppingTaskId === t.id}
                              onClick={() => void stopBackgroundTask(t.id)}
                              title="停止后台进程"
                              className="ml-1 inline-flex items-center gap-0.5 rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10.5px] text-rose-700 hover:bg-rose-100 disabled:opacity-50 cursor-pointer"
                            >
                              <Square className="h-2.5 w-2.5 fill-current" />
                              <span>停止</span>
                            </button>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            {/* Section 4: Runtime Capabilities & Active Skills */}
            {state.runtimeCapabilities && (
              <div className="px-4 py-3.5 space-y-2.5">
                <div className="flex items-center justify-between text-[12.5px]">
                  <div className="inline-flex items-center gap-2 font-medium text-zinc-700">
                    <Cpu className="h-3.5 w-3.5 text-zinc-500" />
                    <span>运行态与 Skills</span>
                  </div>
                  <div className="inline-flex items-center gap-1.5">
                    <Badge
                      tone="neutral"
                      mono
                      icon={<ModelBrandIcon modelOrFamily={state.runtimeCapabilities.modelFamily} className="h-3 w-3" />}
                    >
                      {state.runtimeCapabilities.modelFamily}
                    </Badge>
                    {state.runtimeCapabilities.coordinatorMode && (
                      <Badge tone="brand">Coordinator</Badge>
                    )}
                    {state.runtimeCapabilities.sessionHookCount > 0 && (
                      <Badge tone="info" mono>
                        {state.runtimeCapabilities.sessionHookCount} hook
                      </Badge>
                    )}
                  </div>
                </div>

                {state.runtimeCapabilities.shadowedRuleCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      useUIStore.getState().openSettingsSection("permissions");
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-[var(--dc-wn-border)] bg-[var(--dc-wn-soft)] px-2.5 py-1.5 text-left text-[11.5px] text-[var(--dc-wn-ink)] hover:opacity-90 cursor-pointer"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--dc-wn)]" />
                      <span className="truncate">
                        存在 {state.runtimeCapabilities.shadowedRuleCount} 条被覆盖的权限规则，点击排查
                      </span>
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--dc-wn)]" />
                  </button>
                )}

                {state.runtimeCapabilities.activeSkills.length === 0 ? (
                  <div className="text-[12px] text-zinc-400">
                    已发现 {state.runtimeCapabilities.totalSkillsCount} 个 Skill（按需或路径匹配自动激活）
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {state.runtimeCapabilities.activeSkills.map((sk) => (
                      <div
                        key={sk.name}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2.5 py-1.5"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--dc-wn)]" />
                          <span className="truncate font-mono text-[12px] text-[var(--dc-text)]">{sk.name}</span>
                        </div>
                        <Badge tone={sk.activation === "conditional" ? "info" : "success"} pill>
                          {sk.activation === "conditional" ? "路径命中" : "已激活 · Compact 保留"}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {/* Section 5: Time Machine Checkpoints (/rewind) */}
            {state.checkpoints.length > 0 && (
              <div className="px-4 py-3.5 space-y-2.5">
                <div className="inline-flex items-center gap-2 text-[12.5px] font-medium text-zinc-700">
                  <History className="h-3.5 w-3.5 text-amber-600" />
                  <span>时光机快照</span>
                  <span className="rounded-md bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-500">
                    {state.checkpoints.length}
                  </span>
                </div>
                <div className="space-y-1.5">
                  {[...state.checkpoints].reverse().slice(0, 6).map((cp) => {
                    const cleanTitle =
                      (cp.promptPreview || "")
                        .replace(/<attached_(?:file|directory)[\s\S]*?(?:<\/attached_(?:file|directory)>|$)/gi, "")
                        .replace(/<att[^\n]*$/i, "")
                        .trim() || "本轮对话";
                    return (
                      <div
                        key={cp.id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-zinc-200/80 bg-[#FAFAFA] px-2.5 py-2"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[12px] text-zinc-800">
                            <span className="font-mono text-zinc-400">T{cp.turnIndex}</span> {cleanTitle}
                          </div>
                          <div className="font-mono text-[10.5px] text-zinc-400">
                            {Object.keys(cp.files || {}).length} 个文件快照
                          </div>
                        </div>
                        <button
                          onClick={() => {
                            setOpen(false);
                            onQuickCommand(`/rewind ${cp.id}`);
                          }}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                        >
                          <RotateCcw className="h-3 w-3" /> 回退
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </>
  );
};
