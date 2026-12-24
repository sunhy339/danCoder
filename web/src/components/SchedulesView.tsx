import React, { useEffect, useState } from "react";
import {
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Info,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useUIStore } from "../stores/uiStore";
import type { AppNotification, ScheduledTask } from "../types";
import { CreateScheduleModal } from "./schedules/CreateScheduleModal";

interface SchedulesViewProps {
  workspaceRoot: string;
  defaultModel: string;
  models: string[];
  onNotificationsSync?: (notifications: AppNotification[]) => void;
}

function formatTime(ts?: number): string {
  if (!ts) return "尚未运行";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function describeSchedule(t: ScheduledTask): string {
  if (t.scheduleType === "interval") {
    const mins = t.intervalMinutes ?? 60;
    if (mins % 60 === 0) return `每 ${mins / 60} 小时`;
    return `每 ${mins} 分钟`;
  }
  const expr = (t.cronExpr || "0 9 * * *").trim();
  const parts = expr.split(/\s+/);
  if (parts.length === 5 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
    const hh = parts[1].padStart(2, "0");
    const mm = parts[0].padStart(2, "0");
    if (parts[2] === "*" && parts[3] === "*" && parts[4] === "*") return `每天 ${hh}:${mm}`;
    if (parts[2] === "*" && parts[3] === "*" && parts[4] === "1") return `每周一 ${hh}:${mm}`;
  }
  return `Cron: ${expr}`;
}

export const SchedulesView: React.FC<SchedulesViewProps> = ({
  workspaceRoot,
  defaultModel,
  models,
  onNotificationsSync,
}) => {
  const experimentalWorkflows = useUIStore((s) => s.experimentalWorkflows);
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [workflowOptions, setWorkflowOptions] = useState<Array<{ id: string; name: string; description?: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [runningIds, setRunningIds] = useState<Record<string, boolean>>({});
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [showModal, setShowModal] = useState(false);

  const loadSchedules = async () => {
    try {
      const res = await fetch("/api/schedules");
      if (!res.ok) return;
      const data = (await res.json()) as {
        tasks?: ScheduledTask[];
        notifications?: AppNotification[];
      };
      setTasks(data.tasks ?? []);
      if (data.notifications && onNotificationsSync) {
        onNotificationsSync(data.notifications);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSchedules();
    if (!experimentalWorkflows) {
      setWorkflowOptions([]);
      return;
    }
    void fetch("/api/acp/workflows")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && Array.isArray(d.workflows)) {
          setWorkflowOptions(
            d.workflows.map((w: { id: string; name: string; description?: string }) => ({
              id: w.id,
              name: w.name,
              description: w.description,
            })),
          );
        }
      })
      .catch(() => {});
  }, [experimentalWorkflows]);

  const handleToggle = async (task: ScheduledTask) => {
    try {
      const res = await fetch(`/api/schedules/${encodeURIComponent(task.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !task.enabled }),
      });
      const data = (await res.json()) as { task?: ScheduledTask };
      if (res.ok && data.task) {
        setTasks((prev) => prev.map((t) => (t.id === task.id ? data.task! : t)));
      }
    } catch {
      toast.error("更新任务状态失败");
    }
  };

  const handleDelete = async (task: ScheduledTask) => {
    try {
      const res = await fetch(`/api/schedules/${encodeURIComponent(task.id)}`, { method: "DELETE" });
      if (res.ok) {
        setTasks((prev) => prev.filter((t) => t.id !== task.id));
        toast.success(`已删除「${task.name}」`);
      }
    } catch {
      toast.error("删除失败");
    }
  };

  const handleRunNow = async (task: ScheduledTask) => {
    if (runningIds[task.id]) return;
    setRunningIds((prev) => ({ ...prev, [task.id]: true }));
    try {
      const res = await fetch(`/api/schedules/${encodeURIComponent(task.id)}/run`, { method: "POST" });
      const data = (await res.json()) as { task?: ScheduledTask; error?: string };
      if (res.ok && data.task) {
        setTasks((prev) => prev.map((t) => (t.id === task.id ? data.task! : t)));
        setExpandedIds((prev) => ({ ...prev, [task.id]: true }));
        toast.success(`「${task.name}」执行完成`);
      } else {
        toast.error(data.error || "执行失败");
      }
    } catch (err) {
      toast.error(`执行失败: ${(err as Error).message}`);
    } finally {
      setRunningIds((prev) => ({ ...prev, [task.id]: false }));
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[var(--dc-bg)] px-10 py-8">
      <div className="mx-auto max-w-4xl space-y-5">
        {/* Clean CC-Haha Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-[22px] font-bold tracking-tight text-[var(--dc-text)]">定时任务</h1>
            <p className="mt-1 text-[13px] text-[var(--dc-muted)]">
              按计划或在需要时自动执行工程巡检，结果独立归档并推送通知，不污染主会话。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              onClick={() => void loadSchedules()}
              title="刷新任务列表"
              className="rounded-lg border border-[var(--dc-border-strong)] bg-[var(--dc-surface)] p-2 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              onClick={() => setShowModal(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--dc-accent)] px-4 py-2 text-[13px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 transition-opacity cursor-pointer"
            >
              <Plus className="h-4 w-4" /> 新建任务
            </button>
          </div>
        </div>

        {/* Soft Blue Runtime Notice */}
        <div className="flex items-center gap-2.5 rounded-xl border border-[var(--dc-brand-border)] bg-[var(--dc-brand-soft)] px-4 py-2.5 text-[12.5px] text-[var(--dc-brand-ink)]">
          <Info className="h-4 w-4 shrink-0 text-[var(--dc-brand)]" />
          <span>定时任务仅在桌面应用打开时运行。请确保 DanCoder 持续运行以按时触发任务。</span>
        </div>

        {/* Main Content: Centered Empty State OR Clean Task List */}
        {loading ? (
          <div className="flex items-center justify-center py-24 text-[var(--dc-subtle)]">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : tasks.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-[var(--dc-border-strong)] bg-[var(--dc-surface)] py-20 text-center">
            <div className="mb-3.5 flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] text-[var(--dc-muted)]">
              <CalendarClock className="h-6 w-6" />
            </div>
            <div className="text-[15px] font-semibold text-[var(--dc-text)]">暂无定时任务</div>
            <div className="mt-1 text-[13px] text-[var(--dc-muted)]">创建定时任务来自动执行日常巡检与汇报。</div>
            <button
              onClick={() => setShowModal(true)}
              className="mt-5 inline-flex items-center gap-1.5 rounded-xl border border-[var(--dc-border-strong)] bg-[var(--dc-surface)] px-4 py-2 text-[13px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] transition-colors cursor-pointer"
            >
              <Plus className="h-4 w-4" /> 新建任务
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {tasks.map((task) => {
              const isRunning = Boolean(runningIds[task.id]);
              const isExpanded = Boolean(expandedIds[task.id]);
              return (
                <div
                  key={task.id}
                  className="rounded-2xl border border-[var(--dc-border-strong)] bg-[var(--dc-surface)] p-4 transition-colors hover:border-[var(--dc-text-3)]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[14.5px] font-semibold text-[var(--dc-text)]">{task.name}</span>
                        <span className="rounded-md border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2 py-0.5 text-[11.5px] text-[var(--dc-text-2)]">
                          {describeSchedule(task)}
                        </span>
                        {task.model && (
                          <span className="rounded-md bg-[var(--dc-brand-soft)] px-2 py-0.5 font-mono text-[11px] text-[var(--dc-brand-ink)]">
                            {task.model}
                          </span>
                        )}
                      </div>
                      {task.description && (
                        <div className="mt-1 text-[12.5px] text-[var(--dc-muted)]">{task.description}</div>
                      )}
                      <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11.5px] text-[var(--dc-subtle)]">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" /> 上次运行：{formatTime(task.lastRunAt)}
                        </span>
                        {task.lastStatus === "ok" && (
                          <span className="inline-flex items-center gap-1 text-[var(--dc-ok)]">
                            <CheckCircle2 className="h-3 w-3" /> 成功
                          </span>
                        )}
                        {task.lastStatus === "error" && (
                          <span className="inline-flex items-center gap-1 text-[var(--dc-er)]">
                            <XCircle className="h-3 w-3" /> 失败
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        onClick={() => void handleRunNow(task)}
                        disabled={isRunning}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border-strong)] bg-[var(--dc-surface)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] disabled:opacity-50 cursor-pointer"
                      >
                        {isRunning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                        立即运行
                      </button>

                      <button
                        onClick={() => void handleToggle(task)}
                        className={`rounded-lg px-2.5 py-1.5 text-[12px] font-medium transition-colors cursor-pointer ${
                          task.enabled
                            ? "bg-[var(--dc-ok-soft)] text-[var(--dc-ok-ink)] hover:opacity-85"
                            : "bg-[var(--dc-surface-2)] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)]"
                        }`}
                      >
                        {task.enabled ? "已启用" : "已暂停"}
                      </button>

                      <button
                        onClick={() => setExpandedIds((prev) => ({ ...prev, [task.id]: !isExpanded }))}
                        title="查看详情与历史报告"
                        className="rounded-lg p-1.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
                      >
                        {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                      </button>

                      <button
                        onClick={() => void handleDelete(task)}
                        title="删除任务"
                        className="rounded-lg p-1.5 text-[var(--dc-muted)] hover:bg-[var(--dc-er-soft)] hover:text-[var(--dc-er)] cursor-pointer"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="mt-3 space-y-2.5 border-t border-[var(--dc-border)] pt-3 text-[12.5px]">
                      <div>
                        <div className="mb-1 text-[11px] font-medium text-[var(--dc-muted)]">执行 Prompt</div>
                        <div className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-2 text-[var(--dc-text-2)] whitespace-pre-wrap">
                          {task.prompt}
                        </div>
                      </div>
                      {task.lastOutput && (
                        <div>
                          <div className="mb-1 text-[11px] font-medium text-[var(--dc-muted)]">最近一次完整输出</div>
                          <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--dc-text-2)]">
                            {task.lastOutput}
                          </pre>
                        </div>
                      )}
                      {task.runHistory.length > 0 && (
                        <div>
                          <div className="mb-1 text-[11px] font-medium text-[var(--dc-muted)]">
                            执行历史 ({task.runHistory.length})
                          </div>
                          <div className="space-y-1">
                            {task.runHistory.slice(0, 6).map((h, i) => (
                              <div
                                key={`${h.ranAt}-${i}`}
                                className="flex items-center justify-between gap-2 rounded-lg bg-[var(--dc-surface-2)] px-2.5 py-1.5 text-[11.5px]"
                              >
                                <span className="truncate text-[var(--dc-text-2)]">{h.summary}</span>
                                <span className="shrink-0 font-mono text-[var(--dc-muted)]">
                                  {formatTime(h.ranAt)} · {(h.durationMs / 1000).toFixed(1)}s
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <CreateScheduleModal
        open={showModal}
        workspaceRoot={workspaceRoot}
        defaultModel={defaultModel}
        models={models}
        experimentalWorkflows={experimentalWorkflows}
        workflowOptions={workflowOptions}
        onClose={() => setShowModal(false)}
        onCreated={(task) => setTasks((prev) => [task, ...prev])}
      />
    </div>
  );
};
