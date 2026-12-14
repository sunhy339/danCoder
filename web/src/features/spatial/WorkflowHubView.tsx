import React, { lazy, Suspense, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import type { AcpWorkflowStudioProps } from "../workflow/types";
import { SpatialWorkspaceView } from "./SpatialWorkspaceView";

const ClassicWorkflowStudio = lazy(() =>
  import("../../components/AcpWorkflowStudio").then((m) => ({ default: m.AcpWorkflowStudio })),
);

/**
 * Unified Workflow Hub: defaults to the Spatial Agent Workspace (TermCanvas + Orca hybrid),
 * while preserving the classic DAG automation builder one click away.
 */
export const WorkflowHubView: React.FC<AcpWorkflowStudioProps & { workspaceRoot: string }> = (props) => {
  const [mode, setMode] = useState<"spatial" | "classic">(props.initialWorkflowId ? "classic" : "spatial");

  if (mode === "spatial") {
    return <SpatialWorkspaceView key={props.workspaceRoot} workspaceRoot={props.workspaceRoot} onSwitchClassic={() => setMode("classic")} />;
  }

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between border-b border-zinc-200 bg-zinc-50 px-3 py-1.5 text-[11.5px]">
        <span className="text-zinc-500">当前视图：经典 DAG 自动化流水线</span>
        <button
          type="button"
          onClick={() => setMode("spatial")}
          className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
        >
          <Sparkles className="h-3 w-3" /> 返回 Agent 空间工作台
        </button>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center gap-2 text-[12px] text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin" /> 加载经典流水线...
            </div>
          }
        >
          <ClassicWorkflowStudio {...props} />
        </Suspense>
      </div>
    </div>
  );
};
