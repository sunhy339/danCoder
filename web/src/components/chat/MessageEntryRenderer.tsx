import React from "react";
import { AlertCircle, Check, ChevronDown, Copy, Minimize2, RotateCcw } from "lucide-react";
import type { AppState, TimelineItem } from "../../types";
import { DiffView, MarkdownView } from "../MarkdownView";
import { ActivityGroup } from "../ActivityGroup";
import { DeferredOutput } from "./DeferredOutput";
import { MediaAttachmentList } from "./MediaAttachmentPreview";
import { ApprovalCard, QuestionCard, UserMessageContent } from "./ChatCards";
import { SlashCommandCard } from "./SlashCommandCard";
import { TimelineItemBoundary } from "./TimelineItemBoundary";
import { VerificationBadge } from "./VerificationBadge";
import {
  parseToolImageAttachmentNotice,
  type GroupedTimelineEntry,
} from "../../lib/activityModel";

function formatMsgTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface MessageEntryRendererProps {
  entry: GroupedTimelineEntry;
  entryIdx: number;
  totalEntries: number;
  timeline: TimelineItem[];
  timelineIndexById: Map<string, number>;
  busy: boolean;
  hasCheckpoint?: boolean;
  highlightedItemId: string | null;
  expandedCompactIds: Record<string, boolean>;
  pendingApprovalCallIds: Set<string>;
  subagents?: AppState["subagents"];
  registerItemNode: (id: string, el: HTMLDivElement | null) => void;
  onToggleCompactExpanded: (id: string) => void;
  onSend: (text?: string) => void;
  onRetry: (mode?: "continue" | "regenerate") => void;
  onEditUserMessage: (text: string) => void;
  onQuickCommand: (cmd: string) => void;
  onOpenDiffTab?: (relPath: string) => void;
  onOpenFileTab?: (relPath: string) => void;
  onOpenSubagent?: (id: string) => void;
  onOpenWorkflowPane?: () => void;
  onOpenWorkflowStudio?: () => void;
  onResolveApproval: (callId: string, decision: string, reason?: string) => void;
  onResolveQuestion: (
    id: string,
    selected: string[],
    customText?: string,
    cancelled?: boolean,
    answers?: Array<{ question: string; selected: string[]; customText?: string }>,
  ) => void;
  onResolvePlan: (id: string, decision: string) => void;
}

