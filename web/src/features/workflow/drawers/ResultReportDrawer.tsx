import React from "react";
import { ArrowRight, CheckCircle2, Copy, MessageSquare, RotateCcw, X, XCircle } from "lucide-react";
import { toast } from "sonner";
import { MarkdownView } from "../../../components/MarkdownView";
import type { AcpPipelineRunReport } from "../types";

export interface ResultReportDrawerProps {
  report: AcpPipelineRunReport;
  resolvedFinalOutput: string;
  resolvedOutputFilePath: string;
  onClose: () => void;
  onInspectNodeResult: (nodeId: string) => void;
  onRerunWithInputs: () => void;
  onSendToChat?: (text: string) => void;
}

export const ResultReportDrawer: React.FC<ResultReportDrawerProps> = ({
  report,
  resolvedFinalOutput,
  resolvedOutputFilePath,
  onClose,
  onInspectNodeResult,
  onRerunWithInputs,
  onSendToChat,
}) => {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]">
      <div className="flex max-h-[86vh] w-[780px] max-w-full flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-zinc-200 px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                report.ok ? "bg-emerald-100 text-emerald-700" : "bg-rose-100 text-rose-700"
              }`}
            >
              {report.ok ? <CheckCircle2 className="h-4.5 w-4.5" /> : <XCircle className="h-4.5 w-4.5" />}
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-[14px] font-semibold text-zinc-900">
                  {report.workflowName} · 交付结果
                </span>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                    report.ok ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"
                  }`}
                >
                  {report.ok ? "执行成功" : "部分失败"} · {(report.durationMs / 1000).toFixed(1)}s
                </span>
              </div>
              <div className="truncate text-[11px] text-zinc-500">
                {report.createdAt ? new Date(report.createdAt).toLocaleString() : report.runId}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(resolvedFinalOutput || "");
                toast.success("已复制最终交付结果");
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
            >
              <Copy className="h-3.5 w-3.5" />
              <span>复制结果</span>
            </button>
            {onSendToChat && (
              <button
                type="button"
                onClick={() => {
                  const snippet = `【工作流「${report.workflowName}」交付结果】\n目标：${report.goal}\n\n${resolvedFinalOutput}`;
                  onSendToChat(snippet);
                  onClose();
                  toast.success("已带入当前对话输入框");
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[11.5px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                <span>发回对话</span>
              </button>
            )}
            <button
              type="button"
              onClick={onRerunWithInputs}
              className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-2.5 py-1.5 text-[11.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>按本次入参重现</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-3.5 overflow-y-auto p-5">
          <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3 text-[11.5px]">
            <div className="font-semibold text-zinc-700">本次运行入参快照</div>
            <div className="mt-1 text-zinc-600">
              <span className="font-medium text-zinc-800">任务目标：</span>
              {report.goal}
            </div>
            {report.inputs && Object.keys(report.inputs).length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {Object.entries(report.inputs).map(([k, v]) => (
                  <span
                    key={k}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-0.5 font-mono text-[10.5px] text-zinc-700"
                  >
                    <span className="text-zinc-400">{k}=</span>
                    <span>{v || "(空)"}</span>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-zinc-500">执行轨迹（点击任意节点可在画布查看该步输入/输出）</div>
            <div className="flex flex-wrap items-center gap-1.5">
              {report.nodes.map((n, idx) => (
                <React.Fragment key={`${n.nodeId}_${idx}`}>
                  {idx > 0 && <ArrowRight className="h-3 w-3 text-zinc-300" />}
                  <button
                    type="button"
                    onClick={() => onInspectNodeResult(n.nodeId)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium cursor-pointer ${
                      n.status === "done"
                        ? "border-emerald-200 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-100"
                        : n.status === "error"
                          ? "border-rose-200 bg-rose-50/70 text-rose-800 hover:bg-rose-100"
                          : "border-zinc-200 bg-zinc-50 text-zinc-500 hover:bg-zinc-100"
                    }`}
                  >
                    <span>{n.status === "done" ? "✅" : n.status === "error" ? "❌" : "⏭️"}</span>
                    <span>{n.name}</span>
                    <span className="font-mono text-[10px] opacity-70">{(n.durationMs / 1000).toFixed(1)}s</span>
                  </button>
                </React.Fragment>
              ))}
            </div>
          </div>

          {resolvedOutputFilePath && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 px-3 py-2 text-[11.5px] text-emerald-900">
              <span className="truncate font-mono">已自动保存到工作区文件：{resolvedOutputFilePath}</span>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(resolvedOutputFilePath);
                  toast.success("已复制文件路径");
                }}
                className="shrink-0 rounded-md border border-emerald-200 bg-white px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 hover:bg-emerald-100 cursor-pointer"
              >
                复制路径
              </button>
            </div>
          )}

          <div className="rounded-xl border border-zinc-200 bg-white p-4 text-[13px]">
            {resolvedFinalOutput ? (
              <MarkdownView content={resolvedFinalOutput} />
            ) : (
              <div className="py-8 text-center text-[12px] text-zinc-400">
                本次运行未产生最终文本输出，请点击上方轨迹节点排查报错。
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
