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
  agentTeam?: boolean;
  acpEngine?: { agentId: string; model?: string; effort?: string };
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

export function isNoisyInternalNotice(msg: string, isError = false): boolean {
  if (isError) return false;
  const trimmed = msg.trim();
  if (!trimmed) return true;
  return NOISY_INTERNAL_NOTICE_PATTERNS.some((re) => re.test(trimmed));
}

export function visibleHistoryItem(it: TimelineItem): boolean {
  return it.kind !== "notice" || !isNoisyInternalNotice(it.text, it.isError);
}

export function hydrateBaseTimeline(s: AppState, nextId: () => string): TimelineItem[] {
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
export function mergeAuthoritativePendingItems(
  items: TimelineItem[],
  s: AppState,
  targetSid: string,
  nextId: () => string,
): TimelineItem[] {
  const activeApprovalIds = new Set<string>();
  for (const pa of s.pendingApprovals ?? []) {
    if (!pa.sessionId || pa.sessionId === targetSid) activeApprovalIds.add(pa.request.callId);
  }
  const activeQuestionIds = new Set<string>();
  for (const pq of s.pendingQuestions ?? []) {
    if (!pq.sessionId || pq.sessionId === targetSid) activeQuestionIds.add(pq.id);
  }
  const activePlanIds = new Set<string>();
  for (const pp of s.pendingPlanApprovals ?? []) {
    if (!pp.sessionId || pp.sessionId === targetSid) activePlanIds.add(pp.id);
  }
  const activeContinueIds = new Set<string>();
  for (const pc of s.pendingContinues ?? []) {
    if (!pc.sessionId || pc.sessionId === targetSid) activeContinueIds.add(pc.id);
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
    if (!out.some((it) => it.kind === "approval" && it.request.callId === pa.request.callId)) {
      push({ id: nextId(), kind: "approval", request: pa.request });
    }
  }
  for (const pq of s.pendingQuestions ?? []) {
    if (pq.sessionId && pq.sessionId !== targetSid) continue;
    if (!out.some((it) => it.kind === "question" && it.questionId === pq.id)) {
      push({ id: nextId(), kind: "question", questionId: pq.id, request: pq.request });
    }
  }
  for (const pp of s.pendingPlanApprovals ?? []) {
    if (pp.sessionId && pp.sessionId !== targetSid) continue;
    if (!out.some((it) => it.kind === "plan_approval" && it.planId === pp.id)) {
      push({ id: nextId(), kind: "plan_approval", planId: pp.id, plan: pp.plan });
    }
  }
  for (const pc of s.pendingContinues ?? []) {
    if (pc.sessionId && pc.sessionId !== targetSid) continue;
    if (!out.some((it) => it.kind === "continue" && it.continueId === pc.id)) {
      push({ id: nextId(), kind: "continue", continueId: pc.id, reason: pc.reason, step: pc.step });
    }
  }

  return out;
}

export function sealRunningTimelineItems(items: TimelineItem[], now: number): TimelineItem[] {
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
