import React, { useRef } from "react";
import {
  CheckCircle2,
  Circle,
  FileText,
  Loader2,
  Play,
  RotateCcw,
  SkipForward,
  Square,
  Upload,
  Workflow,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Dropdown } from "../../../components/Dropdown";
import { MarkdownView } from "../../../components/MarkdownView";
import { isPlainEnter } from "../../../lib/keyboard";
import type {
  AcpNodeRunResult,
  AcpPipelineRunReport,
  AcpStartInputField,
  AcpWorkflowDefinition,
  LiveNodeState,
} from "../types";

export interface TrialRunDrawerProps {
  draft: AcpWorkflowDefinition;
  startFields: AcpStartInputField[];
  formInputs: Record<string, string>;
  onChangeFormInput: (key: string, value: string) => void;
  attachedFiles: string[];
  onAddAttachedFile: (path: string) => void;
  onRemoveAttachedFile: (path: string) => void;
  uploadingFile: boolean;
  onUploadFile: (file: File) => Promise<string | null>;
  goal: string;
  onChangeGoal: (goal: string) => void;
  running: boolean;
  onRun: () => void;
  onStop: () => void;
  onReset: () => void;
  onClose: () => void;
  liveStates: Record<string, LiveNodeState>;
  liveResults: Record<string, AcpNodeRunResult>;
  liveProgress: Record<string, string>;
  liveProgressLogs: Record<string, string[]>;
  lastRunReport: AcpPipelineRunReport | null;
  resolvedFinalOutput: string;
  failedNodes: AcpNodeRunResult[];
  onInspectNodeResult: (nodeId: string) => void;
  onSendToChat?: (text: string) => void;
}

