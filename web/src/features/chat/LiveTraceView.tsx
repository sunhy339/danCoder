import React from "react";
import type { TimelineItem } from "../../types";
import { TraceView } from "../../components/TraceView";
import { useChatStore } from "../../stores/chatStore";

const EMPTY_TIMELINE: TimelineItem[] = [];

/**
 * Isolates live timeline subscription for TraceView so ChatArea never subscribes to raw deltas.
 */
export const LiveTraceView: React.FC<{
  sessionId: string;
  timelineProp?: TimelineItem[];
}> = ({ sessionId, timelineProp }) => {
  const storeTimeline = useChatStore((s) => s.timelinesBySession[sessionId] ?? EMPTY_TIMELINE);
  return <TraceView timeline={timelineProp ?? storeTimeline} />;
};
