import React from "react";
import { AlertTriangle, Check, ChevronRight, Clock, Inbox, ShieldAlert, X } from "lucide-react";
import type { UnifiedPendingItem } from "./pendingAggregator";

export interface PendingCenterDrawerProps {
  open: boolean;
  items: UnifiedPendingItem[];
  onClose: () => void;
  onApproveTool?: (callId: string) => void;
  onRejectTool?: (callId: string) => void;
  onJumpToAgent?: (agentId: string) => void;
  onOpenWorkflow?: () => void;
}

export const PendingCenterDrawer: React.FC<PendingCenterDrawerProps> = ({
  open,
  items,
  onClose,
  onApproveTool,
  onRejectTool,
  onJumpToAgent,
  onOpenWorkflow,
}) => {
  if (!open) return null;

  return (
    <div
      data-testid="pending-center-drawer"
      className="fixed inset-0 z-50 flex justify-end bg-black/25 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-[420px] flex-col border-l border-zinc-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-3">
          <div className="flex items-center gap-2">
            <Inbox className="h-4 w-4 text-indigo-600" />
            <span className="text-[13.5px] font-semibold text-zinc-900">待处理中心</span>
            <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
              {items.length}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
            title="关闭待处理中心"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-2.5 overflow-y-auto p-4">
          {items.length === 0 ? (
            <div className="py-16 text-center text-[12.5px] text-zinc-400">
              当前没有需要你处理的审批、阻塞或失败事项
            </div>
          ) : (
            items.map((item) => (
              <div
                key={item.id}
                className={`rounded-xl border p-3 text-[12px] ${
                  item.expired
                    ? "border-zinc-200 bg-zinc-50 text-zinc-500"
                    : item.category === "approval" || item.category === "workflow_approval"
                      ? "border-rose-200/80 bg-rose-50/40"
                      : "border-amber-200/80 bg-amber-50/40"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-700">
                    {item.category === "blocker" ? (
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                    ) : (
                      <ShieldAlert className="h-3.5 w-3.5 text-rose-600" />
                    )}
                    {item.source}
                  </span>
                  {item.expired && (
                    <span className="inline-flex items-center gap-1 rounded bg-zinc-200 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600">
                      <Clock className="h-3 w-3" />
                      已过期
                    </span>
                  )}
                </div>

                <div className="mt-1 font-semibold text-zinc-900">{item.title}</div>
                <div className="mt-1 text-[11.5px] text-zinc-600">原因：{item.reason}</div>
                <div className="mt-0.5 text-[11.5px] text-zinc-600">影响：{item.impact}</div>
                {item.directory && (
                  <div className="mt-0.5 truncate font-mono text-[10.5px] text-zinc-400">目录：{item.directory}</div>
                )}
                <div className="mt-1 text-[11px] font-medium text-indigo-700">下一步：{item.nextAction}</div>

                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  {item.category === "approval" && item.callId && !item.expired && (
                    <>
                      <button
                        type="button"
                        onClick={() => onApproveTool?.(item.callId!)}
                        className="inline-flex h-7 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-[11px] font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                      >
                        <Check className="h-3 w-3" />
                        批准执行
                      </button>
                      <button
                        type="button"
                        onClick={() => onRejectTool?.(item.callId!)}
                        className="inline-flex h-7 items-center rounded-lg border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                      >
                        拒绝
                      </button>
                    </>
                  )}
                  {item.category === "blocker" && item.agentId && onJumpToAgent && (
                    <button
                      type="button"
                      onClick={() => {
                        onJumpToAgent(item.agentId!);
                        onClose();
                      }}
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 text-[11px] font-medium text-amber-800 hover:bg-amber-50 cursor-pointer"
                    >
                      <span>定位到 {item.agentId}</span>
                      <ChevronRight className="h-3 w-3" />
                    </button>
                  )}
                  {item.category === "workflow_approval" && onOpenWorkflow && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenWorkflow();
                        onClose();
                      }}
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2.5 text-[11px] font-medium text-indigo-700 hover:bg-indigo-50 cursor-pointer"
                    >
                      <span>前往工作流审批</span>
                      <ChevronRight className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
