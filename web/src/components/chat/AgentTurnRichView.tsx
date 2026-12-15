import React, { useState } from "react";
import { Brain, CheckCircle2, ChevronDown, ChevronRight, Loader2, Wrench, XCircle } from "lucide-react";
import { MarkdownView } from "../MarkdownView";

export interface RichToolStep {
  callId: string;
  toolName: string;
  target?: string;
  status: "running" | "done" | "error";
  durationMs?: number;
  outputPreview?: string;
}

const TOOL_LABELS: Record<string, string> = {
  read_file: "读取文件",
  edit_file: "编辑文件",
  write_file: "写入文件",
  list_dir: "查看目录",
  glob: "查找文件",
  grep: "搜索代码",
  search_files: "搜索文件",
  run_command: "运行命令",
  bash: "运行命令",
  powershell: "PowerShell",
  generate_image: "生成图片",
  team_task_board: "任务板",
  team_post_message: "发送消息",
  team_read_messages: "读取消息",
};

function labelForTool(name: string): string {
  return TOOL_LABELS[name.toLowerCase()] ?? name;
}

export interface AgentTurnRichViewProps {
  reasoning?: string;
  toolSteps?: RichToolStep[];
  toolLogs?: string[];
  content?: string;
  streaming?: boolean;
  compact?: boolean;
}

/**
 * Shared main-Agent-grade turn renderer used across Spatial Agent Windows,
 * Team Member Chat, and Subagent Transcript Views:
 * - Collapsible reasoning block
 * - Structured tool-call cards with status icon, target pill, duration, and output preview
 * - Full Markdown rendering for assistant output
 */
export const AgentTurnRichView: React.FC<AgentTurnRichViewProps> = ({
  reasoning,
  toolSteps = [],
  toolLogs = [],
  content = "",
  streaming = false,
  compact = false,
}) => {
  const [showReasoning, setShowReasoning] = useState(false);
  const [showTools, setShowTools] = useState(streaming);
  const [openStepId, setOpenStepId] = useState<string | null>(null);

  const hasStructuredSteps = toolSteps.length > 0;
  const stepCount = hasStructuredSteps ? toolSteps.length : toolLogs.length;

  return (
    <div className={compact ? "space-y-1.5 text-[11.5px]" : "space-y-2 text-[12.5px]"}>
      {/* Collapsible Reasoning Block */}
      {reasoning && reasoning.trim().length > 0 && (
        <div className="rounded-xl border border-violet-200/70 bg-violet-50/40 px-2.5 py-1.5">
          <button
            type="button"
            onClick={() => setShowReasoning((v) => !v)}
            className="flex w-full items-center gap-1.5 text-left text-[11px] font-medium text-violet-800 cursor-pointer"
          >
            <Brain className="h-3.5 w-3.5 shrink-0 text-violet-600" />
            <span>{streaming ? "正在思考..." : "思考过程"}</span>
            {showReasoning ? <ChevronDown className="ml-auto h-3 w-3" /> : <ChevronRight className="ml-auto h-3 w-3" />}
          </button>
          {showReasoning && (
            <div className="mt-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap break-words border-t border-violet-200/50 pt-1.5 text-[11px] leading-relaxed text-violet-900/80">
              {reasoning}
            </div>
          )}
        </div>
      )}

      {/* Structured Tool-Call Cards (or fallback progress logs) */}
      {stepCount > 0 && (
        <div className="rounded-xl border border-zinc-200/80 bg-white/95">
          <button
            type="button"
            onClick={() => setShowTools((v) => !v)}
            className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[11px] font-medium text-zinc-700 hover:text-zinc-950 cursor-pointer"
          >
            {streaming ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600" />
            ) : (
              <Wrench className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
            )}
            <span className="truncate">
              {hasStructuredSteps
                ? `工具调用（${toolSteps.length} 步 · ${toolSteps
                    .slice(-2)
                    .map((s) => labelForTool(s.toolName))
                    .join("、")}）`
                : `执行轨迹（${toolLogs.length} 步）`}
            </span>
            {showTools ? <ChevronDown className="ml-auto h-3 w-3" /> : <ChevronRight className="ml-auto h-3 w-3" />}
          </button>

          {showTools && (
            <div className="max-h-44 space-y-1 overflow-y-auto border-t border-zinc-100 p-2">
              {hasStructuredSteps
                ? toolSteps.map((s) => {
                    const isOpen = openStepId === s.callId;
                    return (
                      <div key={s.callId} className="rounded-lg border border-zinc-200/70 bg-zinc-50/70 px-2 py-1">
                        <button
                          type="button"
                          onClick={() => setOpenStepId(isOpen ? null : s.callId)}
                          className="flex w-full items-center gap-1.5 text-left text-[11px] cursor-pointer"
                        >
                          {s.status === "running" ? (
                            <Loader2 className="h-3 w-3 shrink-0 animate-spin text-blue-600" />
                          ) : s.status === "error" ? (
                            <XCircle className="h-3 w-3 shrink-0 text-rose-600" />
                          ) : (
                            <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-600" />
                          )}
                          <span className="shrink-0 font-semibold text-zinc-800">{labelForTool(s.toolName)}</span>
                          {s.target && (
                            <span className="min-w-0 truncate rounded bg-white px-1.5 py-0 font-mono text-[10px] text-zinc-600 border border-zinc-200/70">
                              {s.target}
                            </span>
                          )}
                          {typeof s.durationMs === "number" && (
                            <span className="ml-auto shrink-0 font-mono text-[9.5px] text-zinc-400">
                              {s.durationMs}ms
                            </span>
                          )}
                        </button>
                        {isOpen && s.outputPreview && (
                          <pre className="mt-1.5 max-h-28 overflow-auto whitespace-pre-wrap break-all rounded bg-zinc-900 p-2 font-mono text-[10px] text-zinc-100">
                            {s.outputPreview}
                          </pre>
                        )}
                      </div>
                    );
                  })
                : toolLogs.map((line, i) => (
                    <div key={i} className="truncate font-mono text-[10px] text-zinc-600" title={line}>
                      ▸ {line}
                    </div>
                  ))}
            </div>
          )}
        </div>
      )}

      {/* Markdown Body */}
      {content.trim().length > 0 && (
        <div className="leading-relaxed">
          <MarkdownView content={content} />
        </div>
      )}
    </div>
  );
};
