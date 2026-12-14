import React from "react";
import { ChevronDown, ChevronRight, LayoutGrid, Plus, Sparkles } from "lucide-react";
import { ADVANCED_NODE_MENU, CORE_NODE_MENU } from "../nodeCatalog";
import type { WorkflowNodeKind } from "../../../lib/workflowPresets";

export interface WorkflowCanvasDockProps {
  addDockMenuOpen: boolean;
  onToggleAddDockMenu: () => void;
  showAdvancedNodes: boolean;
  onToggleAdvancedNodes: () => void;
  selectedNodeId?: string;
  onCreateNode: (kind: WorkflowNodeKind, parentId?: string) => void;
  onToggleAiModal: () => void;
  onAutoArrange: () => void;
}

export const WorkflowCanvasDock: React.FC<WorkflowCanvasDockProps> = ({
  addDockMenuOpen,
  onToggleAddDockMenu,
  showAdvancedNodes,
  onToggleAdvancedNodes,
  selectedNodeId,
  onCreateNode,
  onToggleAiModal,
  onAutoArrange,
}) => (
  <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-4">
    <div className="pointer-events-auto flex items-center gap-1.5 rounded-2xl border border-zinc-200/90 bg-white/95 px-2.5 py-1.5 shadow-lg backdrop-blur-md">
      <div className="relative">
        <button
          type="button"
          onClick={onToggleAddDockMenu}
          className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>添加节点</span>
        </button>
        {addDockMenuOpen && (
          <div className="absolute bottom-11 left-0 z-30 w-[332px] rounded-2xl border border-zinc-200 bg-white p-2.5 shadow-2xl">
            <div className="mb-1.5 px-1 text-[10.5px] font-semibold text-zinc-400">常用节点</div>
            <div className="grid grid-cols-2 gap-1">
              {CORE_NODE_MENU.map((opt) => (
                <button
                  key={opt.kind}
                  type="button"
                  onClick={() => {
                    onToggleAddDockMenu();
                    onCreateNode(opt.kind, selectedNodeId);
                  }}
                  className="flex items-start gap-2 rounded-xl px-2.5 py-2 text-left hover:bg-zinc-100 cursor-pointer"
                >
                  <opt.Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-700" />
                  <div className="min-w-0">
                    <div className="truncate text-[11.5px] font-medium text-zinc-900">{opt.label}</div>
                    <div className="truncate text-[10px] text-zinc-400">{opt.desc}</div>
                  </div>
                </button>
              ))}
            </div>

            <div className="mt-2 border-t border-zinc-100 pt-1.5">
              <button
                type="button"
                onClick={onToggleAdvancedNodes}
                className="flex w-full items-center justify-between rounded-lg px-1.5 py-1 text-[11px] font-medium text-zinc-500 hover:bg-zinc-50 hover:text-zinc-800 cursor-pointer"
              >
                <span>更多进阶节点 ({ADVANCED_NODE_MENU.length})</span>
                {showAdvancedNodes ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              </button>
              {showAdvancedNodes && (
                <div className="mt-1 grid grid-cols-2 gap-1">
                  {ADVANCED_NODE_MENU.map((opt) => (
                    <button
                      key={opt.kind}
                      type="button"
                      onClick={() => {
                        onToggleAddDockMenu();
                        onCreateNode(opt.kind, selectedNodeId);
                      }}
                      className="flex items-start gap-2 rounded-xl px-2.5 py-2 text-left hover:bg-zinc-100 cursor-pointer"
                    >
                      <opt.Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                      <div className="min-w-0">
                        <div className="truncate text-[11.5px] font-medium text-zinc-800">{opt.label}</div>
                        <div className="truncate text-[10px] text-zinc-400">{opt.desc}</div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={onToggleAiModal}
        className="inline-flex items-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[12px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
      >
        <Sparkles className="h-3.5 w-3.5" />
        <span>AI 生成流程</span>
      </button>

      <button
        type="button"
        onClick={onAutoArrange}
        title="一键对齐整理画布布局"
        className="inline-flex items-center gap-1 rounded-xl border border-zinc-200 bg-white px-2.5 py-1.5 text-[12px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
      >
        <LayoutGrid className="h-3.5 w-3.5" />
        <span>自动整理</span>
      </button>
    </div>
  </div>
);
