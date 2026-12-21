import type { DanCoderConfig, LLMProvider, TokenUsage } from "../contracts/types.js";
import type { AgentEventBus } from "./eventBus.js";
import type { ContextManager } from "./contextManager.js";
import { emergencyTruncateSession } from "./contextRecovery.js";
import { collectAssistantStep } from "./llmProvider.js";
import type { SessionStore } from "./sessionStore.js";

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
