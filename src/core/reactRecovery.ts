import type { DanCoderConfig, LLMProvider, TokenUsage } from "../contracts/types.js";
import type { AgentEventBus } from "./eventBus.js";
import type { ContextManager } from "./contextManager.js";
import { emergencyTruncateSession } from "./contextRecovery.js";
import {
  collectAssistantStep,
  ContextLengthExceededError,
  isFallbackEligibleError,
  isRetryableStreamError,
} from "./llmProvider.js";
import type { SessionStore } from "./sessionStore.js";
import type { LoopTransitionReason } from "./reactLoopHelpers.js";

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Attempts LLM-powered emergency compaction first; if the summarizer fails
 * (429/5xx/network/empty summary/PTL retries exhausted), deterministically
 * truncates older messages while preserving tool-call pairs so the turn recovers.
 */
export async function runEmergencyCompactOrTruncate(params: {
  contextManager: ContextManager;
  session: SessionStore;
  provider: LLMProvider;
  workspaceRoot: string;
  eventBus: AgentEventBus;
  preCompactHint?: string;
  abortSignal: AbortSignal;
  durableAnchor?: string;
  recentFilePaths?: string[];
}): Promise<void> {
  try {
    await params.contextManager.compact(
      params.session,
      params.provider,
      params.preCompactHint,
      params.abortSignal,
      params.durableAnchor,
      params.recentFilePaths,
      true,
    );
  } catch (compactErr) {
    if (params.abortSignal.aborted) throw compactErr;
    params.eventBus.emit({
      type: "system_notice",
      level: "warn",
      message: `紧急摘要压缩失败（${compactErr instanceof Error ? compactErr.message : String(compactErr)}），已自动切换为确定性截断兜底继续执行...`,
    });
    await emergencyTruncateSession({
      session: params.session,
      workspaceRoot: params.workspaceRoot,
      durableAnchor: params.durableAnchor,
      recentFilePaths: params.recentFilePaths,
      onResetMaskState: () => params.contextManager.resetMaskState(params.session.sessionId),
    });
  }
}

/**
 * Runs a single tool-free wrap-up turn when a ReAct loop stops at its step cap without
 * having emitted final assistant text, preventing subagents/headless runs from returning
 * `(empty output)` after consuming substantial inspection/verification work.
 */
export async function synthesizeStepLimitWrapUp(params: {
  config: DanCoderConfig;
  contextManager: ContextManager;
  session: SessionStore;
  provider: LLMProvider;
  eventBus: AgentEventBus;
  abortSignal: AbortSignal;
  stepLimit: number;
  activeModel?: string;
}): Promise<{ text: string; usage?: TokenUsage }> {
  if (params.abortSignal.aborted) return { text: "" };
  try {
    await params.session.appendMessageAsync({
      role: "user",
      content: `<system-reminder>\n[STEP-LIMIT-WRAPUP] Step cap (${params.stepLimit}) reached. No further tool calls are available. Immediately synthesize a concise, factual final report of everything verified/completed so far (exact file paths, findings, command outputs, and any remaining items).\n</system-reminder>`,
    });
    const built = params.contextManager.buildPayload(params.session, [], [], params.abortSignal, {
      modelOverride: params.activeModel,
    });
    const out = await collectAssistantStep(
      params.provider.stream(built.payload),
      {
        onThinking: (delta) => params.eventBus.emit({ type: "thinking_delta", delta }),
        onText: (delta) => params.eventBus.emit({ type: "text_delta", delta }),
      },
      params.abortSignal,
    );
    const text = out.text.trim();
    if (text) {
      await params.session.appendMessageAsync({ role: "assistant", content: text });
    }
    return { text, usage: out.usage };
  } catch {
    return { text: "" };
  }
}

export interface StreamErrorRecoveryState {
  stripImagesForTurn: boolean;
  emergencyCompacted: boolean;
  streamStallRetryCount: number;
  activeModelOverride?: string;
  usedFallbackModel?: string;
  pendingLearnedContextLimit?: { model: string; limit: number };
}

/**
 * Handles recoverable LLM stream failures: media stripping, emergency compaction,
 * transient stream stall retry, and explicit fallbackModel failover.
 * Returns `{ retry: true }` when the step should be re-attempted, or `{ retry: false }` to rethrow.
 */
