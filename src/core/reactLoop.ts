import crypto from "node:crypto";
import type {
  DanCoderConfig,
  ImageAttachment,
  LLMProvider,
  TokenUsage,
  VerificationEvidence,
  VerificationState,
} from "../contracts/types.js";
import type { AgentEventBus } from "./eventBus.js";
import type { AutoCompactBreakerState, ContextManager } from "./contextManager.js";
import type { SessionStore } from "./sessionStore.js";
import { collectAssistantStep } from "./llmProvider.js";
import { synthesizeStepLimitWrapUp, tryRecoverFromStreamError, type StreamErrorRecoveryState } from "./reactRecovery.js";
import { recordUsageEntry } from "./usageLedger.js";
import type { StreamingToolRunner } from "../tools/streamingToolExecutor.js";
import { createTurnBudgetTracker } from "./tokenBudget.js";
import { estimateUsageCostUsd } from "./costEstimator.js";
import { deriveTurnVerificationState, hasPassingEmpiricalEvidenceForEpoch } from "./verificationEvidence.js";
import { isGenuineHandbackToUser } from "./verificationGates.js";
import {
  applyTextToolCallRescue, computeSingleCallKey, computeTaskReminderTurnCounts,
  drainSteerNotesToSession, evaluateCircuitBreakerTrip, formatDrainedSteerNotes,
  MAX_OUTPUT_TOKENS_RECOVERY_LIMIT, maybeInjectTaskReminder, persistSyntheticAbortedResults,
  REPEAT_FAILURE_CIRCUIT_BREAKER_THRESHOLD, runPreStepAutoCompaction, TASK_REMINDER_TURN_INTERVAL,
  type ActivePlanStatus, type LoopTransitionReason, type ToolPipelineExecutor,
} from "./reactLoopHelpers.js";
import { runPostReplyStopGates, type StopGateMutableState } from "./reactLoopStopGates.js";
import { dispatchAndRecordToolBatch, type ToolDispatchState } from "./reactLoopToolDispatch.js";

export {
  computeSingleCallKey,
  computeTaskReminderTurnCounts,
  formatDrainedSteerNotes,
  MAX_OUTPUT_TOKENS_RECOVERY_LIMIT,
  REPEAT_FAILURE_CIRCUIT_BREAKER_THRESHOLD,
  TASK_REMINDER_TURN_INTERVAL,
  type ActivePlanStatus,
  type LoopTransitionReason,
  type ToolPipelineExecutor,
};

export const isHandingBackToUser = isGenuineHandbackToUser;

/**
 * Node: core_transform_act (+ ring orchestrator)
 * Drives perceive -> decide -> act with soft doom-loop fuse, JSONL persistence,
 * fail-closed verification gates, and synthetic tool_result repair on interruption.
 */
export class ReActLoop {
  private totalUsage: TokenUsage = {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cachedTokens: 0,
  };
  private getSessionCostUsd?: () => number;
  private approvedBudgetUsd = 0;

  setSessionCostProvider(provider: () => number): void {
    this.getSessionCostUsd = provider;
  }

  constructor(
    private readonly config: DanCoderConfig,
    private readonly contextManager: ContextManager,
    private readonly provider: LLMProvider,
    private readonly toolPipeline: ToolPipelineExecutor,
    private readonly eventBus: AgentEventBus,
    private readonly drainSteerQueue: () => Array<string | { text: string; images?: ImageAttachment[] }>,
    private readonly getQueueLength: () => number,
    private readonly getDynamicReminders?: () => string[],
    private readonly runAutoVerificationSensor?: (
      modifiedPaths: string[],
      abortSignal?: AbortSignal,
    ) => Promise<{ ran: boolean; command?: string; passed: boolean; exitCode?: number; timedOut?: boolean; output?: string }>,
    private readonly getDurableAnchor?: () => string | null,
    private readonly onCompacted?: (recordCount: number, step: number) => void,
    private readonly getPlanStatus?: () => ActivePlanStatus | null,
    private readonly onBeforeStop?: (
      finalText: string,
      aborted: boolean,
      meta?: { stopHookActive: boolean; abortSignal?: AbortSignal },
    ) => Promise<{
      block?: boolean;
      reason?: string;
      blockingReasons?: string[];
      preventContinuation?: boolean;
      stopReason?: string;
      warnings?: string[];
    }>,
    private readonly runIndependentVerifier?: (
      userGoal: string,
      modifiedPaths: string[],
      finalText: string,
      abortSignal?: AbortSignal,
      turnEvidence?: VerificationEvidence[],
    ) => Promise<{ passed: boolean; summary: string; blockingIssues: string[] }>,
    private readonly hasActiveBackgroundWork?: () => boolean,
    private readonly getRecentFilePaths?: () => string[],
    private readonly onBeforeCompact?: (trigger: "auto" | "emergency") => Promise<string | undefined>,
  ) {}

