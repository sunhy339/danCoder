import { memo, useState } from "react";
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type Edge, type EdgeProps } from "@xyflow/react";
import { X } from "lucide-react";
import type { DeletableEdgeData } from "../types";

export const DeletableEdge = memo<EdgeProps<Edge<DeletableEdgeData>>>(
  ({
    id,
    source,
    target,
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    style,
    markerEnd,
    selected,
    data,
  }) => {
    const [edgePath, labelX, labelY] = getBezierPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
    });
    const [hovered, setHovered] = useState(false);

    return (
      <>
        <BaseEdge id={id} path={edgePath} markerEnd={markerEnd} style={style} />
        <path
          d={edgePath}
          fill="none"
          stroke="transparent"
          strokeWidth={18}
          className="cursor-pointer"
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        />
        {(hovered || selected || data?.branchLabel || data?.edgeKind) && (
          <EdgeLabelRenderer>
            <div
              style={{
                position: "absolute",
                transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
                pointerEvents: "all",
              }}
              onMouseEnter={() => setHovered(true)}
              onMouseLeave={() => setHovered(false)}
              className="nodrag nopan flex items-center gap-1"
            >
              {data?.branchLabel && (
                <span
                  className={`rounded-full border px-1.5 py-0.5 text-[9.5px] font-semibold shadow-2xs ${
                    data.branchLabel === "True" || data.branchLabel === "通过"
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                      : data.branchLabel.startsWith("打回")
                        ? "border-orange-200 bg-orange-50 text-orange-700"
                        : "border-rose-200 bg-rose-50 text-rose-700"
                  }`}
                >
                  {data.branchLabel === "True" ? "通过" : data.branchLabel}
                </span>
              )}
              {data?.edgeKind && data?.onToggleEdgeKind && (
                <button
                  type="button"
                  title={
                    data.edgeKind === "dependency"
                      ? "执行依赖（参与 ALL/ANY 自动汇合，点击切换为仅传上下文）"
                      : "仅传上下文（不自动触发，点击切换为执行依赖）"
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    data.onToggleEdgeKind?.(id);
                  }}
                  className={`rounded-full border px-1.5 py-0.5 text-[9.5px] font-medium shadow-2xs cursor-pointer transition-colors ${
                    data.edgeKind === "dependency"
                      ? "border-zinc-800 bg-zinc-900 text-white hover:bg-zinc-700"
                      : "border-sky-200 bg-sky-50/95 text-sky-700 hover:bg-sky-100"
                  }`}
                >
                  {data.edgeKind === "dependency" ? "依赖" : "上下文"}
                </button>
              )}
              {(hovered || selected) && data?.onDeleteEdge && (
                <button
                  type="button"
                  title="断开连线"
                  onClick={(e) => {
                    e.stopPropagation();
                    data.onDeleteEdge(source, target);
                  }}
                  className="flex h-5 w-5 items-center justify-center rounded-full border border-rose-200 bg-white text-rose-500 shadow-sm hover:bg-rose-500 hover:text-white cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </EdgeLabelRenderer>
        )}
      </>
    );
  },
);
DeletableEdge.displayName = "DeletableEdge";
