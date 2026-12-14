import React from "react";
import { ChevronDown, ChevronRight, Copy, FastForward, Loader2, Pin, PinOff, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { MarkdownView } from "../../../components/MarkdownView";
import type { AcpNodeRunResult, AcpWorkflowNode, LiveNodeState } from "../types";
import { NodeTestInputPanel, type NodeTestInputOverrides } from "./NodeTestInputPanel";

export interface NodeLastRunTabProps {
  node: AcpWorkflowNode;
  allNodes?: AcpWorkflowNode[];
  liveResults?: Record<string, AcpNodeRunResult>;
  goal?: string;
  formInputs?: Record<string, string>;
  result: AcpNodeRunResult | undefined;
  liveState: LiveNodeState | undefined;
  liveProgress: string | undefined;
  liveProgressLogs: string[] | undefined;
  mockUpstream: string;
  onChangeMockUpstream: (val: string) => void;
  showRenderedInput: boolean;
  onToggleRenderedInput: () => void;
  outputViewMode: "markdown" | "raw";
  onToggleOutputViewMode: () => void;
  isPinned: boolean;
  onTogglePin: () => void;
  onTestNode: (nodeId: string, overrides?: NodeTestInputOverrides) => void;
  onResumeFromNode: (nodeId: string) => void;
  onOpenAdvancedRetry: () => void;
}

export const NodeLastRunTab: React.FC<NodeLastRunTabProps> = ({
  node,
  allNodes = [],
  liveResults = {},
  goal = "",
  formInputs = {},
  result,
  liveState,
  liveProgress,
  liveProgressLogs,
  mockUpstream,
  onChangeMockUpstream,
  showRenderedInput,
  onToggleRenderedInput,
  outputViewMode,
  onToggleOutputViewMode,
  isPinned,
  onTogglePin,
  onTestNode,
  onResumeFromNode,
  onOpenAdvancedRetry,
}) => {
  return (
    <div className="space-y-3">
      <NodeTestInputPanel
        node={node}
        allNodes={allNodes}
        liveResults={liveResults}
        goal={goal}
        formInputs={formInputs}
        mockUpstream={mockUpstream}
        onChangeMockUpstream={onChangeMockUpstream}
        onTestNode={onTestNode}
      />

      {result ? (
        <div className="space-y-2.5">
          {result.status === "error" && (
            <div className="space-y-2 rounded-xl border border-rose-200 bg-rose-50/70 p-2.5 text-[11px] text-rose-900">
              <div className="font-semibold">本节点失败后不需要从头重跑</div>
              <p className="text-rose-800/85">
                前面已完成节点的结果已缓存，修改指令或环境后可直接点击下方按钮重试或续跑。
              </p>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => onTestNode(node.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2 py-1 text-[10.5px] font-medium text-indigo-700 hover:bg-indigo-50 cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>仅重跑此节点</span>
                </button>
                <button
                  type="button"
                  onClick={() => onResumeFromNode(node.id)}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[10.5px] font-medium text-white hover:bg-emerald-700 cursor-pointer"
                >
                  <FastForward className="h-3 w-3" />
                  <span>从此继续跑完后续</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenAdvancedRetry}
                  className="rounded-lg border border-rose-200 bg-white px-2 py-1 text-[10.5px] text-rose-700 hover:bg-rose-100 cursor-pointer"
                >
                  调重试/兜底策略
                </button>
              </div>
            </div>
          )}

          {result.renderedInput && (
            <div className="rounded-xl border border-blue-100 bg-blue-50/40">
              <button
                type="button"
                onClick={onToggleRenderedInput}
                className="flex w-full items-center justify-between px-2.5 py-2 text-left text-[11px] font-semibold text-blue-900 cursor-pointer"
              >
                <span className="inline-flex items-center gap-1">
                  {showRenderedInput ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                  <span>本节点实际收到的输入（变量已替换）</span>
                </span>
                <span className="font-mono text-[10px] font-normal text-blue-600">
                  {result.renderedInput.length} 字
                </span>
              </button>
              {showRenderedInput && (
                <pre className="max-h-44 overflow-y-auto whitespace-pre-wrap border-t border-blue-100 bg-white/80 p-2.5 font-mono text-[10.5px] leading-relaxed text-zinc-700">
                  {result.renderedInput}
                </pre>
              )}
            </div>
          )}

          {result.outputFilePath && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 px-2.5 py-1.5 text-[11px] text-emerald-900">
              <span className="truncate font-mono">已写入：{result.outputFilePath}</span>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(result.outputFilePath!);
                  toast.success("已复制文件路径");
                }}
                className="shrink-0 rounded border border-emerald-200 bg-white px-1.5 py-0.5 text-[10px] text-emerald-700 hover:bg-emerald-100 cursor-pointer"
              >
                复制路径
              </button>
            </div>
          )}

          {((liveProgressLogs?.length ?? 0) > 0 || (result.progressLogs?.length ?? 0) > 0) && (
            <div className="space-y-1 rounded-xl border border-indigo-100 bg-indigo-50/40 p-2.5">
              <div className="text-[11px] font-semibold text-indigo-900">单步执行进展过程</div>
              <div className="max-h-36 space-y-0.5 overflow-y-auto font-mono text-[10.5px] text-indigo-950/80">
                {(result.progressLogs ?? liveProgressLogs ?? []).map((line, idx) => (
                  <div key={idx} className="truncate">
                    • {line}
                  </div>
                ))}
              </div>
            </div>
          )}

          {result.outputs &&
            Object.entries(result.outputs).filter(([k]) => k !== "text" && k !== "report").length > 0 && (
              <div className="space-y-1.5 rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5">
                <div className="text-[11px] font-semibold text-zinc-700">附加结构化字段（下游可按字段引用）</div>
                <div className="space-y-1">
                  {Object.entries(result.outputs)
                    .filter(([k]) => k !== "text" && k !== "report")
                    .map(([k, v]) => {
                      const strVal = Array.isArray(v)
                        ? v.length > 0
                          ? v.join(", ")
                          : "(空列表)"
                        : typeof v === "boolean"
                          ? v
                            ? "true"
                            : "false"
                          : String(v ?? "");
                      return (
                        <div
                          key={k}
                          className="flex items-start justify-between gap-2 rounded-lg border border-zinc-200/80 bg-white px-2 py-1 text-[10.5px]"
                        >
                          <span className="shrink-0 font-mono font-semibold text-blue-700">{k}</span>
                          <span className="line-clamp-2 break-all text-right font-mono text-zinc-600">
                            {strVal || "(空)"}
                          </span>
                        </div>
                      );
                    })}
                </div>
              </div>
            )}

          <div className="flex items-center justify-between text-[11.5px]">
            <span
              className={`font-semibold ${
                result.status === "done"
                  ? "text-emerald-700"
                  : result.status === "error"
                    ? "text-rose-700"
                    : "text-zinc-500"
              }`}
            >
              {result.status === "done" ? "✅ 执行成功" : result.status === "error" ? "❌ 执行失败" : "⏭️ 已跳过"}
              {result.iterations ? ` (${result.iterations} 轮)` : ""}
            </span>
            <div className="flex items-center gap-1">
              <span className="font-mono text-[10.5px] text-zinc-400">
                {result.pinned ? "PIN" : `${(result.durationMs / 1000).toFixed(2)}s`}
              </span>
              <button
                type="button"
                onClick={onToggleOutputViewMode}
                className="rounded-md border border-zinc-200 px-1.5 py-0.5 text-[10px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
              >
                {outputViewMode === "markdown" ? "原文" : "预览"}
              </button>
              <button
                type="button"
                onClick={onTogglePin}
                className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] cursor-pointer ${
                  isPinned
                    ? "border-violet-300 bg-violet-50 font-medium text-violet-700"
                    : "border-zinc-200 text-zinc-600 hover:bg-zinc-50"
                }`}
              >
                {isPinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}
                <span>{isPinned ? "取消Pin" : "Pin"}</span>
              </button>
              <button
                type="button"
                onClick={() => onResumeFromNode(node.id)}
                className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700 hover:bg-emerald-100 cursor-pointer"
              >
                <FastForward className="h-3 w-3" />
                <span>续跑</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(result.output || result.error || "");
                  toast.success("已复制节点产出");
                }}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-200 px-1.5 py-0.5 text-[10.5px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
              >
                <Copy className="h-3 w-3" />
                <span>复制</span>
              </button>
            </div>
          </div>

          {outputViewMode === "markdown" && !result.error ? (
            <div className="max-h-[420px] overflow-y-auto rounded-xl border border-zinc-200 bg-white p-3 text-[12px]">
              <MarkdownView content={result.output || "(无文本输出)"} />
            </div>
          ) : (
            <pre className="max-h-[420px] overflow-y-auto whitespace-pre-wrap rounded-xl border border-zinc-200 bg-zinc-50 p-3 font-mono text-[11px] leading-relaxed text-zinc-800">
              {result.error || result.output || "(无文本输出)"}
            </pre>
          )}
        </div>
      ) : liveState === "running" ? (
        <div className="space-y-2 rounded-xl border border-blue-200 bg-blue-50/50 p-3">
          <div className="flex items-center gap-2 text-[12px] font-semibold text-blue-700">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>节点正在运行...</span>
          </div>
          <div className="max-h-60 space-y-1 overflow-y-auto font-mono text-[11px] text-blue-900/80">
            {(liveProgressLogs ?? [liveProgress || "正在初始化..."]).map((line, idx) => (
              <div key={idx}>• {line}</div>
            ))}
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-zinc-200 bg-zinc-50/70 py-10 text-center text-[12px] text-zinc-400">
          暂无运行产出，点击右上角「单步试跑」或顶部「试运行」
        </div>
      )}
    </div>
  );
};
