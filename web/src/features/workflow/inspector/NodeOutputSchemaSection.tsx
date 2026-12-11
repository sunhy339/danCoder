import React from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { NODE_OUTPUT_SCHEMA, type WorkflowNodeKind } from "../../../lib/workflowPresets";
import type { AcpWorkflowNode } from "../types";

export interface NodeOutputSchemaSectionProps {
  node: AcpWorkflowNode;
  kind: WorkflowNodeKind;
  allNodes: AcpWorkflowNode[];
  open: boolean;
  onToggle: () => void;
}

export const NodeOutputSchemaSection: React.FC<NodeOutputSchemaSectionProps> = ({
  node,
  kind,
  allNodes,
  open,
  onToggle,
}) => {
  return (
    <div className="border-t border-zinc-100 pt-3">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between text-left text-[12px] font-semibold text-zinc-800 cursor-pointer"
      >
        <span className="inline-flex items-center gap-1">
          <span>输出变量</span>
          {open ? <ChevronDown className="h-3.5 w-3.5 text-zinc-400" /> : <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />}
        </span>
        <span className="text-[10px] font-normal text-zinc-400">点击任意字段复制引用</span>
      </button>
      {open && (
        <div className="mt-2 space-y-1.5 border-l-2 border-zinc-100 pl-2.5">
          {(NODE_OUTPUT_SCHEMA[kind] ?? []).map((field) => {
            const refTok = `{{node.${node.id}.${field.key}}}`;
            const usedByDownstream = allNodes.filter((other) => {
              if (other.id === node.id) return false;
              const blob = [
                other.promptTemplate,
                other.shellCommand,
                other.toolArgsJson,
                other.conditionVariable,
                other.contextVariable,
                other.httpUrl,
                other.httpBodyTemplate,
                other.imageSize,
                other.imageOutputPath,
              ]
                .filter(Boolean)
                .join("\n");
              return blob.includes(refTok);
            });
            return (
              <button
                key={field.key}
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(refTok);
                  toast.success(`已复制 ${refTok}`);
                }}
                className="block w-full rounded-lg px-2 py-1 text-left transition-colors hover:bg-blue-50/70 cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="font-mono text-[11.5px] font-semibold text-zinc-800">{field.key}</span>
                    <span className="font-mono text-[10px] text-zinc-400">{field.type}</span>
                  </div>
                  {usedByDownstream.length > 0 && (
                    <span className="shrink-0 rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-700">
                      已接 {usedByDownstream.length} 个下游 →
                    </span>
                  )}
                </div>
                <div className="text-[10.5px] text-zinc-500">{field.desc}</div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
