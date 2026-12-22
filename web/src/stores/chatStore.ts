import { TimelineHistory } from "./timelineHistory";
import { appendStreamText, updateTool } from "./streamText";
import { createUseChatStore, shallowEqual } from "./useChatStore";
import { attachTurnVerification, getActiveTurnId, hasVerificationMetadataUpdate, trackTurnStreamEvent } from "../lib/verificationUi";
import type { AppNotification, AppState, TimelineItem } from "../types";

export type ConnectionStatus = "connecting" | "connected" | "reconnecting";

export interface AgentRuntimeStatus {
  state: string;
  step: number;
  sessionId?: string;
}

export interface QueuedSteerItem {
  id: string;
  sessionId?: string;
  text: string;
  images?: Array<{ path: string; mimeType: string; dataUrl: string }>;
  agentTeam?: boolean; acpEngine?: { agentId: string; model?: string; effort?: string };
}

export interface SessionTabItem {
  sessionId: string;
  title: string;
}

export interface ActiveGoalState {
  goalId: string;
  goal: string;
  status: "running" | "verifying" | "reviewing" | "pausing" | "paused" | "completed" | "failed" | "stopped";
  iteration: number;
  maxIterations: number;
  costUsd: number;
  budgetUsd?: number;
  verifyCommand?: string;
  lastSummary?: string;
}

export interface ChatStoreSnapshot {
  appState: AppState | null;
  timelinesBySession: Record<string, TimelineItem[]>;
  agentStatus: AgentRuntimeStatus;
  activeGoal: ActiveGoalState | null;
  turnStartedAt: number;
  tokensPerSec: number;
  queuedSteers: QueuedSteerItem[];
  openSessionTabs: SessionTabItem[];
  notifications: AppNotification[];
  connectionStatus: ConnectionStatus;
}

export interface ChatStoreCallbacks {
  onRefreshState?: () => void;
  onNotify?: (title: string, body: string, onlyWhenHidden?: boolean) => void;
}