export const TrialRunDrawer: React.FC<TrialRunDrawerProps> = ({
  draft,
  startFields,
  formInputs,
  onChangeFormInput,
  attachedFiles,
  onAddAttachedFile,
  onRemoveAttachedFile,
  uploadingFile,
  onUploadFile,
  goal,
  onChangeGoal,
  running,
  onRun,
  onStop,
  onReset,
  onClose,
  liveStates,
  liveResults,
  liveProgress,
  liveProgressLogs,
  lastRunReport,
  resolvedFinalOutput,
  failedNodes,
  onInspectNodeResult,
  onSendToChat,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  return (
    <div className="flex w-[420px] shrink-0 flex-col border-l border-zinc-200 bg-white shadow-lg">
      <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-emerald-600 text-white">
            <Play className="h-3.5 w-3.5 fill-current" />
          </span>
          <div>
            <div className="text-[13px] font-semibold text-zinc-900">试运行</div>
            <div className="text-[10.5px] text-zinc-400">{draft.name}</div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="清空本次预览状态"
            onClick={onReset}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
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

      {startFields.length > 0 && (
        <div className="max-h-[210px] space-y-2 overflow-y-auto border-b border-zinc-100 bg-zinc-50/70 px-4 py-3">
          <div className="text-[11px] font-semibold text-zinc-700">启动参数</div>
          <div className="space-y-2">
            {startFields.map((f) => (
              <div key={f.key} className="space-y-0.5">
                <label className="text-[10.5px] font-medium text-zinc-600">{f.label || f.key}</label>
                {f.type === "select" && Array.isArray(f.options) && f.options.length > 0 ? (
                  <Dropdown
                    value={formInputs[f.key] ?? f.defaultValue ?? ""}
                    onChange={(v) => onChangeFormInput(f.key, v)}
                    maxWidthClass="max-w-none"
                    triggerClassName="rounded-lg border-zinc-200 bg-white px-2.5 py-1 text-[11.5px] font-normal"
                    menuClassName="w-[240px]"
                    options={f.options.map((o) => ({ value: o, label: o }))}
                  />
                ) : f.type === "file" ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={formInputs[f.key] ?? ""}
                      onChange={(e) => onChangeFormInput(f.key, e.target.value)}
                      placeholder={f.placeholder || "上传或输入路径..."}
                      className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 font-mono text-[11px] outline-none"
                    />
                    <label className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[10.5px] font-medium text-emerald-700 hover:bg-emerald-100">
                      <Upload className="h-3 w-3" />
                      <span>上传</span>
                      <input
                        type="file"
                        className="hidden"
                        disabled={uploadingFile}
                        onChange={async (e) => {
                          const picked = e.target.files?.[0];
                          e.target.value = "";
                          if (!picked) return;
                          const savedPath = await onUploadFile(picked);
                          if (savedPath) onChangeFormInput(f.key, savedPath);
                        }}
                      />
                    </label>
                  </div>
                ) : f.type === "boolean" ? (
                  <label className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11.5px] text-zinc-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={(formInputs[f.key] ?? f.defaultValue ?? "") === "true"}
                      onChange={(e) => onChangeFormInput(f.key, e.target.checked ? "true" : "false")}
                      className="h-3.5 w-3.5 accent-emerald-600"
                    />
                    <span>{(formInputs[f.key] ?? f.defaultValue ?? "") === "true" ? "是" : "否"}</span>
                  </label>
                ) : f.type === "textarea" ? (
                  <textarea
                    rows={2}
                    value={formInputs[f.key] ?? ""}
                    onChange={(e) => onChangeFormInput(f.key, e.target.value)}
                    placeholder={f.placeholder || `填写 ${f.label || f.key}...`}
                    className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11.5px] outline-none focus:border-blue-400"
                  />
                ) : (
                  <input
                    type="text"
                    value={formInputs[f.key] ?? ""}
                    onChange={(e) => onChangeFormInput(f.key, e.target.value)}
                    placeholder={f.defaultValue ? `默认：${f.defaultValue}` : `填写 ${f.label || f.key}...`}
                    className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11.5px] outline-none focus:border-blue-400"
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {!running && Object.keys(liveStates).length === 0 && !lastRunReport ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-[12px] text-zinc-400">
            <Workflow className="h-8 w-8 text-zinc-300" />
            <p>在下方输入任务目标，像对话一样实时预览整条工作流的执行过程与最终交付结果。</p>
          </div>
        ) : (
          <>
            {goal.trim() && (
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-blue-600 px-3.5 py-2 text-[12.5px] text-white shadow-sm">
                  {goal}
                </div>
              </div>
            )}

            <div className="space-y-1.5 rounded-2xl border border-zinc-200 bg-zinc-50/70 p-3">
              <div className="flex items-center justify-between text-[11px] font-semibold text-zinc-700">
                <span>{running ? "正在执行节点..." : "执行轨迹（点击节点查看输入/输出）"}</span>
                {running && <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />}
              </div>
              <div className="space-y-1">
                {draft.nodes.map((n) => {
                  const st = liveStates[n.id] ?? liveResults[n.id]?.status ?? "idle";
                  const res = liveResults[n.id];
                  const prog = liveProgress[n.id];
                  const logs = liveProgressLogs[n.id] ?? res?.progressLogs ?? [];
                  return (
                    <div key={n.id} className="rounded-lg border border-zinc-200/70 bg-white">
                      <button
                        type="button"
                        onClick={() => onInspectNodeResult(n.id)}
                        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11.5px] hover:bg-blue-50/40 cursor-pointer"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          {st === "running" ? (
                            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600" />
                          ) : st === "done" ? (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                          ) : st === "error" ? (
                            <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-600" />
                          ) : st === "skipped" ? (
                            <SkipForward className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                          ) : (
                            <Circle className="h-3.5 w-3.5 shrink-0 text-zinc-300" />
                          )}
                          <span className="truncate font-medium text-zinc-800">{n.name}</span>
                        </div>
                        {res ? (
                          <span className="shrink-0 font-mono text-[10px] text-zinc-400">
                            {(res.durationMs / 1000).toFixed(1)}s
                          </span>
                        ) : st === "running" ? (
                          <span className="shrink-0 text-[10px] text-blue-600">运行中</span>
                        ) : null}
                      </button>
                      {(st === "running" || (logs.length > 0 && st === "error")) && (
                        <div className="border-t border-zinc-100 bg-zinc-50/70 px-2.5 py-1.5 font-mono text-[10px] text-zinc-600">
                          {(logs.length > 0 ? logs.slice(-4) : prog ? [prog] : ["正在启动..."]).map((ln, i) => (
                            <div key={i} className="truncate">
                              › {ln}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {!running && lastRunReport && (
              <div className="space-y-2 rounded-2xl border border-zinc-200 bg-white p-3.5 shadow-sm">
                <div className="flex items-center justify-between border-b border-zinc-100 pb-2 text-[11px]">
                  <span className={lastRunReport.ok ? "font-semibold text-emerald-700" : "font-semibold text-rose-700"}>
                    {lastRunReport.ok ? "✅ 最终交付回复" : "❌ 执行含失败节点"}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(resolvedFinalOutput || "");
                        toast.success("已复制最终回复");
                      }}
                      className="rounded border border-zinc-200 px-1.5 py-0.5 text-[10px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
                    >
                      复制
                    </button>
                    {onSendToChat && (
                      <button
                        type="button"
                        onClick={() => {
                          onSendToChat(`【工作流「${lastRunReport.workflowName}」结果】\n${resolvedFinalOutput}`);
                          toast.success("已带入主对话输入框");
                        }}
                        className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                      >
                        发回对话
                      </button>
                    )}
                  </div>
                </div>
                <div className="text-[12.5px]">
                  {resolvedFinalOutput ? (
                    <MarkdownView content={resolvedFinalOutput} />
                  ) : (
                    <span className="text-rose-600">
                      {failedNodes[0]?.error || "本次运行未产出最终文本，请点击上方节点查看报错。"}
                    </span>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <div className="space-y-2 border-t border-zinc-200 bg-zinc-50/70 p-3">
        {attachedFiles.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            {attachedFiles.map((fp) => (
              <span
                key={fp}
                className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-[10px] text-emerald-700"
              >
                <FileText className="h-2.5 w-2.5" />
                <span className="max-w-[160px] truncate" title={fp}>
                  {fp.split("/").pop() || fp}
                </span>
                <button
                  type="button"
                  onClick={() => onRemoveAttachedFile(fp)}
                  className="rounded p-0.5 text-emerald-500 hover:text-rose-600 cursor-pointer"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            ))}
          </div>
        )}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={async (e) => {
            const list = Array.from(e.target.files ?? []);
            e.target.value = "";
            for (const file of list) {
              const savedPath = await onUploadFile(file);
              if (savedPath) onAddAttachedFile(savedPath);
            }
          }}
        />
        <div className="flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-2.5 py-1.5 focus-within:border-emerald-400">
          <button
            type="button"
            disabled={uploadingFile}
            onClick={() => fileInputRef.current?.click()}
            title="上传本地文件作为输入附件"
            className={`shrink-0 rounded-lg p-1 cursor-pointer ${
              attachedFiles.length > 0
                ? "bg-emerald-50 text-emerald-600"
                : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
            }`}
          >
            <Upload className="h-3.5 w-3.5" />
          </button>
          <input
            type="text"
            value={goal}
            onChange={(e) => onChangeGoal(e.target.value)}
            onKeyDown={(e) => {
              if (isPlainEnter(e)) {
                e.preventDefault();
                onRun();
              }
            }}
            placeholder="输入任务目标，回车运行..."
            className="min-w-0 flex-1 bg-transparent text-[12px] text-zinc-800 placeholder:text-zinc-400 outline-none"
          />
          {running ? (
            <button
              type="button"
              onClick={onStop}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-rose-700 cursor-pointer"
            >
              <Square className="h-3 w-3 fill-current" />
              <span>停止</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={!goal.trim()}
              onClick={onRun}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-[11.5px] font-medium text-white hover:bg-emerald-700 disabled:opacity-45 cursor-pointer"
            >
              <Play className="h-3 w-3 fill-current" />
              <span>运行</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
