import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, Check, Copy, Loader2, RotateCcw } from "lucide-react";
import type { CheckpointEntry, TimelineItem } from "../../types";
import { StatusDot } from "../ui/Badge";
import { ZoomableImage } from "../ui/ZoomableImage";
import { DiffView, MarkdownView } from "../MarkdownView";
import { ActivityGroup } from "../ActivityGroup";
import { ApprovalCard, QuestionCard, TurnChangedFilesCard, UserMessageContent } from "./ChatCards";
import { TimelineItemBoundary } from "./TimelineItemBoundary";
import { WelcomeHero } from "./WelcomeEmptyState";
import {
  extractTurnChangedFiles,
  groupTimelineEntries,
  type GroupedTimelineEntry,
} from "../../lib/activityModel";
import {
  buildLayoutOffsets,
  computeVirtualWindow,
  DEFAULT_OVERSCAN_PX,
  DEFAULT_ROW_GAP_PX,
  sessionHeightStore,
  VIRTUALIZATION_THRESHOLD,
} from "../../lib/virtualHeightCache";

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
  sessionId: string;
  wsName: string;
  timeline: TimelineItem[];
  busy: boolean;
  elapsedSec: number;
  agentStatus: { state: string; step: number };
  latestCheckpoint?: CheckpointEntry;
  pendingApprovalCallIds: Set<string>;
  onSend: (text?: string) => void;
  onEditUserMessage: (text: string) => void;
  onQuickCommand: (cmd: string) => void;
  onOpenDiffTab?: (relPath: string) => void;
  onOpenFileTab?: (relPath: string) => void;
  onResolveApproval: (callId: string, decision: string, reason?: string) => void;
  onResolveQuestion: (id: string, selected: string[], customText?: string, cancelled?: boolean) => void;
  onResolvePlan: (id: string, decision: string) => void;
}

