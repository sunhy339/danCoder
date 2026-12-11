import React, { useEffect, useMemo, useState } from "react";
import {
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Folder,
  Info,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import type { AppNotification, ScheduledTask } from "../types";
import { Dropdown, type DropdownOption } from "./Dropdown";

interface SchedulesViewProps {
  workspaceRoot: string;
  defaultModel: string;
  models: string[];
  onNotificationsSync?: (notifications: AppNotification[]) => void;
}

type FrequencyPreset = "daily" | "hourly" | "weekly" | "interval" | "cron";

const FREQ_OPTIONS: DropdownOption[] = [
  { value: "daily", label: "每天", description: "按固定时间每日执行" },
  { value: "hourly", label: "每小时", description: "每隔 60 分钟自动执行" },
  { value: "weekly", label: "每周一", description: "每周一固定时间执行" },
  { value: "interval", label: "自定义间隔", description: "按分钟数循环执行" },
  { value: "cron", label: "自定义 Cron", description: "5 段标准 Cron 表达式" },
];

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
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [workflowOptions, setWorkflowOptions] = useState<Array<{ id: string; name: string; description?: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [runningIds, setRunningIds] = useState<Record<string, boolean>>({});
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [showModal, setShowModal] = useState(false);

  // Modal form state
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [prompt, setPrompt] = useState("");
  const [taskModel, setTaskModel] = useState(defaultModel);
  const [freq, setFreq] = useState<FrequencyPreset>("daily");
  const [timeOfDay, setTimeOfDay] = useState("09:00");
  const [intervalMinutes, setIntervalMinutes] = useState(30);
  const [cronExpr, setCronExpr] = useState("0 9 * * *");
  const [timezone, setTimezone] = useState("Asia/Shanghai");
  const [notifyOnComplete, setNotifyOnComplete] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const modelOptions: DropdownOption[] = useMemo(() => {
    const list = models.includes(defaultModel) ? models : [defaultModel, ...models];
    return list.map((m) => ({ value: m, label: m }));
  }, [models, defaultModel]);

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
  }, []);

  const computedSchedule = useMemo(() => {
    const [hhStr = "09", mmStr = "00"] = timeOfDay.split(":");
    const hh = Math.min(23, Math.max(0, Number(hhStr) || 0));
    const mm = Math.min(59, Math.max(0, Number(mmStr) || 0));
    const hhPad = String(hh).padStart(2, "0");
    const mmPad = String(mm).padStart(2, "0");

    if (freq === "daily") {
      return {
        scheduleType: "cron" as const,
        cronExpr: `${mm} ${hh} * * *`,
        intervalMinutes: undefined,
        preview: `每天 ${hhPad}:${mmPad} 执行`,
      };
    }
    if (freq === "weekly") {
      return {
        scheduleType: "cron" as const,
        cronExpr: `${mm} ${hh} * * 1`,
        intervalMinutes: undefined,
        preview: `每周一 ${hhPad}:${mmPad} 执行`,
      };
    }
    if (freq === "hourly") {
      return {
        scheduleType: "interval" as const,
        intervalMinutes: 60,
        cronExpr: undefined,
        preview: "每小时执行一次",
      };
    }
    if (freq === "interval") {
      const mins = Math.max(1, Math.floor(Number(intervalMinutes) || 30));
      return {
        scheduleType: "interval" as const,
        intervalMinutes: mins,
        cronExpr: undefined,
        preview: `每 ${mins} 分钟执行一次`,
      };
    }
    return {
      scheduleType: "cron" as const,
      cronExpr: cronExpr.trim() || "0 9 * * *",
      intervalMinutes: undefined,
      preview: `Cron (${cronExpr.trim() || "0 9 * * *"})`,
    };
  }, [freq, timeOfDay, intervalMinutes, cronExpr]);

  const resetModal = () => {
    setName("");
    setDescription("");
    setPrompt("");
    setTaskModel(defaultModel);
    setFreq("daily");
    setTimeOfDay("09:00");
    setIntervalMinutes(30);
    setCronExpr("0 9 * * *");
    setNotifyOnComplete(true);
  };

  const handleCreate = async () => {
    if (!name.trim() || !prompt.trim() || submitting) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim() || undefined,
          prompt: prompt.trim(),
          model: taskModel || defaultModel,
          timezone: timezone.trim() || "Asia/Shanghai",
          notifyOnComplete,
          scheduleType: computedSchedule.scheduleType,
          intervalMinutes: computedSchedule.intervalMinutes,
          cronExpr: computedSchedule.cronExpr,
          enabled: true,
        }),
      });
      const data = (await res.json()) as { task?: ScheduledTask; error?: string };
      if (!res.ok || !data.task) {
        toast.error(data.error || "创建定时任务失败");
        return;
      }
      setTasks((prev) => [data.task!, ...prev]);
      toast.success(`已创建定时任务「${data.task.name}」`);
      resetModal();
      setShowModal(false);
    } catch (err) {
      toast.error(`创建失败: ${(err as Error).message}`);
    } finally {
      setSubmitting(false);
    }
  };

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
    <div className="flex-1 overflow-y-auto bg-white px-10 py-8">
      <div className="mx-auto max-w-4xl space-y-5">
        {/* Clean CC-Haha Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-[22px] font-bold tracking-tight text-zinc-900">定时任务</h1>
            <p className="mt-1 text-[13px] text-zinc-500">
              按计划或在需要时自动执行工程巡检，结果独立归档并推送通知，不污染主会话。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              onClick={() => void loadSchedules()}
              title="刷新任务列表"
              className="rounded-lg border border-zinc-200 bg-white p-2 text-zinc-500 hover:bg-zinc-50 hover:text-zinc-800 cursor-pointer"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              onClick={() => setShowModal(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-2 text-[13px] font-medium text-white hover:bg-zinc-800 transition-colors cursor-pointer"
            >
              <Plus className="h-4 w-4" /> 新建任务
            </button>
          </div>
        </div>

        {/* Soft Blue Runtime Notice */}
        <div className="flex items-center gap-2.5 rounded-xl border border-blue-100 bg-blue-50/70 px-4 py-2.5 text-[12.5px] text-blue-700">
          <Info className="h-4 w-4 shrink-0 text-blue-600" />
          <span>定时任务仅在桌面应用打开时运行。请确保 DanCoder 持续运行以按时触发任务。</span>
        </div>

        {/* Main Content: Centered Empty State OR Clean Task List */}
        {loading ? (
          <div className="flex items-center justify-center py-24 text-zinc-400">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : tasks.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-zinc-200/90 bg-white py-20 text-center">
            <div className="mb-3.5 flex h-12 w-12 items-center justify-center rounded-2xl border border-zinc-200 bg-[#FAFAFA] text-zinc-500">
              <CalendarClock className="h-6 w-6" />
            </div>
            <div className="text-[15px] font-semibold text-zinc-900">暂无定时任务</div>
            <div className="mt-1 text-[13px] text-zinc-400">创建定时任务来自动化你的工程工作流。</div>
            <button
              onClick={() => setShowModal(true)}
              className="mt-5 inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-4 py-2 text-[13px] font-medium text-zinc-700 hover:bg-zinc-50 hover:border-zinc-300 transition-colors cursor-pointer"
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
                  className="rounded-2xl border border-zinc-200/90 bg-white p-4 transition-colors hover:border-zinc-300"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[14.5px] font-semibold text-zinc-900">{task.name}</span>
                        <span className="rounded-md border border-zinc-200 bg-[#FAFAFA] px-2 py-0.5 text-[11.5px] text-zinc-600">
                          {describeSchedule(task)}
                        </span>
                        {task.model && (
                          <span className="rounded-md bg-blue-50 px-2 py-0.5 font-mono text-[11px] text-blue-700">
                            {task.model}
                          </span>
                        )}
                      </div>
                      {task.description && (
                        <div className="mt-1 text-[12.5px] text-zinc-500">{task.description}</div>
                      )}
                      <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11.5px] text-zinc-400">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" /> 上次运行：{formatTime(task.lastRunAt)}
                        </span>
                        {task.lastStatus === "ok" && (
                          <span className="inline-flex items-center gap-1 text-emerald-600">
                            <CheckCircle2 className="h-3 w-3" /> 成功
                          </span>
                        )}
                        {task.lastStatus === "error" && (
                          <span className="inline-flex items-center gap-1 text-rose-600">
                            <XCircle className="h-3 w-3" /> 失败
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        onClick={() => void handleRunNow(task)}
                        disabled={isRunning}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
                      >
                        {isRunning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                        立即运行
                      </button>

                      <button
                        onClick={() => void handleToggle(task)}
                        className={`rounded-lg px-2.5 py-1.5 text-[12px] font-medium transition-colors cursor-pointer ${
                          task.enabled
                            ? "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                            : "bg-zinc-100 text-zinc-500 hover:bg-zinc-200"
                        }`}
                      >
                        {task.enabled ? "已启用" : "已暂停"}
                      </button>

                      <button
                        onClick={() => setExpandedIds((prev) => ({ ...prev, [task.id]: !isExpanded }))}
                        title="查看详情与历史报告"
                        className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
                      >
                        {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                      </button>

                      <button
                        onClick={() => void handleDelete(task)}
                        title="删除任务"
                        className="rounded-lg p-1.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="mt-3 space-y-2.5 border-t border-zinc-100 pt-3 text-[12.5px]">
                      <div>
                        <div className="mb-1 text-[11px] font-medium text-zinc-400">执行 Prompt</div>
                        <div className="rounded-xl border border-zinc-200/80 bg-[#FAFAFA] px-3 py-2 text-zinc-700 whitespace-pre-wrap">
                          {task.prompt}
                        </div>
                      </div>
                      {task.lastOutput && (
                        <div>
                          <div className="mb-1 text-[11px] font-medium text-zinc-400">最近一次完整输出</div>
                          <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-zinc-200/80 bg-[#FAFAFA] p-3 font-mono text-[11.5px] leading-relaxed text-zinc-700">
                            {task.lastOutput}
                          </pre>
                        </div>
                      )}
                      {task.runHistory.length > 0 && (
                        <div>
                          <div className="mb-1 text-[11px] font-medium text-zinc-400">
                            执行历史 ({task.runHistory.length})
                          </div>
                          <div className="space-y-1">
                            {task.runHistory.slice(0, 6).map((h, i) => (
                              <div
                                key={`${h.ranAt}-${i}`}
                                className="flex items-center justify-between gap-2 rounded-lg bg-[#FAFAFA] px-2.5 py-1.5 text-[11.5px]"
                              >
                                <span className="truncate text-zinc-600">{h.summary}</span>
                                <span className="shrink-0 font-mono text-zinc-400">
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

      {/* Centered Create Task Modal (CC-Haha Fig 2 style) */}
      {showModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-xs"
          onClick={() => setShowModal(false)}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-[560px] flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between px-6 pt-5 pb-3">
              <h2 className="text-[16px] font-semibold text-zinc-900">新建定时任务</h2>
              <button
                onClick={() => setShowModal(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="flex-1 space-y-4 overflow-y-auto px-6 pb-5">
              <div className="flex items-center gap-2 rounded-xl border border-blue-100 bg-blue-50/70 px-3.5 py-2 text-[12px] text-blue-700">
                <Info className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                <span>本地任务仅在电脑唤醒且 DanCoder 运行时触发。</span>
              </div>

              <div>
                <label className="mb-1 block text-[12.5px] font-medium text-zinc-800">
                  名称 <span className="text-rose-500">*</span>
                </label>
                <input
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="daily-code-review"
                  className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[13px] text-zinc-900 outline-none focus:border-zinc-400"
                />
              </div>

              <div>
                <label className="mb-1 block text-[12.5px] font-medium text-zinc-800">描述</label>
                <input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="审查昨天的提交并标记可疑之处"
                  className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[13px] text-zinc-900 outline-none focus:border-zinc-400"
                />
              </div>

              {/* Embedded Prompt Card with Workspace + Independent Model Picker */}
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="block text-[12.5px] font-medium text-zinc-800">
                    执行指令 (Prompt / 工作流) <span className="text-rose-500">*</span>
                  </label>
                  {workflowOptions.length > 0 && (
                    <Dropdown
                      value=""
                      placeholder="+ 绑定工作流模板..."
                      align="right"
                      onChange={(wfId) => {
                        if (!wfId) return;
                        const wf = workflowOptions.find((w) => w.id === wfId);
                        if (!name.trim() && wf) setName(`wf-${wf.id}`);
                        if (!description.trim() && wf?.description) setDescription(wf.description.slice(0, 80));
                        setPrompt(`/wf ${wfId} ${prompt.replace(/^\/wf\s+\S+\s*/i, "").trim() || "执行定时巡检并输出报告"}`);
                      }}
                      maxWidthClass="max-w-[220px]"
                      triggerClassName="w-auto rounded-lg border-indigo-200 bg-indigo-50/70 px-2.5 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100/70"
                      menuClassName="w-[260px]"
                      options={workflowOptions.map((w) => ({
                        value: w.id,
                        label: w.name,
                        description: w.description?.slice(0, 50),
                      }))}
                    />
                  )}
                </div>
                <div className="rounded-xl border border-zinc-200 bg-white focus-within:border-zinc-400">
                  <textarea
                    rows={4}
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder="查看过去 24 小时的提交。总结变更内容，标记有风险的模式或缺失的测试，并记录值得跟进的事项。"
                    className="w-full resize-none rounded-t-xl bg-transparent px-3.5 py-2.5 text-[13px] leading-relaxed text-zinc-900 placeholder-zinc-400 outline-none"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 bg-[#FAFAFA] px-3 py-2 rounded-b-xl">
                    <span className="inline-flex max-w-[260px] items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 font-mono text-[11px] text-zinc-600">
                      <Folder className="h-3 w-3 shrink-0 text-zinc-400" />
                      <span className="truncate">{workspaceRoot}</span>
                    </span>
                    <Dropdown
                      ghost
                      direction="up"
                      align="right"
                      searchable
                      maxWidthClass="max-w-[180px]"
                      triggerPrefix={<Sparkles className="h-3.5 w-3.5 text-zinc-500" />}
                      value={taskModel || defaultModel}
                      options={modelOptions}
                      onChange={setTaskModel}
                    />
                  </div>
                </div>
              </div>

              {/* Human-Friendly Frequency + Time Picker */}
              <div className="space-y-2.5">
                <label className="block text-[12.5px] font-medium text-zinc-800">频率</label>
                <Dropdown
                  value={freq}
                  options={FREQ_OPTIONS}
                  onChange={(v) => setFreq(v as FrequencyPreset)}
                  maxWidthClass="max-w-none"
                />
                {(freq === "daily" || freq === "weekly") && (
                  <input
                    type="time"
                    value={timeOfDay}
                    onChange={(e) => setTimeOfDay(e.target.value)}
                    className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 font-mono text-[13px] text-zinc-900 outline-none focus:border-zinc-400"
                  />
                )}
                {freq === "interval" && (
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      value={intervalMinutes}
                      onChange={(e) => setIntervalMinutes(Number(e.target.value) || 30)}
                      className="w-28 rounded-xl border border-zinc-200 bg-white px-3 py-2 font-mono text-[13px] text-zinc-900 outline-none focus:border-zinc-400"
                    />
                    <span className="text-[12.5px] text-zinc-500">分钟执行一次</span>
                  </div>
                )}
                {freq === "cron" && (
                  <input
                    value={cronExpr}
                    onChange={(e) => setCronExpr(e.target.value)}
                    placeholder="0 9 * * *"
                    className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 font-mono text-[13px] text-zinc-900 outline-none focus:border-zinc-400"
                  />
                )}
              </div>

              <div>
                <label className="mb-1 block text-[12.5px] font-medium text-zinc-800">时区</label>
                <input
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[13px] text-zinc-800 outline-none focus:border-zinc-400"
                />
              </div>

              <label className="flex items-center gap-2.5 rounded-xl border border-zinc-200 px-3.5 py-2.5 text-[13px] text-zinc-800 cursor-pointer hover:bg-[#FAFAFA]">
                <input
                  type="checkbox"
                  checked={notifyOnComplete}
                  onChange={(e) => setNotifyOnComplete(e.target.checked)}
                  className="h-4 w-4 rounded border-zinc-300 accent-zinc-900"
                />
                <span>完成后推送通知</span>
              </label>
            </div>

            {/* Modal Footer with Live Human Preview */}
            <div className="flex items-center justify-between border-t border-zinc-100 bg-[#FAFAFA] px-6 py-3.5">
              <span className="inline-flex items-center gap-1.5 text-[12px] text-zinc-500">
                <Clock className="h-3.5 w-3.5 text-zinc-400" />
                <span>{computedSchedule.preview}</span>
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setShowModal(false)}
                  className="rounded-xl border border-zinc-200 bg-white px-4 py-1.5 text-[12.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                >
                  取消
                </button>
                <button
                  onClick={() => void handleCreate()}
                  disabled={!name.trim() || !prompt.trim() || submitting}
                  className="rounded-xl bg-zinc-900 px-4 py-1.5 text-[12.5px] font-medium text-white hover:bg-zinc-800 disabled:bg-zinc-200 disabled:text-zinc-400 cursor-pointer"
                >
                  {submitting ? "创建中..." : "创建任务"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
