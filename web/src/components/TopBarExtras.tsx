import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, ArrowLeft, Bot, CheckCircle2, ChevronDown, ChevronRight, Circle, Code2,
  Cpu, FolderOpen, GitBranch, GitMerge, History, ListChecks, Loader2, RefreshCw,
  RotateCcw, Send, Sparkles, Square, Terminal, Trash2, X, XCircle,
} from "lucide-react";
import type { AppState } from "../types";
import { computePlanProgress, getBlockingStepIds } from "../lib/workbenchUtils";
import { formatSubagentDisplayName, formatSubagentPermissionLabel, formatSubagentRoleLabel, formatSubagentStep } from "../lib/activityModel";
import { useChatStore } from "../stores/chatStore";
import { MarkdownView } from "./MarkdownView";
import { AgentTurnRichView } from "./chat/AgentTurnRichView";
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
    <div className="inline-flex h-7 items-center overflow-hidden rounded-lg border border-transparent hover:border-[var(--dc-border)] hover:bg-[var(--dc-hover)] transition-colors">
      <Hint label={`在 ${primaryTarget.label} 中打开工作区`}>
        <button
          type="button"
          onClick={() => void launch(primaryTarget.id)}
          className="inline-flex h-full items-center gap-1.5 px-2 text-[12px] text-[var(--dc-muted)] hover:text-[var(--dc-text)] cursor-pointer outline-none"
        >
          {renderTargetIcon(primaryTarget)}
        </button>
      </Hint>
      <DropdownMenu>
        <Hint label="选择其他已安装的编辑器或终端">
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="inline-flex h-full items-center pr-1.5 pl-0.5 text-[var(--dc-subtle)] hover:text-[var(--dc-text)] cursor-pointer outline-none"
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
  const isAgentRunning = useChatStore((s) => s.agentStatus.state !== "idle");

  const steps = state.plan?.steps ?? [];
  const planProgress = computePlanProgress(steps);
  const doneSteps = planProgress.done;
  const subagents = state.subagents ?? [];
  const bgTasks = state.backgroundTasks ?? [];
  const hasRunning =
    (isAgentRunning && planProgress.inProgress > 0) ||
    subagents.some((a) => a.status === "running") ||
    bgTasks.some((t) => t.status === "running");

  const clearDoneTasks = async () => {
    try { const res = await fetch("/api/tasks/clear-done", { method: "POST" }); if (res.ok) onRefreshState(); } catch { /* ignore */ }
  };

  const stopBackgroundTask = async (taskId: string) => {
    if (stoppingTaskId) return;
    setStoppingTaskId(taskId);
    try {
      const res = await fetch(`/api/background-tasks/${encodeURIComponent(taskId)}/stop`, { method: "POST" });
      if (res.ok) onRefreshState();
    } catch { /* ignore */ } finally { setStoppingTaskId(null); }
  };

  const statusMeta = (status: string) => {
    if (status === "running") return { dot: "bg-[var(--dc-brand)]", label: "运行中" };
    if (status === "completed" || status === "done" || status === "exited") {
      return { dot: "bg-[var(--dc-ok)]", label: "已完成" };
    }
    if (status === "failed" || status === "error") return { dot: "bg-[var(--dc-er)]", label: "已停止" };
    return { dot: "bg-[var(--dc-subtle)]", label: status };
  };

  const hasAnyActiveItems = steps.length > 0 || subagents.length > 0 || bgTasks.length > 0;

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
              className={`relative flex h-7 w-7 items-center justify-center rounded-lg transition-colors cursor-pointer outline-none ${
                open ? "bg-[var(--dc-active)] text-[var(--dc-text)]" : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
              }`}
            >
              <ListChecks className="h-4 w-4" />
              {hasRunning && (
                <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[var(--dc-brand)] animate-pulse" />
              )}
            </button>
          </PopoverTrigger>
        </Hint>

        <PopoverContent align="end" className="w-[344px] max-h-[75vh] overflow-y-auto p-0">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-[var(--dc-border)] px-4 py-2.5">
            <span className="text-[13px] font-semibold text-[var(--dc-text)]">活动</span>
            <button
              onClick={() => setOpen(false)}
              className="rounded-lg p-1 text-[var(--dc-subtle)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="divide-y divide-[var(--dc-border)]">
            {!hasAnyActiveItems && (
              <div className="px-4 py-4 text-[12px] text-[var(--dc-muted)]">
                当前会话暂无计划步骤、子代理或后台任务。可输入 <span className="font-mono text-[var(--dc-text-2)]">/plan</span> 拆解任务。
              </div>
            )}

            {/* Section 1: Plan Tasks */}
            {steps.length > 0 && (
              <div className="px-4 py-3 space-y-2.5">
                <div className="flex items-center justify-between text-[12px]">
                  <div className="inline-flex items-center gap-2 font-medium text-[var(--dc-text-2)]">
                    <span>任务</span>
                    <span className="rounded-md bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--dc-muted)]">
                      {steps.length}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 w-16 overflow-hidden rounded-full bg-[var(--dc-surface-2)]">
                      <div
                        className="h-full rounded-full bg-[var(--dc-ok)] transition-all"
                        style={{ width: `${Math.round((doneSteps / steps.length) * 100)}%` }}
                      />
                    </div>
                    <span className="font-mono text-[11px] text-[var(--dc-muted)]">
                      {doneSteps}/{steps.length}
                    </span>
                  </div>
                </div>

                <div className="space-y-2">
                  {steps.map((s) => {
                    const blockedBy = getBlockingStepIds(s, steps);
                    return (
                      <div key={s.id} className="flex items-start gap-2.5 text-[12px]">
                        {s.status === "done" ? (
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--dc-ok)]" />
                        ) : s.status === "in_progress" && isAgentRunning ? (
                          <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-[var(--dc-brand)]" />
                        ) : s.status === "in_progress" ? (
                          <Circle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--dc-wn)]" />
                        ) : s.status === "failed" ? (
                          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--dc-er)]" />
                        ) : (
                          <Circle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--dc-subtle)]" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`truncate ${
                                s.status === "done" ? "text-[var(--dc-subtle)] line-through" : "text-[var(--dc-text)]"
                              }`}
                            >
                              {s.title}
                            </span>
                            {blockedBy.length > 0 && (
                              <span className="shrink-0 rounded bg-[var(--dc-wn-soft)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--dc-wn-ink)]">
                                等待 {blockedBy.join(",")}
                              </span>
                            )}
                          </div>
                          {s.description && s.status !== "done" && (
                            <div className="mt-0.5 truncate text-[11px] text-[var(--dc-muted)]">{s.description}</div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Section 2: SubAgents */}
            {subagents.length > 0 && (
              <div className="px-4 py-3 space-y-2.5">
                <div className="inline-flex items-center gap-2 text-[12px] font-medium text-[var(--dc-text-2)]">
                  <span>SubAgent</span>
                  <span className="rounded-md bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--dc-muted)]">
                    {subagents.length}
                  </span>
                </div>

                <div className="space-y-1">
                  {subagents.map((a) => {
                    const m = statusMeta(a.status);
                    const ringCls =
                      a.status === "running"
                        ? "border-[var(--dc-brand-border)] bg-[var(--dc-brand-soft)] text-[var(--dc-brand-ink)]"
                        : a.status === "done" || a.status === "completed"
                          ? "border-[var(--dc-ok-border)] bg-[var(--dc-ok-soft)] text-[var(--dc-ok-ink)]"
                          : "border-[var(--dc-er-border)] bg-[var(--dc-er-soft)] text-[var(--dc-er-ink)]";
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
                            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border ${ringCls}`}
                          >
                            <Bot className="h-3.5 w-3.5" />
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-[13px] font-medium text-[var(--dc-text)]">
                                {formatSubagentDisplayName(a.role, a.task, a.id)}
                              </span>
                              {(() => {
                                const perm = formatSubagentPermissionLabel(a.role, a.readOnly);
                                return <Badge tone={perm.isReadWrite ? "warning" : "neutral"}>{formatSubagentRoleLabel(a.role)} · {perm.label}</Badge>;
                              })()}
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
                        <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-[var(--dc-muted)]">
                          {a.status === "running" ? (
                            <StatusDot tone="brand" pulse />
                          ) : (
                            <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
                          )}
                          <span>{m.label}</span>
                          <ChevronRight className="h-3.5 w-3.5 text-[var(--dc-subtle)]" />
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Section 3: Background Tasks */}
            {bgTasks.length > 0 && (
              <div className="px-4 py-3 space-y-2.5">
                <div className="flex items-center justify-between text-[12px]">
                  <div className="inline-flex items-center gap-2 font-medium text-[var(--dc-text-2)]">
                    <span>后台任务</span>
                    <span className="rounded-md bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--dc-muted)]">
                      {bgTasks.length}
                    </span>
                  </div>
                  {bgTasks.some((t) => t.status !== "running") && (
                    <button
                      onClick={() => void clearDoneTasks()}
                      className="text-[11px] text-[var(--dc-muted)] hover:text-[var(--dc-text)] cursor-pointer"
                    >
                      清除已完成
                    </button>
                  )}
                </div>

                <div className="space-y-1.5">
                  {bgTasks.map((t) => {
                    const m = statusMeta(t.status);
                    return (
                      <div
                        key={t.id}
                        className="flex w-full items-center justify-between gap-2 rounded-xl px-2 py-1.5 text-left"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--dc-border)] bg-[var(--dc-surface-2)] text-[var(--dc-muted)]">
                            <Terminal className="h-3.5 w-3.5" />
                          </span>
                          <span className="truncate font-mono text-[12px] text-[var(--dc-text)]">{t.label || t.id}</span>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-[var(--dc-muted)]">
                          <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
                          <span>{m.label}</span>
                          {t.status === "running" && (
                            <button
                              type="button"
                              disabled={stoppingTaskId === t.id}
                              onClick={() => void stopBackgroundTask(t.id)}
                              title="停止后台进程"
                              className="ml-1 inline-flex items-center gap-0.5 rounded border border-[var(--dc-er-border)] bg-[var(--dc-er-soft)] px-1.5 py-0.5 text-[11px] text-[var(--dc-er-ink)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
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
              </div>
            )}
            {/* Section 4: Runtime Capabilities & Active Skills */}
            {state.runtimeCapabilities && (
              <div className="px-4 py-3 space-y-2.5">
                <div className="flex items-center justify-between text-[12px]">
                  <div className="inline-flex items-center gap-2 font-medium text-[var(--dc-text-2)]">
                    <Cpu className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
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
                      useUIStore.getState().openSettingsSection("general");
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-[var(--dc-wn-border)] bg-[var(--dc-wn-soft)] px-2.5 py-1.5 text-left text-[11px] text-[var(--dc-wn-ink)] hover:opacity-90 cursor-pointer"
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
                  <div className="text-[12px] text-[var(--dc-muted)]">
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
              <div className="px-4 py-3 space-y-2.5">
                <div className="inline-flex items-center gap-2 text-[12px] font-medium text-[var(--dc-text-2)]">
                  <History className="h-3.5 w-3.5 text-[var(--dc-wn)]" />
                  <span>时光机快照</span>
                  <span className="rounded-md bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--dc-muted)]">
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
                        className="flex items-center justify-between gap-2 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2.5 py-2"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[12px] text-[var(--dc-text)]">
                            <span className="font-mono text-[var(--dc-muted)]">T{cp.turnIndex}</span> {cleanTitle}
                          </div>
                          <div className="font-mono text-[11px] text-[var(--dc-muted)]">
                            {Object.keys(cp.files || {}).length} 个文件快照
                          </div>
                        </div>
                        <button
                          onClick={() => {
                            setOpen(false);
                            onQuickCommand(`/rewind ${cp.id}`);
                          }}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2 py-1 text-[11px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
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