  getCumulativeUsage(): TokenUsage {
    return { ...this.totalUsage };
  }

  setCumulativeUsage(usage: TokenUsage): void {
    this.totalUsage = {
      promptTokens: usage.promptTokens ?? 0,
      completionTokens: usage.completionTokens ?? 0,
      totalTokens: usage.totalTokens ?? 0,
      cachedTokens: usage.cachedTokens ?? 0,
    };
  }

  resetUsage(): void {
    this.totalUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };
    this.approvedBudgetUsd = 0;
  }

  async runTurn(
    session: SessionStore,
    userText: string,
    abortSignal: AbortSignal,
    images?: ImageAttachment[],
    options?: { skipAppendUserMessage?: boolean; disableExitVerificationGates?: boolean },
  ): Promise<{
    finalText: string;
    aborted: boolean;
    usage: TokenUsage;
    transitions: LoopTransitionReason[];
    usedFallbackModel?: string;
    verificationState?: VerificationState;
    verificationEvidence?: VerificationEvidence[];
    verificationEditEpoch?: number;
  }> {
    const turnId = `turn_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`;
    this.eventBus.emit({ type: "turn_start", turnId, userText });

    if (!options?.skipAppendUserMessage) {
      await session.appendMessageAsync({
        role: "user",
        content: userText,
        images: images && images.length > 0 ? images : undefined,
      });
    }

    let step = 0;
    let stepLimit = this.config.maxStepsPerTurn;
    let finalText = "";
    let aborted = false;
    let emergencyCompacted = false;
    let stripImagesForTurn = false;
    let streamStallRetryCount = 0;
    let baselineModel = this.config.model;
    let pendingLearnedContextLimit: { model: string; limit: number } | undefined;
    let compactBreakerNotified = false;
    let stepBudgetWarned = false;
    let lastContextTokens = 0;

    const compactBreaker: AutoCompactBreakerState = {
      consecutiveFailures: 0,
      consecutiveRapidRefills: 0,
      lastCompactStep: 0,
      lastPostCompactTokens: 0,
    };
    const transitions: LoopTransitionReason[] = [];
    const sharedState: StopGateMutableState & ToolDispatchState = {
      maxOutputTokensRecoveryCount: 0,
      emptyRetryCount: 0,
      activeModelOverride: undefined,
      usedFallbackModel: undefined,
      codeFilesModified: false,
      editEpoch: 0,
      modifiedCodePaths: new Set<string>(),
      modifiedDocPaths: new Set<string>(), usedWebResearch: false, docQualityNudged: false,
      verifiedAfterEdit: false,
      uiBrowserVerified: false,
      empiricalPassed: false,
      verificationNudgeCount: 0,
      uiBrowserGateNudged: false,
      verifierState: undefined,
      verificationEvidence: [],
      planCompletionNudged: false,
      verifierGateRan: false,
      stopHookActive: false,
      turnCompletionTokens: 0,
      turnBudgetTracker: createTurnBudgetTracker(),
      consecutiveCallFailures: new Map<string, number>(),
      consecutiveErrorFingerprints: new Map(),
      workspaceMutationEpoch: 0,
      gitDirtyBaseline: undefined,
      recentCallSignatures: [],
      recentErrorTools: [],
      doomLoopWarned: false,
      transitions,
    };

    while (true) {
      if (abortSignal.aborted) {
        aborted = true;
        break;
      }

      step += 1;
      if (stepLimit > 0 && step > stepLimit) {
        const decision = await this.eventBus.requestContinue(
          `当前回合已执行 ${stepLimit} 步，是否继续运行？`,
          step - 1,
          abortSignal,
        );
        if (!decision.continueRunning) {
          this.eventBus.emit({ type: "system_notice", level: "warn", message: `已在第 ${step - 1} 步安全暂停。` });
          if (!finalText.trim() && !abortSignal.aborted) {
            const wrap = await synthesizeStepLimitWrapUp({
              config: this.config,
              contextManager: this.contextManager,
              session,
              provider: this.provider,
              eventBus: this.eventBus,
              abortSignal,
              stepLimit,
              activeModel: sharedState.activeModelOverride,
            });
            if (wrap.usage) this.accumulateUsage(wrap.usage);
            if (wrap.text) finalText = wrap.text;
          }
          break;
        }
        stepLimit += decision.extraSteps ?? 10;
        stepBudgetWarned = false;
      }

      if (stepLimit >= 5 && !stepBudgetWarned && step >= stepLimit - 2) {
        stepBudgetWarned = true;
        const left = Math.max(1, stepLimit - step + 1);
        await session.appendMessageAsync({
          role: "user",
          content: `<system-reminder>\n[STEP-BUDGET] Only ${left} tool step(s) remain before the turn cap (${stepLimit}). Stop starting new edits/refactors; run your final build/test verification now and deliver a concise verified summary.\n</system-reminder>`,
        });
      }

      const configuredBudgetUsd = this.config.maxSessionCostUsd ?? 0;
      if (configuredBudgetUsd > 0 && step > 1) {
        const thresholdUsd = Math.max(configuredBudgetUsd, this.approvedBudgetUsd);
        const currentCostUsd = this.getSessionCostUsd
          ? this.getSessionCostUsd()
          : estimateUsageCostUsd(sharedState.activeModelOverride || this.config.model, this.totalUsage, {
              pricingOverrides: this.config.modelPricingOverrides,
              baseUrl: this.config.baseUrl,
            });
        if (currentCostUsd >= thresholdUsd) {
          const decision = await this.eventBus.requestContinue(
            `当前会话预估费用已达 $${currentCostUsd.toFixed(4)}（预算上限 $${thresholdUsd.toFixed(2)}）。是否追加 $${configuredBudgetUsd.toFixed(2)} 预算继续执行？`,
            step - 1,
            abortSignal,
          );
          if (!decision.continueRunning) {
            this.eventBus.emit({
              type: "system_notice",
              level: "warn",
              message: `已触发费用预算熔断（$${currentCostUsd.toFixed(4)} / $${thresholdUsd.toFixed(2)}），任务已安全暂停。`,
            });
            aborted = true;
            break;
          }
          this.approvedBudgetUsd = Math.max(thresholdUsd + configuredBudgetUsd, currentCostUsd + configuredBudgetUsd);
          this.eventBus.emit({
            type: "system_notice",
            level: "info",
            message: `已追加预算，当前会话费用上限提升至 $${this.approvedBudgetUsd.toFixed(2)}。`,
          });
        }
      }

      // 1. PERCEIVE: Drain mid-turn steering & background task notifications, plus periodic task reminders
      const drained = await drainSteerNotesToSession(this.drainSteerQueue(), session, this.eventBus);
      if (drained.hasImages) stripImagesForTurn = false;
      await maybeInjectTaskReminder(this.config, session, this.getPlanStatus);

      // Mid-turn model refresh: if user or plan exit changed config.model, drop stale fallback override
      if (this.config.model !== baselineModel) {
        baselineModel = this.config.model;
        sharedState.activeModelOverride = undefined;
      }

      const toolSchemas = this.toolPipeline.getToolSchemas();
      const reminders = this.getDynamicReminders?.() ?? [];
      let built = this.contextManager.buildPayload(session, toolSchemas, reminders, abortSignal, {
        modelOverride: sharedState.activeModelOverride,
        stripImages: stripImagesForTurn,
        stripThinking: Boolean(sharedState.activeModelOverride),
        toolManifest: this.toolPipeline.getRuntimeToolManifest?.(),
      });

      const compacted = await runPreStepAutoCompaction({
        contextManager: this.contextManager,
        session,
        provider: this.provider,
        eventBus: this.eventBus,
        toolSchemas,
        reminders,
        built,
        step,
        activeModelOverride: sharedState.activeModelOverride,
        stripImagesForTurn,
        abortSignal,
        compactBreaker,
        compactBreakerNotified,
        emitCompactingStatus: (beforeTokens) =>
          this.emitStatus("compacting", step, beforeTokens, sharedState.activeModelOverride),
        onBeforeCompact: this.onBeforeCompact,
        getDurableAnchor: this.getDurableAnchor,
        getRecentFilePaths: this.getRecentFilePaths,
        onCompacted: this.onCompacted,
      });
      built = compacted.built;
      compactBreakerNotified = compacted.compactBreakerNotified;
      if (compacted.shouldBreak) {
        if (compacted.aborted) aborted = true;
        break;
      }

      lastContextTokens = built.estimatedTokens;
      this.emitStatus("thinking", step, built.estimatedTokens, sharedState.activeModelOverride);

      // 2. DECIDE: Stream from LLMProvider (with speculative StreamingToolExecutor for safe leading reads)
      let activeStreamExec: StreamingToolRunner | undefined =
        this.toolPipeline.createStreamingExecutor?.(abortSignal, () => {
          this.emitStatus("tool_running", step, built.estimatedTokens, sharedState.activeModelOverride);
        });
      let streamedAnyToUI = false;
      const stepStartMs = Date.now();
      let firstTokenAt: number | undefined;
      let stepResult;
      try {
        try {
          stepResult = await collectAssistantStep(
            this.provider.stream(built.payload),
            {
              onThinking: (delta) => {
                if (delta) { streamedAnyToUI = true; if (firstTokenAt === undefined) firstTokenAt = Date.now(); }
                this.eventBus.emit({ type: "thinking_delta", delta });
              },
              onText: (delta) => {
                if (delta) { streamedAnyToUI = true; if (firstTokenAt === undefined) firstTokenAt = Date.now(); }
                this.eventBus.emit({ type: "text_delta", delta });
              },
              onToolCallDelta: () => { if (firstTokenAt === undefined) firstTokenAt = Date.now(); },
              onToolCallReady: (call) => {
                if (evaluateCircuitBreakerTrip(call, sharedState).tripped) return;
                activeStreamExec?.enqueue(call);
              },
            },
            abortSignal,
          );
        } catch (err) {
          const discardedCallIds = activeStreamExec?.getEarlyStartedCallIds() ?? [];
          activeStreamExec?.discard();
          activeStreamExec = undefined;
          const recoveryState: StreamErrorRecoveryState = {
            stripImagesForTurn,
            emergencyCompacted,
            streamStallRetryCount,
            activeModelOverride: sharedState.activeModelOverride,
            usedFallbackModel: sharedState.usedFallbackModel,
            pendingLearnedContextLimit,
          };
          const recovered = await tryRecoverFromStreamError({
            err,
            config: this.config,
            contextManager: this.contextManager,
            session,
            provider: this.provider,
            eventBus: this.eventBus,
            built,
            step,
            streamedAnyToUI,
            discardedCallIds,
            abortSignal,
            state: recoveryState,
            transitions,
            emitCompactingStatus: () =>
              this.emitStatus("compacting", step, built.estimatedTokens, sharedState.activeModelOverride),
            onBeforeCompact: this.onBeforeCompact,
            getDurableAnchor: this.getDurableAnchor,
            getRecentFilePaths: this.getRecentFilePaths,
            onCompacted: this.onCompacted,
          });
          stripImagesForTurn = recoveryState.stripImagesForTurn;
          emergencyCompacted = recoveryState.emergencyCompacted;
          streamStallRetryCount = recoveryState.streamStallRetryCount;
          sharedState.activeModelOverride = recoveryState.activeModelOverride;
          sharedState.usedFallbackModel = recoveryState.usedFallbackModel;
          pendingLearnedContextLimit = recoveryState.pendingLearnedContextLimit;
          if (recovered.retry) {
            step -= 1;
            continue;
          }
          throw err;
        }

        streamStallRetryCount = 0;
        if (pendingLearnedContextLimit) {
          this.contextManager.learnProviderContextLimit(pendingLearnedContextLimit.model, pendingLearnedContextLimit.limit);
          this.eventBus.emit({
            type: "system_notice",
            level: "info",
            message: `已记录上游模型「${pendingLearnedContextLimit.model}」的实际上下文上限为 ${pendingLearnedContextLimit.limit.toLocaleString()} tokens，后续将提前自动压缩。`,
          });
          pendingLearnedContextLimit = undefined;
        }

        this.accumulateUsage(stepResult.usage);
        if (stepResult.usage.totalTokens > 0) {
          recordUsageEntry({
            source: "chat",
            provider: this.provider.name || this.config.protocol || "default",
            model: sharedState.activeModelOverride || this.config.model,
            promptTokens: stepResult.usage.promptTokens,
            completionTokens: stepResult.usage.completionTokens,
            cachedTokens: stepResult.usage.cachedTokens ?? 0,
            totalTokens: stepResult.usage.totalTokens,
            ttftMs: firstTokenAt !== undefined ? firstTokenAt - stepStartMs : undefined,
            durationMs: Date.now() - stepStartMs,
            ok: !stepResult.aborted,
            sessionId: session.sessionId,
            workspace: this.config.workspaceRoot,
          });
        }
        sharedState.turnCompletionTokens += stepResult.usage.completionTokens ?? 0;
        if (stepResult.usage.promptTokens > 0) {
          this.contextManager.calibrateFromUsage(built.estimatedTokens, stepResult.usage.promptTokens);
        }

        // 3. ACT: Rescue text-embedded tool calls (strict allowlist) & persist AssistantMessage
        applyTextToolCallRescue(stepResult, toolSchemas);
        if (stepResult.text || stepResult.toolCalls.length > 0) {
          await session.appendMessageAsync(
            {
              role: "assistant",
              content: stepResult.text,
              thinking: stepResult.thinking || undefined,
              toolCalls: stepResult.toolCalls.length > 0 ? stepResult.toolCalls : undefined,
              turnId,
            },
            stepResult.usage,
          );
        }

        if (stepResult.aborted || abortSignal.aborted) {
          activeStreamExec?.discard();
          activeStreamExec = undefined;
          if (stepResult.toolCalls.length > 0) {
            await persistSyntheticAbortedResults(session, stepResult.toolCalls);
          }
          aborted = true;
          finalText = stepResult.text;
          if (!finalText.trim() && !stepResult.thinking.trim() && !abortSignal.aborted) {
            const emptyMsg = "上游模型返回了空响应（0 token），可能是中转站分组不可用、限流或连接中断，请检查渠道后重试。";
            await session.appendNoticeAsync(emptyMsg, true);
            this.eventBus.emit({ type: "error", message: emptyMsg, recoverable: true });
          } else if (abortSignal.aborted) {
            await session.appendNoticeAsync("已停止", false);
          }
          break;
        }

        // No tool calls -> run structured recovery & stop gates (Steps 3a–3g)
        if (stepResult.toolCalls.length === 0) {
          const gate = await runPostReplyStopGates({
            deps: {
              config: this.config,
              eventBus: this.eventBus,
              runAutoVerificationSensor: this.runAutoVerificationSensor,
              getPlanStatus: this.getPlanStatus,
              onBeforeStop: this.onBeforeStop,
              runIndependentVerifier: this.runIndependentVerifier,
              hasActiveBackgroundWork: this.hasActiveBackgroundWork,
              disableExitVerificationGates: options?.disableExitVerificationGates,
            },
            state: sharedState,
            session,
            userText,
            stepText: stepResult.text,
            stepThinking: stepResult.thinking,
            finishReason: stepResult.finishReason,
            streamedAnyToUI,
            step,
            stepLimit,
            abortSignal,
          });
          if (gate.action === "continue") {
            if (gate.decrementStep) step -= 1;
            continue;
          }
          finalText = gate.finalText;
          if (gate.aborted) aborted = true;
          break;
        }

        // 4–5. Dispatch ToolCallBatch + Doom-Loop Detection
        this.emitStatus("tool_running", step, built.estimatedTokens, sharedState.activeModelOverride);
        const execToFinalize = activeStreamExec;
        activeStreamExec = undefined;
        const dispatchOutcome = await dispatchAndRecordToolBatch({
          config: this.config,
          contextManager: this.contextManager,
          toolPipeline: this.toolPipeline,
          eventBus: this.eventBus,
          session,
          turnId,
          step,
          toolCalls: stepResult.toolCalls,
          execToFinalize,
          abortSignal,
          state: sharedState,
        });
        if (dispatchOutcome.aborted) {
          aborted = true;
          break;
        }

        emergencyCompacted = false;
        sharedState.maxOutputTokensRecoveryCount = 0;
        sharedState.emptyRetryCount = 0;
        transitions.push("tool_results");
      } finally {
        activeStreamExec?.discard();
      }
    }

    this.emitStatus("idle", step, lastContextTokens, sharedState.activeModelOverride);
    const finalVerificationState = deriveTurnVerificationState({
      codeFilesModified: sharedState.codeFilesModified,
      aborted,
      empiricalPassed: hasPassingEmpiricalEvidenceForEpoch(sharedState.verificationEvidence, sharedState.editEpoch),
      reminderExhausted: sharedState.codeFilesModified && !sharedState.verifiedAfterEdit && sharedState.verificationNudgeCount >= 2,
      verifierState: sharedState.verifierState,
    });
    if (finalVerificationState !== "not_run") {
      await session.appendVerificationAsync(turnId, finalVerificationState, sharedState.verificationEvidence, sharedState.editEpoch);
    }
    this.eventBus.emit({
      type: "turn_end",
      turnId,
      finalText,
      usage: this.getCumulativeUsage(),
      aborted,
      verificationState: finalVerificationState,
      verificationEvidence: sharedState.verificationEvidence,
      verificationEditEpoch: sharedState.editEpoch,
    });
    return {
      finalText,
      aborted,
      usage: this.getCumulativeUsage(),
      transitions,
      usedFallbackModel: sharedState.usedFallbackModel,
      verificationState: finalVerificationState,
      verificationEvidence: sharedState.verificationEvidence,
      verificationEditEpoch: sharedState.editEpoch,
    };
  }

  private accumulateUsage(delta: TokenUsage): void {
    this.totalUsage.promptTokens += delta.promptTokens;
    this.totalUsage.completionTokens += delta.completionTokens;
    this.totalUsage.totalTokens += delta.totalTokens;
    this.totalUsage.cachedTokens = (this.totalUsage.cachedTokens ?? 0) + (delta.cachedTokens ?? 0);
    if (delta.totalTokens > 0) {
      this.eventBus.emit({ type: "step_usage", usage: delta, cumulative: { ...this.totalUsage } });
    }
  }

  private emitStatus(
    state: "idle" | "thinking" | "tool_running" | "waiting_approval" | "compacting",
    step: number,
    contextTokens: number,
    modelOverride?: string,
  ): void {
    this.eventBus.emit({
      type: "status_update",
      state,
      step,
      queueLength: this.getQueueLength(),
      usage: this.getCumulativeUsage(),
      contextTokens,
      maxContextTokens: this.contextManager.getEffectiveMaxContextTokens(modelOverride),
    });
  }
}
