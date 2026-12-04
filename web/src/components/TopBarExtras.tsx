import React, { useEffect, useRef, useState } from "react";
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Code2,
  FolderOpen,
  History,
  ListChecks,
  Loader2,
  RotateCcw,
  Terminal,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import type { AppState } from "../types";
import { MarkdownView } from "./MarkdownView";

interface SubagentDetailData {
  id: string;
  role: string;
  task: string;
  status: string;
  readOnly: boolean;
  worktreePath?: string;
  branchName?: string;
  startedAt: number;
  finishedAt?: number;
  tokens: number;
  trace: string[];
  lastOutput: string;
  messages: Array<{ role: string; content: string; toolName?: string }>;
}

const SubagentDetailModal: React.FC<{
  subagentId: string;
  onClose: () => void;
}> = ({ subagentId, onClose }) => {
  const [detail, setDetail] = useState<SubagentDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<"conversation" | "trace">("conversation");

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
          if (data.detail.status !== "running" && timer) {
            clearInterval(timer);
            timer = null;
          }
        }
      } catch {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    timer = setInterval(() => void load(), 2000);
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [subagentId]);

  const durSec = detail
    ? (((detail.finishedAt ?? Date.now()) - detail.startedAt) / 1000).toFixed(1)
    : "—";

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/35 backdrop-blur-[1px] p-4"
      onClick={onClose}
    >
      <div
        className="dc-pop flex flex-col w-full max-w-[760px] max-h-[85vh] rounded-2xl border border-zinc-200 bg-white shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-zinc-100">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-zinc-100 text-zinc-700">
                <Bot className="h-4 w-4" />
              </span>
              <h3 className="text-[15.5px] font-semibold text-zinc-900 truncate">
                {detail?.role || subagentId}
              </h3>
              <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-500">
                {subagentId}
              </span>
              {detail && (
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                    detail.status === "running"
                      ? "bg-blue-50 text-blue-700"
                      : detail.status === "done"
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-rose-50 text-rose-700"
                  }`}
                >
                  {detail.status === "running" && <Loader2 className="h-3 w-3 animate-spin" />}
                  {detail.status === "running" ? "运行中" : detail.status === "done" ? "已完成" : detail.status}
                </span>
              )}
            </div>
            {detail && (
              <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11.5px] font-mono text-zinc-400">
                <span>{detail.readOnly ? "只读模式" : "读写模式"}</span>
                <span>·</span>
                <span>{detail.tokens.toLocaleString()} tokens</span>
                <span>·</span>
                <span>{durSec}s</span>
                <span>·</span>
                <span>{detail.trace.length} 步工具事件</span>
              </div>
            )}
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-5 px-5 border-b border-zinc-100 text-[12.5px]">
          <button
            onClick={() => setTab("conversation")}
            className={`py-2.5 font-medium border-b-2 transition-colors cursor-pointer ${
              tab === "conversation" ? "border-zinc-900 text-zinc-900" : "border-transparent text-zinc-500 hover:text-zinc-800"
            }`}
          >
            对话与输出
          </button>
          <button
            onClick={() => setTab("trace")}
            className={`py-2.5 font-medium border-b-2 transition-colors cursor-pointer ${
              tab === "trace" ? "border-zinc-900 text-zinc-900" : "border-transparent text-zinc-500 hover:text-zinc-800"
            }`}
          >
            执行轨迹 ({detail?.trace.length ?? 0})
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {loading ? (
            <div className="flex items-center justify-center py-16 text-[13px] text-zinc-400 gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> 加载子 Agent 对话详情...
            </div>
          ) : !detail ? (
            <div className="py-16 text-center text-[13px] text-zinc-400">未找到该 SubAgent 的运行记录</div>
          ) : tab === "conversation" ? (
            <>
              <div className="rounded-xl border border-zinc-200/80 bg-[#FAFAFA] p-3.5 space-y-1">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">委派任务 (Prompt)</div>
                <div className="text-[13px] text-zinc-800 whitespace-pre-wrap leading-relaxed">{detail.task}</div>
              </div>

              {detail.messages.length > 0 ? (
                <div className="space-y-3">
                  {detail.messages
                    .filter((m) => m.role === "assistant" || m.role === "tool")
                    .map((m, i) =>
                      m.role === "tool" ? (
                        <details
                          key={i}
                          className="rounded-xl border border-zinc-200/70 bg-[#FAFAFA] px-3 py-2 text-[12px]"
                        >
                          <summary className="cursor-pointer font-mono text-zinc-500 select-none">
                            工具返回 · {m.toolName || "tool"}
                          </summary>
                          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[11.5px] text-zinc-600">
                            {m.content.slice(0, 3000)}
                          </pre>
                        </details>
                      ) : (
                        <div key={i} className="rounded-xl border border-zinc-200/80 bg-white px-4 py-3">
                          <MarkdownView content={m.content} />
                        </div>
                      ),
                    )}
                </div>
              ) : detail.lastOutput ? (
                <div className="rounded-xl border border-zinc-200/80 bg-white px-4 py-3">
                  <MarkdownView content={detail.lastOutput} />
                </div>
              ) : (
                <div className="flex items-center justify-center py-10 text-[12.5px] text-zinc-400 gap-2">
                  <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                  <span>子 Agent 正在思考与执行中，结果将实时更新...</span>
                </div>
              )}
            </>
          ) : (
            <div className="space-y-1.5">
              {detail.trace.length === 0 ? (
                <div className="py-12 text-center text-[12.5px] text-zinc-400">暂无工具执行记录</div>
              ) : (
                detail.trace.map((line, i) => (
                  <div
                    key={i}
                    className="rounded-lg border border-zinc-100 bg-[#FAFAFA] px-3 py-2 font-mono text-[11.5px] text-zinc-700 break-all"
                  >
                    {line}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export const OpenInEditorButton: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [expandedAgentId, setExpandedAgentId] = useState<string | null>(null);
  const [detailAgentId, setDetailAgentId] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  const launch = async (target: "vscode" | "cursor" | "explorer" | "terminal", label: string) => {
    setOpen(false);
    try {
      const res = await fetch("/api/open-in-editor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target }),
      });
      if (res.ok) {
        toast.success(`已在 ${label} 中打开工作区`);
      } else {
        toast.error(`无法启动 ${label}`);
      }
    } catch {
      toast.error(`无法启动 ${label}`);
    }
  };

  return (
    <div className="relative" ref={wrapRef}>
      <button
        onClick={() => setOpen((v) => !v)}
        title="在外部编辑器 / 终端打开当前工作区"
        className="inline-flex h-7 items-center gap-1 rounded-lg border border-zinc-200/80 bg-white px-2 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 transition-colors cursor-pointer"
      >
        <Code2 className="h-3.5 w-3.5 text-blue-600" />
        <ChevronDown className="h-3 w-3 text-zinc-400" />
      </button>

      {open && (
        <div className="absolute right-0 top-9 z-50 w-48 rounded-2xl border border-zinc-200/90 bg-white p-1.5 shadow-xl text-[12.5px]">
          <button
            onClick={() => void launch("vscode", "VS Code")}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-zinc-800 hover:bg-zinc-100 cursor-pointer"
          >
            <Code2 className="h-3.5 w-3.5 text-blue-600" />
            <span>在 VS Code 中打开</span>
          </button>
          <button
            onClick={() => void launch("cursor", "Cursor")}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-zinc-800 hover:bg-zinc-100 cursor-pointer"
          >
            <Code2 className="h-3.5 w-3.5 text-zinc-700" />
            <span>在 Cursor 中打开</span>
          </button>
          <button
            onClick={() => void launch("explorer", "文件资源管理器")}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-zinc-800 hover:bg-zinc-100 cursor-pointer"
          >
            <FolderOpen className="h-3.5 w-3.5 text-amber-600" />
            <span>文件资源管理器</span>
          </button>
          <button
            onClick={() => void launch("terminal", "系统终端")}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-zinc-800 hover:bg-zinc-100 cursor-pointer"
          >
            <Terminal className="h-3.5 w-3.5 text-zinc-500" />
            <span>系统终端 (PowerShell)</span>
          </button>
        </div>
      )}
    </div>
  );
};

export const ActivityPopoverButton: React.FC<{
  state: AppState;
  onRefreshState: () => void;
  onQuickCommand: (cmd: string) => void;
}> = ({ state, onRefreshState, onQuickCommand }) => {
  const [open, setOpen] = useState(false);
  const [expandedAgentId, setExpandedAgentId] = useState<string | null>(null);
  const [detailAgentId, setDetailAgentId] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  const steps = state.plan?.steps ?? [];
  const doneSteps = steps.filter((s) => s.status === "done").length;
  const subagents = state.subagents ?? [];
  const bgTasks = state.backgroundTasks ?? [];
  const hasRunning =
    steps.some((s) => s.status === "in_progress") ||
    subagents.some((a) => a.status === "running") ||
    bgTasks.some((t) => t.status === "running");

  const clearDoneTasks = async () => {
    try {
      const res = await fetch("/api/tasks/clear-done", { method: "POST" });
      if (res.ok) {
        onRefreshState();
        toast.success("已清除完成的后台任务");
      }
    } catch {
      // ignore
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
    <div className="relative" ref={wrapRef}>
      <button
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) onRefreshState();
        }}
        title="活动：任务进度、SubAgent 与后台任务"
        className={`relative rounded-md p-1.5 transition-colors cursor-pointer ${
          open ? "bg-zinc-200/80 text-zinc-900" : "text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900"
        }`}
      >
        <ListChecks className="h-4 w-4" />
        {hasRunning && (
          <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-blue-600 animate-pulse" />
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-9 z-50 w-[340px] max-h-[75vh] overflow-y-auto rounded-2xl border border-zinc-200/90 bg-white shadow-2xl">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-3">
            <span className="text-[14px] font-semibold text-zinc-900">活动</span>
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
                  {steps.map((s) => (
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
                      <span
                        className={`truncate ${
                          s.status === "done" ? "text-zinc-400 line-through" : "text-zinc-800"
                        }`}
                      >
                        {s.title}
                      </span>
                    </div>
                  ))}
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
                <div className="space-y-1.5">
                  {subagents.map((a) => {
                    const m = statusMeta(a.status);
                    const isExp = expandedAgentId === a.id;
                    const durSec = a.finishedAt && a.startedAt ? ((a.finishedAt - a.startedAt) / 1000).toFixed(1) : null;
                    return (
                      <div key={a.id} className="rounded-xl border border-transparent hover:border-zinc-100">
                        <button
                          onClick={() => setExpandedAgentId(isExp ? null : a.id)}
                          className="flex w-full items-center justify-between gap-2 rounded-xl px-2 py-1.5 text-left hover:bg-zinc-50 cursor-pointer"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-zinc-200 bg-[#FAFAFA] text-zinc-600">
                              <Bot className="h-3.5 w-3.5" />
                            </span>
                            <span className="truncate text-[13px] font-medium text-zinc-800">{a.role}</span>
                          </div>
                          <span className="inline-flex shrink-0 items-center gap-1.5 text-[11.5px] text-zinc-500">
                            <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
                            <span>{m.label}</span>
                            <ChevronRight
                              className={`h-3.5 w-3.5 text-zinc-300 transition-transform ${isExp ? "rotate-90" : ""}`}
                            />
                          </span>
                        </button>
                        {isExp && (
                          <div className="mx-2 mb-2 rounded-lg border border-zinc-200/80 bg-[#FAFAFA] px-3 py-2 text-[11.5px] text-zinc-600 space-y-1.5">
                            <div className="flex items-center justify-between font-mono text-[11px] text-zinc-500">
                              <span>ID: {a.id.slice(0, 12)}</span>
                              <span>{a.tokens.toLocaleString()} tokens{durSec ? ` · ${durSec}s` : ""}</span>
                            </div>
                            {a.task && (
                              <div className="line-clamp-2 text-[11.5px] text-zinc-600 leading-relaxed">{a.task}</div>
                            )}
                            {a.lastStep && (
                              <div className="truncate font-mono text-[10.5px] text-zinc-400">{a.lastStep}</div>
                            )}
                            <div className="flex items-center justify-between pt-0.5">
                              <button
                                onClick={() => {
                                  setOpen(false);
                                  setDetailAgentId(a.id);
                                }}
                                className="text-[11.5px] font-medium text-blue-600 hover:underline cursor-pointer"
                              >
                                查看对话细节 →
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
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
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            {/* Section 4: Time Machine Checkpoints (/rewind) */}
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
        </div>
      )}

      {detailAgentId && (
        <SubagentDetailModal subagentId={detailAgentId} onClose={() => setDetailAgentId(null)} />
      )}
    </div>
  );
};
