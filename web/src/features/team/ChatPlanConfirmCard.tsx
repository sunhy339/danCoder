import React, { useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  Pencil,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";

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
  const [showAdvanced, setShowAdvanced] = useState(false);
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

  const scopeSummary = plan.isolatedCopy
    ? `仅修改${plan.writeScope.join("、") || "独立工作副本"}（独立工作副本，不改原项目）`
    : `预计写入范围：${plan.writeScope.join("、") || "当前工作区"}`;

  return (
    <div
      data-testid="chat-plan-confirm-card"
      className="relative z-20 mb-2.5 rounded-2xl border border-indigo-200/90 bg-white p-3.5 shadow-sm"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
              <Sparkles className="h-3 w-3" />
              执行计划 · v{plan.version}
            </span>
            <span className="truncate text-[13.5px] font-semibold text-zinc-900">{plan.title}</span>
          </div>
          {plan.recommendReason && (
            <p className="mt-1 text-[11.5px] text-zinc-500">推荐理由：{plan.recommendReason}</p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 border border-amber-200/70">
            等待确认
          </span>
          <button
            type="button"
            onClick={() => onCancel(plan.planId)}
            disabled={busy}
            title="取消计划（不会执行）"
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Step chain preview */}
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 rounded-xl bg-zinc-50/90 px-2.5 py-2 text-[12px] text-zinc-800">
        {plan.steps.map((step, idx) => (
          <React.Fragment key={step.id}>
            <span className="inline-flex items-center gap-1 rounded-lg border border-zinc-200/80 bg-white px-2 py-0.5 font-medium">
              <span className="font-mono text-[10px] text-indigo-500">{idx + 1}</span>
              <span>{step.title}</span>
            </span>
            {idx < plan.steps.length - 1 && <ArrowRight className="h-3 w-3 shrink-0 text-zinc-400" />}
          </React.Fragment>
        ))}
      </div>

      {/* Scope + Cost line */}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-zinc-600">
        <span className="inline-flex items-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
          <span>{scopeSummary}</span>
        </span>
        <span className="font-medium text-zinc-700">
          预计费用：<span className={plan.costKnown ? "font-mono" : "text-amber-700"}>{plan.costDisplay}</span>
          {plan.budgetLimitUsd ? `（上限 $${plan.budgetLimitUsd.toFixed(2)}）` : ""}
        </span>
      </div>

      {/* Diff highlight after natural-language revision */}
      {plan.lastDiff && (
        <div
          data-testid="plan-diff-banner"
          className="mt-2 rounded-xl border border-sky-200 bg-sky-50/70 px-2.5 py-2 text-[11.5px] text-sky-950"
        >
          <div className="font-semibold">
            已更新至 v{plan.lastDiff.toVersion}（旧版 v{plan.lastDiff.fromVersion} 确认已失效）：{plan.lastDiff.summary}
          </div>
          {plan.lastDiff.removedSteps.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1.5">
              {plan.lastDiff.removedSteps.map((s) => (
                <span key={s.id} className="rounded bg-rose-100 px-1.5 py-0.5 text-[11px] text-rose-800 line-through">
                  移除：{s.title}
                </span>
              ))}
            </div>
          )}
          {plan.lastDiff.addedSteps.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1.5">
              {plan.lastDiff.addedSteps.map((s) => (
                <span key={s.id} className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] text-emerald-800">
                  新增：{s.title}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Blocked / scope warning */}
      {plan.blockedNotice && (
        <div className="mt-2 flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50/80 px-2.5 py-1.5 text-[11.5px] text-amber-900">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span>{plan.blockedNotice}</span>
        </div>
      )}

      {error && (
        <div className="mt-2 rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11.5px] text-rose-700">
          {error}
        </div>
      )}

      {/* Natural-language revision box */}
      {editing && (
        <div className="mt-2.5 rounded-xl border border-zinc-200 bg-zinc-50 p-2">
          <div className="text-[11px] font-medium text-zinc-600">用自然语言调整计划（例如：「不要改后端」「加一个安全审查」）</div>
          <div className="mt-1.5 flex items-center gap-1.5">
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
              placeholder="输入要调整的范围、步骤或限制..."
              className="h-8 flex-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-[12px] text-zinc-900 outline-none focus:border-indigo-400"
              autoFocus
            />
            <button
              type="button"
              onClick={() => void handleSubmitRevision()}
              disabled={!instruction.trim() || revising}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-indigo-600 px-3 text-[12px] font-medium text-white hover:bg-indigo-700 disabled:opacity-40 cursor-pointer"
            >
              {revising && <Loader2 className="h-3 w-3 animate-spin" />}
              应用修改
            </button>
            <button
              type="button"
              onClick={() => {
                setEditing(false);
                setInstruction("");
              }}
              className="h-8 rounded-lg border border-zinc-200 bg-white px-2.5 text-[12px] text-zinc-600 hover:bg-zinc-100 cursor-pointer"
            >
              取消修改
            </button>
          </div>
        </div>
      )}

      {/* Collapsible Advanced details */}
      <div className="mt-2">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-800 cursor-pointer"
        >
          {showAdvanced ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          <span>高级配置与确认事项（{plan.steps.length} 步 · {plan.model}）</span>
        </button>
        {showAdvanced && (
          <div className="mt-1.5 space-y-1.5 rounded-xl border border-zinc-100 bg-zinc-50/70 p-2.5 text-[11px] text-zinc-600">
            <div className="space-y-1">
              {plan.steps.map((s) => (
                <div key={s.id} className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-zinc-800">
                    {s.id}. {s.title}
                  </span>
                  <span className="shrink-0 font-mono text-[10.5px] text-zinc-500">
                    负责人: {s.owner} {s.dependsOn.length > 0 ? `· 等待 ${s.dependsOn.join(",")}` : "· 起点"}
                  </span>
                </div>
              ))}
            </div>
            <ul className="list-disc space-y-0.5 border-t border-zinc-200/70 pt-1.5 pl-4 text-zinc-500">
              {plan.confirmations.map((c, idx) => (
                <li key={idx}>{c}</li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Action bar */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            disabled={busy}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
          >
            <Pencil className="h-3 w-3" />
            修改计划
          </button>
          {onOpenDetailedWorkbench && (
            <button
              type="button"
              onClick={onOpenDetailedWorkbench}
              className="inline-flex h-7 items-center rounded-lg border border-zinc-200 bg-white px-2.5 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
            >
              查看详细编排
            </button>
          )}
          <button
            type="button"
            onClick={() => onSwitchToSingle(plan.goal)}
            disabled={busy}
            className="inline-flex h-7 items-center rounded-lg px-2 text-[11.5px] text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 cursor-pointer"
          >
            改为单个 AI
          </button>
        </div>
        <button
          type="button"
          data-testid="plan-confirm-launch-btn"
          disabled={busy}
          onClick={() => onConfirm(plan, idempotencyKeyRef.current)}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 text-[12px] font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
          确认并开始
        </button>
      </div>
    </div>
  );
};
