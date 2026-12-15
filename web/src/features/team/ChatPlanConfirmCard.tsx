import React, { useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, X } from "lucide-react";

export interface TeamPlanStepView {
  id: string;
  title: string;
  description: string;
  owner: string;
  role: string;
  scope: string;
  dependsOn: string[];
  model?: string;
}

export interface TeamPlanDiffView {
  fromVersion: number;
  toVersion: number;
  instruction: string;
  addedSteps: TeamPlanStepView[];
  removedSteps: TeamPlanStepView[];
  modifiedSteps: Array<{ before: TeamPlanStepView; after: TeamPlanStepView; fields: string[] }>;
  writeScopeAdded: string[];
  writeScopeRemoved: string[];
  summary: string;
}

export interface TeamPlanDraftView {
  planId: string;
  projectRoot: string;
  version: number;
  status: "draft" | "launched" | "cancelled";
  goal: string;
  title: string;
  recommendReason?: string;
  writeScope: string[];
  excludedScopes: string[];
  isolatedCopy: boolean;
  steps: TeamPlanStepView[];
  model: string;
  budgetLimitUsd?: number;
  costKnown: boolean;
  estimatedCostUsd: number | null;
  costDisplay: string;
  confirmations: string[];
  blockedNotice?: string;
  lastDiff?: TeamPlanDiffView;
}

export interface ChatPlanConfirmCardProps {
  plan: TeamPlanDraftView;
  busy?: boolean;
  error?: string | null;
  onConfirm: (plan: TeamPlanDraftView, idempotencyKey: string) => void;
  onRevise: (planId: string, instruction: string) => Promise<boolean>;
  onCancel: (planId: string) => void;
  onSwitchToSingle: (goal: string) => void;
  onOpenDetailedWorkbench?: () => void;
}

export const ChatPlanConfirmCard: React.FC<ChatPlanConfirmCardProps> = ({
  plan,
  busy = false,
  error = null,
  onConfirm,
  onRevise,
  onCancel,
  onSwitchToSingle,
  onOpenDetailedWorkbench,
}) => {
  const [editing, setEditing] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [revising, setRevising] = useState(false);
  const idempotencyKeyRef = useRef<string>(`launch_${plan.planId}_v${plan.version}_${Date.now().toString(36)}`);
  const lastVersionRef = useRef<number>(plan.version);

  if (lastVersionRef.current !== plan.version) {
    lastVersionRef.current = plan.version;
    idempotencyKeyRef.current = `launch_${plan.planId}_v${plan.version}_${Date.now().toString(36)}`;
  }

  const handleSubmitRevision = async () => {
    const clean = instruction.trim();
    if (!clean || revising) return;
    setRevising(true);
    try {
      const ok = await onRevise(plan.planId, clean);
      if (ok) {
        setInstruction("");
        setEditing(false);
      }
    } finally {
      setRevising(false);
    }
  };

  const scopeLine = plan.isolatedCopy
    ? `仅修改${plan.writeScope.join("、") || "独立工作副本"}，不改原项目`
    : `写入范围：${plan.writeScope.join("、") || "当前工作区"}`;

  return (
    <div
      data-testid="chat-plan-confirm-card"
      className="relative z-20 mb-2.5 rounded-2xl border border-zinc-200 bg-white px-4 py-3 shadow-xs"
    >
      {/* Line 1: Title + Status */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px] font-semibold text-zinc-900">{plan.title}</span>
          {plan.version > 1 && (
            <span className="shrink-0 rounded bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-700">
              v{plan.version}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="text-[11px] font-medium text-amber-700">等待确认</span>
          <button
            type="button"
            onClick={() => onCancel(plan.planId)}
            disabled={busy}
            title="取消计划（不会执行）"
            className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Line 2: Compact step flow */}
      <div className="mt-1.5 truncate text-[12px] text-zinc-700" title={plan.steps.map((s) => s.title).join(" → ")}>
        {plan.steps.map((s) => s.title).join(" → ")}
      </div>

      {/* Line 3: Scope + Cost */}
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-zinc-500">
        <span>{scopeLine}</span>
        <span>
          预计费用：<span className={plan.costKnown ? "font-mono text-zinc-700" : "text-amber-700"}>{plan.costDisplay}</span>
        </span>
      </div>

      {/* Compact diff banner only after revision */}
      {plan.lastDiff && (
        <div
          data-testid="plan-diff-banner"
          className="mt-2 rounded-lg bg-sky-50/80 px-2.5 py-1.5 text-[11px] text-sky-900"
        >
          已更新至 v{plan.lastDiff.toVersion}：{plan.lastDiff.summary}
        </div>
      )}

      {plan.blockedNotice && (
        <div className="mt-1.5 flex items-start gap-1.5 rounded-lg bg-amber-50/80 px-2.5 py-1.5 text-[11px] text-amber-900">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-amber-600" />
          <span>{plan.blockedNotice}</span>
        </div>
      )}

      {error && (
        <div className="mt-1.5 rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">{error}</div>
      )}

      {editing && (
        <div className="mt-2 flex items-center gap-1.5">
          <input
            type="text"
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSubmitRevision();
              } else if (e.key === "Escape") {
                setEditing(false);
              }
            }}
            placeholder="输入修改要求，例如：不要改后端"
            className="h-7 flex-1 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 text-[12px] text-zinc-900 outline-none focus:border-indigo-400 focus:bg-white"
            autoFocus
          />
          <button
            type="button"
            onClick={() => void handleSubmitRevision()}
            disabled={!instruction.trim() || revising}
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-zinc-900 px-2.5 text-[11.5px] font-medium text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
          >
            {revising && <Loader2 className="h-3 w-3 animate-spin" />}
            应用
          </button>
          <button
            type="button"
            onClick={() => {
              setEditing(false);
              setInstruction("");
            }}
            className="h-7 rounded-lg px-2 text-[11.5px] text-zinc-500 hover:bg-zinc-100 cursor-pointer"
          >
            取消
          </button>
        </div>
      )}

      {/* Line 4: Clean 3-button action bar */}
      <div className="mt-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            disabled={busy}
            className="h-7 rounded-lg border border-zinc-200 bg-white px-2.5 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
          >
            修改计划
          </button>
          {onOpenDetailedWorkbench && (
            <button
              type="button"
              onClick={onOpenDetailedWorkbench}
              className="h-7 rounded-lg border border-zinc-200 bg-white px-2.5 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
            >
              查看详细编排
            </button>
          )}
          <button
            type="button"
            onClick={() => onSwitchToSingle(plan.goal)}
            disabled={busy}
            className="h-7 rounded-lg px-2 text-[11px] text-zinc-400 hover:text-zinc-700 cursor-pointer"
          >
            单个 AI
          </button>
        </div>
        <button
          type="button"
          data-testid="plan-confirm-launch-btn"
          disabled={busy}
          onClick={() => onConfirm(plan, idempotencyKeyRef.current)}
          className="inline-flex h-7 items-center gap-1 rounded-lg bg-indigo-600 px-3 text-[11.5px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
        >
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />}
          确认并开始
        </button>
      </div>
    </div>
  );
};
