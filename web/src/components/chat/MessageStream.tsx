import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { AppState, CheckpointEntry, TimelineItem } from "../../types";
import { useChatStore } from "../../stores/chatStore";
import { StatusDot } from "../ui/Badge";
import { HistoryButton } from "./HistoryButton";
import { TurnChangedFilesCard } from "./ChatCards";
import { TurnElapsedTimer } from "./TurnElapsedTimer";
import { WelcomeHero } from "./WelcomeEmptyState";
import { MessageEntryRenderer } from "./MessageEntryRenderer";
import { MessageNavigationOverlays } from "./MessageNavigationOverlays";
import {
  extractTurnChangedFiles,
  formatSubagentDisplayName,
  formatSubagentStep,
  groupTimelineEntries,
  type GroupedTimelineEntry,
} from "../../lib/activityModel";
import {
  activeTurnAt,
  buildLayoutOffsets,
  computeVirtualWindow,
  DEFAULT_OVERSCAN_PX,
  DEFAULT_ROW_GAP_PX,
  sessionHeightStore,
  VIRTUALIZATION_THRESHOLD,
} from "../../lib/virtualHeightCache";

const EMPTY_TIMELINE: TimelineItem[] = [];
const useScrollLayout = typeof window === "undefined" ? useEffect : React.useLayoutEffect;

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
  engineName?: string;
  timeline?: TimelineItem[];
  busy: boolean;
  turnStartedAt?: number;
  elapsedSec?: number;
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

export const MessageStream: React.FC<MessageStreamProps> = ({
  sessionId,
  wsName,
  engineName,
  timeline: timelineProp,
  busy,
  turnStartedAt = 0,
  agentStatus,
  latestCheckpoint,
  pendingApprovalCallIds,
  subagents,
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
    for (let i = 0; i < timeline.length; i++) map.set(timeline[i].id, i);
    return map;
  }, [timeline]);

  const entryIndexByUserId = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < groupedTimeline.length; i++) {
      const e = groupedTimeline[i];
      if (e.kind === "single" && e.item.kind === "user") map.set(e.item.id, i);
    }
    return map;
  }, [groupedTimeline]);

  const useVirtual = groupedTimeline.length > VIRTUALIZATION_THRESHOLD;
  const heightMap = useMemo(
    () => sessionHeightStore.getMap(sessionId || "default", widthBucket),
    [sessionId, widthBucket],
  );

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

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "f" &&
        timeline.length > 0 &&
        !(e.target as HTMLElement | null)?.closest?.(".xterm, .cm-editor")
      ) {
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
  const searchMatches = useMemo(() => searchRows.filter((row) => row.text.includes(query)), [searchRows, query]);

  useEffect(() => {
    if (searchMatches.length === 0) {
      setSearchCursor(0);
      return;
    }
    const clamped = Math.min(searchCursor, searchMatches.length - 1);
    if (clamped !== searchCursor) setSearchCursor(clamped);
  }, [searchMatches.length, searchCursor]);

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
  });

  const jumpToEntry = useCallback(
    (entryIdx: number, itemId: string) => {
      setIsNearBottom(false);
      pendingJump.current = itemId;
      if (layout) setScrollTop(layout.offsets[entryIdx]);
      setExpandedCompactIds((prev) => ({ ...prev, [itemId]: true }));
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

  useScrollLayout(() => {
    const el = scrollBoxRef.current;
    if (!el || !isNearBottom) return;
    el.scrollTop = el.scrollHeight;
  }, [sessionId, timeline, isNearBottom, layout]);

  const registerItemNode = useCallback((id: string, el: HTMLDivElement | null) => {
    itemNodeRefs.current[id] = el;
  }, []);

  const toggleCompactExpanded = useCallback((id: string) => {
    setExpandedCompactIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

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

  const renderEntry = (entry: GroupedTimelineEntry, entryIdx: number) => (
    <MessageEntryRenderer
      key={getEntryId(entry)}
      entry={entry}
      entryIdx={entryIdx}
      totalEntries={groupedTimeline.length}
      timeline={timeline}
      timelineIndexById={timelineIndexById}
      busy={busy}
      hasCheckpoint={Boolean(latestCheckpoint)}
      highlightedItemId={highlightedItemId}
      expandedCompactIds={expandedCompactIds}
      pendingApprovalCallIds={pendingApprovalCallIds}
      subagents={subagents}
      registerItemNode={registerItemNode}
      onToggleCompactExpanded={toggleCompactExpanded}
      onSend={onSend}
      onRetry={onRetry}
      onEditUserMessage={onEditUserMessage}
      onQuickCommand={onQuickCommand}
      onOpenDiffTab={onOpenDiffTab}
      onOpenFileTab={onOpenFileTab}
      onOpenSubagent={onOpenSubagent}
      onOpenWorkflowPane={onOpenWorkflowPane}
      onOpenWorkflowStudio={onOpenWorkflowStudio}
      onResolveApproval={onResolveApproval}
      onResolveQuestion={onResolveQuestion}
      onResolvePlan={onResolvePlan}
    />
  );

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

          if (useVirtual && scrollRafRef.current === null) {
            scrollRafRef.current = requestAnimationFrame(() => {
              scrollRafRef.current = null;
              if (scrollBoxRef.current) setScrollTop(scrollBoxRef.current.scrollTop);
            });
          }

          let current: string | null = null;
          if (useVirtual && layout) {
            current = activeTurnAt(userTurns, entryIndexByUserId, layout.offsets, el.scrollTop + 140);
          } else {
            for (const u of userTurns) {
              const node = itemNodeRefs.current[u.id];
              if (node && node.offsetTop <= el.scrollTop + 140) current = u.id;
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

      <MessageNavigationOverlays
        userTurns={userTurns}
        activeTurnId={activeTurnId}
        entryIndexByUserId={entryIndexByUserId}
        searchOpen={searchOpen}
        searchQuery={searchQuery}
        searchCursor={searchCursor}
        searchMatches={searchMatches}
        searchInputRef={searchInputRef}
        outlineOpen={outlineOpen}
        outlineFilter={outlineFilter}
        isNearBottom={isNearBottom}
        onSetSearchOpen={setSearchOpen}
        onSetSearchQuery={setSearchQuery}
        onSetSearchCursor={setSearchCursor}
        onSetOutlineOpen={setOutlineOpen}
        onSetOutlineFilter={setOutlineFilter}
        onSetActiveTurnId={setActiveTurnId}
        onJumpToEntry={jumpToEntry}
        onScrollToBottom={() => {
          const el = scrollBoxRef.current;
          if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
          setIsNearBottom(true);
        }}
      />
    </>
  );
};
