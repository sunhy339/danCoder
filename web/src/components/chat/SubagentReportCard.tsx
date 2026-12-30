import React, { useMemo, useState } from "react";
import { AlertTriangle, Bot, Check, CheckCircle2, Copy, Loader2, XCircle } from "lucide-react";
import { MarkdownView } from "../MarkdownView";
import { ActivityJsonCard } from "./ActivityToolCards";
import {
  fmtDuration,
  formatCompactTokens,
  formatSubagentRoleLabel,
  parseSubagentReport,
  type ToolErrorSeverity,
} from "../../lib/activityModel";

export interface SubagentReportCardProps {
  output: string;
  isError: boolean;
  severity: ToolErrorSeverity;
  durationMs?: number;
  args: Record<string, unknown>;
  statusOverride?: "running" | "completed" | "aborted" | "error";
}

export const SubagentReportCard: React.FC<SubagentReportCardProps> = ({
  output,
  isError,
  severity,
  durationMs,
  args,
  statusOverride,
}) => {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const parsed = useMemo(() => parseSubagentReport(output), [output]);
  const roleLabel = formatSubagentRoleLabel(
    parsed?.role || (typeof args.role === "string" ? args.role : undefined),
  );
  const agentId = parsed?.agentId || (typeof args.name === "string" ? args.name.trim() : "");
  const model = parsed?.model || "";
  const tokensText = formatCompactTokens(parsed?.tokens);
  const durationText = durationMs ? fmtDuration(durationMs) : "";
  const hasArgs = Object.keys(args).length > 0;

  const isRunning = statusOverride === "running";
  const isAborted = statusOverride ? statusOverride === "aborted" : parsed?.status === "aborted";
  const isFailed = statusOverride
    ? statusOverride === "error"
    : !isAborted && (parsed?.status === "error" || (isError && severity === "blocking"));
  const rawBody = parsed ? parsed.body : (output || "").trim();
  const cleanBody = rawBody.replace(/^\[Subagent aborted\]\s*/i, "").trim();
  const isEmpty = !cleanBody;

  const lineCount = useMemo(() => (cleanBody ? cleanBody.split("\n").length : 0), [cleanBody]);
  const isLong = cleanBody.length > 900 || lineCount > 14;

  const borderCls = isRunning
    ? "border-[var(--dc-info-border)]"
    : isFailed
      ? "border-[var(--dc-er-border)]"
      : isAborted || severity === "recovered"
        ? "border-[var(--dc-wn-border)]"
        : "border-[var(--dc-border)]";

  const statusBadge = isRunning
    ? {
        label: "进行中",
        cls: "bg-[var(--dc-info-soft)] text-[var(--dc-info-ink)]",
        icon: <Loader2 className="h-3 w-3 animate-spin" />,
      }
    : isAborted
    ? {
        label: "已中止",
        cls: "bg-[var(--dc-wn-soft)] text-[var(--dc-wn-ink)]",
        icon: <AlertTriangle className="h-3 w-3" />,
      }
    : isFailed
      ? {
          label: "执行失败",
          cls: "bg-[var(--dc-er-soft)] text-[var(--dc-er-ink)]",
          icon: <XCircle className="h-3 w-3" />,
        }
      : isEmpty
        ? {
            label: "无正文输出",
            cls: "bg-[var(--dc-surface)] text-[var(--dc-muted)]",
            icon: null,
          }
        : {
            label: "已完成",
            cls: "bg-[var(--dc-ok-soft)] text-[var(--dc-ok-ink)]",
            icon: <CheckCircle2 className="h-3 w-3" />,
          };

  return (
    <div className="space-y-2">
      <div className={`overflow-hidden rounded-xl border bg-[var(--dc-code-bg)] ${borderCls}`}>
        {/* Compact structured header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-border)] px-3 py-1.5 text-[11.5px] text-[var(--dc-muted)]">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Bot className="h-3.5 w-3.5 shrink-0 text-[var(--dc-subtle)]" />
            <span className="font-medium text-[var(--dc-text)]">{roleLabel}</span>
            {agentId && (
              <span
                title={parsed?.sessionId ? `子会话: ${parsed.sessionId}` : undefined}
                className="rounded bg-[var(--dc-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--dc-text-2)]"
              >
                #{agentId}
              </span>
            )}
            {model && (
              <span className="rounded border border-[var(--dc-border)] bg-[var(--dc-bg)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--dc-muted)]">
                {model}
              </span>
            )}
            <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium ${statusBadge.cls}`}>
              {statusBadge.icon}
              <span>{statusBadge.label}</span>
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {tokensText && (
              <span className="font-mono text-[11px] tabular-nums text-[var(--dc-subtle)]">
                {tokensText} tokens
              </span>
            )}
            {durationText && (
              <span className="font-mono text-[11px] tabular-nums text-[var(--dc-subtle)]">
                {durationText}
              </span>
            )}
            {!isEmpty && (
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(cleanBody);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1400);
                }}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
              >
                {copied ? <Check className="h-3 w-3 text-[var(--dc-ok)]" /> : <Copy className="h-3 w-3" />}
                <span>{copied ? "已复制" : "复制"}</span>
              </button>
            )}
          </div>
        </div>

        {/* Clean report body */}
        {isEmpty ? (
          <div className="px-3.5 py-2.5 text-[12px] text-[var(--dc-muted)]">
            {isAborted
              ? "该子代理在生成最终报告前已中止。"
              : "子代理未返回正文输出（可能被中途打断或未产生结论）。"}
          </div>
        ) : isAborted ? (
          <div className="px-3.5 py-2.5 text-[12.5px] leading-[1.6] text-[var(--dc-wn-ink)] whitespace-pre-wrap break-words">
            {cleanBody}
          </div>
        ) : (
          <>
            <div
              className={`px-3.5 py-2.5 text-[12.5px] leading-[1.65] ${
                isLong && !expanded ? "max-h-72 overflow-y-auto" : ""
              }`}
            >
              <MarkdownView content={cleanBody} />
            </div>
            {isLong && (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="w-full border-t border-[var(--dc-border)] py-1.5 text-center text-[11.5px] font-medium text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
              >
                {expanded ? "收起报告" : "展开完整报告"}
              </button>
            )}
          </>
        )}
      </div>

      {hasArgs && <ActivityJsonCard title="委派参数" data={args} defaultOpen={false} />}
    </div>
  );
};
