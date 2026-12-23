import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle, ArrowDown, Check, ChevronDown, ChevronUp, Copy,
  ListTree, Loader2, Minimize2, RotateCcw, Search, X,
} from "lucide-react";
import type { AppState, CheckpointEntry, TimelineItem } from "../../types";
import { useChatStore } from "../../stores/chatStore";
import { StatusDot } from "../ui/Badge";
import { ZoomableImage } from "../ui/ZoomableImage";
import { MediaAttachmentList } from "./MediaAttachmentPreview";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { DiffView, MarkdownView } from "../MarkdownView";
import { ActivityGroup } from "../ActivityGroup";
import { DeferredOutput } from "./DeferredOutput";
import { HistoryButton } from "./HistoryButton";
import { ApprovalCard, QuestionCard, TurnChangedFilesCard, UserMessageContent } from "./ChatCards";
import { SlashCommandCard } from "./SlashCommandCard";
import { TimelineItemBoundary } from "./TimelineItemBoundary";
import { TurnElapsedTimer } from "./TurnElapsedTimer";
import { VerificationBadge } from "./VerificationBadge";
import { WelcomeHero } from "./WelcomeEmptyState";
import {
  extractTurnChangedFiles, formatSubagentDisplayName, formatSubagentStep,
  groupTimelineEntries, parseToolImageAttachmentNotice, type GroupedTimelineEntry,
} from "../../lib/activityModel";
import {
  buildLayoutOffsets,
  activeTurnAt, computeVirtualWindow,
  DEFAULT_OVERSCAN_PX,
  DEFAULT_ROW_GAP_PX,
  sessionHeightStore,
  VIRTUALIZATION_THRESHOLD,
} from "../../lib/virtualHeightCache";

const EMPTY_TIMELINE: TimelineItem[] = [];
const useScrollLayout = typeof window === "undefined" ? useEffect : React.useLayoutEffect;

function formatMsgTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getEntryId(entry: GroupedTimelineEntry): string {
  return entry.kind === "activity_group" ? entry.id : entry.item.id;
}

const MeasuredVirtualRow: React.FC<{
  entryId: string;
  onMeasure: (entryId: string, height: number) => void;
  children: React.ReactNode;
}> = ({ entryId, onMeasure, children }) => {
  const rowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    const report = () => {
      const h = Math.round(el.getBoundingClientRect().height);
      if (h > 0) onMeasure(entryId, h);
    };
    report();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [entryId, onMeasure]);

  return <div ref={rowRef}>{children}</div>;
};

interface MessageStreamProps {
  sessionId: string; wsName: string; engineName?: string; timeline?: TimelineItem[]; busy: boolean;
  turnStartedAt?: number; elapsedSec?: number;
  agentStatus: { state: string; step: number };
  latestCheckpoint?: CheckpointEntry;
  pendingApprovalCallIds: Set<string>;
  subagents?: AppState["subagents"];
  onSend: (text?: string) => void;
  onRetry: (mode?: "continue" | "regenerate") => void;
  onEditUserMessage: (text: string) => void;
  onQuickCommand: (cmd: string) => void;
  onOpenDiffTab?: (relPath: string) => void;
  onOpenFileTab?: (relPath: string) => void;
  onOpenWorkflowPane?: () => void;
  onOpenWorkflowStudio?: () => void;
  onResolveApproval: (callId: string, decision: string, reason?: string) => void;
  onResolveQuestion: (id: string, selected: string[], customText?: string, cancelled?: boolean) => void;
  onResolvePlan: (id: string, decision: string) => void;
}

