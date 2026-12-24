import { TimelineHistory } from "./timelineHistory";
import { createUseChatStore, shallowEqual } from "./useChatStore";
import { hasVerificationMetadataUpdate } from "../lib/verificationUi";
import { reduceChatServerEvent, type SessionStreamCursors } from "./chatEventReducer";
import {
  hydrateBaseTimeline,
  mergeAuthoritativePendingItems,
  sealRunningTimelineItems,
  visibleHistoryItem,
  type ActiveGoalState,
  type AgentRuntimeStatus,
  type ChatStoreCallbacks,
  type ChatStoreSnapshot,
  type ConnectionStatus,
  type QueuedSteerItem,
  type SessionTabItem,
} from "./chatTimelineReconcile";
import type { AppNotification, AppState, TimelineItem } from "../types";

export type { ActiveGoalState, AgentRuntimeStatus, ChatStoreCallbacks, ChatStoreSnapshot, ConnectionStatus, QueuedSteerItem, SessionTabItem };

/**
 * Decoupled, unit-testable frontend state store (using React 18 useSyncExternalStore).
 * Holds authoritative session state, per-session timelines, streaming accumulators,
 * queued steers, tabs, and reconnect synchronization.
 */
export class ChatStore {
  private snapshot: ChatStoreSnapshot = {
    appState: null,
    timelinesBySession: {},
    agentStatus: { state: "idle", step: 0 },
    activeGoal: null,
    turnStartedAt: 0,
    tokensPerSec: 0,
    queuedSteers: [],
    openSessionTabs: [],
    notifications: [],
    connectionStatus: "connecting",
  };

  readonly history = new TimelineHistory(this, visibleHistoryItem);
  private listeners = new Set<() => void>();
  private idSeq = 0;
  private cursorsBySession = new Map<string, SessionStreamCursors>();
  private prevBusy = false;
  private streamMetrics = { startedAt: 0, lastDeltaAt: 0, chars: 0 };

  private getCursors(sid: string): SessionStreamCursors {
    const key = sid || "__default__";
    let cur = this.cursorsBySession.get(key);
    if (!cur) {
      cur = {
        activeAssistantId: null,
        activeThinkingId: null,
        activeStepStreamIds: new Set<string>(),
        lastThinkingStep: 0,
      };
      this.cursorsBySession.set(key, cur);
    }
    return cur;
  }

  nextId = (): string => `t_${++this.idSeq}`;

