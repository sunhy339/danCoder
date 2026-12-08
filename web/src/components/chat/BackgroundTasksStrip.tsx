import React, { useEffect, useState } from "react";
import { Bot, ChevronDown, ChevronUp, Globe, Loader2, RefreshCw, Square, Terminal, X } from "lucide-react";
import type { AppState } from "../../types";
import {
  fmtDuration,
  formatSubagentDisplayName,
  formatSubagentRoleLabel,
  formatSubagentStep,
} from "../../lib/activityModel";
import { Badge, StatusDot } from "../ui/Badge";

interface BackgroundTasksStripProps {
  backgroundTasks?: AppState["backgroundTasks"];
  subagents?: AppState["subagents"];
  onRefreshState?: () => void;
}

interface TaskOutputPayload {
  id: string;
  label: string;
  command: string;
  status: string;
  exitCode: number | null;
  output: string;
  totalLines: number;
}

/**
 * Compact docked bar above the composer whenever background shell daemons or
 * background subagents are actively running. Allows one-click live log inspection
 * and clean termination without leaving the conversation flow.
 */
export const BackgroundTasksStrip: React.FC<BackgroundTasksStripProps> = ({
  backgroundTasks = [],
  subagents = [],
  onRefreshState,
}) => {
  const runningTasks = backgroundTasks.filter((t) => t.status === "running");
  const runningSubagents = subagents.filter((s) => s.status === "running");
  const totalRunning = runningTasks.length + runningSubagents.length;

  const [expanded, setExpanded] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [taskDetail, setTaskDetail] = useState<TaskOutputPayload | null>(null);
  const [loadingLog, setLoadingLog] = useState(false);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (totalRunning === 0) {
      setExpanded(false);
      setSelectedTaskId(null);
      setTaskDetail(null);
      return;
    }
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [totalRunning]);

  const fetchTaskOutput = async (taskId: string) => {
    setLoadingLog(true);
    try {
      const res = await fetch(`/api/background-tasks/${encodeURIComponent(taskId)}/output?tail=80`);
      if (res.ok) {
        const data = (await res.json()) as { task?: TaskOutputPayload };
        if (data.task) setTaskDetail(data.task);
      }
    } catch {
      // ignore network jitter
    } finally {
      setLoadingLog(false);
    }
  };

  useEffect(() => {
    if (!selectedTaskId) return;
    void fetchTaskOutput(selectedTaskId);
  }, [selectedTaskId]);

  const handleStopTask = async (taskId: string) => {
    if (stoppingId) return;
    setStoppingId(taskId);
    try {
      const res = await fetch(`/api/background-tasks/${encodeURIComponent(taskId)}/stop`, {
        method: "POST",
      });
      if (res.ok) {
        if (selectedTaskId === taskId) {
          setSelectedTaskId(null);
          setTaskDetail(null);
        }
        onRefreshState?.();
      }
    } catch {
      // ignore
    } finally {
      setStoppingId(null);
    }
  };

  const openPreviewUrl = (url: string) => {
    window.dispatchEvent(new CustomEvent("dancoder:open-url", { detail: { url } }));
  };

  if (totalRunning === 0) return null;

  const summaryParts: string[] = [];
  if (runningTasks.length > 0) summaryParts.push(`${runningTasks.length} 个后台进程`);
  if (runningSubagents.length > 0) summaryParts.push(`${runningSubagents.length} 个子代理`);
  const firstPreviewTask = runningTasks.find((t) => Boolean(t.previewUrl));

  return (
    <div className="mb-2 overflow-hidden rounded-xl border border-zinc-200/90 bg-[#FAFAFA]">
      <div className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-[12px] text-zinc-600 hover:bg-zinc-100/80 transition-colors">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
        >
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600" />
          <span className="font-medium text-zinc-800">后台运行中 · {summaryParts.join(" / ")}</span>
          {!expanded && runningTasks[0] && (
            <span className="truncate font-mono text-[11px] text-zinc-400">{runningTasks[0].label}</span>
          )}
        </button>
        <div className="flex shrink-0 items-center gap-1.5">
          {!expanded && firstPreviewTask?.previewUrl && (
            <button
              type="button"
              onClick={() => openPreviewUrl(firstPreviewTask.previewUrl!)}
              title={`在右侧浏览器打开 ${firstPreviewTask.previewUrl}`}
              className="inline-flex items-center gap-1 rounded-md border border-blue-200/80 bg-blue-50/70 px-2 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100 transition-colors cursor-pointer"
            >
              <Globe className="h-3 w-3" />
              <span>预览</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex shrink-0 items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-700 cursor-pointer"
          >
            <span>{expanded ? "收起" : "查看"}</span>
            {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="border-t border-zinc-200/80 bg-white px-2.5 py-2 space-y-1.5">
          {runningTasks.map((t) => {
            const elapsed = fmtDuration(Math.max(1000, now - t.startedAt));
            const isSelected = selectedTaskId === t.id;
            return (
              <div
                key={t.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-zinc-100 bg-[#FAFAFA] px-2.5 py-1.5 text-[12px]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Terminal className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                  <span className="truncate font-medium text-zinc-800" title={t.command}>
                    {t.label}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-zinc-400">{elapsed}</span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {t.previewUrl && (
                    <button
                      type="button"
                      onClick={() => openPreviewUrl(t.previewUrl!)}
                      title={`在右侧浏览器打开 ${t.previewUrl}`}
                      className="inline-flex items-center gap-1 rounded-md border border-blue-200/80 bg-blue-50/70 px-2 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100 transition-colors cursor-pointer"
                    >
                      <Globe className="h-3 w-3" />
                      <span>预览</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedTaskId(isSelected ? null : t.id)}
                    className={`rounded-md px-2 py-0.5 text-[11px] transition-colors cursor-pointer ${
                      isSelected
                        ? "bg-zinc-200 font-medium text-zinc-900"
                        : "text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900"
                    }`}
                  >
                    {isSelected ? "隐藏日志" : "查看日志"}
                  </button>
                  <button
                    type="button"
                    disabled={stoppingId === t.id}
                    onClick={() => void handleStopTask(t.id)}
                    title="停止该后台进程"
                    className="inline-flex items-center gap-1 rounded-md border border-rose-200/80 bg-rose-50/70 px-2 py-0.5 text-[11px] font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50 cursor-pointer"
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                    <span>{stoppingId === t.id ? "停止中" : "停止"}</span>
                  </button>
                </div>
              </div>
            );
          })}

          {runningSubagents.map((s) => {
            const elapsed = fmtDuration(Math.max(1000, now - s.startedAt));
            return (
              <div
                key={s.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2.5 py-1.5 text-[12px]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <StatusDot tone="brand" pulse />
                  <Bot className="h-3.5 w-3.5 shrink-0 text-[var(--dc-brand)]" />
                  <span className="truncate font-medium text-[var(--dc-text)]">
                    {formatSubagentDisplayName(s.role, s.task, s.id)}
                  </span>
                  <Badge tone={s.readOnly ? "neutral" : "warning"}>
                    {formatSubagentRoleLabel(s.role)} · {s.readOnly ? "只读" : "读写"}
                  </Badge>
                  {s.lastStep && (
                    <span className="truncate text-[11.5px] text-[var(--dc-muted)]">
                      {formatSubagentStep(s.lastStep)}
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] text-[var(--dc-muted)] tabular-nums">
                  {typeof s.traceCount === "number" && s.traceCount > 0 && <span>{s.traceCount} 步</span>}
                  {s.tokens > 0 && <span>{(s.tokens / 1000).toFixed(1)}k tok</span>}
                  <span>{elapsed}</span>
                </div>
              </div>
            );
          })}

          {selectedTaskId && (
            <div className="mt-1.5 overflow-hidden rounded-lg border border-zinc-200 bg-zinc-950 text-zinc-100">
              <div className="flex items-center justify-between border-b border-zinc-800 px-2.5 py-1 text-[11px] font-mono text-zinc-400">
                <span className="truncate">
                  {taskDetail ? `${taskDetail.label} (${taskDetail.totalLines} 行)` : selectedTaskId}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void fetchTaskOutput(selectedTaskId)}
                    title="刷新日志"
                    className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"
                  >
                    <RefreshCw className={`h-3 w-3 ${loadingLog ? "animate-spin" : ""}`} />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedTaskId(null);
                      setTaskDetail(null);
                    }}
                    title="关闭日志"
                    className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              </div>
              <pre className="max-h-44 overflow-auto p-2.5 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-words text-zinc-200">
                {taskDetail?.output || (loadingLog ? "加载日志中..." : "(暂无输出)")}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
