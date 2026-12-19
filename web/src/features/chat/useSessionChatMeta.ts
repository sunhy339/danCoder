import { useMemo } from "react";
import type { TimelineItem } from "../../types";
import { chatStore, useChatStore } from "../../stores/chatStore";

const EMPTY_TIMELINE: TimelineItem[] = [];

export interface SessionChatMeta {
  hasMessages: boolean;
  pendingApprovals: Array<Extract<TimelineItem, { kind: "approval" }>>;
  pendingQuestions: Array<Extract<TimelineItem, { kind: "question" }>>;
  pendingContinues: Array<Extract<TimelineItem, { kind: "continue" }>>;
}

export function extractChatMeta(timeline: readonly TimelineItem[]): SessionChatMeta {
  const pendingApprovals: Array<Extract<TimelineItem, { kind: "approval" }>> = [];
  const pendingQuestions: Array<Extract<TimelineItem, { kind: "question" }>> = [];
  const pendingContinues: Array<Extract<TimelineItem, { kind: "continue" }>> = [];
  for (let i = 0; i < timeline.length; i++) {
    const it = timeline[i];
    if (it.kind === "approval" && !it.resolved) pendingApprovals.push(it);
    else if (it.kind === "question" && !it.resolved) pendingQuestions.push(it);
    else if (it.kind === "continue" && !it.resolved) pendingContinues.push(it);
  }
  return {
    hasMessages: timeline.length > 0,
    pendingApprovals,
    pendingQuestions,
    pendingContinues,
  };
}

function sameItemIds<T extends { id: string }>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i] !== b[i]) return false;
  }
  return true;
}

export function isSessionChatMetaEqual(a: SessionChatMeta, b: SessionChatMeta): boolean {
  return (
    a.hasMessages === b.hasMessages &&
    sameItemIds(a.pendingApprovals, b.pendingApprovals) &&
    sameItemIds(a.pendingQuestions, b.pendingQuestions) &&
    sameItemIds(a.pendingContinues, b.pendingContinues)
  );
}

/**
 * Streaming-isolated metadata selector for ChatArea:
 * Prevents the 1,500-line ChatArea + Composer from re-rendering on every streamed token delta
 * by only notifying when `hasMessages` or pending interactive prompts actually change.
 */
export function useSessionChatMeta(
  sessionId: string,
  timelineProp?: TimelineItem[],
): SessionChatMeta {
  const storeMeta = useChatStore(
    (s) => extractChatMeta(s.timelinesBySession[sessionId] ?? EMPTY_TIMELINE),
    isSessionChatMetaEqual,
  );
  const propMeta = useMemo(
    () => (timelineProp ? extractChatMeta(timelineProp) : null),
    [timelineProp],
  );
  return propMeta ?? storeMeta;
}

/** Lazy non-subscribing reader for on-demand actions (e.g. ArrowUp input history). */
export function readSessionTimelineSnapshot(
  sessionId: string,
  timelineProp?: TimelineItem[],
): TimelineItem[] {
  if (timelineProp) return timelineProp;
  return chatStore.getSnapshot().timelinesBySession[sessionId] ?? EMPTY_TIMELINE;
}
