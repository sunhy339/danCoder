import React from "react";
import { FastForward, FileText, History, RotateCcw, X } from "lucide-react";
import type { AcpPipelineRunReport } from "../types";

export interface RunHistoryDrawerProps {
  runHistory: AcpPipelineRunReport[];
  onClose: () => void;
  onReplayRun: (rep: AcpPipelineRunReport, openReport: boolean) => void;
  onResumeFromCheckpoint: (rep: AcpPipelineRunReport) => void;
  onRerunWithInputs: (rep: AcpPipelineRunReport) => void;
}

export const RunHistoryDrawer: React.FC<RunHistoryDrawerProps> = ({
  runHistory,
  onClose,
  onReplayRun,
  onResumeFromCheckpoint,
  onRerunWithInputs,
}) => {
  return (
    <div className="flex w-[320px] shrink-0 flex-col border-r border-zinc-200 bg-white shadow-lg">
      <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3">
        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-zinc-900">
          <History className="h-4 w-4 text-indigo-600" />
          <span>运行历史回放</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-zinc-400 hover:bg-zinc-100 cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        {runHistory.length === 0 ? (
          <div className="py-12 text-center text-[12px] text-zinc-400">暂无运行记录</div>
        ) : (
          runHistory.map((rep) => (
            <div
              key={rep.runId}
              className="rounded-xl border border-zinc-200 bg-zinc-50/60 p-3 transition-colors hover:border-indigo-300 hover:bg-indigo-50/30"
            >
              <button
                type="button"
                onClick={() => onReplayRun(rep, false)}
                className="w-full text-left cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[12px] font-semibold text-zinc-900">{rep.workflowName}</span>
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      rep.ok
                        ? "bg-emerald-50 text-emerald-700"
                        : rep.inProgress
                          ? "bg-amber-50 text-amber-700"
                          : "bg-rose-50 text-rose-700"
                    }`}
                  >
                    {rep.ok ? "成功" : rep.inProgress ? "已中断/检查点" : "含失败"}
                  </span>
                </div>
                <p className="mt-1 line-clamp-2 text-[11px] text-zinc-500">{rep.goal}</p>
                <div className="mt-2 flex items-center justify-between font-mono text-[10px] text-zinc-400">
                  <span>{rep.createdAt ? new Date(rep.createdAt).toLocaleString() : rep.runId}</span>
                  <span>{(rep.durationMs / 1000).toFixed(1)}s</span>
                </div>
              </button>
              <div className="mt-2 flex items-center gap-1.5 border-t border-zinc-200/70 pt-2">
                {!rep.ok && rep.nodes.some((n) => n.status === "done") ? (
                  <button
                    type="button"
                    onClick={() => onResumeFromCheckpoint(rep)}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[10.5px] font-medium text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                  >
                    <FastForward className="h-3 w-3" />
                    <span>从断点续跑</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onReplayRun(rep, true)}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[10.5px] font-medium text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                  >
                    <FileText className="h-3 w-3 text-emerald-600" />
                    <span>查看结果报告</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onRerunWithInputs(rep)}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 text-[10.5px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>按原入参重现</span>
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
