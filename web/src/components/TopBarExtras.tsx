import React, { useEffect, useRef, useState } from "react";
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Code2,
  FolderOpen,
  ListChecks,
  Loader2,
  Terminal,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import type { AppState } from "../types";

export const OpenInEditorButton: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [expandedAgentId, setExpandedAgentId] = useState<string | null>(null);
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
  onOpenHarnessTab: () => void;
}> = ({ state, onRefreshState, onOpenHarnessTab }) => {
  const [open, setOpen] = useState(false);
  const [expandedAgentId, setExpandedAgentId] = useState<string | null>(null);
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
                          <div className="mx-2 mb-2 rounded-lg border border-zinc-200/80 bg-[#FAFAFA] px-3 py-2 text-[11.5px] text-zinc-600 space-y-1">
                            <div className="flex items-center justify-between font-mono text-[11px] text-zinc-500">
                              <span>ID: {a.id.slice(0, 12)}</span>
                              <span>{a.tokens.toLocaleString()} tokens{durSec ? ` · ${durSec}s` : ""}</span>
                            </div>
                            <button
                              onClick={() => {
                                setOpen(false);
                                onOpenHarnessTab();
                              }}
                              className="text-[11.5px] font-medium text-blue-600 hover:underline cursor-pointer"
                            >
                              查看完整运行透视 →
                            </button>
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
                      <button
                        key={t.id}
                        onClick={() => {
                          setOpen(false);
                          onOpenHarnessTab();
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-xl px-2 py-1.5 text-left hover:bg-zinc-50 cursor-pointer"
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
                          <ChevronRight className="h-3.5 w-3.5 text-zinc-300" />
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