export const MessageStream: React.FC<MessageStreamProps> = ({
  sessionId, wsName, engineName, timeline: timelineProp, busy, turnStartedAt = 0, agentStatus, latestCheckpoint,
  pendingApprovalCallIds,
  subagents,
  onSend,
  onRetry,
  onEditUserMessage,
  onQuickCommand,
  onOpenDiffTab,
  onOpenFileTab,
  onOpenWorkflowPane,
  onOpenWorkflowStudio,
  onResolveApproval,
  onResolveQuestion,
  onResolvePlan,
}) => {
  const storeTimeline = useChatStore((s) => s.timelinesBySession[sessionId] ?? EMPTY_TIMELINE);
  const timeline = timelineProp ?? storeTimeline;
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(720);
  const [widthBucket, setWidthBucket] = useState(32);
  const [measureTick, setMeasureTick] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchCursor, setSearchCursor] = useState(0);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [outlineFilter, setOutlineFilter] = useState("");
  const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
  const [expandedCompactIds, setExpandedCompactIds] = useState<Record<string, boolean>>({});

  const scrollBoxRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const pendingJump = useRef<string | null>(null);
  const itemNodeRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const scrollRafRef = useRef<number | null>(null);
  const measureRafRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  const groupedTimeline = useMemo(() => groupTimelineEntries(timeline), [timeline]);
  const latestTurnFiles = useMemo(() => extractTurnChangedFiles(timeline), [timeline]);
  const userTurns = useMemo(
    () => timeline.filter((it): it is Extract<TimelineItem, { kind: "user" }> => it.kind === "user"),
    [timeline],
  );

  const timelineIndexById = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < timeline.length; i++) {
      map.set(timeline[i].id, i);
    }
    return map;
  }, [timeline]);

  const entryIndexByUserId = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < groupedTimeline.length; i++) {
      const e = groupedTimeline[i];
      if (e.kind === "single" && e.item.kind === "user") {
        map.set(e.item.id, i);
      }
    }
    return map;
  }, [groupedTimeline]);

  const useVirtual = groupedTimeline.length > VIRTUALIZATION_THRESHOLD;
  const heightMap = useMemo(
    () => sessionHeightStore.getMap(sessionId || "default", widthBucket),
    [sessionId, widthBucket],
  );

  // Track container dimensions for virtualization viewport & width-bucket invalidation
  useEffect(() => {
    const el = scrollBoxRef.current;
    if (!el) return;
    const syncDims = () => {
      setViewportHeight(Math.max(240, el.clientHeight || 720));
      const nextBucket = Math.max(1, Math.round((el.clientWidth || 768) / 24));
      setWidthBucket((prev) => (prev === nextBucket ? prev : nextBucket));
    };
    syncDims();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(syncDims);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
      if (measureRafRef.current !== null) cancelAnimationFrame(measureRafRef.current);
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    };
  }, []);

  // Ctrl+F / Cmd+F opens in-conversation search when messages exist
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && timeline.length > 0 && !(e.target as HTMLElement | null)?.closest?.(".xterm, .cm-editor")) {
        e.preventDefault();
        setSearchOpen(true);
        requestAnimationFrame(() => searchInputRef.current?.focus());
      } else if (e.key === "Escape" && searchOpen) {
        setSearchOpen(false);
        setSearchQuery("");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [timeline.length, searchOpen]);

  const query = searchQuery.trim().toLowerCase();
  const searching = searchOpen && query.length > 0;
  const searchRows = useMemo(() => {
    const rows: Array<{ entryIdx: number; itemId: string; text: string }> = [];
    if (!searching) return rows;
    groupedTimeline.forEach((entry, entryIdx) => {
      if (entry.kind !== "single") return;
      const it = entry.item;
      if (it.kind === "user" || it.kind === "assistant" || it.kind === "notice") {
        rows.push({ entryIdx, itemId: it.id, text: it.text.toLowerCase() });
      }
    });
    return rows;
  }, [groupedTimeline, searching]);
  const searchMatches = useMemo(() => searchRows.filter(row => row.text.includes(query)), [searchRows, query]);

  useEffect(() => {
    if (searchMatches.length === 0) {
      setSearchCursor(0);
      return;
    }
    const clamped = Math.min(searchCursor, searchMatches.length - 1);
    if (clamped !== searchCursor) setSearchCursor(clamped);
  }, [searchMatches.length, searchCursor]);

  // Reset scroll/virtualization anchors cleanly whenever active sessionId changes
  useEffect(() => {
    pendingJump.current = null;
    setExpandedCompactIds({});
    setActiveTurnId(null);
    setSearchOpen(false);
    setSearchQuery("");
    setOutlineOpen(false);
    setOutlineFilter("");
    setHighlightedItemId(null);
    setIsNearBottom(true);
    setScrollTop(0);
    // The follow-bottom layout effect handles both initial mount and session changes.
  }, [sessionId]);

  const layout = useMemo(
    () => (useVirtual ? buildLayoutOffsets(groupedTimeline, heightMap, DEFAULT_ROW_GAP_PX) : null),
    [useVirtual, groupedTimeline, heightMap, measureTick],
  );

  useScrollLayout(() => {
    const id = pendingJump.current;
    const el = scrollBoxRef.current;
    if (!id || !el) return;
    const node = itemNodeRefs.current[id];
    if (!node) return;
    pendingJump.current = null;
    node.scrollIntoView({ block: node.offsetHeight > el.clientHeight ? "start" : "center" });
    // Let the scroll/measurement frame synchronize actual offsets together.
  });
  const jumpToEntry = useCallback(
    (entryIdx: number, itemId: string) => {
      setIsNearBottom(false);
      pendingJump.current = itemId;
      if (layout) setScrollTop(layout.offsets[entryIdx]);
      setExpandedCompactIds(prev => ({ ...prev, [itemId]: true }));
      setHighlightedItemId(itemId);
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedItemId(null);
        highlightTimerRef.current = null;
      }, 1800);
    },
    [layout],
  );

  const virtualWin = useMemo(() => {
    if (!useVirtual || !layout) return null;
    // pinTail extends the end only. Start at the estimated bottom on first paint,
    // and never force the tail into a history window while generation continues.
    const top = isNearBottom ? Math.max(0, layout.totalHeight - viewportHeight) : scrollTop;
    return computeVirtualWindow(layout.offsets, top, viewportHeight, DEFAULT_OVERSCAN_PX);
  }, [useVirtual, layout, scrollTop, viewportHeight, isNearBottom]);

  const handleMeasureRow = useCallback(
    (entryId: string, measuredHeight: number) => {
      const prev = heightMap.get(entryId);
      if (prev !== undefined && Math.abs(prev - measuredHeight) <= 2) return;
      heightMap.set(entryId, measuredHeight);
      if (measureRafRef.current === null) {
        measureRafRef.current = requestAnimationFrame(() => {
          measureRafRef.current = null;
          if (scrollBoxRef.current) setScrollTop(scrollBoxRef.current.scrollTop);
          setMeasureTick((t) => t + 1);
        });
      }
    },
    [heightMap],
  );

  // Smart auto-scroll: follow new tokens only while user stays near bottom
  useScrollLayout(() => {
    const el = scrollBoxRef.current;
    if (!el || !isNearBottom) return;
    el.scrollTop = el.scrollHeight;
  }, [sessionId, timeline, isNearBottom, layout]);

  const renderEntry = (entry: GroupedTimelineEntry, entryIdx: number): React.ReactNode => {
    if (entry.kind === "activity_group") {
      return (
        <TimelineItemBoundary key={entry.id} itemId={entry.id}>
          <ActivityGroup
            groupId={entry.id}
            items={entry.items}
            defaultExpanded={false}
            pendingApprovalCallIds={pendingApprovalCallIds}
            subagents={subagents}
            onOpenDiffTab={onOpenDiffTab}
            onOpenFileTab={onOpenFileTab}
          />
        </TimelineItemBoundary>
      );
    }
    const item = entry.item;
    if (item.kind === "user") {
      const toolImgNotice = parseToolImageAttachmentNotice(item.text);
      if (toolImgNotice) {
        return (
          <TimelineItemBoundary key={item.id} itemId={item.id}>
            <div className="flex flex-col items-start gap-1">
              <div className="max-w-[78%] rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-2">
                <div className="mb-1.5 text-[11.5px] font-medium text-[var(--dc-muted)]">{toolImgNotice.label}{toolImgNotice.count > 1 ? ` · ${toolImgNotice.count} 张` : ""}</div>
                {item.images && item.images.length > 0 ? <MediaAttachmentList items={item.images} /> : null}
              </div>
            </div>
          </TimelineItemBoundary>
        );
      }
      const isHighlighted = highlightedItemId === item.id;
      return (
        <TimelineItemBoundary key={item.id} itemId={item.id}>
          <div
            ref={(el) => {
              itemNodeRefs.current[item.id] = el;
            }}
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
                  onClick={() => {
                    navigator.clipboard?.writeText(item.text);
                  }}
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
      const isActivelyStreaming = busy && entryIdx === groupedTimeline.length - 1;
      const prevUserMsg = (() => {
        for (let k = idxInTl - 1; k >= 0; k--) {
          const prev = timeline[k];
          if (prev.kind === "user" && prev.text.trim()) return prev.text;
        }
        return "";
      })();
      const isHighlighted = highlightedItemId === item.id;
      return (
        <TimelineItemBoundary key={item.id} itemId={item.id}>
          <div
            ref={(el) => {
              itemNodeRefs.current[item.id] = el;
            }}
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
                <VerificationBadge state={item.verificationState} evidence={item.verificationEvidence} editEpoch={item.verificationEditEpoch} />
                <div className="flex gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                  <button
                    onClick={() => {
                      navigator.clipboard?.writeText(item.text);
                    }}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-[var(--dc-hover)] hover:text-zinc-700 cursor-pointer"
                  >
                    <Copy className="h-3 w-3" /> 复制全文
                  </button>
                  {prevUserMsg && !busy && (
                    <button
                      onClick={() =>
                        entryIdx === groupedTimeline.length - 1
                          ? onRetry("regenerate")
                          : onSend(prevUserMsg)
                      }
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
        <TimelineItemBoundary key={item.id} itemId={item.id}>
          <ApprovalCard item={item} onResolve={onResolveApproval} />
        </TimelineItemBoundary>
      );
    }
    if (item.kind === "question") {
      if (!item.resolved) return null;
      return (
        <TimelineItemBoundary key={item.id} itemId={item.id}>
          <QuestionCard item={item} onResolve={onResolveQuestion} />
        </TimelineItemBoundary>
      );
    }
    if (item.kind === "plan_approval") {
      const done = Boolean(item.resolved);
      if (done) {
        return (
          <TimelineItemBoundary key={item.id} itemId={item.id}>
            <div className="inline-flex max-w-full items-center gap-2 rounded-lg px-2 py-1 text-[12px] text-zinc-400">
              <Check className="h-3.5 w-3.5 shrink-0 text-purple-600" />
              <span className="truncate">计划已处理 · {item.plan.goal}</span>
              <span className="shrink-0 font-mono text-[11px]">[{item.resolved}]</span>
            </div>
          </TimelineItemBoundary>
        );
      }
      return (
        <TimelineItemBoundary key={item.id} itemId={item.id}>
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
      !item.isError &&
      /上下文(?:自动)?压缩完成|Compacted conversation|上下文已压缩/i.test(item.text);
    if (isCompactNotice) {
      const isExpanded = Boolean(expandedCompactIds[item.id]);
      const firstLine = item.text.split(/\r?\n/).find((l) => l.trim()) ?? "以上历史已自动压缩为上下文摘要";
      return (
        <TimelineItemBoundary key={item.id} itemId={item.id}>
          <div
            ref={(el) => {
              itemNodeRefs.current[item.id] = el;
            }}
            className="my-2 select-none"
          >
            <div className="flex items-center gap-3">
              <span className="h-px flex-1 bg-[var(--dc-border)]" />
              <button
                type="button"
                onClick={() =>
                  setExpandedCompactIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                }
                className="inline-flex max-w-[85%] items-center gap-1.5 rounded-full border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] hover:border-[var(--dc-border-strong)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
              >
                <Minimize2 className="h-3 w-3 shrink-0 text-[var(--dc-muted)]" />
                <span className="truncate">{firstLine}</span>
                {item.text.includes("\n") && (
                  <ChevronDown
                    className={`h-3 w-3 shrink-0 text-[var(--dc-muted)] transition-transform ${isExpanded ? "rotate-180" : ""}`}
                  />
                )}
              </button>
              <span className="h-px flex-1 bg-[var(--dc-border)]" />
            </div>
            {isExpanded && item.text.includes("\n") && (
              <div className="mt-2 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3.5 py-2.5 text-[12px] text-[var(--dc-text-2)]">
                <pre className="whitespace-pre-wrap break-words font-mono leading-relaxed">{item.text}</pre>
              </div>
            )}
          </div>
        </TimelineItemBoundary>
      );
    }
    if (!item.isError && item.text.trim() === "已停止") {
      return (
        <TimelineItemBoundary key={item.id} itemId={item.id}>
          <div
            ref={(el) => {
              itemNodeRefs.current[item.id] = el;
            }}
            className="py-1.5 text-center text-[12px] text-zinc-400 select-none"
          >
            已停止
          </div>
        </TimelineItemBoundary>
      );
    }
    const isDiff = item.text.includes("diff --git ") || item.text.includes("\n@@ ");
    const isMultiLine = item.text.includes("\n");
    if (isDiff) {
      return (
        <TimelineItemBoundary key={item.id} itemId={item.id}>
          <div
            ref={(el) => {
              itemNodeRefs.current[item.id] = el;
            }}
          >
            <DeferredOutput text={item.text} diff>
              <DiffView diff={item.text} maxLines={Infinity} />
            </DeferredOutput>
          </div>
        </TimelineItemBoundary>
      );
    }
    const lastUserText = (() => {
      for (let k = timeline.length - 1; k >= 0; k--) {
        const it = timeline[k];
        if (it.kind === "user" && it.text.trim()) return it.text;
      }
      return "";
    })();
    const isLastEntry = entryIdx === groupedTimeline.length - 1;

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
      return (
        <TimelineItemBoundary key={item.id} itemId={item.id}>
          <div
            ref={(el) => {
              itemNodeRefs.current[item.id] = el;
            }}
            className="space-y-1.5 py-1"
          >
            <div className="flex items-start justify-between gap-3 text-[13px] leading-relaxed text-rose-600/90">
              <div className="flex min-w-0 items-start gap-2">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
                <span className="break-words">{summary}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {detail && (
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedCompactIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                    }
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

    if (!isMultiLine) {
      return (
        <TimelineItemBoundary key={item.id} itemId={item.id}>
          <div
            ref={(el) => {
              itemNodeRefs.current[item.id] = el;
            }}
            className="py-1 text-[12.5px] leading-relaxed text-zinc-400"
          >
            <span className="break-words">{item.text}</span>
          </div>
        </TimelineItemBoundary>
      );
    }
    return (
      <TimelineItemBoundary key={item.id} itemId={item.id}>
        <div
          ref={(el) => {
            itemNodeRefs.current[item.id] = el;
          }}
        >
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

  const latestRunningTool = useMemo(() => {
    for (let i = timeline.length - 1; i >= 0; i -= 1) {
      const it = timeline[i];
      if (it.kind === "tool" && it.status === "running") {
        const lower = it.toolName.toLowerCase();
        if (
          lower === "send_subagent_message" ||
          lower === "check_subagent" ||
          lower === "delegate_subagent" ||
          lower === "spawn_subagent"
        ) {
          const targetId = typeof it.args?.agent_id === "string" ? it.args.agent_id : "";
          const matched =
            (targetId && subagents?.find((s) => s.id === targetId)) ||
            subagents?.find((s) => s.status === "running");
          if (matched) {
            const title = formatSubagentDisplayName(matched.role, matched.task, matched.id);
            const parts = [title];
            if (typeof matched.traceCount === "number" && matched.traceCount > 0) {
              parts.push(`第 ${matched.traceCount} 步`);
            }
            const stepText = formatSubagentStep(matched.lastStep);
            if (stepText) parts.push(stepText.slice(0, 40));
            return { toolName: "子代理执行中", argHint: parts.join(" · ") };
          }
        }
        const argHint =
          (typeof it.args?.path === "string" && it.args.path) ||
          (typeof it.args?.file_path === "string" && it.args.file_path) ||
          (typeof it.args?.command === "string" && it.args.command.slice(0, 48)) ||
          (typeof it.args?.query === "string" && it.args.query.slice(0, 40)) ||
          "";
        return { toolName: it.toolName, argHint };
      }
      if (it.kind === "user") break;
    }
    return null;
  }, [timeline, subagents]);

  return (
    <>
      <div
        ref={scrollBoxRef}
        style={{ overflowAnchor: "none" }}
        onWheel={(e) => {
          if (e.deltaY < -4) setIsNearBottom(false);
        }}
        onScroll={() => {
          const el = scrollBoxRef.current;
          if (!el) return;
          const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
          setIsNearBottom(dist < 120);

          if (useVirtual) {
            if (scrollRafRef.current === null) {
              scrollRafRef.current = requestAnimationFrame(() => {
                scrollRafRef.current = null;
                if (scrollBoxRef.current) setScrollTop(scrollBoxRef.current.scrollTop);
              });
            }
          }

          let current: string | null = null;
          if (useVirtual && layout) {
            current = activeTurnAt(userTurns, entryIndexByUserId, layout.offsets, el.scrollTop + 140);
          } else {
            for (const u of userTurns) {
              const node = itemNodeRefs.current[u.id];
              if (node && node.offsetTop <= el.scrollTop + 140) {
                current = u.id;
              }
            }
          }
          if (current !== activeTurnId) setActiveTurnId(current);
        }}
        className={
          timeline.length === 0
            ? "flex-1 flex flex-col justify-end px-8 pb-4"
            : "flex-1 overflow-y-auto px-8 pt-6 pb-10"
        }
      >
        <HistoryButton key={sessionId} sid={sessionId} box={scrollBoxRef} syncTop={setScrollTop} />
        <div className={useVirtual ? "mx-auto max-w-[780px] space-y-5" : "mx-auto max-w-[780px] space-y-6"}>
          {timeline.length === 0 ? (
            <WelcomeHero wsName={wsName} engineName={engineName} />
          ) : useVirtual && virtualWin ? (
            <>
              {virtualWin.topSpacerPx > 0 && (
                <div style={{ height: `${virtualWin.topSpacerPx - DEFAULT_ROW_GAP_PX}px` }} aria-hidden="true" />
              )}
              {groupedTimeline
                .slice(virtualWin.startIndex, virtualWin.endIndex + 1)
                .map((entry, relIdx) => {
                  const absIdx = virtualWin.startIndex + relIdx;
                  const eid = getEntryId(entry);
                  return (
                    <MeasuredVirtualRow key={eid} entryId={eid} onMeasure={handleMeasureRow}>
                      {renderEntry(entry, absIdx)}
                    </MeasuredVirtualRow>
                  );
                })}
              {virtualWin.bottomSpacerPx > 0 && (
                <div style={{ height: `${virtualWin.bottomSpacerPx}px` }} aria-hidden="true" />
              )}
            </>
          ) : (
            groupedTimeline.map((entry, entryIdx) => renderEntry(entry, entryIdx))
          )}

          {!busy && latestTurnFiles.length > 0 && (
            <TurnChangedFilesCard
              files={latestTurnFiles}
              rewindCheckpointId={latestCheckpoint?.id}
              onRewind={(cpId) => onQuickCommand(`/rewind ${cpId}`)}
              onOpenDiffTab={onOpenDiffTab}
              onOpenFileTab={onOpenFileTab}
            />
          )}

          {busy && (
            <div className="inline-flex max-w-full items-center gap-2 py-1 text-[12.5px] text-[var(--dc-muted)]">
              {agentStatus.state === "waiting_approval" ? (
                <StatusDot tone="warning" pulse size="md" />
              ) : (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--dc-brand)]" />
              )}
              <span className="truncate font-medium text-[var(--dc-text-2)]">
                {agentStatus.state === "waiting_approval"
                  ? "等待你的权限确认..."
                  : agentStatus.state === "compacting"
                    ? "正在压缩上下文..."
                    : latestRunningTool
                      ? latestRunningTool.toolName === "子代理执行中"
                        ? `子代理运行中 · ${latestRunningTool.argHint}`
                        : `正在执行 ${latestRunningTool.toolName}${latestRunningTool.argHint ? ` · ${latestRunningTool.argHint}` : ""}`
                      : agentStatus.state === "tool_running"
                        ? "正在执行工具..."
                        : "DanCoder 正在思考与生成..."}
              </span>
              <TurnElapsedTimer startedAt={turnStartedAt} active={busy} />
            </div>
          )}
        </div>
      </div>

      {/* Top-Right Long-Conversation Navigation (Turn Outline + Ctrl+F In-Session Search) */}
      {(userTurns.length >= 2 || searchOpen) && (
        <div className="pointer-events-auto absolute right-4 top-16 z-30 flex items-center gap-1.5">
          {searchOpen ? (
            <div className="flex items-center gap-1.5 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 shadow-[var(--dc-shadow-overlay)]">
              <Search className="h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)]" />
              <input
                ref={searchInputRef}
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSearchCursor(0);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
                  if (e.key === "Enter" && searchMatches.length > 0) {
                    e.preventDefault();
                    const next = e.shiftKey
                      ? (searchCursor - 1 + searchMatches.length) % searchMatches.length
                      : (searchCursor + 1) % searchMatches.length;
                    setSearchCursor(next);
                    const hit = searchMatches[next];
                    if (hit) jumpToEntry(hit.entryIdx, hit.itemId);
                  } else if (e.key === "Escape") {
                    setSearchOpen(false);
                    setSearchQuery("");
                  }
                }}
                placeholder="搜索本会话内容..."
                className="w-40 bg-transparent text-[12px] text-[var(--dc-text)] outline-none placeholder:text-[var(--dc-muted)]"
              />
              {searchQuery.trim() && (
                <span className="font-mono text-[11px] tabular-nums text-[var(--dc-muted)]">
                  {searchMatches.length > 0 ? `${searchCursor + 1}/${searchMatches.length}` : "0/0"}
                </span>
              )}
              <button
                type="button"
                disabled={searchMatches.length === 0}
                title="上一个匹配 (Shift+Enter)"
                onClick={() => {
                  if (searchMatches.length === 0) return;
                  const next = (searchCursor - 1 + searchMatches.length) % searchMatches.length;
                  setSearchCursor(next);
                  jumpToEntry(searchMatches[next].entryIdx, searchMatches[next].itemId);
                }}
                className="rounded p-0.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] disabled:opacity-35 cursor-pointer"
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={searchMatches.length === 0}
                title="下一个匹配 (Enter)"
                onClick={() => {
                  if (searchMatches.length === 0) return;
                  const next = (searchCursor + 1) % searchMatches.length;
                  setSearchCursor(next);
                  jumpToEntry(searchMatches[next].entryIdx, searchMatches[next].itemId);
                }}
                className="rounded p-0.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] disabled:opacity-35 cursor-pointer"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                title="关闭搜索 (Esc)"
                onClick={() => {
                  setSearchOpen(false);
                  setSearchQuery("");
                }}
                className="rounded p-0.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setSearchOpen(true);
                requestAnimationFrame(() => searchInputRef.current?.focus());
              }}
              title="搜索本会话内容 (Ctrl+F)"
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)]/90 px-2 text-[11.5px] text-[var(--dc-text-2)] shadow-[var(--dc-shadow-sm)] backdrop-blur-xs hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
            >
              <Search className="h-3 w-3" />
            </button>
          )}

          {userTurns.length >= 2 && (
            <Popover open={outlineOpen} onOpenChange={setOutlineOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  title="对话轮次目录（快速跳转）"
                  className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)]/90 px-2.5 text-[11.5px] font-medium text-[var(--dc-text-2)] shadow-[var(--dc-shadow-sm)] backdrop-blur-xs hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer outline-none"
                >
                  <ListTree className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                  <span className="tabular-nums">{userTurns.length} 轮</span>
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" side="bottom" sideOffset={6} className="w-76 p-0 overflow-hidden">
                <div className="border-b border-[var(--dc-border)] px-3 py-2">
                  <div className="flex items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2 py-1">
                    <Search className="h-3 w-3 shrink-0 text-[var(--dc-muted)]" />
                    <input
                      value={outlineFilter}
                      onChange={(e) => setOutlineFilter(e.target.value)}
                      placeholder={`筛选 ${userTurns.length} 轮提问...`}
                      className="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--dc-text)] outline-none placeholder:text-[var(--dc-muted)]"
                    />
                    {outlineFilter && (
                      <button
                        type="button"
                        onClick={() => setOutlineFilter("")}
                        className="text-[var(--dc-muted)] hover:text-[var(--dc-text)] cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="max-h-72 overflow-y-auto p-1.5 space-y-0.5">
                  {outlineOpen && userTurns
                    .map((u, idx) => ({ u, idx }))
                    .filter(
                      ({ u }) =>
                        !outlineFilter.trim() ||
                        u.text.toLowerCase().includes(outlineFilter.trim().toLowerCase()),
                    )
                    .map(({ u, idx }) => {
                      const isCur = activeTurnId ? activeTurnId === u.id : idx === userTurns.length - 1;
                      const preview = u.text.replace(/\s+/g, " ").trim();
                      return (
                        <button
                          key={u.id}
                          type="button"
                          onClick={() => {
                            const eIdx = entryIndexByUserId.get(u.id);
                            if (eIdx !== undefined) jumpToEntry(eIdx, u.id);
                            setActiveTurnId(u.id);
                            setOutlineOpen(false);
                          }}
                          className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition-colors cursor-pointer ${
                            isCur
                              ? "bg-[var(--dc-brand-soft)] font-medium text-[var(--dc-brand-ink)]"
                              : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
                          }`}
                        >
                          <span className="shrink-0 font-mono text-[10.5px] tabular-nums opacity-70 pt-0.5">
                            #{idx + 1}
                          </span>
                          <span className="min-w-0 flex-1 line-clamp-2 leading-snug">{preview}</span>
                        </button>
                      );
                    })}
                </div>
              </PopoverContent>
            </Popover>
          )}
        </div>
      )}

      {/* Left-Edge Fine Conversation Turn Tick Rail (cc-haha style) */}
      {useMemo(() => userTurns.length >= 2 && (
        <div className="pointer-events-auto absolute left-1.5 top-1/2 z-20 -translate-y-1/2 flex flex-col items-start gap-1.5 py-2">
          {userTurns.map((u, idx) => {
            const isCur = activeTurnId ? activeTurnId === u.id : idx === userTurns.length - 1;
            const preview = u.text.replace(/\s+/g, " ").slice(0, 28);
            return (
              <button
                key={u.id}
                onClick={() => {
                  const eIdx = entryIndexByUserId.get(u.id);
                  if (eIdx !== undefined) jumpToEntry(eIdx, u.id);
                  setActiveTurnId(u.id);
                }}
                title={`#${idx + 1} ${preview}`}
                className="group relative flex h-2 items-center justify-start pr-3 cursor-pointer"
              >
                <span className="pointer-events-none absolute left-5 hidden whitespace-nowrap rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] text-[var(--dc-text-2)] shadow-[var(--dc-shadow-md)] group-hover:block">
                  {preview}
                  {u.text.length > 28 ? "…" : ""}
                </span>
                <span
                  className={`block h-[1.5px] rounded-full transition-all ${
                    isCur
                      ? "w-3 bg-[var(--dc-brand)]"
                      : "w-1.5 bg-[var(--dc-border-strong)] group-hover:w-3 group-hover:bg-[var(--dc-muted)]"
                  }`}
                />
              </button>
            );
          })}
        </div>
      ), [userTurns, activeTurnId, entryIndexByUserId, jumpToEntry])}

      {/* Floating Jump-to-Latest Pill */}
      {!isNearBottom && (
        <button
          type="button"
          onClick={() => {
            const el = scrollBoxRef.current;
            if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
            setIsNearBottom(true);
          }}
          className="absolute bottom-36 right-6 z-30 inline-flex items-center gap-1.5 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--dc-text)] shadow-[0_4px_16px_rgba(0,0,0,0.08)] hover:bg-[var(--dc-surface-2)] transition-all cursor-pointer"
        >
          <ArrowDown className="h-3.5 w-3.5" />
          <span>回到最新</span>
        </button>
      )}
    </>
  );
};