export const MessageStream: React.FC<MessageStreamProps> = ({
  sessionId,
  wsName,
  timeline,
  busy,
  elapsedSec,
  agentStatus,
  latestCheckpoint,
  pendingApprovalCallIds,
  onSend,
  onEditUserMessage,
  onQuickCommand,
  onOpenDiffTab,
  onOpenFileTab,
  onResolveApproval,
  onResolveQuestion,
  onResolvePlan,
}) => {
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(720);
  const [widthBucket, setWidthBucket] = useState(32);
  const [measureTick, setMeasureTick] = useState(0);

  const scrollBoxRef = useRef<HTMLDivElement>(null);
  const userMsgRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const scrollRafRef = useRef<number | null>(null);
  const measureRafRef = useRef<number | null>(null);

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
    };
  }, []);

  // Reset scroll/virtualization anchors cleanly whenever active sessionId changes
  useEffect(() => {
    userMsgRefs.current = {};
    setActiveTurnId(null);
    setIsNearBottom(true);
    setScrollTop(0);
    const rafId = requestAnimationFrame(() => {
      const el = scrollBoxRef.current;
      if (!el) return;
      el.scrollTop = el.scrollHeight;
      setScrollTop(el.scrollTop);
    });
    return () => cancelAnimationFrame(rafId);
  }, [sessionId]);

  const layout = useMemo(
    () => (useVirtual ? buildLayoutOffsets(groupedTimeline, heightMap, DEFAULT_ROW_GAP_PX) : null),
    [useVirtual, groupedTimeline, heightMap, measureTick],
  );

  const virtualWin = useMemo(() => {
    if (!useVirtual || !layout) return null;
    return computeVirtualWindow(layout.offsets, scrollTop, viewportHeight, DEFAULT_OVERSCAN_PX, isNearBottom || busy);
  }, [useVirtual, layout, scrollTop, viewportHeight, isNearBottom, busy]);

  const handleMeasureRow = useCallback(
    (entryId: string, measuredHeight: number) => {
      const prev = heightMap.get(entryId);
      if (prev !== undefined && Math.abs(prev - measuredHeight) <= 2) return;
      heightMap.set(entryId, measuredHeight);
      if (measureRafRef.current === null) {
        measureRafRef.current = requestAnimationFrame(() => {
          measureRafRef.current = null;
          setMeasureTick((t) => t + 1);
        });
      }
    },
    [heightMap],
  );

  // Smart auto-scroll: follow new tokens only while user stays near bottom
  useEffect(() => {
    const el = scrollBoxRef.current;
    if (!el || !isNearBottom) return;
    el.scrollTop = el.scrollHeight;
  }, [timeline, isNearBottom, measureTick]);

  const renderEntry = (entry: GroupedTimelineEntry, entryIdx: number): React.ReactNode => {
    if (entry.kind === "activity_group") {
      return (
        <TimelineItemBoundary key={entry.id} itemId={entry.id}>
          <ActivityGroup
            groupId={entry.id}
            items={entry.items}
            defaultExpanded={false}
            pendingApprovalCallIds={pendingApprovalCallIds}
            onOpenDiffTab={onOpenDiffTab}
            onOpenFileTab={onOpenFileTab}
          />
        </TimelineItemBoundary>
      );
    }
    const item = entry.item;
    if (item.kind === "user") {
      return (
        <TimelineItemBoundary key={item.id} itemId={item.id}>
          <div
            ref={(el) => {
              userMsgRefs.current[item.id] = el;
            }}
            className="group flex flex-col items-end gap-1"
          >
            <div className="max-w-[82%] rounded-2xl rounded-br-md bg-[var(--dc-bubble)] px-4 py-2.5 text-[14.5px] leading-relaxed text-zinc-900 whitespace-pre-wrap">
              {item.images && item.images.length > 0 ? (
                <div className="mb-2 flex flex-wrap gap-2">
                  {item.images.map((src, idx) => (
                    <ZoomableImage
                      key={idx}
                      src={src}
                      alt={`attachment-${idx}`}
                      className="max-h-48 max-w-[240px] rounded-xl border border-[var(--dc-border)] object-contain bg-[var(--dc-surface)]"
                    />
                  ))}
                </div>
              ) : item.imagesCount ? (
                <div className="mb-1 font-mono text-[11px] text-zinc-500">
                  [已附加 {item.imagesCount} 张图片]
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
      return (
        <TimelineItemBoundary key={item.id} itemId={item.id}>
          <div className="group">
            <MarkdownView content={item.text} streaming={isActivelyStreaming} />
            {isFinalAssistantInTurn && !isActivelyStreaming ? (
              <div className="mt-1.5 flex items-center gap-2">
                {item.timestamp ? (
                  <span className="text-[11px] text-zinc-400 select-none tabular-nums">
                    {formatMsgTime(item.timestamp)}
                  </span>
                ) : null}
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
                      onClick={() => onSend(prevUserMsg)}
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
    const isDiff = item.text.includes("diff --git ") || item.text.includes("\n@@ ");
    return (
      <TimelineItemBoundary key={item.id} itemId={item.id}>
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-[12.5px] ${
            item.isError
              ? "border-rose-200 bg-rose-50 text-rose-700"
              : "border-zinc-200 bg-[#FAFAFA] text-zinc-600"
          }`}
        >
          {isDiff ? (
            <DiffView diff={item.text} />
          ) : (
            <pre className="whitespace-pre-wrap break-words font-mono leading-relaxed">{item.text}</pre>
          )}
        </div>
      </TimelineItemBoundary>
    );
  };

  const latestRunningTool = useMemo(() => {
    for (let i = timeline.length - 1; i >= 0; i -= 1) {
      const it = timeline[i];
      if (it.kind === "tool" && it.status === "running") {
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
  }, [timeline]);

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
          for (const u of userTurns) {
            if (useVirtual && layout) {
              const eIdx = entryIndexByUserId.get(u.id);
              if (eIdx !== undefined && layout.offsets[eIdx] <= el.scrollTop + 140) {
                current = u.id;
              }
            } else {
              const node = userMsgRefs.current[u.id];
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
        <div className="mx-auto max-w-[780px] space-y-6">
          {timeline.length === 0 ? (
            <WelcomeHero wsName={wsName} />
          ) : useVirtual && virtualWin ? (
            <>
              {virtualWin.topSpacerPx > 0 && (
                <div style={{ height: `${virtualWin.topSpacerPx}px` }} aria-hidden="true" />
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
            <div className="inline-flex max-w-full items-center gap-2.5 rounded-full border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3.5 py-1.5 text-[12.5px] text-[var(--dc-text-2)] shadow-[var(--dc-shadow-sm)]">
              {agentStatus.state === "waiting_approval" ? (
                <StatusDot tone="warning" pulse size="md" />
              ) : (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--dc-brand)]" />
              )}
              <span className="truncate font-medium text-[var(--dc-text)]">
                {agentStatus.state === "waiting_approval"
                  ? "等待你的权限确认..."
                  : agentStatus.state === "compacting"
                    ? "正在压缩上下文..."
                    : latestRunningTool
                      ? `正在执行 ${latestRunningTool.toolName}${latestRunningTool.argHint ? ` · ${latestRunningTool.argHint}` : ""}`
                      : agentStatus.state === "tool_running"
                        ? "正在执行工具..."
                        : "DanCoder 正在思考与生成..."}
              </span>
              <span className="shrink-0 font-mono text-[11px] text-[var(--dc-muted)] tabular-nums">
                {elapsedSec.toFixed(1)}s{agentStatus.step > 0 ? ` · #${agentStatus.step}` : ""}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Right-Edge Conversation Turn Scrubber (works seamlessly with virtualized offscreen turns) */}
      {userTurns.length >= 2 && (
        <div className="pointer-events-auto absolute right-2.5 top-1/2 z-20 -translate-y-1/2 flex flex-col items-end gap-1.5 py-2">
          {userTurns.map((u, idx) => {
            const isCur = activeTurnId ? activeTurnId === u.id : idx === userTurns.length - 1;
            const preview = u.text.replace(/\s+/g, " ").slice(0, 28);
            return (
              <button
                key={u.id}
                onClick={() => {
                  const node = userMsgRefs.current[u.id];
                  if (node) {
                    node.scrollIntoView({ behavior: "smooth", block: "start" });
                  } else if (layout && scrollBoxRef.current) {
                    const eIdx = entryIndexByUserId.get(u.id);
                    if (eIdx !== undefined) {
                      scrollBoxRef.current.scrollTo({
                        top: Math.max(0, layout.offsets[eIdx] - 12),
                        behavior: "smooth",
                      });
                    }
                  }
                  setActiveTurnId(u.id);
                }}
                title={`#${idx + 1} ${preview}`}
                className="group relative flex h-2.5 items-center justify-end pl-3 cursor-pointer"
              >
                <span className="pointer-events-none absolute right-5 hidden whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11.5px] text-zinc-700 shadow-md group-hover:block">
                  {preview}
                  {u.text.length > 28 ? "…" : ""}
                </span>
                <span
                  className={`block h-[2px] rounded-full transition-all ${
                    isCur
                      ? "w-3.5 bg-zinc-800"
                      : "w-2 bg-zinc-300 group-hover:w-3.5 group-hover:bg-zinc-600"
                  }`}
                />
              </button>
            );
          })}
        </div>
      )}

      {/* Floating Jump-to-Bottom Pill */}
      {!isNearBottom && (
        <button
          onClick={() => {
            const el = scrollBoxRef.current;
            if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
            setIsNearBottom(true);
          }}
          className="absolute bottom-36 left-1/2 -translate-x-1/2 inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white px-3 py-1 text-[12px] font-medium text-zinc-700 shadow-md hover:bg-zinc-50 cursor-pointer"
        >
          <ArrowDown className="h-3.5 w-3.5" /> 回到底部
        </button>
      )}
    </>
  );
};
