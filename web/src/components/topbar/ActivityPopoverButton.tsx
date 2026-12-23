import React, { useState } from "react";
import {
  AlertTriangle, Bot, CheckCircle2, ChevronRight, Circle, Cpu, History, ListChecks, Loader2,
  RotateCcw, Sparkles, Square, Terminal, X, XCircle,
} from "lucide-react";
import type { AppState } from "../../types";
import { computePlanProgress, getBlockingStepIds } from "../../lib/workbenchUtils";
import {
  formatSubagentDisplayName,
  formatSubagentPermissionLabel,
  formatSubagentRoleLabel,
  formatSubagentStep,
} from "../../lib/activityModel";
import { useChatStore } from "../../stores/chatStore";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { Hint } from "../ui/tooltip";
import { Badge, StatusDot } from "../ui/Badge";
import { ModelBrandIcon } from "../ui/ModelBrandIcon";
import { useUIStore } from "../../stores/uiStore";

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