export async function tryRecoverFromStreamError(params: {
  err: unknown;
  config: DanCoderConfig;
  contextManager: ContextManager;
  session: SessionStore;
  provider: LLMProvider;
  eventBus: AgentEventBus;
  built: { hasImages: boolean; estimatedTokens: number };
  step: number;
  streamedAnyToUI: boolean;
  discardedCallIds: string[];
  abortSignal: AbortSignal;
  state: StreamErrorRecoveryState;
  transitions: LoopTransitionReason[];
  emitCompactingStatus: () => void;
  onBeforeCompact?: (trigger: "auto" | "emergency") => Promise<string | undefined>;
  getDurableAnchor?: () => string | null;
  getRecentFilePaths?: () => string[];
  onCompacted?: (recordCount: number, step: number) => void;
}): Promise<{ retry: boolean }> {
  const { err, config, contextManager, session, provider, eventBus, built, step, streamedAnyToUI, discardedCallIds, abortSignal, state, transitions } = params;
  const resetIds = discardedCallIds.length > 0 ? discardedCallIds : undefined;

  if (err instanceof ContextLengthExceededError) {
    const currentModel = state.activeModelOverride || config.model;
    const currentEffectiveLimit = contextManager.getEffectiveMaxContextTokens(currentModel);
    const inferredLimit =
      typeof err.reportedContextLimit === "number"
        ? err.reportedContextLimit
        : !built.hasImages && built.estimatedTokens >= 8_000
          ? built.estimatedTokens
          : undefined;
    if (inferredLimit !== undefined && inferredLimit < currentEffectiveLimit) {
      state.pendingLearnedContextLimit = { model: currentModel, limit: inferredLimit };
    }
    if (built.hasImages && !state.stripImagesForTurn && !abortSignal.aborted) {
      state.stripImagesForTurn = true;
      transitions.push("media_strip_retry");
      if (streamedAnyToUI || resetIds) {
        eventBus.emit({ type: "stream_reset", reason: "media_strip", discardedCallIds: resetIds });
      }
      eventBus.emit({ type: "system_notice", level: "warn", message: "请求因体积/图片超限被拒绝，正在剥离历史图片并保留完整文本重试..." });
      return { retry: true };
    }
    if (!state.emergencyCompacted) {
      state.emergencyCompacted = true;
      transitions.push("reactive_compact_retry");
      if (streamedAnyToUI || resetIds) {
        eventBus.emit({ type: "stream_reset", reason: "reactive_compact", discardedCallIds: resetIds });
      }
      params.emitCompactingStatus();
      eventBus.emit({ type: "system_notice", level: "warn", message: "上下文窗口超限（HTTP 400/413），正在触发紧急压缩并重试..." });
      const preCompactHint = await params.onBeforeCompact?.("emergency").catch(() => undefined);
      await runEmergencyCompactOrTruncate({
        contextManager,
        session,
        provider,
        workspaceRoot: config.workspaceRoot,
        eventBus,
        preCompactHint,
        abortSignal,
        durableAnchor: params.getDurableAnchor?.() ?? undefined,
        recentFilePaths: params.getRecentFilePaths?.(),
      });
      params.onCompacted?.(session.getRecordCount(), step);
      return { retry: true };
    }
  }

  if (!abortSignal.aborted && state.streamStallRetryCount < 2 && isRetryableStreamError(err)) {
    state.streamStallRetryCount += 1;
    if (streamedAnyToUI || resetIds) {
      eventBus.emit({ type: "stream_reset", reason: "stream_retry", discardedCallIds: resetIds });
    }
    eventBus.emit({ type: "system_notice", level: "warn", message: `模型流式响应异常/超时，正在自动重试（第 ${state.streamStallRetryCount}/2 次）...` });
    await sleepWithAbort(1500 * state.streamStallRetryCount, abortSignal);
    return { retry: true };
  }

  const currentEffectiveModel = state.activeModelOverride || config.model;
  const candidateFallback = (config.fallbackModel || "").trim();
  if (
    !state.activeModelOverride &&
    candidateFallback &&
    candidateFallback !== currentEffectiveModel &&
    !abortSignal.aborted &&
    isFallbackEligibleError(err)
  ) {
    state.activeModelOverride = candidateFallback;
    state.usedFallbackModel = candidateFallback;
    transitions.push("model_fallback_retry");
    if (streamedAnyToUI || resetIds) {
      eventBus.emit({ type: "stream_reset", reason: "model_fallback", discardedCallIds: resetIds });
    }
    eventBus.emit({ type: "system_notice", level: "warn", message: `主模型「${currentEffectiveModel}」暂时不可用，已自动降级为备用模型「${candidateFallback}」继续执行。` });
    return { retry: true };
  }

  const errMsg = err instanceof Error ? err.message : String(err);
  if (errMsg) await session.appendNoticeAsync(errMsg, true);
  return { retry: false };
}
