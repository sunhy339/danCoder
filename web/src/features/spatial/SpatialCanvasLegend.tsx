import React, { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Keyboard } from "lucide-react";

export interface SpatialCanvasLegendProps {
  onAddAgent: () => void;
  onAddTerminal: () => void;
  onTidyLayout: () => void;
  onFitView: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export const SpatialCanvasLegend: React.FC<SpatialCanvasLegendProps> = ({
  onAddAgent,
  onAddTerminal,
  onTidyLayout,
  onFitView,
}) => {
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isEditableTarget(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === "n") {
        e.preventDefault();
        onAddAgent();
      } else if (k === "t") {
        e.preventDefault();
        onAddTerminal();
      } else if (k === "l") {
        e.preventDefault();
        onTidyLayout();
      } else if (k === "f") {
        e.preventDefault();
        onFitView();
      } else if (e.key === "?") {
        e.preventDefault();
        setExpanded((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onAddAgent, onAddTerminal, onTidyLayout, onFitView]);

  return (
    <div className="pointer-events-auto absolute bottom-3 left-14 z-10 max-w-[340px] rounded-xl border border-zinc-200/90 bg-white/95 text-[11px] text-zinc-700 shadow-xs backdrop-blur-sm">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-3 px-2.5 py-1.5 text-left font-medium text-zinc-700 hover:text-zinc-950 cursor-pointer"
      >
        <span className="inline-flex items-center gap-1.5">
          <Keyboard className="h-3.5 w-3.5 text-zinc-500" />
          <span>连线图例与快捷键</span>
        </span>
        {expanded ? <ChevronDown className="h-3.5 w-3.5 text-zinc-400" /> : <ChevronUp className="h-3.5 w-3.5 text-zinc-400" />}
      </button>

      {expanded && (
        <div className="space-y-2 border-t border-zinc-100 px-2.5 py-2 text-[10.5px]">
          <div className="space-y-1">
            <div className="font-semibold text-zinc-500">连线语义（点击线上标签切换）</div>
            <div className="flex items-center gap-2">
              <span className="inline-block h-0.5 w-6 bg-zinc-900" />
              <span><strong>依赖</strong>：参与 ALL / ANY 汇合并自动触发下游</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="inline-block h-0 w-6 border-t-2 border-dashed border-sky-400" />
              <span><strong>上下文</strong>：仅传上游产出，不自动触发模型</span>
            </div>
          </div>

          <div className="space-y-1 border-t border-zinc-100 pt-1.5">
            <div className="font-semibold text-zinc-500">画布快捷键（非输入态）</div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-zinc-600">
              <span><kbd className="rounded border border-zinc-200 bg-zinc-50 px-1 font-mono text-[9.5px]">N</kbd> 新建 Agent</span>
              <span><kbd className="rounded border border-zinc-200 bg-zinc-50 px-1 font-mono text-[9.5px]">T</kbd> 新建终端</span>
              <span><kbd className="rounded border border-zinc-200 bg-zinc-50 px-1 font-mono text-[9.5px]">L</kbd> 整理布局</span>
              <span><kbd className="rounded border border-zinc-200 bg-zinc-50 px-1 font-mono text-[9.5px]">F</kbd> 适配视图</span>
              <span><kbd className="rounded border border-zinc-200 bg-zinc-50 px-1 font-mono text-[9.5px]">Del</kbd> 删除选中</span>
              <span><kbd className="rounded border border-zinc-200 bg-zinc-50 px-1 font-mono text-[9.5px]">?</kbd> 开关图例</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
