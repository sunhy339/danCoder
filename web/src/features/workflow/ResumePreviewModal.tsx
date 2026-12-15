import React from "react";
import { AlertTriangle, CheckCircle2, RefreshCw, X } from "lucide-react";

export interface ResumePreviewNodeItem {
  id: string;
  name: string;
  action: "reuse" | "rerun";
  reason: string;
  hasSideEffects: boolean;
}

export interface ResumePreviewModalProps {
  open: boolean;
  reusableNodes: ResumePreviewNodeItem[];
  invalidatedNodes: ResumePreviewNodeItem[];
  hasSideEffects: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ResumePreviewModal: React.FC<ResumePreviewModalProps> = ({
  open,
  reusableNodes,
  invalidatedNodes,
  hasSideEffects,
  onConfirm,
  onCancel,
}) => {
  if (!open) return null;

  return (
    <div
      data-testid="resume-preview-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[1px]"
      onClick={onCancel}
    >
      <div
        className="w-full max-w-[520px] rounded-2xl border border-zinc-200 bg-white p-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-zinc-100 pb-2.5">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-zinc-900">
            <RefreshCw className="h-4 w-4 text-indigo-600" />
            <span>从上次进度继续 · 影响预览</span>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 space-y-3 text-[12px]">
          <div>
            <div className="mb-1.5 font-semibold text-amber-800">
              将重新执行 ({invalidatedNodes.length} 个步骤)
            </div>
            <div className="max-h-40 space-y-1 overflow-y-auto">
              {invalidatedNodes.map((n) => (
                <div
                  key={n.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-amber-200/80 bg-amber-50/50 px-2.5 py-1.5"
                >
                  <span className="font-medium text-zinc-900">{n.name}</span>
                  <span className="text-[11px] text-amber-800">{n.reason}</span>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-1.5 font-semibold text-emerald-800">
              直接复用上次成果 ({reusableNodes.length} 个步骤)
            </div>
            <div className="flex flex-wrap gap-1.5">
              {reusableNodes.length === 0 ? (
                <span className="text-[11.5px] text-zinc-400">无可复用步骤</span>
              ) : (
                reusableNodes.map((n) => (
                  <span
                    key={n.id}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-800"
                  >
                    <CheckCircle2 className="h-3 w-3" />
                    {n.name}
                  </span>
                ))
              )}
            </div>
          </div>

          {hasSideEffects && (
            <div className="flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11.5px] text-amber-900">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
              <span>包含可能写入文件或执行命令的步骤，请确认后再重新运行。</span>
            </div>
          )}
        </div>

        <div className="mt-4 flex items-center justify-end gap-2 border-t border-zinc-100 pt-3">
          <button
            type="button"
            onClick={onCancel}
            className="h-8 rounded-lg border border-zinc-200 bg-white px-3 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="h-8 rounded-lg bg-indigo-600 px-3.5 text-[12px] font-semibold text-white hover:bg-indigo-700 cursor-pointer"
          >
            确认局部重跑
          </button>
        </div>
      </div>
    </div>
  );
};
