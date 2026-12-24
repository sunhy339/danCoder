import React, { useEffect, useMemo, useState } from "react";
import { Clock, Folder, Info, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import type { ScheduledTask } from "../../types";
import { Dropdown, type DropdownOption } from "../Dropdown";
import { TimePicker } from "../ui/TimePicker";

type FrequencyPreset = "daily" | "hourly" | "weekly" | "interval" | "cron";

const FREQ_OPTIONS: DropdownOption[] = [
  { value: "daily", label: "每天", description: "按固定时间每日执行" },
  { value: "hourly", label: "每小时", description: "每隔 60 分钟自动执行" },
  { value: "weekly", label: "每周一", description: "每周一固定时间执行" },
  { value: "interval", label: "自定义间隔", description: "按分钟数循环执行" },
  { value: "cron", label: "自定义 Cron", description: "5 段标准 Cron 表达式" },
];

export interface CreateScheduleModalProps {
  open: boolean;
  workspaceRoot: string;
  defaultModel: string;
  models: string[];
  experimentalWorkflows?: boolean;
  workflowOptions: Array<{ id: string; name: string; description?: string }>;
  onClose: () => void;
  onCreated: (task: ScheduledTask) => void;
}

export const CreateScheduleModal: React.FC<CreateScheduleModalProps> = ({
  open,
  workspaceRoot,
  defaultModel,
  models,
  experimentalWorkflows = false,
  workflowOptions,
  onClose,
  onCreated,
}) => {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [prompt, setPrompt] = useState("");
  const [selectedWorkspace, setSelectedWorkspace] = useState<string>("");
  const [workspaces, setWorkspaces] = useState<Array<{ path: string; name: string }>>([]);
  const [taskModel, setTaskModel] = useState(defaultModel);
  const [freq, setFreq] = useState<FrequencyPreset>("daily");
  const [timeOfDay, setTimeOfDay] = useState("09:00");
  const [intervalMinutes, setIntervalMinutes] = useState(30);
  const [cronExpr, setCronExpr] = useState("0 9 * * *");
  const [timezone, setTimezone] = useState("Asia/Shanghai");
  const [notifyOnComplete, setNotifyOnComplete] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    setTaskModel(defaultModel);
    void fetch("/api/workspaces")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { workspaces?: Array<{ path: string; name: string }> } | null) => {
        if (d && Array.isArray(d.workspaces)) {
          setWorkspaces(d.workspaces.map((w) => ({ path: w.path, name: w.name })));
        }
      })
      .catch(() => {});
  }, [open, defaultModel]);

  const modelOptions: DropdownOption[] = useMemo(() => {
    const list = models.includes(defaultModel) ? models : [defaultModel, ...models];
    return list.map((m) => ({ value: m, label: m }));
  }, [models, defaultModel]);

  const workspaceOptions: DropdownOption[] = useMemo(() => {
    const opts: DropdownOption[] = [
      { value: "", label: "不绑定项目（通用任务）", description: "不限定本地目录，适合资讯/汇总/通用提醒" },
    ];
    const seen = new Set<string>();
    const pushWs = (p: string, label: string) => {
      const key = p.replace(/\\/g, "/").toLowerCase();
      if (!p || seen.has(key)) return;
      seen.add(key);
      opts.push({ value: p, label, description: p });
    };
    if (workspaceRoot) {
      const curName = workspaceRoot.split(/[\\/]/).filter(Boolean).pop() || workspaceRoot;
      pushWs(workspaceRoot, `${curName}（当前项目）`);
    }
    for (const w of workspaces) {
      pushWs(w.path, w.name);
    }
    return opts;
  }, [workspaces, workspaceRoot]);

  const computedSchedule = useMemo(() => {
    const [hhStr = "09", mmStr = "00"] = timeOfDay.split(":");
    const hh = Math.min(23, Math.max(0, Number(hhStr) || 0));
    const mm = Math.min(59, Math.max(0, Number(mmStr) || 0));
    if (freq === "daily") {
      return {
        scheduleType: "cron" as const,
        cronExpr: `${mm} ${hh} * * *`,
        intervalMinutes: undefined,
        preview: `每天 ${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")} 执行`,
      };
    }
    if (freq === "weekly") {
      return {
        scheduleType: "cron" as const,
        cronExpr: `${mm} ${hh} * * 1`,
        intervalMinutes: undefined,
        preview: `每周一 ${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")} 执行`,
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
    setSelectedWorkspace("");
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
          workspaceRoot: selectedWorkspace || undefined,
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
      onCreated(data.task);
      toast.success(`已创建定时任务「${data.task.name}」`);
      resetModal();
      onClose();
    } catch (err) {
      toast.error(`创建失败: ${(err as Error).message}`);
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-[560px] flex-col overflow-hidden rounded-2xl border border-[var(--dc-border-strong)] bg-[var(--dc-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 pt-5 pb-3">
          <h2 className="text-[16px] font-semibold text-[var(--dc-text)]">新建定时任务</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-6 pb-5">
          <div className="flex items-center gap-2 rounded-xl border border-[var(--dc-brand-border)] bg-[var(--dc-brand-soft)] px-3.5 py-2 text-[12px] text-[var(--dc-brand-ink)]">
            <Info className="h-3.5 w-3.5 shrink-0 text-[var(--dc-brand)]" />
            <span>本地任务仅在电脑唤醒且 DanCoder 运行时触发。</span>
          </div>

          <div>
            <label className="mb-1 block text-[12.5px] font-medium text-[var(--dc-text)]">
              名称 <span className="text-rose-500">*</span>
            </label>
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：每日资讯简报 / daily-code-review"
              className="w-full rounded-xl border border-[var(--dc-border-strong)] bg-[var(--dc-surface)] px-3.5 py-2 text-[13px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-text-2)]"
            />
          </div>

          <div>
            <label className="mb-1 block text-[12.5px] font-medium text-[var(--dc-text)]">描述</label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="简述任务目标（可选）"
              className="w-full rounded-xl border border-[var(--dc-border-strong)] bg-[var(--dc-surface)] px-3.5 py-2 text-[13px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-text-2)]"
            />
          </div>

          {/* Embedded Prompt Card with Real Workspace Selector + Model Picker */}
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className="block text-[12.5px] font-medium text-[var(--dc-text)]">
                {experimentalWorkflows ? "执行指令 (Prompt / 工作流)" : "执行指令 (Prompt)"}{" "}
                <span className="text-rose-500">*</span>
              </label>
              {experimentalWorkflows && workflowOptions.length > 0 && (
                <Dropdown
                  value=""
                  placeholder="引用工作流模板"
                  align="right"
                  onChange={(wfId) => {
                    if (!wfId) return;
                    const wf = workflowOptions.find((w) => w.id === wfId);
                    if (!name.trim() && wf) setName(`wf-${wf.id}`);
                    if (!description.trim() && wf?.description) setDescription(wf.description.slice(0, 80));
                    setPrompt(`/wf ${wfId} ${prompt.replace(/^\/wf\s+\S+\s*/i, "").trim() || "执行定时巡检并输出报告"}`);
                  }}
                  maxWidthClass="max-w-[180px]"
                  triggerClassName="w-auto rounded-lg border-[var(--dc-border-strong)] bg-[var(--dc-surface-2)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
                  menuClassName="w-[260px]"
                  options={workflowOptions.map((w) => ({
                    value: w.id,
                    label: w.name,
                    description: w.description?.slice(0, 50),
                  }))}
                />
              )}
            </div>
            <div className="rounded-xl border border-[var(--dc-border-strong)] bg-[var(--dc-surface)] focus-within:border-[var(--dc-text-2)]">
              <textarea
                rows={4}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="例如：总结今天的重要 AI 开源动态；或绑定具体项目后审查最近 24 小时提交与测试状态。"
                className="w-full resize-none rounded-t-xl bg-transparent px-3.5 py-2.5 text-[13px] leading-relaxed text-[var(--dc-text)] placeholder-[var(--dc-subtle)] outline-none"
              />
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-xl border-t border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-1.5">
                <Dropdown
                  ghost
                  direction="up"
                  align="left"
                  maxWidthClass="max-w-[230px]"
                  menuClassName="w-[280px]"
                  triggerPrefix={<Folder className="h-3.5 w-3.5 text-[var(--dc-muted)]" />}
                  value={selectedWorkspace}
                  options={workspaceOptions}
                  onChange={setSelectedWorkspace}
                />
                <Dropdown
                  ghost
                  direction="up"
                  align="right"
                  searchable
                  maxWidthClass="max-w-[180px]"
                  triggerPrefix={<Sparkles className="h-3.5 w-3.5 text-[var(--dc-muted)]" />}
                  value={taskModel || defaultModel}
                  options={modelOptions}
                  onChange={setTaskModel}
                />
              </div>
            </div>
          </div>

          {/* Human-Friendly Frequency + Custom Calm TimePicker */}
          <div className="space-y-2.5">
            <label className="block text-[12.5px] font-medium text-[var(--dc-text)]">频率</label>
            <Dropdown
              value={freq}
              options={FREQ_OPTIONS}
              onChange={(v) => setFreq(v as FrequencyPreset)}
              maxWidthClass="max-w-none"
            />
            {(freq === "daily" || freq === "weekly") && (
              <TimePicker value={timeOfDay} onChange={setTimeOfDay} />
            )}
            {freq === "interval" && (
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={1}
                  value={intervalMinutes}
                  onChange={(e) => setIntervalMinutes(Number(e.target.value) || 30)}
                  className="w-28 rounded-xl border border-[var(--dc-border-strong)] bg-[var(--dc-surface)] px-3 py-2 font-mono text-[13px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-text-2)]"
                />
                <span className="text-[12.5px] text-[var(--dc-muted)]">分钟执行一次</span>
              </div>
            )}
            {freq === "cron" && (
              <input
                value={cronExpr}
                onChange={(e) => setCronExpr(e.target.value)}
                placeholder="0 9 * * *"
                className="w-full rounded-xl border border-[var(--dc-border-strong)] bg-[var(--dc-surface)] px-3.5 py-2 font-mono text-[13px] text-[var(--dc-text)] outline-none focus:border-[var(--dc-text-2)]"
              />
            )}
          </div>

          <div>
            <label className="mb-1 block text-[12.5px] font-medium text-[var(--dc-text)]">时区</label>
            <input
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="w-full rounded-xl border border-[var(--dc-border-strong)] bg-[var(--dc-surface)] px-3.5 py-2 text-[13px] text-[var(--dc-text-2)] outline-none focus:border-[var(--dc-text-2)]"
            />
          </div>

          <label className="flex items-center gap-2.5 rounded-xl border border-[var(--dc-border)] px-3.5 py-2.5 text-[13px] text-[var(--dc-text-2)] cursor-pointer hover:bg-[var(--dc-hover)]">
            <input
              type="checkbox"
              checked={notifyOnComplete}
              onChange={(e) => setNotifyOnComplete(e.target.checked)}
              className="h-4 w-4 rounded border-zinc-300 accent-zinc-900"
            />
            <span>完成后推送通知（同步至桌面通知与已启用的 IM 渠道）</span>
          </label>
        </div>

        {/* Modal Footer */}
        <div className="flex items-center justify-between border-t border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-6 py-3.5">
          <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--dc-muted)]">
            <Clock className="h-3.5 w-3.5 text-[var(--dc-subtle)]" />
            <span>{computedSchedule.preview}</span>
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[var(--dc-border-strong)] bg-[var(--dc-surface)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleCreate()}
              disabled={!name.trim() || !prompt.trim() || submitting}
              className="rounded-xl bg-[var(--dc-accent)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-35 cursor-pointer"
            >
              {submitting ? "创建中..." : "创建任务"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
