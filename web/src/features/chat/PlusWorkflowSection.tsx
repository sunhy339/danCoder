import React from "react";
import { Workflow } from "lucide-react";

export interface PlusWorkflowItem {
  id: string;
  name: string;
  nodes: unknown[];
}

export const PlusWorkflowSection: React.FC<{
  workflows: PlusWorkflowItem[];
  onSelect: (wf: PlusWorkflowItem) => void;
  onOpenStudio?: () => void;
}> = ({ workflows, onSelect, onOpenStudio }) => (
  <div className="border-t border-[var(--dc-border-subtle)] p-2">
    <div className="flex items-center justify-between px-2 pb-1 text-[11px] font-medium text-[var(--dc-text-3)]">
      <span>工作流</span>
      {onOpenStudio && (
        <button type="button" onClick={onOpenStudio} className="font-medium text-[var(--dc-brand)] hover:underline cursor-pointer">
          打开画布
        </button>
      )}
    </div>
    {workflows.length === 0 ? (
      <div className="px-2.5 py-1 text-[11px] text-[var(--dc-text-3)]">暂无已保存工作流</div>
    ) : (
      <div className="max-h-28 space-y-0.5 overflow-y-auto">
        {workflows.map((wf) => (
          <button
            key={wf.id}
            type="button"
            onClick={() => onSelect(wf)}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--dc-text-1)] hover:bg-[var(--dc-surface-2)] cursor-pointer"
          >
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <Workflow className="h-3.5 w-3.5 shrink-0 text-[var(--dc-text-2)]" />
              <span className="truncate">{wf.name}</span>
            </span>
            <span className="shrink-0 font-mono text-[10.5px] text-[var(--dc-text-3)]">{wf.nodes.length} 步</span>
          </button>
        ))}
      </div>
    )}
  </div>
);