export const MessageEntryRenderer: React.FC<MessageEntryRendererProps> = ({
  entry,
  entryIdx,
  totalEntries,
  timeline,
  timelineIndexById,
  busy,
  hasCheckpoint,
  highlightedItemId,
  expandedCompactIds,
  pendingApprovalCallIds,
  subagents,
  registerItemNode,
  onToggleCompactExpanded,
  onSend,
  onRetry,
  onEditUserMessage,
  onQuickCommand,
  onOpenDiffTab,
  onOpenFileTab,
  onOpenSubagent,
  onOpenWorkflowPane,
  onOpenWorkflowStudio,
  onResolveApproval,
  onResolveQuestion,
  onResolvePlan,
}) => {
  if (entry.kind === "activity_group") {
    return (
      <TimelineItemBoundary itemId={entry.id}>
        <ActivityGroup
          groupId={entry.id}
          items={entry.items}
          defaultExpanded={false}
          pendingApprovalCallIds={pendingApprovalCallIds}
          subagents={subagents}
          sessionBusy={busy}
          onOpenDiffTab={onOpenDiffTab}
          onOpenFileTab={onOpenFileTab}
          onOpenSubagent={onOpenSubagent}
        />
      </TimelineItemBoundary>
    );
  }

  const item = entry.item;

  if (item.kind === "user") {
    const toolImgNotice = parseToolImageAttachmentNotice(item.text);
    if (toolImgNotice) {
      return (
        <TimelineItemBoundary itemId={item.id}>
          <div className="flex flex-col items-start gap-1">
            <div className="max-w-[78%] rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-2">
              <div className="mb-1.5 text-[11.5px] font-medium text-[var(--dc-muted)]">
                {toolImgNotice.label}
                {toolImgNotice.count > 1 ? ` · ${toolImgNotice.count} 张` : ""}
              </div>
              {item.images && item.images.length > 0 ? <MediaAttachmentList items={item.images} /> : null}
            </div>
          </div>
        </TimelineItemBoundary>
      );
    }
    const isHighlighted = highlightedItemId === item.id;
    return (
      <TimelineItemBoundary itemId={item.id}>
        <div
          ref={(el) => registerItemNode(item.id, el)}
          className={`group flex flex-col items-end gap-1 rounded-2xl transition-shadow duration-300 ${
            isHighlighted ? "ring-2 ring-[var(--dc-brand)]/60 ring-offset-4 ring-offset-[var(--dc-bg)]" : ""
          }`}
        >
          <div className="max-w-[82%] rounded-2xl rounded-br-md bg-[var(--dc-bubble)] px-4 py-2.5 text-[14.5px] leading-relaxed text-zinc-900 whitespace-pre-wrap">
            {item.images && item.images.length > 0 ? (
              <MediaAttachmentList items={item.images} />
            ) : item.imagesCount ? (
              <div className="mb-1 font-mono text-[11px] text-zinc-500">
                [已附加 {item.imagesCount} 个媒体文件]
              </div>
            ) : null}
            <UserMessageContent text={item.text} onOpenFileTab={onOpenFileTab} />
          </div>
          <div className="flex items-center gap-2 pr-1">
            <div className="flex gap-1 opacity-0 transition-opacity group-hover:opacity-100">
              <button
                onClick={() => { navigator.clipboard?.writeText(item.text); }}
                className="rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
              >
                复制
              </button>
              <button
                onClick={() => onEditUserMessage(item.text)}
                className="rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-[var(--dc-hover)] hover:text-zinc-700 cursor-pointer"
              >
                重新编辑
              </button>
              {!busy && (
                <button
                  onClick={() => onSend(item.text)}
                  className="rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-[var(--dc-hover)] hover:text-zinc-700 cursor-pointer"
                >
                  重新发送
                </button>
              )}
            </div>
            {item.timestamp ? (
              <span className="text-[11px] text-zinc-400 select-none tabular-nums">
                {formatMsgTime(item.timestamp)}
              </span>
            ) : null}
          </div>
        </div>
      </TimelineItemBoundary>
    );
  }

  if (item.kind === "assistant") {
    const idxInTl = timelineIndexById.get(item.id) ?? -1;
    const nextItem = idxInTl >= 0 ? timeline[idxInTl + 1] : undefined;
    const isFinalAssistantInTurn = !nextItem || nextItem.kind === "user";
    const isActivelyStreaming = busy && entryIdx === totalEntries - 1;
    const prevUserMsg = (() => {
      for (let k = idxInTl - 1; k >= 0; k--) {
        const prev = timeline[k];
        if (prev.kind === "user" && prev.text.trim()) return prev.text;
      }
      return "";
    })();
    const isHighlighted = highlightedItemId === item.id;
    return (
      <TimelineItemBoundary itemId={item.id}>
        <div
          ref={(el) => registerItemNode(item.id, el)}
          className={`group rounded-2xl transition-shadow duration-300 ${
            isHighlighted ? "ring-2 ring-[var(--dc-brand)]/60 ring-offset-4 ring-offset-[var(--dc-bg)]" : ""
          }`}
        >
          <DeferredOutput text={item.text}>
            <MarkdownView content={item.text} streaming={isActivelyStreaming} />
          </DeferredOutput>
          {isFinalAssistantInTurn && !isActivelyStreaming ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              {item.timestamp ? (
                <span className="text-[11px] text-zinc-400 select-none tabular-nums">
                  {formatMsgTime(item.timestamp)}
                </span>
              ) : null}
              <VerificationBadge
                state={item.verificationState}
                evidence={item.verificationEvidence}
                editEpoch={item.verificationEditEpoch}
              />
              <div className="flex gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                <button
                  onClick={() => { navigator.clipboard?.writeText(item.text); }}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-[var(--dc-hover)] hover:text-zinc-700 cursor-pointer"
                >
                  <Copy className="h-3 w-3" /> 复制全文
                </button>
                {prevUserMsg && !busy && (
                  <button
                    onClick={() => (entryIdx === totalEntries - 1 ? onRetry("regenerate") : onSend(prevUserMsg))}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-[var(--dc-hover)] hover:text-zinc-700 cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" /> 重新生成
                  </button>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </TimelineItemBoundary>
    );
  }

  if (item.kind === "approval") {
    if (!item.resolved) return null;
    return (
      <TimelineItemBoundary itemId={item.id}>
        <ApprovalCard item={item} onResolve={onResolveApproval} />
      </TimelineItemBoundary>
    );
  }

  if (item.kind === "question") {
    if (!item.resolved) return null;
    return (
      <TimelineItemBoundary itemId={item.id}>
        <QuestionCard item={item} onResolve={onResolveQuestion} />
      </TimelineItemBoundary>
    );
  }

  if (item.kind === "plan_approval") {
    if (item.resolved) {
      return (
        <TimelineItemBoundary itemId={item.id}>
          <div className="inline-flex max-w-full items-center gap-2 rounded-lg px-2 py-1 text-[12px] text-zinc-400">
            <Check className="h-3.5 w-3.5 shrink-0 text-purple-600" />
            <span className="truncate">计划已处理 · {item.plan.goal}</span>
            <span className="shrink-0 font-mono text-[11px]">[{item.resolved}]</span>
          </div>
        </TimelineItemBoundary>
      );
    }
    return (
      <TimelineItemBoundary itemId={item.id}>
        <div className="rounded-2xl border border-purple-200 bg-purple-50/60 p-4 space-y-2.5">
          <div className="text-[13.5px] font-semibold text-purple-900">
            计划已就绪：{item.plan.goal}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => onResolvePlan(item.planId, "approve_auto_edit")}
              className="rounded-lg bg-zinc-900 px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
            >
              批准并自动编辑执行
            </button>
            <button
              onClick={() => onResolvePlan(item.planId, "approve_default")}
              className="rounded-lg border border-zinc-300 bg-white px-3.5 py-1.5 text-[12px] text-zinc-800 hover:bg-zinc-50 cursor-pointer"
            >
              批准（逐步审批）
            </button>
            <button
              onClick={() => onResolvePlan(item.planId, "keep_planning")}
              className="rounded-lg border border-zinc-200 bg-white px-3.5 py-1.5 text-[12px] text-zinc-500 cursor-pointer"
            >
              继续完善计划
            </button>
          </div>
        </div>
      </TimelineItemBoundary>
    );
  }

  if (item.kind !== "notice") return null;

  const isCompactNotice =
    !item.isError && /上下文(?:自动)?压缩完成|Compacted conversation|Compacted session:|上下文已压缩/i.test(item.text);
  if (isCompactNotice) {
    const isExpanded = Boolean(expandedCompactIds[item.id]);
    const rawLines = item.text.split(/\r?\n/);
    const rawFirst = rawLines.find((l) => l.trim())?.trim() ?? "";
    const firstLine = /^Compacted session:?$/i.test(rawFirst) ? "上下文已压缩（点击查看摘要）" : rawFirst || "以上历史已自动压缩为上下文摘要";
    const restRaw = rawLines.slice(rawLines.findIndex((l) => l.trim()) + 1).join("\n");
    const cleanBody = restRaw
      .replace(/\n*=== Durable Progress Anchor[\s\S]*$/i, "")
      .replace(/\n*<post-compact-files>[\s\S]*?<\/post-compact-files>/gi, "")
      .replace(/\n*Full pre-compaction transcript on disk[\s\S]*$/i, "")
      .trim();
    const hasDetails = cleanBody.length > 0;
    return (
      <TimelineItemBoundary itemId={item.id}>
        <div ref={(el) => registerItemNode(item.id, el)} className="my-2 select-none">
          <div className="flex items-center gap-3">
            <span className="h-px flex-1 bg-[var(--dc-border)]" />
            <button
              type="button"
              onClick={() => hasDetails && onToggleCompactExpanded(item.id)}
              className={`inline-flex max-w-[85%] items-center gap-1.5 rounded-full border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] transition-colors ${
                hasDetails ? "hover:border-[var(--dc-border-strong)] hover:text-[var(--dc-text)] cursor-pointer" : "cursor-default"
              }`}
            >
              <Minimize2 className="h-3 w-3 shrink-0 text-[var(--dc-muted)]" />
              <span className="truncate">{firstLine}</span>
              {hasDetails && (
                <ChevronDown
                  className={`h-3 w-3 shrink-0 text-[var(--dc-muted)] transition-transform ${isExpanded ? "rotate-180" : ""}`}
                />
              )}
            </button>
            <span className="h-px flex-1 bg-[var(--dc-border)]" />
          </div>
          {isExpanded && hasDetails && (
            <div className="mt-2 max-h-[420px] overflow-y-auto rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-4 py-3 text-[12.5px] text-[var(--dc-text-2)] select-text">
              <MarkdownView content={cleanBody} />
            </div>
          )}
        </div>
      </TimelineItemBoundary>
    );
  }

  if (!item.isError && item.text.trim() === "已停止") {
    const isLatestStopped = entryIdx === totalEntries - 1 && !busy;
    return (
      <TimelineItemBoundary itemId={item.id}>
        <div
          ref={(el) => registerItemNode(item.id, el)}
          className="flex flex-wrap items-center justify-center gap-2 py-1.5 text-[12px] text-zinc-400 select-none"
        >
          <span>已停止</span>
          {isLatestStopped && (
            <>
              {hasCheckpoint && (
                <button
                  type="button"
                  onClick={() => onQuickCommand("/undo")}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-200/90 bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900 transition-colors cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>撤回本轮 (/undo)</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onRetry("continue")}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-200/90 bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900 transition-colors cursor-pointer"
              >
                <span>继续</span>
              </button>
            </>
          )}
        </div>
      </TimelineItemBoundary>
    );
  }

  const isDiff = item.text.includes("diff --git ") || item.text.includes("\n@@ ");
  if (isDiff) {
    return (
      <TimelineItemBoundary itemId={item.id}>
        <div ref={(el) => registerItemNode(item.id, el)}>
          <DeferredOutput text={item.text} diff>
            <DiffView diff={item.text} maxLines={Infinity} />
          </DeferredOutput>
        </div>
      </TimelineItemBoundary>
    );
  }

  if (item.isError) {
    const raw = item.text.trim();
    let summary = raw;
    let detail = "";
    const httpJson = /^HTTP\s+(\d+)\s*:\s*(\{[\s\S]*\})$/i.exec(raw);
    if (httpJson) {
      const code = httpJson[1];
      try {
        const parsed = JSON.parse(httpJson[2]) as { error?: { message?: string }; message?: string };
        const innerMsg = parsed.error?.message || parsed.message || "";
        summary = innerMsg ? `请求失败 (HTTP ${code})：${innerMsg}` : `请求失败 (HTTP ${code})`;
        detail = raw;
      } catch {
        summary = raw.split(/\r?\n/)[0] || raw;
        if (raw.includes("\n")) detail = raw;
      }
    } else if (raw.includes("\n")) {
      summary = raw.split(/\r?\n/)[0] || raw;
      detail = raw;
    }
    const isExpanded = Boolean(expandedCompactIds[item.id]);
    const isLastEntry = entryIdx === totalEntries - 1;
    return (
      <TimelineItemBoundary itemId={item.id}>
        <div ref={(el) => registerItemNode(item.id, el)} className="space-y-1.5 py-1">
          <div className="flex items-start justify-between gap-3 text-[13px] leading-relaxed text-rose-600/90">
            <div className="flex min-w-0 items-start gap-2">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
              <span className="break-words">{summary}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {detail && (
                <button
                  type="button"
                  onClick={() => onToggleCompactExpanded(item.id)}
                  className="rounded-md px-1.5 py-0.5 text-[11.5px] text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
                >
                  {isExpanded ? "收起详情" : "详情"}
                </button>
              )}
              {isLastEntry && !busy && (
                <button
                  type="button"
                  onClick={() => onRetry("continue")}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-200/90 bg-white px-2 py-0.5 text-[11.5px] font-medium text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900 transition-colors cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>重试</span>
                </button>
              )}
            </div>
          </div>
          {detail && isExpanded && (
            <pre className="ml-5.5 overflow-x-auto rounded-lg bg-zinc-50 px-3 py-2 font-mono text-[11.5px] leading-relaxed text-zinc-500 whitespace-pre-wrap break-words">
              {detail}
            </pre>
          )}
        </div>
      </TimelineItemBoundary>
    );
  }

  if (!item.text.includes("\n")) {
    return (
      <TimelineItemBoundary itemId={item.id}>
        <div ref={(el) => registerItemNode(item.id, el)} className="py-1 text-[12.5px] leading-relaxed text-zinc-400">
          <span className="break-words">{item.text}</span>
        </div>
      </TimelineItemBoundary>
    );
  }

  return (
    <TimelineItemBoundary itemId={item.id}>
      <div ref={(el) => registerItemNode(item.id, el)}>
        <SlashCommandCard
          text={item.text}
          onPrefillComposer={onEditUserMessage}
          onQuickCommand={onQuickCommand}
          onOpenWorkflowPane={onOpenWorkflowPane}
          onOpenWorkflowStudio={onOpenWorkflowStudio}
          onOpenDiffTab={onOpenDiffTab}
        />
      </div>
    </TimelineItemBoundary>
  );
};
