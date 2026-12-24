import { appendStreamText, updateTool } from "./streamText";
import { attachTurnVerification, getActiveTurnId, trackTurnStreamEvent } from "../lib/verificationUi";
import {
  isNoisyInternalNotice,
  sealRunningTimelineItems,
  type ActiveGoalState,
  type ChatStoreCallbacks,
  type ChatStoreSnapshot,
} from "./chatTimelineReconcile";
import type { AppNotification, AppState, TimelineItem } from "../types";

export interface SessionStreamCursors {
  activeAssistantId: string | null;
  activeThinkingId: string | null;
  activeStepStreamIds: Set<string>;
  lastThinkingStep: number;
}

export interface ChatEventReducerHost {
  getSnapshot(): ChatStoreSnapshot;
  setSnapshot(patch: Partial<ChatStoreSnapshot>): void;
  nextId(): string;
  getCursors(sid: string): SessionStreamCursors;
  resetStreamCursors(sid?: string): void;
  setSessionTimeline(sid: string, updater: (prev: TimelineItem[]) => TimelineItem[]): void;
  pruneTimelines(map: Record<string, TimelineItem[]>, keepSid?: string): Record<string, TimelineItem[]>;
  applyAuthoritativeState(nextState: AppState, opts?: { forceHydrate?: boolean }): void;
  setNotifications(updater: (prev: AppNotification[]) => AppNotification[]): void;
  getPrevBusy(): boolean;
  setPrevBusy(next: boolean): void;
  bumpTokensPerSec(delta: string): number;
}

/**
 * Pure server-sent event reducer extracted from ChatStore for readability and modularity.
 */
