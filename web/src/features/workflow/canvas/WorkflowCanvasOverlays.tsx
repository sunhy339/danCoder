import React from "react";
import { Check, Loader2, ShieldCheck, Sparkles, X } from "lucide-react";
import { isPlainEnter } from "../../../lib/keyboard";

export interface WorkflowCanvasOverlaysProps {
  pendingApproval: {
    name: string;
    prompt: string;
    upstreamPreview?: string;
  } | null;
  approvalNote: string;
  onChangeApprovalNote: (val: string) => void;
  resolvingApproval: boolean;
  onResolveApproval: (approved: boolean) => void;
  aiModalOpen: boolean;
  onCloseAiModal: () => void;
  aiPrompt: string;
  onChangeAiPrompt: (val: string) => void;
  generating: boolean;
  onAiGenerate: () => void;
}

export const WorkflowCanvasOverlays: React.FC<WorkflowCanvasOverlaysProps> = ({
  pendingApproval,
  approvalNote,
  onChangeApprovalNote,
  resolvingApproval,
  onResolveApproval,
  aiModalOpen,
  onCloseAiModal,
  aiPrompt,
  onChangeAiPrompt,
  generating,
  onAiGenerate,
}) => (
  <>
    {pendingApproval && (
      <div className="absolute left-1/2 top-4 z-30 w-[560px] max-w-[92%] -translate-x-1/2 rounded-2xl border border-amber-300 bg-white/95 p-4 shadow-xl backdrop-blur-md">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500 text-white">
            <ShieldCheck className="h-4 w-4" />
          </span>
          <div>
            <div className="text-[13px] font-semibold text-zinc-900">等待人工审批：{pendingApproval.name}</div>
            <div className="text-[11.5px] text-amber-800">{pendingApproval.prompt}</div>
          </div>
        </div>
        {pendingApproval.upstreamPreview && (
          <pre className="mt-2.5 max-h-36 overflow-y-auto whitespace-pre-wrap rounded-xl border border-zinc-200 bg-zinc-50 p-2.5 font-mono text-[11px] text-zinc-700">
            {pendingApproval.upstreamPreview}
          </pre>
        )}
        <div className="mt-3 flex items-center gap-2">
          <input
            type="text"
            value={approvalNote}
            onChange={(e) => onChangeApprovalNote(e.target.value)}
            placeholder="可选：补充审批批注或修改要求..."
            className="flex-1 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-[12px] outline-none focus:border-amber-400"
          />
          <button
            type="button"
            disabled={resolvingApproval}
            onClick={() => onResolveApproval(false)}
            className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-[12px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
          >
            驳回中止
          </button>
          <button
            type="button"
            disabled={resolvingApproval}
            onClick={() => onResolveApproval(true)}
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-emerald-700 cursor-pointer"
          >
            <Check className="h-3.5 w-3.5" />
            <span>通过并继续</span>
          </button>
        </div>
      </div>
    )}

    {aiModalOpen && (
      <div className="absolute bottom-20 left-1/2 z-30 w-[560px] max-w-[92%] -translate-x-1/2 rounded-2xl border border-indigo-200 bg-white p-4 shadow-2xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[13px] font-semibold text-zinc-900">
            <Sparkles className="h-4 w-4 text-indigo-600" />
            <span>AI 自然语言一键生成编排图</span>
          </div>
          <button
            type="button"
            onClick={onCloseAiModal}
            className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <textarea
          rows={3}
          autoFocus
          value={aiPrompt}
          onChange={(e) => onChangeAiPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (isPlainEnter(e) && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              onAiGenerate();
            }
          }}
          placeholder="描述你想要的协作流程，例如：先让架构师出方案，再并行让后端和前端开发，最后跑测试并审查"
          className="mt-2.5 w-full rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5 text-[12.5px] text-zinc-800 outline-none focus:border-indigo-400 focus:bg-white"
        />
        <div className="mt-2.5 flex items-center justify-between">
          <span className="text-[11px] text-zinc-400">Ctrl + Enter 快速生成</span>
          <button
            type="button"
            onClick={onAiGenerate}
            disabled={generating || !aiPrompt.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-1.5 text-[12px] font-medium text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
          >
            {generating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            <span>{generating ? "生成中..." : "立即生成 DAG"}</span>
          </button>
        </div>
      </div>
    )}
  </>
);
