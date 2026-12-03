import React, { useEffect, useState } from "react";
import {
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import type { AppNotification, ScheduledTask } from "../types";

interface SchedulesViewProps {
  onNotificationsSync?: (notifications: AppNotification[]) => void;
}

function formatTime(ts?: number): string {
  if (!ts) return "尚未运行";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const SchedulesView: React.FC<SchedulesViewProps> = ({ onNotificationsSync }) => {
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [runningIds, setRunningIds] = useState<Record<string, boolean>>({});
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  // Create form state
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [scheduleType, setScheduleType] = useState<"interval" | "cron">("interval");
  const [intervalMinutes, setIntervalMinutes] = useState(60);
  const [cronExpr, setCronExpr] = useState("0 9 * * *");
  const [submitting, setSubmitting] = useState(false);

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
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) {
      toast.error("请输入定时任务 Prompt");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim() || "定时巡检任务",
          prompt: prompt.trim(),
          scheduleType,
          intervalMinutes: scheduleType === "interval" ? Math.max(1, Number(intervalMinutes) || 60) : undefined,
          cronExpr: scheduleType === "cron" ? cronExpr.trim() || "0 9 * * *" : undefined,
          enabled: true,
        }),
      });
      const data = (await res.json()) as { task?: ScheduledTask; error?: string };
      if (!res.ok || !data.task) {
        toast.error(data.error || "创建定时任务失败");
        return;
      }
      setTasks((prev) => [data.task!, ...prev]);
      setName("");
      setPrompt("");
      toast.success(`已创建定时任务: ${data.task.name}`);
    } catch (err) {
      toast.error(`创建失败: ${(err as Error).message}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggle = async (task: ScheduledTask) => {
    const nextEnabled = !task.enabled;
    setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, enabled: nextEnabled } : t)));
    const res = await fetch(`/api/schedules/${encodeURIComponent(task.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: nextEnabled }),
    });
    if (!res.ok) {
      setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, enabled: task.enabled } : t)));
      toast.error("更新任务状态失败");
    }
  };

  const handleRunNow = async (task: ScheduledTask) => {
    setRunningIds((prev) => ({ ...prev, [task.id]: true }));
    try {
      const res = await fetch(`/api/schedules/${encodeURIComponent(task.id)}/run`, {
        method: "POST",
      });
      const data = (await res.json()) as {
        task?: ScheduledTask;
        notification?: AppNotification;
        error?: string;
      };
      if (!res.ok || !data.task) {
        toast.error(data.error || "执行失败");
        return;
      }
      setTasks((prev) => prev.map((t) => (t.id === task.id ? data.task! : t)));
      setExpandedIds((prev) => ({ ...prev, [task.id]: true }));
    } catch (err) {
      toast.error(`执行失败: ${(err as Error).message}`);
    } finally {
      setRunningIds((prev) => ({ ...prev, [task.id]: false }));
    }
  };

  const handleDelete = async (task: ScheduledTask) => {
    const res = await fetch(`/api/schedules/${encodeURIComponent(task.id)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setTasks((prev) => prev.filter((t) => t.id !== task.id));
      toast.success(`已删除任务: ${task.name}`);
    } else {
      toast.error("删除任务失败");
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-white px-10 py-8">
      <div className="mx-auto max-w-4xl space-y-7">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-2 text-[20px] font-semibold text-zinc-900">
              <CalendarClock className="h-5 w-5 text-blue-600" />
              <span>定时任务</span>
            </h1>
            <p className="mt-1 text-[13px] text-zinc-500">
              在独立后台会话中按间隔或 Cron 表达式自动执行提示词，不污染当前主对话，并实时推送结果通知
            </p>
          </div>
          <button
            onClick={() => void loadSchedules()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12.5px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>刷新</span>
          </button>
        </div>

        {/* Create Task Card */}
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="rounded-2xl border border-zinc-200/80 bg-[#FAFAFA] p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div className="text-[14px] font-medium text-zinc-900">新建定时任务</div>
            <div className="inline-flex rounded-lg border border-zinc-200 bg-white p-0.5 text-[12px]">
              <button
                type="button"
                onClick={() => setScheduleType("interval")}
                className={`rounded-md px-2.5 py-1 transition-colors cursor-pointer ${
                  scheduleType === "interval"
                    ? "bg-zinc-900 font-medium text-white"
                    : "text-zinc-600 hover:text-zinc-900"
                }`}
              >
                间隔执行
              </button>
              <button
                type="button"
                onClick={() => setScheduleType("cron")}
                className={`rounded-md px-2.5 py-1 transition-colors cursor-pointer ${
                  scheduleType === "cron"
                    ? "bg-zinc-900 font-medium text-white"
                    : "text-zinc-600 hover:text-zinc-900"
                }`}
              >
                Cron 表达式
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[12px] font-medium text-zinc-600">任务名称</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：每日代码健康巡检"
                className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[13px] text-zinc-900 outline-none focus:border-blue-500"
              />
            </div>

            {scheduleType === "interval" ? (
              <div>
                <label className="mb-1 block text-[12px] font-medium text-zinc-600">执行间隔（分钟）</label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    value={intervalMinutes}
                    onChange={(e) => setIntervalMinutes(Number(e.target.value))}
                    className="w-24 rounded-xl border border-zinc-200 bg-white px-3 py-2 font-mono text-[13px] text-zinc-900 outline-none focus:border-blue-500"
                  />
                  <div className="flex items-center gap-1">
                    {[15, 30, 60, 240].map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setIntervalMinutes(m)}
                        className={`rounded-lg border px-2 py-1 font-mono text-[11px] cursor-pointer ${
                          intervalMinutes === m
                            ? "border-blue-200 bg-blue-50 text-blue-700"
                            : "border-zinc-200 bg-white text-zinc-500 hover:bg-zinc-50"
                        }`}
                      >
                        {m >= 60 ? `${m / 60}h` : `${m}m`}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div>
                <label className="mb-1 block text-[12px] font-medium text-zinc-600">
                  Cron（分 时 日 月 周）
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={cronExpr}
                    onChange={(e) => setCronExpr(e.target.value)}
                    placeholder="0 9 * * *"
                    className="flex-1 rounded-xl border border-zinc-200 bg-white px-3 py-2 font-mono text-[13px] text-zinc-900 outline-none focus:border-blue-500"
                  />
                  {[
                    { label: "每日9点", expr: "0 9 * * *" },
                    { label: "每30分", expr: "*/30 * * * *" },
                  ].map((p) => (
                    <button
                      key={p.expr}
                      type="button"
                      onClick={() => setCronExpr(p.expr)}
                      className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div>
            <label className="mb-1 block text-[12px] font-medium text-zinc-600">执行 Prompt</label>
            <textarea
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="描述每次触发时让 Agent 自动完成的任务，例如：总结最近 24 小时的改动与待办事项..."
              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[13px] text-zinc-900 outline-none focus:border-blue-500 resize-y"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting || !prompt.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-[13px] font-medium text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              <span>创建任务</span>
            </button>
          </div>
        </form>

        {/* Task List */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-medium text-zinc-900">已配置任务 ({tasks.length})</h2>
            <span className="text-[12px] text-zinc-400">持久化于 ~/.dancoder/schedules.json</span>
          </div>

          {loading ? (
            <div className="rounded-2xl border border-zinc-200/80 bg-white p-8 text-center text-[13px] text-zinc-400">
              正在加载定时任务...
            </div>
          ) : tasks.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-zinc-200 bg-[#FAFAFA] p-10 text-center text-[13px] text-zinc-400">
              暂无定时任务，请在上方创建第一个自动执行任务
            </div>
          ) : (
            tasks.map((task) => {
              const isRunning = Boolean(runningIds[task.id]);
              const isExpanded = Boolean(expandedIds[task.id]);
              return (
                <div
                  key={task.id}
                  className="rounded-2xl border border-zinc-200/85 bg-white transition-shadow hover:shadow-xs"
                >
                  <div className="flex items-start justify-between gap-4 p-4">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[14px] font-medium text-zinc-900">{task.name}</span>
                        <span className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-zinc-50 px-2 py-0.5 font-mono text-[11px] text-zinc-600">
                          <Clock className="h-3 w-3 text-zinc-400" />
                          {task.scheduleType === "cron"
                            ? task.cronExpr
                            : `每 ${task.intervalMinutes ?? 60} 分钟`}
                        </span>
                        {task.lastStatus === "ok" && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-700">
                            <CheckCircle2 className="h-3 w-3" /> 成功 · {formatTime(task.lastRunAt)}
                          </span>
                        )}
                        {task.lastStatus === "error" && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] text-rose-700">
                            <XCircle className="h-3 w-3" /> 失败 · {formatTime(task.lastRunAt)}
                          </span>
                        )}
                      </div>
                      <p className="text-[12.5px] text-zinc-500 line-clamp-2">{task.prompt}</p>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {/* Enable toggle */}
                      <button
                        type="button"
                        onClick={() => void handleToggle(task)}
                        title={task.enabled ? "已启用（点击暂停）" : "已暂停（点击启用）"}
                        className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors cursor-pointer ${
                          task.enabled ? "bg-blue-600" : "bg-zinc-200"
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                            task.enabled ? "translate-x-4.5" : "translate-x-1"
                          }`}
                        />
                      </button>

                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={() => void handleRunNow(task)}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[12px] text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
                      >
                        {isRunning ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
                        ) : (
                          <Play className="h-3.5 w-3.5 text-emerald-600" />
                        )}
                        <span>{isRunning ? "运行中" : "立即运行"}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleDelete(task)}
                        title="删除任务"
                        className="rounded-lg p-1.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Expandable Run History & Report */}
                  {(task.runHistory.length > 0 || task.lastOutput) && (
                    <div className="border-t border-zinc-100 px-4 py-2">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedIds((prev) => ({ ...prev, [task.id]: !prev[task.id] }))
                        }
                        className="inline-flex items-center gap-1 text-[12px] text-zinc-500 hover:text-zinc-800 cursor-pointer"
                      >
                        {isExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                        <span>执行报告与历史 ({task.runHistory.length})</span>
                      </button>

                      {isExpanded && (
                        <div className="mt-2.5 space-y-2.5 pb-2">
                          {task.lastOutput && (
                            <div className="rounded-xl border border-zinc-200/80 bg-[#FAFAFA] p-3">
                              <div className="mb-1 text-[11px] font-medium text-zinc-500">最新输出</div>
                              <pre className="max-h-48 overflow-auto whitespace-pre-wrap font-mono text-[12px] text-zinc-700">
                                {task.lastOutput}
                              </pre>
                            </div>
                          )}
                          {task.runHistory.length > 0 && (
                            <div className="space-y-1">
                              {task.runHistory.slice(0, 8).map((r, i) => (
                                <div
                                  key={`${r.ranAt}-${i}`}
                                  className="flex items-center justify-between gap-3 rounded-lg bg-zinc-50 px-2.5 py-1.5 text-[12px]"
                                >
                                  <div className="flex min-w-0 items-center gap-2">
                                    <span
                                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                        r.status === "ok" ? "bg-emerald-500" : "bg-rose-500"
                                      }`}
                                    />
                                    <span className="truncate text-zinc-700">{r.summary}</span>
                                  </div>
                                  <span className="shrink-0 font-mono text-[11px] text-zinc-400">
                                    {formatTime(r.ranAt)} · {(r.durationMs / 1000).toFixed(1)}s
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