  getSnapshot = (): ChatStoreSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private setSnapshot(patch: Partial<ChatStoreSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const l of this.listeners) l();
  }

  resetStreamCursors(sid?: string): void {
    if (sid) {
      const cur = this.cursorsBySession.get(sid);
      if (cur) {
        cur.activeAssistantId = null;
        cur.activeThinkingId = null;
        cur.activeStepStreamIds.clear();
        cur.lastThinkingStep = 0;
      }
    } else {
      this.cursorsBySession.clear();
    }
    this.streamMetrics = { startedAt: 0, lastDeltaAt: 0, chars: 0 };
    if (this.snapshot.tokensPerSec !== 0) {
      this.setSnapshot({ tokensPerSec: 0 });
    }
  }

  setConnectionStatus(connectionStatus: ConnectionStatus): void {
    if (this.snapshot.connectionStatus === connectionStatus) return;
    this.setSnapshot({ connectionStatus });
  }

  setNotifications(
    updater: AppNotification[] | ((prev: AppNotification[]) => AppNotification[]),
  ): void {
    const next = typeof updater === "function" ? updater(this.snapshot.notifications) : updater;
    this.setSnapshot({ notifications: next });
  }

  setQueuedSteers(
    updater: QueuedSteerItem[] | ((prev: QueuedSteerItem[]) => QueuedSteerItem[]),
  ): void {
    const next = typeof updater === "function" ? updater(this.snapshot.queuedSteers) : updater;
    this.setSnapshot({ queuedSteers: next });
  }

  setOpenSessionTabs(
    updater: SessionTabItem[] | ((prev: SessionTabItem[]) => SessionTabItem[]),
  ): void {
    const next = typeof updater === "function" ? updater(this.snapshot.openSessionTabs) : updater;
    this.setSnapshot({ openSessionTabs: next });
  }

  upsertSessionTab(sessionId: string, title: string): void {
    const prev = this.snapshot.openSessionTabs;
    const idx = prev.findIndex((t) => t.sessionId === sessionId);
    if (idx >= 0) {
      if (prev[idx].title === title) return;
      this.setSnapshot({
        openSessionTabs: prev.map((t, i) => (i === idx ? { ...t, title } : t)),
      });
      return;
    }
    this.setSnapshot({ openSessionTabs: [...prev, { sessionId, title }] });
  }

  private pruneTimelines(
    map: Record<string, TimelineItem[]>,
    keepSessionId: string,
    maxSessions = 10,
  ): Record<string, TimelineItem[]> {
    const keys = Object.keys(map);
    if (keys.length <= maxSessions) return map;
    const keepSet = new Set(this.snapshot.openSessionTabs.map((t) => t.sessionId));
    keepSet.add(keepSessionId);
    const next: Record<string, TimelineItem[]> = {};
    let count = 0;
    for (let i = keys.length - 1; i >= 0; i -= 1) {
      const k = keys[i];
      if (keepSet.has(k) || count < maxSessions) {
        next[k] = map[k];
        count += 1;
      } else {
        this.cursorsBySession.delete(k);
        this.history.forget(k);
      }
    }
    return next;
  }

  setSessionTimeline(
    sid: string,
    updater: TimelineItem[] | ((prev: TimelineItem[]) => TimelineItem[]),
  ): void {
    if (!sid) return;
    const prev = this.snapshot.timelinesBySession[sid] ?? [];
    const next = typeof updater === "function" ? updater(prev) : updater;
    if (next === prev) return;
    const merged = this.pruneTimelines({ ...this.snapshot.timelinesBySession, [sid]: next }, sid);
    this.setSnapshot({
      timelinesBySession: merged,
    });
  }

  setActiveTimeline(updater: TimelineItem[] | ((prev: TimelineItem[]) => TimelineItem[])): void {
    const sid = this.snapshot.appState?.sessionId;
    if (sid) this.setSessionTimeline(sid, updater);
  }

  /**
   * Applies an authoritative AppState snapshot from /api/state, /api/action, or SSE sync_state.
   * Preserves in-flight live streaming timelines unless `forceHydrate` is true or cache is empty.
   */
  applyAuthoritativeState(
    nextState: AppState,
    options?: { forceHydrate?: boolean; replaceTabs?: boolean },
  ): void {
    const sid = nextState.sessionId;
    const sess = nextState.sessions.find((s) => s.sessionId === sid);
    const title = sess?.preview || "新对话";
    const isThisSessionRunning = nextState.runningSessionId === sid;
    const existing = this.snapshot.timelinesBySession[sid] ?? [];

    const prevAppState = this.snapshot.appState;
    const hasTimelinePayload = Array.isArray(nextState.timeline) || Array.isArray(nextState.recentMessages);
    const mergedAppState: AppState = hasTimelinePayload ? nextState : { ...nextState, recentMessages: prevAppState?.sessionId === sid ? prevAppState.recentMessages : [], timeline: prevAppState?.sessionId === sid ? prevAppState.timeline : undefined };
    let nextTimelines = this.snapshot.timelinesBySession;
    const shouldHydrate = hasTimelinePayload && (Boolean(options?.forceHydrate) || prevAppState?.workspaceRoot !== nextState.workspaceRoot || existing.length === 0 || (!isThisSessionRunning && ((nextState.timeline?.length ?? 0) > existing.length || hasVerificationMetadataUpdate(existing, nextState.timeline))));

    this.history.reset(nextState, shouldHydrate);
    if (shouldHydrate) {
      const base = hydrateBaseTimeline(nextState, this.nextId);
      const merged = mergeAuthoritativePendingItems(base, nextState, sid, this.nextId);
      nextTimelines = { ...nextTimelines, [sid]: merged };
    } else {
      const merged = mergeAuthoritativePendingItems(existing, nextState, sid, this.nextId);
      if (merged !== existing) {
        nextTimelines = { ...nextTimelines, [sid]: merged };
      }
    }

    let nextTabs = this.snapshot.openSessionTabs;
    if (options?.replaceTabs) {
      nextTabs = [{ sessionId: sid, title }];
    } else {
      const idx = nextTabs.findIndex((t) => t.sessionId === sid);
      if (idx >= 0) {
        if (nextTabs[idx].title !== title) {
          nextTabs = nextTabs.map((t, i) => (i === idx ? { ...t, title } : t));
        }
      } else {
        nextTabs = [...nextTabs, { sessionId: sid, title }];
      }
    }

    let nextAgentStatus = this.snapshot.agentStatus;
    let nextTurnStartedAt = this.snapshot.turnStartedAt;
    if (isThisSessionRunning) {
      if (nextAgentStatus.state === "idle" || nextAgentStatus.sessionId !== sid) {
        nextAgentStatus = { state: "thinking", step: nextAgentStatus.step || 1, sessionId: sid };
      }
      if (nextTurnStartedAt <= 0) nextTurnStartedAt = Date.now();
    } else if (!nextState.runningSessionId && nextAgentStatus.state !== "idle") {
      nextAgentStatus = { state: "idle", step: 0, sessionId: sid };
      nextTurnStartedAt = 0;
    }

    const hydratedActiveGoal =
      nextState.activeGoal !== undefined ? (nextState.activeGoal ?? null) : this.snapshot.activeGoal;

    this.setSnapshot({
      appState: mergedAppState,
      timelinesBySession: nextTimelines,
      openSessionTabs: nextTabs,
      agentStatus: nextAgentStatus,
      turnStartedAt: nextTurnStartedAt,
      activeGoal: hydratedActiveGoal,
    });
  }

  /**
   * Immediately updates local UI state when user clicks Stop so queued steers, active cursors,
   * and any in-flight running tool cards/thinking bubbles settle right away.
   */
  markImmediateStop(): void {
    const activeSid = this.snapshot.appState?.sessionId;
    this.resetStreamCursors(activeSid);
    if (activeSid) {
      const now = Date.now();
      this.setSessionTimeline(activeSid, (prev) => sealRunningTimelineItems(prev, now));
    }
    const nextSteers = activeSid ? this.snapshot.queuedSteers.filter((q) => q.sessionId && q.sessionId !== activeSid) : [];
    this.setSnapshot({ queuedSteers: nextSteers, turnStartedAt: 0 });
  }

  /**
   * Pure event reducer for server-sent events from /api/events.
   */
  applyServerEvent(ev: Record<string, any>, callbacks?: ChatStoreCallbacks): void {
    reduceChatServerEvent(
      {
        getSnapshot: () => this.snapshot,
        setSnapshot: (patch) => this.setSnapshot(patch),
        nextId: () => this.nextId(),
        getCursors: (sid) => this.getCursors(sid),
        resetStreamCursors: (sid) => this.resetStreamCursors(sid),
        setSessionTimeline: (sid, updater) => this.setSessionTimeline(sid, updater),
        pruneTimelines: (map, keepSid) => this.pruneTimelines(map, keepSid),
        applyAuthoritativeState: (nextState, opts) => this.applyAuthoritativeState(nextState, opts),
        setNotifications: (updater) => this.setNotifications(updater),
        getPrevBusy: () => this.prevBusy,
        setPrevBusy: (next) => { this.prevBusy = next; },
        bumpTokensPerSec: (delta) => {
          const nowTs = Date.now();
          if (!this.streamMetrics.startedAt || nowTs - this.streamMetrics.lastDeltaAt > 3000) {
            this.streamMetrics = { startedAt: nowTs, lastDeltaAt: nowTs, chars: 0 };
          }
          this.streamMetrics.lastDeltaAt = nowTs;
          this.streamMetrics.chars += delta.length;
          const elapsedS = Math.max(0.25, (nowTs - this.streamMetrics.startedAt) / 1000);
          return Math.max(1, Math.round(this.streamMetrics.chars / 3.5 / elapsedS));
        },
      },
      ev,
      callbacks,
    );
  }
}

export const chatStore = new ChatStore();
export { shallowEqual };
export const useChatStore = createUseChatStore(chatStore);