export function reduceChatServerEvent(
  host: ChatEventReducerHost,
  ev: Record<string, any>,
  callbacks?: ChatStoreCallbacks,
): void {
  const snapshot = host.getSnapshot();
  const activeSid = snapshot.appState?.sessionId ?? "";
  const evSid: string = typeof ev.sessionId === "string" && ev.sessionId ? ev.sessionId : activeSid;

  const updateTarget = (updater: (prev: TimelineItem[]) => TimelineItem[]) => {
    if (evSid) host.setSessionTimeline(evSid, updater);
  };

  trackTurnStreamEvent(evSid, ev);
  switch (ev.type) {
    case "sync_state": {
      if (ev.state) {
        host.applyAuthoritativeState(ev.state as AppState);
      }
      break;
    }
    case "state_snapshot":
    case "state_sync": {
      if (ev.state) {
        host.applyAuthoritativeState(ev.state as AppState, {
          forceHydrate: Boolean(ev.forceHydrate),
        });
      }
      break;
    }
    case "thinking_delta":
    case "text_delta": {
      const delta = String(ev.delta ?? "");
      const tokensPerSec = host.bumpTokensPerSec(delta);
      if (!evSid) {
        host.setSnapshot({ tokensPerSec });
        break;
      }
      const cur = host.getCursors(evSid);
      const thinking = ev.type === "thinking_delta";
      const now = Date.now();
      const latestSnap = host.getSnapshot();
      let items = latestSnap.timelinesBySession[evSid] ?? [];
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
        const id = host.nextId();
        cur[cursor] = id;
        cur.activeStepStreamIds.add(id);
        items = [
          ...items,
          thinking
            ? { id, kind: "thinking", text: delta, streaming: true, startedAt: now }
            : { id, kind: "assistant", text: delta, timestamp: now, turnId: getActiveTurnId(evSid) },
        ];
      }
      host.setSnapshot({
        tokensPerSec,
        timelinesBySession: host.pruneTimelines({ ...latestSnap.timelinesBySession, [evSid]: items }, evSid),
      });
      break;
    }
    case "stream_reset": {
      const cur = host.getCursors(evSid);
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
      host.resetStreamCursors(evSid);
      break;
    }
    case "tool_start": {
      const cur = host.getCursors(evSid);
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
            id: host.nextId(),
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
      updateTarget((prev) =>
        updateTool(prev, ev.callId, (it) => {
          const combined = it.output + String(ev.chunk ?? "");
          const output =
            combined.length > MAX_STREAM_OUT
              ? `...[earlier output truncated]\n${combined.slice(-MAX_STREAM_OUT)}`
              : combined;
          return { ...it, output };
        }),
      );
      break;
    }
    case "tool_end": {
      const endNow = Date.now();
      updateTarget((prev) =>
        updateTool(prev, ev.callId, (it) => {
          const { startedAt } = it as { startedAt?: number };
          return {
            ...it,
            status: ev.isError ? "error" : "ok",
            output: ev.output || ev.summary || "",
            diff: ev.diff,
            ...(Array.isArray(ev.images) && ev.images.length > 0 ? { images: ev.images } : {}),
            durationMs:
              typeof ev.durationMs === "number" && ev.durationMs > 0
                ? ev.durationMs
                : startedAt
                  ? Math.max(1, endNow - startedAt)
                  : it.durationMs,
          };
        }),
      );
      callbacks?.onRefreshState?.();
      break;
    }
    case "ask_approval": {
      updateTarget((prev) => {
        if (prev.some((it) => it.kind === "approval" && it.request.callId === ev.request?.callId)) return prev;
        return [...prev, { id: host.nextId(), kind: "approval", request: ev.request }];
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
        return [...prev, { id: host.nextId(), kind: "question", questionId: ev.id, request: ev.request }];
      });
      callbacks?.onNotify?.("DanCoder 有问题需要你确认", ev.request?.question || "请返回窗口选择方案", true);
      break;
    }
    case "ask_plan_approval": {
      updateTarget((prev) => {
        if (prev.some((it) => it.kind === "plan_approval" && it.planId === ev.id)) return prev;
        return [...prev, { id: host.nextId(), kind: "plan_approval", planId: ev.id, plan: ev.plan }];
      });
      break;
    }
    case "ask_continue": {
      updateTarget((prev) => {
        if (prev.some((it) => it.kind === "continue" && it.continueId === ev.id)) return prev;
        return [
          ...prev,
          {
            id: host.nextId(),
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
      host.setSnapshot({ activeGoal: isTerminal ? null : nextGoal });
      break;
    }
    case "agent_status": {
      const nextBusy = ev.state !== "idle";
      if (host.getPrevBusy() && !nextBusy) {
        callbacks?.onNotify?.("DanCoder 任务已完成", "请返回工作台查看执行结果", true);
      }
      host.setPrevBusy(nextBusy);
      const curSnap = host.getSnapshot();
      host.setSnapshot({
        agentStatus: { state: ev.state, step: ev.step ?? 0, sessionId: evSid || undefined },
        turnStartedAt: nextBusy ? (curSnap.turnStartedAt > 0 ? curSnap.turnStartedAt : Date.now()) : 0,
      });
      if (ev.state === "idle") callbacks?.onRefreshState?.();
      break;
    }
    case "status_update": {
      const nextBusy = ev.state !== "idle";
      const cur = host.getCursors(evSid);
      if (ev.state === "thinking" && typeof ev.step === "number" && ev.step !== cur.lastThinkingStep) {
        cur.lastThinkingStep = ev.step;
        cur.activeStepStreamIds.clear();
      }
      const curSnap = host.getSnapshot();
      const curState = curSnap.appState;
      const matchesActiveSession = !evSid || !activeSid || evSid === activeSid;
      host.setSnapshot({
        agentStatus: { state: ev.state, step: ev.step, sessionId: evSid || undefined },
        turnStartedAt: nextBusy ? (curSnap.turnStartedAt > 0 ? curSnap.turnStartedAt : Date.now()) : 0,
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
      const curState = host.getSnapshot().appState;
      const matchesActiveSession = !evSid || !activeSid || evSid === activeSid;
      if (curState && matchesActiveSession) {
        host.setSnapshot({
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
        host.setNotifications((prev) => [notif, ...prev.filter((n) => n.id !== notif.id)].slice(0, 50));
      }
      break;
    }
    case "system_notice": {
      const rawMsg = String(ev.message ?? "");
      const isErr = ev.level === "error";
      if (rawMsg.startsWith("Injected & persisted") && rawMsg.includes("steer message")) {
        break;
      }
      const msg = /^(Interrupt signal sent|已发送中断信号|Turn interrupted|Stopped after \d+ steps|已中断当前步骤)/i.test(
        rawMsg.trim(),
      )
        ? "已停止"
        : rawMsg;
      if (isNoisyInternalNotice(msg, isErr)) {
        break;
      }
      updateTarget((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.kind === "notice" && last.text === msg) return prev;
        return [...prev, { id: host.nextId(), kind: "notice", text: msg, isError: isErr }];
      });
      break;
    }
    case "error": {
      const errMsg = String(ev.message || "请求异常");
      updateTarget((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.kind === "notice" && last.text === errMsg && last.isError) return prev;
        return [...prev, { id: host.nextId(), kind: "notice", text: errMsg, isError: true }];
      });
      break;
    }
    case "turn_end": {
      host.resetStreamCursors(evSid);
      updateTarget((prev) => attachTurnVerification(sealRunningTimelineItems(prev, Date.now()), ev));
      host.setSnapshot({ turnStartedAt: 0 });
      callbacks?.onRefreshState?.();
      break;
    }
  }
}