const NOISY_INTERNAL_NOTICE_PATTERNS: RegExp[] = [
  /^(Switched (permission mode|model|reasoning effort|sandbox)|Resumed session:|Session not found:|Started (?:a )?new session|Cleared (?:current )?session|Updated \w+ = )/i,
  /^Auto-saved durable memory\b/i,
  /^AutoDream\b/i,
  /^Persisted allow rule\b/i,
  /^Loaded \d+ plugin\(s\)/i,
  /^Connected \d+ MCP server\(s\)/i,
  /^\[subagent:/i,
  /^Auto-verification sensor\b/i,
  /^Verification gate:/i,
  /^(Repeat-failure|Doom[- ]loop|Loop recovery)/i,
  /^Context window overflowed\b/i,
  /^Queued steering message\b/i,
  /^Injected & persisted\b/i,
  /达到自动压缩阈值，正在压缩历史对话/,
  /^单次输出达到上限，正在自动续写/,
  /^已记录上游模型/,
  /^请求因体积\/图片超限被拒绝/,
  /^自动压缩连续失败达到上限/,
  /not a git repository|当前工作区不是 Git 仓库/i,
];

function isNoisyInternalNotice(msg: string, isError = false): boolean {
  if (isError) return false;
  const trimmed = msg.trim();
  if (!trimmed) return true;
  return NOISY_INTERNAL_NOTICE_PATTERNS.some((re) => re.test(trimmed));
}

function visibleHistoryItem(it: TimelineItem) {
  return it.kind !== "notice" || !isNoisyInternalNotice(it.text, it.isError);
}

function hydrateBaseTimeline(s: AppState, nextId: () => string): TimelineItem[] {
  if (s.timeline && s.timeline.length > 0) {
    return s.timeline.filter(visibleHistoryItem);
  }
  return (s.recentMessages ?? []).map((m) =>
    m.role === "user"
      ? { id: nextId(), kind: "user" as const, text: m.content, images: m.images, imagesCount: m.images?.length }
      : { id: nextId(), kind: "assistant" as const, text: m.content },
  );
}

/**
 * Reconciles server-authoritative pending interactive items (approvals, questions, plan approvals)
 * against a session timeline: prunes stale cards that were resolved/cancelled elsewhere (e.g. on
 * mobile or via /api/interrupt) and appends any missing pending items without duplicates.
 */
function mergeAuthoritativePendingItems(
  items: TimelineItem[],
  s: AppState,
  targetSid: string,
  nextId: () => string,
): TimelineItem[] {
  const activeApprovalIds = new Set<string>();
  for (const pa of s.pendingApprovals ?? []) {
    if (!pa.sessionId || pa.sessionId === targetSid) {
      activeApprovalIds.add(pa.request.callId);
    }
  }
  const activeQuestionIds = new Set<string>();
  for (const pq of s.pendingQuestions ?? []) {
    if (!pq.sessionId || pq.sessionId === targetSid) {
      activeQuestionIds.add(pq.id);
    }
  }
  const activePlanIds = new Set<string>();
  for (const pp of s.pendingPlanApprovals ?? []) {
    if (!pp.sessionId || pp.sessionId === targetSid) {
      activePlanIds.add(pp.id);
    }
  }
  const activeContinueIds = new Set<string>();
  for (const pc of s.pendingContinues ?? []) {
    if (!pc.sessionId || pc.sessionId === targetSid) {
      activeContinueIds.add(pc.id);
    }
  }

  let changed = false;
  const filtered = items.filter((it) => {
    if (it.kind === "approval" && s.pendingApprovals !== undefined && !activeApprovalIds.has(it.request.callId)) {
      changed = true;
      return false;
    }
    if (it.kind === "question" && s.pendingQuestions !== undefined && !activeQuestionIds.has(it.questionId)) {
      changed = true;
      return false;
    }
    if (it.kind === "plan_approval" && s.pendingPlanApprovals !== undefined && !activePlanIds.has(it.planId)) {
      changed = true;
      return false;
    }
    if (it.kind === "continue" && s.pendingContinues !== undefined && !activeContinueIds.has(it.continueId)) {
      changed = true;
      return false;
    }
    return true;
  });

  let out = changed ? filtered : items;
  let cloned = changed;
  const push = (item: TimelineItem) => {
    if (!cloned) {
      out = [...items];
      cloned = true;
    }
    out.push(item);
  };

  for (const pa of s.pendingApprovals ?? []) {
    if (pa.sessionId && pa.sessionId !== targetSid) continue;
    const exists = out.some((it) => it.kind === "approval" && it.request.callId === pa.request.callId);
    if (!exists) {
      push({ id: nextId(), kind: "approval", request: pa.request });
    }
  }
  for (const pq of s.pendingQuestions ?? []) {
    if (pq.sessionId && pq.sessionId !== targetSid) continue;
    const exists = out.some((it) => it.kind === "question" && it.questionId === pq.id);
    if (!exists) {
      push({ id: nextId(), kind: "question", questionId: pq.id, request: pq.request });
    }
  }
  for (const pp of s.pendingPlanApprovals ?? []) {
    if (pp.sessionId && pp.sessionId !== targetSid) continue;
    const exists = out.some((it) => it.kind === "plan_approval" && it.planId === pp.id);
    if (!exists) {
      push({ id: nextId(), kind: "plan_approval", planId: pp.id, plan: pp.plan });
    }
  }
  for (const pc of s.pendingContinues ?? []) {
    if (pc.sessionId && pc.sessionId !== targetSid) continue;
    const exists = out.some((it) => it.kind === "continue" && it.continueId === pc.id);
    if (!exists) {
      push({ id: nextId(), kind: "continue", continueId: pc.id, reason: pc.reason, step: pc.step });
    }
  }

  return out;
}

function sealRunningTimelineItems(items: TimelineItem[], now: number): TimelineItem[] {
  let changed = false;
  const next = items.map((it) => {
    if (it.kind === "thinking" && it.streaming) {
      changed = true;
      return { ...it, streaming: false, durationMs: it.startedAt ? now - it.startedAt : it.durationMs };
    }
    if (it.kind === "tool" && it.status === "running") {
      changed = true;
      const startedAt = (it as { startedAt?: number }).startedAt;
      return {
        ...it,
        status: "error" as const,
        output: it.output ? `${it.output}\n[Interrupted]` : "[Interrupted]",
        durationMs: startedAt ? Math.max(1, now - startedAt) : it.durationMs,
      };
    }
    return it;
  });
  return changed ? next : items;
}

interface SessionStreamCursors {
  activeAssistantId: string | null;
  activeThinkingId: string | null;
  activeStepStreamIds: Set<string>;
  lastThinkingStep: number;
}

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
    const activeSid = this.snapshot.appState?.sessionId ?? "";
    const evSid: string = typeof ev.sessionId === "string" && ev.sessionId ? ev.sessionId : activeSid;

    const updateTarget = (updater: (prev: TimelineItem[]) => TimelineItem[]) => {
      if (evSid) this.setSessionTimeline(evSid, updater);
    };

    const bumpTokensPerSec = (delta: string) => {
      const nowTs = Date.now();
      if (!this.streamMetrics.startedAt || nowTs - this.streamMetrics.lastDeltaAt > 3000) {
        this.streamMetrics = { startedAt: nowTs, lastDeltaAt: nowTs, chars: 0 };
      }
      this.streamMetrics.lastDeltaAt = nowTs;
      this.streamMetrics.chars += delta.length;
      const elapsedS = Math.max(0.25, (nowTs - this.streamMetrics.startedAt) / 1000);
      return Math.max(1, Math.round(this.streamMetrics.chars / 3.5 / elapsedS));
    };

    trackTurnStreamEvent(evSid, ev);
    switch (ev.type) {
      case "sync_state": {
        if (ev.state) {
          this.applyAuthoritativeState(ev.state as AppState);
        }
        break;
      }
      case "state_snapshot":
      case "state_sync": {
        if (ev.state) {
          this.applyAuthoritativeState(ev.state as AppState, {
            forceHydrate: Boolean(ev.forceHydrate),
          });
        }
        break;
      }
      case "thinking_delta":
      case "text_delta": {
        const delta = String(ev.delta ?? "");
        const tokensPerSec = bumpTokensPerSec(delta);
        if (!evSid) {
          this.setSnapshot({ tokensPerSec });
          break;
        }
        const cur = this.getCursors(evSid);
        const thinking = ev.type === "thinking_delta";
        const now = Date.now();
        let items = this.snapshot.timelinesBySession[evSid] ?? [];
        if (!thinking && cur.activeThinkingId) {
          const tid = cur.activeThinkingId;
          cur.activeThinkingId = null;
          items = items.map((it) =>
            it.id === tid && it.kind === "thinking"
              ? { ...it, streaming: false, durationMs: it.startedAt ? now - it.startedAt : it.durationMs }
              : it,
          );
        }
        const cursor = thinking ? "activeThinkingId" : "activeAssistantId";
        const curId = cur[cursor];
        if (curId) {
          items = appendStreamText(items, curId, thinking ? "thinking" : "assistant", delta);
        } else {
          const id = this.nextId();
          cur[cursor] = id;
          cur.activeStepStreamIds.add(id);
          items = [...items, thinking
            ? { id, kind: "thinking", text: delta, streaming: true, startedAt: now }
            : { id, kind: "assistant", text: delta, timestamp: now, turnId: getActiveTurnId(evSid) }];
        }
        this.setSnapshot({
          tokensPerSec,
          timelinesBySession: this.pruneTimelines({ ...this.snapshot.timelinesBySession, [evSid]: items }, evSid),
        });
        break;
      }
      case "stream_reset": {
        const cur = this.getCursors(evSid);
        const dropIds = new Set<string>(cur.activeStepStreamIds);
        if (cur.activeAssistantId) dropIds.add(cur.activeAssistantId);
        if (cur.activeThinkingId) dropIds.add(cur.activeThinkingId);
        const dropCallIds = new Set<string>(
          Array.isArray(ev.discardedCallIds) ? ev.discardedCallIds.map(String) : [],
        );
        if (dropIds.size > 0 || dropCallIds.size > 0) {
          updateTarget((prev) =>
            prev.filter((it) => {
              if (dropIds.has(it.id)) return false;
              if (it.kind === "tool" && dropCallIds.has(it.callId)) return false;
              return true;
            }),
          );
        }
        this.resetStreamCursors(evSid);
        break;
      }
      case "tool_start": {
        const cur = this.getCursors(evSid);
        cur.activeAssistantId = null;
        const tid = cur.activeThinkingId;
        cur.activeThinkingId = null;
        const now = Date.now();
        updateTarget((prev) => {
          const cleaned = prev.map((it) =>
            (tid && it.id === tid && it.kind === "thinking") || (it.kind === "thinking" && it.streaming)
              ? { ...it, streaming: false, durationMs: it.startedAt ? now - it.startedAt : it.durationMs }
              : it,
          );
          if (cleaned.some((it) => it.kind === "tool" && it.callId === ev.callId)) {
            return cleaned;
          }
          return [
            ...cleaned,
            {
              id: this.nextId(),
              kind: "tool",
              callId: ev.callId,
              toolName: ev.toolName,
              args: ev.args ?? {},
              status: "running",
              output: "",
              startedAt: now,
            },
          ];
        });
        break;
      }
      case "tool_output_delta": {
        const MAX_STREAM_OUT = 65_536;
        updateTarget((prev) => updateTool(prev, ev.callId, (it) => {
          const combined = it.output + String(ev.chunk ?? "");
          const output = combined.length > MAX_STREAM_OUT
            ? `...[earlier output truncated]\n${combined.slice(-MAX_STREAM_OUT)}` : combined;
          return { ...it, output };
        }));
        break;
      }
      case "tool_end": {
        const endNow = Date.now();
        updateTarget((prev) => updateTool(prev, ev.callId, (it) => {
          const { startedAt } = it as { startedAt?: number };
          return {
            ...it,
            status: ev.isError ? "error" : "ok", output: ev.output || ev.summary || "", diff: ev.diff,
            ...(Array.isArray(ev.images) && ev.images.length > 0 ? { images: ev.images } : {}),
            durationMs: typeof ev.durationMs === "number" && ev.durationMs > 0
              ? ev.durationMs
              : startedAt ? Math.max(1, endNow - startedAt) : it.durationMs,
          };
        }));
        callbacks?.onRefreshState?.();
        break;
      }
      case "ask_approval": {
        updateTarget((prev) => {
          if (prev.some((it) => it.kind === "approval" && it.request.callId === ev.request?.callId)) return prev;
          return [...prev, { id: this.nextId(), kind: "approval", request: ev.request }];
        });
        callbacks?.onNotify?.(
          "DanCoder 等待你的审批",
          `工具 ${ev.request?.toolName || ""} 需要确认后继续执行`,
          true,
        );
        break;
      }
      case "ask_user_question": {
        updateTarget((prev) => {
          if (prev.some((it) => it.kind === "question" && it.questionId === ev.id)) return prev;
          return [...prev, { id: this.nextId(), kind: "question", questionId: ev.id, request: ev.request }];
        });
        callbacks?.onNotify?.("DanCoder 有问题需要你确认", ev.request?.question || "请返回窗口选择方案", true);
        break;
      }
      case "ask_plan_approval": {
        updateTarget((prev) => {
          if (prev.some((it) => it.kind === "plan_approval" && it.planId === ev.id)) return prev;
          return [...prev, { id: this.nextId(), kind: "plan_approval", planId: ev.id, plan: ev.plan }];
        });
        break;
      }
      case "ask_continue": {
        updateTarget((prev) => {
          if (prev.some((it) => it.kind === "continue" && it.continueId === ev.id)) return prev;
          return [
            ...prev,
            {
              id: this.nextId(),
              kind: "continue",
              continueId: ev.id,
              reason: String(ev.reason ?? "已达到本轮步数上限，是否继续执行？"),
              step: Number(ev.step ?? 0),
            },
          ];
        });
        callbacks?.onNotify?.("DanCoder 需要你确认是否继续", String(ev.reason ?? "已达到单轮步数上限"), true);
        break;
      }
      case "goal_progress": {
        const nextGoal: ActiveGoalState = {
          goalId: String(ev.goalId ?? ""),
          goal: String(ev.goal ?? ""),
          status: ev.status ?? "running",
          iteration: Number(ev.iteration ?? 0),
          maxIterations: Number(ev.maxIterations ?? 10),
          costUsd: Number(ev.costUsd ?? 0),
          budgetUsd: typeof ev.budgetUsd === "number" ? ev.budgetUsd : undefined,
          verifyCommand: typeof ev.verifyCommand === "string" ? ev.verifyCommand : undefined,
          lastSummary: typeof ev.lastSummary === "string" ? ev.lastSummary : undefined,
        };
        const isTerminal =
          nextGoal.status === "completed" ||
          nextGoal.status === "failed" ||
          nextGoal.status === "stopped" ||
          nextGoal.status === "paused";
        this.setSnapshot({ activeGoal: isTerminal ? null : nextGoal });
        break;
      }
      case "agent_status": {
        const nextBusy = ev.state !== "idle";
        if (this.prevBusy && !nextBusy) {
          callbacks?.onNotify?.("DanCoder 任务已完成", "请返回工作台查看执行结果", true);
        }
        this.prevBusy = nextBusy;
        this.setSnapshot({
          agentStatus: { state: ev.state, step: ev.step ?? 0, sessionId: evSid || undefined },
          turnStartedAt: nextBusy ? (this.snapshot.turnStartedAt > 0 ? this.snapshot.turnStartedAt : Date.now()) : 0,
        });
        if (ev.state === "idle") callbacks?.onRefreshState?.();
        break;
      }
      case "status_update": {
        const nextBusy = ev.state !== "idle";
        const cur = this.getCursors(evSid);
        if (ev.state === "thinking" && typeof ev.step === "number" && ev.step !== cur.lastThinkingStep) {
          cur.lastThinkingStep = ev.step;
          cur.activeStepStreamIds.clear();
        }
        const curState = this.snapshot.appState;
        const matchesActiveSession = !evSid || !activeSid || evSid === activeSid;
        this.setSnapshot({
          agentStatus: { state: ev.state, step: ev.step, sessionId: evSid || undefined },
          turnStartedAt: nextBusy ? (this.snapshot.turnStartedAt > 0 ? this.snapshot.turnStartedAt : Date.now()) : 0,
          appState:
            curState && matchesActiveSession
              ? {
                  ...curState,
                  contextTokens: ev.contextTokens > 0 ? ev.contextTokens : curState.contextTokens,
                  maxContextTokens: ev.maxContextTokens,
                  usage: ev.usage,
                  promptSuggestion: nextBusy ? null : curState.promptSuggestion,
                }
              : curState,
        });
        break;
      }
      case "prompt_suggestion": {
        const curState = this.snapshot.appState;
        const matchesActiveSession = !evSid || !activeSid || evSid === activeSid;
        if (curState && matchesActiveSession) {
          this.setSnapshot({
            appState: {
              ...curState,
              promptSuggestion: typeof ev.suggestion === "string" ? ev.suggestion : null,
            },
          });
        }
        break;
      }
      case "notification": {
        if (ev.notification) {
          const notif = ev.notification as AppNotification;
          this.setNotifications((prev) => [notif, ...prev.filter((n) => n.id !== notif.id)].slice(0, 50));
        }
        break;
      }
      case "system_notice": {
        const rawMsg = String(ev.message ?? "");
        const isErr = ev.level === "error";
        if (rawMsg.startsWith("Injected & persisted") && rawMsg.includes("steer message")) {
          // Steer messages sent via "引导" are already appended optimistically to the timeline;
          // do not wipe unrelated queued follow-up messages waiting for turn_end.
          break;
        }
        const msg = /^(Interrupt signal sent|Turn interrupted|Stopped after \d+ steps|已中断当前步骤)/i.test(rawMsg.trim())
          ? "已停止"
          : rawMsg;
        if (isNoisyInternalNotice(msg, isErr)) {
          break;
        }
        updateTarget((prev) => {
          const last = prev[prev.length - 1];
          if (last && last.kind === "notice" && last.text === msg) return prev;
          return [...prev, { id: this.nextId(), kind: "notice", text: msg, isError: isErr }];
        });
        break;
      }
      case "error": {
        const errMsg = String(ev.message || "请求异常");
        updateTarget((prev) => {
          const last = prev[prev.length - 1];
          if (last && last.kind === "notice" && last.text === errMsg && last.isError) return prev;
          return [...prev, { id: this.nextId(), kind: "notice", text: errMsg, isError: true }];
        });
        break;
      }
      case "turn_end": {
        this.resetStreamCursors(evSid);
        updateTarget((prev) => attachTurnVerification(sealRunningTimelineItems(prev, Date.now()), ev));
        this.setSnapshot({ turnStartedAt: 0 });
        callbacks?.onRefreshState?.();
        break;
      }
    }
  }
}

export const chatStore = new ChatStore();
export { shallowEqual };
export const useChatStore = createUseChatStore(chatStore);
