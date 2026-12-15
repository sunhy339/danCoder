import React, { useState } from "react";
import { AlertTriangle, GitBranch, Play, Plus, Trash2, X } from "lucide-react";
import { Dropdown } from "../../components/Dropdown";
import type { CanvasApplyMode, PlannedLeadTask } from "./spatialSceneOps";

import { requestLeadPlan } from "./requestLeadPlan";

interface LeadPlanPreviewModalProps {
  goal: string;
  initialFallback: string | null;
  initialTasks: PlannedLeadTask[];
  agentOptions: Array<{ value: string; label: string; dotClass?: string }>;
  existingWindowCount: number;
  hasRunningWindows: boolean;
  onCancel: () => void;
  onConfirm: (opts: { tasks: PlannedLeadTask[]; mode: CanvasApplyMode; autoRun: boolean }) => void;
}

export const LeadPlanPreviewModal: React.FC<LeadPlanPreviewModalProps> = ({
  goal,
  initialTasks,
  initialFallback,
  agentOptions,
  existingWindowCount,
  hasRunningWindows,
  onCancel,
  onConfirm,
}) => {
  const [tasks, setTasks] = useState<PlannedLeadTask[]>(initialTasks);
  const [mode, setMode] = useState<CanvasApplyMode>(existingWindowCount === 0 ? "replace" : "append");
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [fallback, setFallback] = useState(initialFallback);
  const [retrying, setRetrying] = useState(false);

  const retry = async () => {
    if (retrying || submitted) return;
    setRetrying(true);
    try {
      const plan = await requestLeadPlan(goal, agentOptions.map((a) => a.value));
      if (plan.fallbackMessage) {
        setFallback(`重试未成功：${plan.fallbackMessage}已保留当前编辑。`);
      } else {
        setTasks(plan.tasks);
        setConfirmReplace(false);
        setFallback(null);
      }
    } catch {
      setFallback("重试请求失败，已保留当前编辑。");
    } finally {
      setRetrying(false);
    }
  };

  const updateTask = (id: string, patch: Partial<PlannedLeadTask>) => {
    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  };

  const removeTask = (id: string) => {
    setTasks((prev) => prev.filter((t) => t.id !== id));
  };

  const addBlankTask = () => {
    setTasks((prev) => [
      ...prev,
      {
        id: `t_${Date.now().toString(36)}`,
        title: `子任务 ${prev.length + 1}`,
        agent: agentOptions[0]?.value || "dancoder",
        prompt: goal,
        isolateWorktree: true,
      },
    ]);
  };

  const needsReplaceAck = mode === "replace" && existingWindowCount > 0;
  const replaceBlocked = mode === "replace" && hasRunningWindows;
  const canSubmit = !submitted && !retrying && tasks.length > 0 && !replaceBlocked && (!needsReplaceAck || confirmReplace);

  const handleConfirm = (autoRun: boolean) => {
    if (!canSubmit) return;
    setSubmitted(true);
    onConfirm({ tasks, mode, autoRun });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]">
      <div
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-[var(--dc-pane-surface)]"
        style={{ boxShadow: "var(--dc-elev-floating)" }}
      >
        <div className="flex items-center justify-between border-b border-[var(--dc-pane-divider)] px-5 py-3.5">
          <div>
            <h3 className="text-[14.5px] font-semibold text-zinc-900">Lead 拆解规划预览（确认前不会执行任何任务）</h3>
            <p className="mt-0.5 text-[11.5px] text-zinc-500">
              检查并调整子任务的执行引擎、Worktree 隔离与提示词，确认后再决定是否立刻启动。
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          <div className="rounded-xl border border-amber-200/80 bg-amber-50/60 px-3 py-2 text-[11.5px] text-amber-950">
            <span className="font-semibold">总需求：</span>
            {goal}
          </div>

          <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
            {fallback ? (
              <>
                <span className="text-amber-800">{fallback}当前为预设模板，非模型生成。</span>
                <button type="button" disabled={retrying || submitted} onClick={retry}
                  className="rounded-lg border border-zinc-300 px-2 py-1 hover:bg-zinc-50 disabled:opacity-50">
                  {retrying ? "正在重试…" : "重试模型拆解（成功后替换当前编辑）"}
                </button>
              </>
            ) : <span className="text-zinc-600">规划来源：Lead 模型生成</span>}
          </div>

          <fieldset className="min-w-0 space-y-2.5" disabled={retrying}>
            {tasks.map((t, idx) => (
              <div key={t.id} className="rounded-xl border border-zinc-200 bg-white p-3 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500">
                    #{idx + 1}
                  </span>
                  <input
                    value={t.title}
                    onChange={(e) => updateTask(t.id, { title: e.target.value })}
                    className="min-w-[140px] flex-1 rounded-lg border border-zinc-200 px-2 py-1 text-[12px] font-medium text-zinc-900 outline-none focus:border-zinc-400"
                    placeholder="子任务标题"
                  />
                  <div className="w-[136px]">
                    <Dropdown
                      value={t.agent}
                      options={agentOptions}
                      onChange={(v) => updateTask(t.id, { agent: v })}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => updateTask(t.id, { isolateWorktree: !t.isolateWorktree })}
                    className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium cursor-pointer ${
                      t.isolateWorktree
                        ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                        : "border border-zinc-200 text-zinc-500 hover:bg-zinc-50"
                    }`}
                    title="是否为此子任务创建独立 Git Worktree 隔离分支"
                  >
                    <GitBranch className="h-3 w-3" />
                    {t.isolateWorktree ? "Worktree 隔离" : "共享目录"}
                  </button>
                  <button
                    type="button"
                    onClick={() => removeTask(t.id)}
                    disabled={tasks.length <= 1}
                    className="rounded-lg p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                    title="移除此子任务"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <textarea
                  rows={2}
                  value={t.prompt}
                  onChange={(e) => updateTask(t.id, { prompt: e.target.value })}
                  className="w-full resize-none rounded-lg border border-zinc-200 bg-zinc-50/60 p-2 text-[11.5px] text-zinc-800 outline-none focus:border-zinc-400 focus:bg-white"
                />
              </div>
            ))}
          </fieldset>

          <button
            type="button"
            disabled={retrying}
            onClick={addBlankTask}
            className="inline-flex items-center gap-1 rounded-lg border border-dashed border-zinc-300 px-2.5 py-1 text-[11.5px] text-zinc-600 hover:border-zinc-400 hover:text-zinc-900 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" /> 增加一个子任务
          </button>

          {/* Apply Mode Selector */}
          {existingWindowCount > 0 && (
            <div className="space-y-2 rounded-xl border border-zinc-200 bg-zinc-50/80 p-3 text-[12px]">
              <div className="font-medium text-zinc-800">写入当前画布方式</div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    name="lead-apply-mode"
                    checked={mode === "append"}
                    onChange={() => {
                      setMode("append");
                      setConfirmReplace(false);
                    }}
                  />
                  <span>追加到画布下方（推荐，保留现有 {existingWindowCount} 个窗口）</span>
                </label>
                <label
                  className={`inline-flex items-center gap-1.5 ${
                    hasRunningWindows ? "cursor-not-allowed opacity-50" : "cursor-pointer"
                  }`}
                >
                  <input
                    type="radio"
                    name="lead-apply-mode"
                    disabled={hasRunningWindows}
                    checked={mode === "replace"}
                    onChange={() => setMode("replace")}
                  />
                  <span>替换当前画布</span>
                </label>
              </div>
              {hasRunningWindows && (
                <div className="flex items-center gap-1.5 text-[11px] text-amber-700">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  画布中存在运行中的窗口，已禁用「替换」以避免丢失进行中的结果。
                </div>
              )}
              {needsReplaceAck && !hasRunningWindows && (
                <label className="flex items-center gap-1.5 text-[11.5px] text-rose-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmReplace}
                    onChange={(e) => setConfirmReplace(e.target.checked)}
                  />
                  <span>我确认清空当前 {existingWindowCount} 个窗口并替换为新规划</span>
                </label>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--dc-pane-divider)] bg-[var(--dc-pane-header)] px-5 py-3">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg px-3 py-1.5 text-[12px] text-zinc-600 hover:bg-zinc-200/70 cursor-pointer"
          >
            取消（不改动原画布）
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!canSubmit}
              onClick={() => handleConfirm(false)}
              className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-40 cursor-pointer"
            >
              仅生成窗口（稍后手动运行）
            </button>
            <button
              type="button"
              disabled={!canSubmit}
              onClick={() => handleConfirm(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
            >
              <Play className="h-3.5 w-3.5" /> 生成并立即运行
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
