import React, { lazy, Suspense, useEffect, useState } from "react";
import { Loader2, Sparkles, Workflow } from "lucide-react";
import type { AcpWorkflowStudioProps } from "../workflow/types";
import { SpatialWorkspaceView } from "./SpatialWorkspaceView";

const ClassicWorkflowStudio = lazy(() =>
  import("../../components/AcpWorkflowStudio").then((m) => ({ default: m.AcpWorkflowStudio })),
);

const HUB_MODE_KEY = "dancoder:workflow-hub-mode";

function readInitialMode(hasInitialWorkflow: boolean): "spatial" | "classic" {
  if (hasInitialWorkflow) return "classic";
  try {
    const saved = localStorage.getItem(HUB_MODE_KEY);
    if (saved === "classic" || saved === "spatial") return saved;
  } catch {
    /* ignore */
  }
  return "spatial";
}

/**
 * Unified Workflow Hub:
 * - Segmented switcher between `空间指挥台` (exploratory parallel canvas + Worktree race)
 *   and `节点流水线` (deterministic reusable multi-ACP DAG automation).
 * - Persists user mode preference and supports 1-click Spatial -> DAG promotion.
 */
export const WorkflowHubView: React.FC<AcpWorkflowStudioProps> = (props) => {
  const [mode, setMode] = useState<"spatial" | "classic">(() =>
    readInitialMode(Boolean(props.initialWorkflowId)),
  );
  const [promotedWorkflowId, setPromotedWorkflowId] = useState<string | null>(null);

  useEffect(() => {
    if (props.initialWorkflowId) setMode("classic");
  }, [props.initialWorkflowId]);

  const switchMode = (next: "spatial" | "classic") => {
    setMode(next);
    try {
      localStorage.setItem(HUB_MODE_KEY, next);
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-white">
      {/* Unified Hub Mode Header */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-zinc-200/80 bg-zinc-50/80 px-3.5 py-1.5">
        <div className="inline-flex items-center rounded-lg border border-zinc-200/90 bg-white p-0.5 shadow-2xs">
          <button
            type="button"
            onClick={() => switchMode("spatial")}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer ${
              mode === "spatial"
                ? "bg-zinc-900 text-white shadow-2xs"
                : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900"
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>空间指挥台</span>
          </button>
          <button
            type="button"
            onClick={() => switchMode("classic")}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer ${
              mode === "classic"
                ? "bg-zinc-900 text-white shadow-2xs"
                : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900"
            }`}
          >
            <Workflow className="h-3.5 w-3.5" />
            <span>节点流水线 (DAG)</span>
          </button>
        </div>

        <span className="hidden truncate text-[11.5px] text-zinc-400 md:inline">
          {mode === "spatial"
            ? "自由并发画布 · Worktree 赛马对比 · 可一键沉淀为固定流水线"
            : "确定性 SOP 工厂 · 跨模型/生图/Shell/条件分支与自愈循环"}
        </span>
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        {mode === "spatial" ? (
          <SpatialWorkspaceView
            workspaceRoot={props.workspaceRoot}
            onSwitchClassic={(workflowId?: string) => {
              if (workflowId) setPromotedWorkflowId(workflowId);
              switchMode("classic");
            }}
          />
        ) : (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center gap-2 text-[12px] text-zinc-400">
                <Loader2 className="h-4 w-4 animate-spin" /> 加载节点流水线...
              </div>
            }
          >
            <ClassicWorkflowStudio
              {...props}
              initialWorkflowId={promotedWorkflowId ?? props.initialWorkflowId}
              onConsumedInitialWorkflow={() => {
                setPromotedWorkflowId(null);
                props.onConsumedInitialWorkflow?.();
              }}
            />
          </Suspense>
        )}
      </div>
    </div>
  );
};
