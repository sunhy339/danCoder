import crypto from "node:crypto";
import type {
  DanCoderConfig,
  ImageAttachment,
  LLMProvider,
  LLMToolSchema,
  TokenUsage,
  ToolCall,
  ToolCallBatch,
  ToolResultBatch,
  VerificationEvidence,
  VerificationState,
} from "../contracts/types.js";
import type { AgentEventBus } from "./eventBus.js";
import {
  shouldTripCompactBreaker,
  type AutoCompactBreakerState,
  type ContextManager,
} from "./contextManager.js";
import type { SessionStore } from "./sessionStore.js";
import { SessionWriteError } from "./sessionWrites.js";
import {
  collectAssistantStep,
  ContextLengthExceededError,
  isFallbackEligibleError,
  isMaxOutputTokensFinish,
  isRetryableStreamError,
} from "./llmProvider.js";
import { runEmergencyCompactOrTruncate, sleepWithAbort, synthesizeStepLimitWrapUp } from "./reactRecovery.js";
import { recordUsageEntry } from "./usageLedger.js";

import type { StreamingToolRunner } from "../tools/streamingToolExecutor.js";
import { enforceBatchToolResultBudget } from "../tools/outputGuard.js";
import { normalizeToolArguments, resolveCanonicalToolName } from "../tools/toolCallAdapter.js";
import { createTurnBudgetTracker, evaluateTurnTokenBudget } from "./tokenBudget.js";
import { estimateUsageCostUsd } from "./costEstimator.js";
import { deriveTurnVerificationState, makeCommandEvidence } from "./verificationEvidence.js";
import {
  buildHardVerificationGateReminder, buildUiBrowserGateReminder, detectShellCodeEdits, isBrowserVerificationTool, isFrontendUiFilePath,
  isGenuineHandbackToUser, isTrackedCodeFilePath, isVerificationToolResult, needsUiBrowserVerification, snapshotGitDirtyFiles,
} from "./verificationGates.js";

export interface ToolPipelineExecutor {
  getToolSchemas(): LLMToolSchema[];
  executeBatch(batch: ToolCallBatch): Promise<ToolResultBatch>;
  createStreamingExecutor?(
    abortSignal?: AbortSignal,
    onFirstEarlyStart?: () => void,
  ): StreamingToolRunner;
}

export interface ActivePlanStatus {
  incompleteCount: number;
  snapshot: string;
  incompleteSummary: string;
}

export type LoopTransitionReason =
  | "tool_results"
  | "max_output_tokens_recovery"
  | "empty_response_retry"
  | "media_strip_retry"
  | "reactive_compact_retry"
  | "model_fallback_retry"
  | "verification_gate"
  | "independent_verifier_gate"
  | "plan_completion_gate"
  | "stop_hook_blocking"
  | "token_budget_continuation"
  | "repeat_failure_circuit_breaker"
  | "doom_loop_reflect";

export const REPEAT_FAILURE_CIRCUIT_BREAKER_THRESHOLD = 2;

function stableJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableJsonStringify(v)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJsonStringify(v)}`).join(",")}}`;
}

export function computeSingleCallKey(call: Pick<ToolCall, "name" | "arguments">): string {
  const canonical = resolveCanonicalToolName(call.name);
  return `${canonical}:${crypto.createHash("sha1").update(`${canonical}:${stableJsonStringify(call.arguments ?? {})}`).digest("hex").slice(0, 12)}`;
}

/**
 * Separates and coalesces drained steer-queue entries into internal background
 * `<task-notification>` lifecycle updates vs. genuine user mid-turn steering messages.
 */
export function formatDrainedSteerNotes(notes: readonly string[]): string {
  const taskNotifications: string[] = [];
  const userSteers: string[] = [];
  for (const n of notes) {
    if (n.includes("<task-notification>")) {
      taskNotifications.push(n.trim());
    } else {
      userSteers.push(n);
    }
  }
  const sections: string[] = [];
  if (taskNotifications.length > 0) {
    sections.push(
      `Background task notification(s) (internal lifecycle updates, NOT new user requests — synthesize settled results together, continue any remaining plan work, and do not thank or acknowledge each notification individually):\n${taskNotifications.join("\n\n")}`,
    );
  }
  if (userSteers.length > 0) {
    sections.push(
      `User sent mid-turn steering update(s):\n${userSteers.map((s) => `- ${s}`).join("\n")}`,
    );
  }
  return `<system-reminder>\n${sections.join("\n\n")}\n</system-reminder>`;
}

export const MAX_OUTPUT_TOKENS_RECOVERY_LIMIT = 3;

const TASK_MANAGEMENT_TOOLS = new Set(["update_plan", "task_create", "task_update"]);
const TASK_REMINDER_MARKER = "Task List Reminder:";
export const TASK_REMINDER_TURN_INTERVAL = 10;

export const isHandingBackToUser = isGenuineHandbackToUser;

/**
 * Counts assistant turns since the last task-management tool call and since the last task reminder.
 */
export function computeTaskReminderTurnCounts(
  messages: ReadonlyArray<{
    role: string;
    content?: string;
    toolCalls?: Array<{ name: string }>;
  }>,
): { turnsSinceLastTaskOp: number; turnsSinceLastReminder: number } {
  let foundTaskOp = false;
  let foundReminder = false;
  let turnsSinceLastTaskOp = 0;
  let turnsSinceLastReminder = 0;

  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "assistant") {
      if (!foundTaskOp && m.toolCalls?.some((tc) => TASK_MANAGEMENT_TOOLS.has(tc.name))) {
        foundTaskOp = true;
      }
      if (!foundTaskOp) turnsSinceLastTaskOp++;
      if (!foundReminder) turnsSinceLastReminder++;
    } else if (
      !foundReminder &&
      m.role === "user" &&
      typeof m.content === "string" &&
      m.content.includes(TASK_REMINDER_MARKER)
    ) {
      foundReminder = true;
    }
    if (foundTaskOp && foundReminder) break;
  }

  return { turnsSinceLastTaskOp, turnsSinceLastReminder };
}

/**
 * Node: core_transform_act (+ ring orchestrator)
 * Drives perceive -> decide -> act with soft doom-loop fuse, JSONL persistence,
 * and synthetic tool_result repair on mid-turn interruption.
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
    ) => Promise<{ ran: boolean; command?: string; passed: boolean; output?: string }>,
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
    options?: { skipAppendUserMessage?: boolean },
  ): Promise<{
    finalText: string;
    aborted: boolean;
    usage: TokenUsage;
    transitions: LoopTransitionReason[];
    usedFallbackModel?: string;
    verificationState?: VerificationState;
    verificationEvidence?: VerificationEvidence[];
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
    let emptyRetryCount = 0;
    let streamStallRetryCount = 0;
    let maxOutputTokensRecoveryCount = 0;
    let baselineModel = this.config.model;
    let activeModelOverride: string | undefined;
    let usedFallbackModel: string | undefined;
    let pendingLearnedContextLimit: { model: string; limit: number } | undefined;
    let stopHookActive = false;
    let compactBreakerNotified = false;
    let turnCompletionTokens = 0;
    const turnBudgetTracker = createTurnBudgetTracker();
    const compactBreaker: AutoCompactBreakerState = {
      consecutiveFailures: 0,
      consecutiveRapidRefills: 0,
      lastCompactStep: 0,
      lastPostCompactTokens: 0,
    };
    const transitions: LoopTransitionReason[] = [];

    const recentCallSignatures: string[] = [];
    const recentErrorTools: string[] = [];
    const consecutiveCallFailures = new Map<string, number>();
    let doomLoopWarned = false;
    let codeFilesModified = false;
    const modifiedCodePaths = new Set<string>();
    let verifiedAfterEdit = false; let uiBrowserVerified = false; let empiricalPassed = false;
    let verificationNudgeCount = 0; let uiBrowserGateNudged = false; let verifierState: VerificationState | undefined;
    const verificationEvidence: VerificationEvidence[] = [];
    let gitDirtyBaseline: Set<string> | null | undefined;
    let planCompletionNudged = false; let verifierGateRan = false; let stepBudgetWarned = false;
    let lastContextTokens = 0;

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
            const wrap = await synthesizeStepLimitWrapUp({ config: this.config, contextManager: this.contextManager, session, provider: this.provider, eventBus: this.eventBus, abortSignal, stepLimit, activeModel: activeModelOverride });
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
        await session.appendMessageAsync({ role: "user", content: `<system-reminder>\n[STEP-BUDGET] Only ${left} tool step(s) remain before the turn cap (${stepLimit}). Stop starting new edits/refactors; run your final build/test verification now and deliver a concise verified summary.\n</system-reminder>` });
      }

      const configuredBudgetUsd = this.config.maxSessionCostUsd ?? 0;
      if (configuredBudgetUsd > 0 && step > 1) {
        const thresholdUsd = Math.max(configuredBudgetUsd, this.approvedBudgetUsd);
        const currentCostUsd = this.getSessionCostUsd
          ? this.getSessionCostUsd()
          : estimateUsageCostUsd(activeModelOverride || this.config.model, this.totalUsage);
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

      // 1. PERCEIVE: Drain mid-turn steering & background task notifications, persist to JSONL so Prompt Cache stays stable
      const rawSteers = this.drainSteerQueue();
      if (rawSteers.length > 0) {
        const steerNotes: string[] = [];
        const steerImages: ImageAttachment[] = [];
        for (const item of rawSteers) {
          if (typeof item === "string") {
            steerNotes.push(item);
          } else {
            if (item.text) steerNotes.push(item.text);
            if (item.images && item.images.length > 0) steerImages.push(...item.images);
          }
        }
        const boundedImages = steerImages.slice(0, 4);
        if (boundedImages.length > 0) {
          // Allow newly injected steer images to be sent even if earlier images triggered media_strip
          stripImagesForTurn = false;
        }
        await session.appendMessageAsync({
          role: "user",
          content: formatDrainedSteerNotes(steerNotes.length > 0 ? steerNotes : ["See attached image(s)."]),
          images: boundedImages.length > 0 ? boundedImages : undefined,
        });
        this.eventBus.emit({
          type: "system_notice",
          level: "info",
          message: `Injected & persisted ${rawSteers.length} queued update(s) (steer / task notifications).`,
        });
      }

      // Periodic Task List Reminder: keep living plan visible to the model on long runs without breaking KV-cache
      if (this.getPlanStatus && this.config.permissionMode !== "plan") {
        const planStatus = this.getPlanStatus();
        if (planStatus && planStatus.incompleteCount > 0) {
          const { turnsSinceLastTaskOp, turnsSinceLastReminder } = computeTaskReminderTurnCounts(
            session.getActiveViewMessages(),
          );
          if (
            turnsSinceLastTaskOp >= TASK_REMINDER_TURN_INTERVAL &&
            turnsSinceLastReminder >= TASK_REMINDER_TURN_INTERVAL
          ) {
            await session.appendMessageAsync({
              role: "user",
              content: `<system-reminder>\n${TASK_REMINDER_MARKER} You have run ${turnsSinceLastTaskOp} steps without updating the task list. Keep it accurate using task_update (mark completed/in_progress/deleted) or task_create (add newly discovered subtasks/bugs/follow-ups).\n${planStatus.snapshot}\n</system-reminder>`,
            });
          }
        }
      }

      // Mid-turn model refresh: if user or plan exit changed config.model, drop stale fallback override
      if (this.config.model !== baselineModel) {
        baselineModel = this.config.model;
        activeModelOverride = undefined;
      }

      const toolSchemas = this.toolPipeline.getToolSchemas();
      const reminders = this.getDynamicReminders?.() ?? [];
      let built = this.contextManager.buildPayload(
        session,
        toolSchemas,
        reminders,
        abortSignal,
        {
          modelOverride: activeModelOverride,
          stripImages: stripImagesForTurn,
          stripThinking: Boolean(activeModelOverride),
        },
      );

      // Auto-Compaction check before calling LLM (protected by failure & rapid-refill circuit breaker)
      if (this.contextManager.shouldCompact(built.estimatedTokens, activeModelOverride)) {
        const thresholdTokens =
          this.contextManager.getAutoCompactThresholdTokens(activeModelOverride);
        const breakerCheck = shouldTripCompactBreaker(compactBreaker, step, thresholdTokens);
        if (breakerCheck.tripped) {
          if (breakerCheck.reason === "rapid_refill_thrashing") {
            const msg =
              "自动压缩触发保护熔断：压缩后上下文窗口仍迅速回满，已停止继续请求以避免无效 413 报错。建议关闭多余 MCP 工具、切换更大上下文窗口或执行 /clear。";
            await session.appendNoticeAsync(msg, true);
            this.eventBus.emit({ type: "system_notice", level: "error", message: msg });
            this.eventBus.emit({ type: "error", message: msg, recoverable: true });
            break;
          }
          if (!compactBreakerNotified) {
            compactBreakerNotified = true;
            this.eventBus.emit({
              type: "system_notice",
              level: "warn",
              message: "自动压缩连续失败达到上限，已暂停本轮自动压缩以避免无效重试。",
            });
          }
        } else {
          const beforeTokens = built.estimatedTokens;
          this.emitStatus("compacting", step, beforeTokens, activeModelOverride);
          this.eventBus.emit({
            type: "system_notice",
            level: "info",
            message: `上下文约 ${beforeTokens.toLocaleString()} tokens 达到自动压缩阈值，正在压缩历史对话...`,
          });
          try {
            const preCompactHint = await this.onBeforeCompact?.("auto").catch(() => undefined);
            await this.contextManager.compact(
              session,
              this.provider,
              preCompactHint,
              abortSignal,
              this.getDurableAnchor?.(),
              this.getRecentFilePaths?.(),
              true,
            );
            this.onCompacted?.(session.getRecordCount(), step);
            built = this.contextManager.buildPayload(
              session,
              toolSchemas,
              reminders,
              abortSignal,
              {
                modelOverride: activeModelOverride,
                stripImages: stripImagesForTurn,
                stripThinking: Boolean(activeModelOverride),
              },
            );
            const savedPct =
              beforeTokens > 0
                ? Math.max(0, Math.round(((beforeTokens - built.estimatedTokens) / beforeTokens) * 100))
                : 0;
            const rapidRefill =
              compactBreaker.lastCompactStep > 0 &&
              step - compactBreaker.lastCompactStep <= 3 &&
              built.estimatedTokens >= thresholdTokens * 0.75;
            compactBreaker.consecutiveFailures = 0;
            compactBreaker.consecutiveRapidRefills = rapidRefill
              ? compactBreaker.consecutiveRapidRefills + 1
              : 0;
            compactBreaker.lastCompactStep = step;
            compactBreaker.lastPostCompactTokens = built.estimatedTokens;
            this.eventBus.emit({
              type: "system_notice",
              level: "info",
              message: `上下文自动压缩完成：${beforeTokens.toLocaleString()} → ${built.estimatedTokens.toLocaleString()} tokens（释放约 ${savedPct}% 窗口）。`,
            });
          } catch (error) {
            if (error instanceof SessionWriteError) throw error;
            if (abortSignal.aborted) {
              aborted = true;
              break;
            }
            compactBreaker.consecutiveFailures += 1;
          }
        }
      }

      lastContextTokens = built.estimatedTokens;
      this.emitStatus("thinking", step, built.estimatedTokens, activeModelOverride);

      // 2. DECIDE: Stream from LLMProvider (with speculative StreamingToolExecutor for safe leading reads)
      let activeStreamExec: StreamingToolRunner | undefined =
        this.toolPipeline.createStreamingExecutor?.(abortSignal, () => {
          this.emitStatus("tool_running", step, built.estimatedTokens, activeModelOverride);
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
              onToolCallDelta: () => { if (firstTokenAt === undefined) firstTokenAt = Date.now(); }, onToolCallReady: (call) => {
                const key = computeSingleCallKey(call);
                if ((consecutiveCallFailures.get(key) ?? 0) >= REPEAT_FAILURE_CIRCUIT_BREAKER_THRESHOLD) {
                  return;
                }
                activeStreamExec?.enqueue(call);
              },
            },
            abortSignal,
          );
        } catch (err) {
          const discardedCallIds = activeStreamExec?.getEarlyStartedCallIds() ?? [];
          activeStreamExec?.discard();
          activeStreamExec = undefined;
          if (err instanceof ContextLengthExceededError) {
            const currentModel = activeModelOverride || this.config.model;
            const currentEffectiveLimit =
              this.contextManager.getEffectiveMaxContextTokens(currentModel);
            // Prefer provider-stated token ceiling; otherwise, on non-media rejections with >= 8K tokens,
            // fall back to the rejected request's estimated size so silent 413 gateways still teach the ceiling.
            const inferredLimit =
              typeof err.reportedContextLimit === "number"
                ? err.reportedContextLimit
                : !built.hasImages && built.estimatedTokens >= 8_000
                  ? built.estimatedTokens
                  : undefined;
            if (inferredLimit !== undefined && inferredLimit < currentEffectiveLimit) {
              pendingLearnedContextLimit = {
                model: currentModel,
                limit: inferredLimit,
              };
            }
            // Tier 1 recovery: if payload carries images, strip images first without losing any text context
            if (built.hasImages && !stripImagesForTurn && !abortSignal.aborted) {
              stripImagesForTurn = true;
              transitions.push("media_strip_retry");
              if (streamedAnyToUI || discardedCallIds.length > 0) {
                this.eventBus.emit({
                  type: "stream_reset",
                  reason: "media_strip",
                  discardedCallIds: discardedCallIds.length > 0 ? discardedCallIds : undefined,
                });
              }
              this.eventBus.emit({
                type: "system_notice",
                level: "warn",
                message: "请求因体积/图片超限被拒绝，正在剥离历史图片并保留完整文本重试...",
              });
              step -= 1;
              continue;
            }
            // Tier 2 recovery: emergency compaction with peel-oldest fallback
            if (!emergencyCompacted) {
              emergencyCompacted = true;
              transitions.push("reactive_compact_retry");
              if (streamedAnyToUI || discardedCallIds.length > 0) {
                this.eventBus.emit({ type: "stream_reset", reason: "reactive_compact", discardedCallIds: discardedCallIds.length > 0 ? discardedCallIds : undefined });
              }
              this.emitStatus("compacting", step, built.estimatedTokens, activeModelOverride);
              this.eventBus.emit({ type: "system_notice", level: "warn", message: "上下文窗口超限（HTTP 400/413），正在触发紧急压缩并重试..." });
              const preCompactHint = await this.onBeforeCompact?.("emergency").catch(() => undefined);
              await runEmergencyCompactOrTruncate({ contextManager: this.contextManager, session, provider: this.provider, workspaceRoot: this.config.workspaceRoot, eventBus: this.eventBus, preCompactHint, abortSignal, durableAnchor: this.getDurableAnchor?.() ?? undefined, recentFilePaths: this.getRecentFilePaths?.() });
              this.onCompacted?.(session.getRecordCount(), step);
              step -= 1;
              continue;
            }
          }
          // Transient mid-stream stall / network drop retry before failing over or aborting
          if (!abortSignal.aborted && streamStallRetryCount < 2 && isRetryableStreamError(err)) {
            streamStallRetryCount += 1;
            if (streamedAnyToUI || discardedCallIds.length > 0) this.eventBus.emit({ type: "stream_reset", reason: "stream_retry", discardedCallIds: discardedCallIds.length > 0 ? discardedCallIds : undefined });
            this.eventBus.emit({ type: "system_notice", level: "warn", message: `模型流式响应异常/超时，正在自动重试（第 ${streamStallRetryCount}/2 次）...` });
            await sleepWithAbort(1500 * streamStallRetryCount, abortSignal);
            step -= 1;
            continue;
          }
          // Automatic Model Fallback ONLY when user explicitly configured `fallbackModel` (never silently downgrade main coding turns to `fastModel`)
          const currentEffectiveModel = activeModelOverride || this.config.model;
          const candidateFallback = (this.config.fallbackModel || "").trim();
          if (
            !activeModelOverride &&
            candidateFallback &&
            candidateFallback !== currentEffectiveModel &&
            !abortSignal.aborted &&
            isFallbackEligibleError(err)
          ) {
            activeModelOverride = candidateFallback;
            usedFallbackModel = candidateFallback;
            transitions.push("model_fallback_retry");
            if (streamedAnyToUI || discardedCallIds.length > 0) {
              this.eventBus.emit({
                type: "stream_reset",
                reason: "model_fallback",
                discardedCallIds: discardedCallIds.length > 0 ? discardedCallIds : undefined,
              });
            }
            this.eventBus.emit({
              type: "system_notice",
              level: "warn",
              message: `主模型「${currentEffectiveModel}」暂时不可用，已自动降级为备用模型「${candidateFallback}」继续执行。`,
            });
            step -= 1;
            continue;
          }
          const errMsg = err instanceof Error ? err.message : String(err);
          if (errMsg) await session.appendNoticeAsync(errMsg, true);
          throw err;
        }

        // Confirm any pending learned provider context limit now that the compacted retry succeeded
        streamStallRetryCount = 0;
        if (pendingLearnedContextLimit) {
          this.contextManager.learnProviderContextLimit(
            pendingLearnedContextLimit.model,
            pendingLearnedContextLimit.limit,
          );
          this.eventBus.emit({
            type: "system_notice",
            level: "info",
            message: `已记录上游模型「${pendingLearnedContextLimit.model}」的实际上下文上限为 ${pendingLearnedContextLimit.limit.toLocaleString()} tokens，后续将提前自动压缩。`,
          });
          pendingLearnedContextLimit = undefined;
        }

        this.accumulateUsage(stepResult.usage);
        if (stepResult.usage.totalTokens > 0) {
          recordUsageEntry({ source: "chat", provider: this.provider.name || this.config.protocol || "default", model: activeModelOverride || this.config.model, promptTokens: stepResult.usage.promptTokens, completionTokens: stepResult.usage.completionTokens, cachedTokens: stepResult.usage.cachedTokens ?? 0, totalTokens: stepResult.usage.totalTokens, ttftMs: firstTokenAt !== undefined ? firstTokenAt - stepStartMs : undefined, durationMs: Date.now() - stepStartMs, ok: !stepResult.aborted, sessionId: session.sessionId, workspace: this.config.workspaceRoot });
        }
        turnCompletionTokens += stepResult.usage.completionTokens ?? 0;
        if (stepResult.usage.promptTokens > 0) {
          this.contextManager.calibrateFromUsage(built.estimatedTokens, stepResult.usage.promptTokens);
        }

        // 3. ACT: Persist AssistantMessage to JSONL
        if (stepResult.text || stepResult.toolCalls.length > 0) {
          await session.appendMessageAsync(
            {
              role: "assistant",
              content: stepResult.text,
              thinking: stepResult.thinking || undefined,
              toolCalls: stepResult.toolCalls.length > 0 ? stepResult.toolCalls : undefined,
            },
            stepResult.usage,
          );
        }

        if (stepResult.aborted || abortSignal.aborted) {
          activeStreamExec?.discard();
          activeStreamExec = undefined;
          // Consistency repair: synthesize tool_results for any emitted tool_calls
          if (stepResult.toolCalls.length > 0) {
            await this.persistSyntheticAbortedResults(session, stepResult.toolCalls);
          }
          aborted = true;
          finalText = stepResult.text;
          if (!finalText.trim() && !stepResult.thinking.trim() && !abortSignal.aborted) {
            const emptyMsg = "上游模型返回了空响应（0 token），可能是中转站分组不可用、限流或连接中断，请检查渠道后重试。";
            await session.appendNoticeAsync(emptyMsg, true);
            this.eventBus.emit({
              type: "error",
              message: emptyMsg,
              recoverable: true,
            });
          } else if (abortSignal.aborted) {
            await session.appendNoticeAsync("已停止", false);
          }
          break;
        }

        // No tool calls -> run structured recovery & stop gates before finishing
        if (stepResult.toolCalls.length === 0) {
          // 3a. Max-Output-Tokens Auto-Continuation Recovery (up to 3 attempts)
          if (
            isMaxOutputTokensFinish(stepResult.finishReason) &&
            maxOutputTokensRecoveryCount < MAX_OUTPUT_TOKENS_RECOVERY_LIMIT &&
            !abortSignal.aborted &&
            (stepLimit === 0 || step < stepLimit)
          ) {
            maxOutputTokensRecoveryCount += 1;
            transitions.push("max_output_tokens_recovery");
            await session.appendMessageAsync({
              role: "user",
              content:
                "<system-reminder>Output token limit reached mid-response. Continue directly from where you were cut off—no apology, no recap. Break any remaining file edits or tool calls into smaller steps.</system-reminder>",
            });
            this.eventBus.emit({
              type: "system_notice",
              level: "info",
              message: `单次输出达到上限，正在自动续写 (${maxOutputTokensRecoveryCount}/${MAX_OUTPUT_TOKENS_RECOVERY_LIMIT})...`,
            });
            continue;
          }

          // 3b. Empty 0-token response silent retry (up to 2 attempts with backoff, then optional fallbackModel)
          if (!stepResult.text.trim() && !stepResult.thinking.trim()) {
            if (emptyRetryCount < 2 && !abortSignal.aborted) {
              emptyRetryCount += 1;
              transitions.push("empty_response_retry");
              if (streamedAnyToUI) {
                this.eventBus.emit({ type: "stream_reset", reason: "empty_retry" });
              }
              await sleepWithAbort(emptyRetryCount === 1 ? 800 : 2000, abortSignal);
              step -= 1;
              continue;
            }
            const candidateFallback = (this.config.fallbackModel ?? "").trim();
            const currentEffectiveModel = activeModelOverride ?? this.config.model;
            if (
              candidateFallback &&
              candidateFallback !== currentEffectiveModel &&
              !usedFallbackModel &&
              !abortSignal.aborted
            ) {
              activeModelOverride = candidateFallback;
              usedFallbackModel = candidateFallback;
              emptyRetryCount = 0;
              transitions.push("model_fallback_retry");
              if (streamedAnyToUI) {
                this.eventBus.emit({ type: "stream_reset", reason: "model_fallback" });
              }
              await sleepWithAbort(600, abortSignal);
              step -= 1;
              continue;
            }
            finalText = "";
            const emptyMsg = "上游模型返回了空响应（0 token），可能是中转站分组不可用、限流或连接中断，请检查渠道后重试。";
            await session.appendNoticeAsync(emptyMsg, true);
            this.eventBus.emit({
              type: "error",
              message: emptyMsg,
              recoverable: true,
            });
            break;
          }

          // 3c. Deterministic Auto-Verification Sensor & Hard Verification Gate (up to 2 blocks, no verbal escape hatch)
          if (codeFilesModified && !verifiedAfterEdit && verificationNudgeCount < 2 && (stepLimit === 0 || step < stepLimit) && this.config.permissionMode !== "plan") {
            if (this.runAutoVerificationSensor && verificationNudgeCount === 0) {
              try {
                const sensor = await this.runAutoVerificationSensor([...modifiedCodePaths], abortSignal);
                if (sensor.ran && sensor.passed) {
                  verifiedAfterEdit = true; empiricalPassed = true;
                  verificationEvidence.push(makeCommandEvidence(sensor.command ?? "verify", 0, sensor.output ?? "passed"));
                  this.eventBus.emit({ type: "system_notice", level: "info", message: `自动验证通过（${sensor.command}），未消耗额外模型轮次。` });
                } else if (sensor.ran && !sensor.passed) {
                  verificationNudgeCount += 1; transitions.push("verification_gate");
                  await session.appendMessageAsync({ role: "user", content: `<system-reminder>Auto-verification sensor FAILED (${sensor.command}):\n${(sensor.output ?? "").slice(0, 1500)}\nFix the failure above and re-verify before giving your final answer.</system-reminder>` });
                  this.eventBus.emit({ type: "system_notice", level: "warn", message: `自动验证未通过（${sensor.command}），已将报错反馈给模型修复。` });
                  continue;
                }
              } catch (error) {
                if (error instanceof SessionWriteError) throw error;
              }
            }
            if (!verifiedAfterEdit) {
              verificationNudgeCount += 1;
              transitions.push("verification_gate");
              await session.appendMessageAsync({ role: "user", content: buildHardVerificationGateReminder(verificationNudgeCount, [...modifiedCodePaths], this.config.verifyCommands) });
              this.eventBus.emit({ type: "system_notice", level: "info", message: `Verification gate: (${verificationNudgeCount}/2) nudging agent to execute real verification before finishing.` });
              continue;
            }
          } else if (codeFilesModified && !verifiedAfterEdit && verificationNudgeCount >= 2) {
            this.eventBus.emit({ type: "system_notice", level: "warn", message: "⚠️ 代码已修改，但连续 2 次门禁后仍未观测到实测验证通过，请人工复核改动。" });
          }

          if (codeFilesModified && verifiedAfterEdit && !uiBrowserGateNudged && (stepLimit === 0 || step < stepLimit) && this.config.permissionMode !== "plan" && stepResult.text.trim().length > 0 && !this.hasActiveBackgroundWork?.() && !isHandingBackToUser(stepResult.text) && needsUiBrowserVerification([...modifiedCodePaths], uiBrowserVerified)) {
            uiBrowserGateNudged = true; transitions.push("verification_gate");
            await session.appendMessageAsync({ role: "user", content: buildUiBrowserGateReminder([...modifiedCodePaths]) });
            this.eventBus.emit({ type: "system_notice", level: "info", message: "UI Browser Gate: 前端界面尚未经过真实无头浏览器截图与死按钮验收，正在触发独立浏览器核验。" });
            continue;
          }

          // 3d. Plan Completion Gate: prevent premature finish while tracked tasks remain pending/in_progress
          if (
            this.getPlanStatus &&
            !planCompletionNudged &&
            (stepLimit === 0 || step < stepLimit) &&
            this.config.permissionMode !== "plan" &&
            stepResult.text.trim().length > 0
          ) {
            const planStatus = this.getPlanStatus();
            if (planStatus && planStatus.incompleteCount > 0) {
              if (this.hasActiveBackgroundWork?.()) {
                // Background subagents are actively working: let the main turn end cleanly instead of busy-polling
                this.eventBus.emit({
                  type: "system_notice",
                  level: "info",
                  message: `后台子代理仍在运行，暂停催促剩余 ${planStatus.incompleteCount} 项计划任务，待后台回报后继续推进。`,
                });
              } else if (isHandingBackToUser(stepResult.text)) {
                // Assistant is intentionally asking the user a question, checking in, or reporting a blocker — let it hand back cleanly
              } else {
                planCompletionNudged = true;
                transitions.push("plan_completion_gate");
                await session.appendMessageAsync({
                  role: "user",
                  content: `<system-reminder>Plan Completion Gate: You are about to finish while ${planStatus.incompleteCount} task(s) in your plan are still incomplete:\n${planStatus.incompleteSummary}\nIf you meant to pause for user confirmation or report a blocker, state the question/blocker clearly. Otherwise, continue implementing and mark finished tasks via task_update(status="done") or remove obsolete items with task_update(status="deleted").</system-reminder>`,
                });
                this.eventBus.emit({
                  type: "system_notice",
                  level: "info",
                  message: `计划检查：仍有 ${planStatus.incompleteCount} 项任务未完成，已提醒模型继续推进或更新计划。`,
                });
                continue;
              }
            }
          }

          // 3e. Independent Read-Only Verifier Gate (when config.autoVerify is enabled on code edits)
          if (
            this.config.autoVerify &&
            this.runIndependentVerifier &&
            !verifierGateRan &&
            !abortSignal.aborted &&
            (stepLimit === 0 || step < stepLimit) &&
            this.config.permissionMode !== "plan" &&
            modifiedCodePaths.size >= 1
          ) {
            verifierGateRan = true;
            try {
              this.eventBus.emit({
                type: "system_notice",
                level: "info",
                message: `独立只读 Verifier 正在核查 ${modifiedCodePaths.size} 个改动文件...`,
              });
              const verdict = await this.runIndependentVerifier(userText, [...modifiedCodePaths], stepResult.text, abortSignal);
              const verdictState = (verdict as { state?: VerificationState }).state;
              const verdictEv = (verdict as { evidence?: VerificationEvidence[] }).evidence;
              if (Array.isArray(verdictEv)) verificationEvidence.push(...verdictEv);
              if (!verdict.passed) {
                verifierState = verdictState ?? "blocked";
                transitions.push("independent_verifier_gate");
                if (verifierState === "unavailable" || verifierState === "aborted") {
                  this.eventBus.emit({ type: "system_notice", level: "warn", message: `独立验收不可用（${verdict.summary}），未通过独立验收。` });
                } else {
                  const issueList = (verdict.blockingIssues.length > 0 ? verdict.blockingIssues : [verdict.summary]).map((iss) => `- ${iss}`).join("\n");
                  await session.appendMessageAsync({ role: "user", content: `<system-reminder>Independent Verifier Gate FAILED (${verdict.summary}):\n${issueList}\nFix all blocking issues above and re-verify before giving your final answer.</system-reminder>` });
                  this.eventBus.emit({ type: "system_notice", level: "warn", message: `独立验收发现 ${verdict.blockingIssues.length} 项阻断问题：${verdict.summary}` });
                  continue;
                }
              } else {
                verifierState = verdictState ?? "review_passed";
                this.eventBus.emit({ type: "system_notice", level: "info", message: `独立验收通过：${verdict.summary}` });
              }
            } catch (error) {
              if (error instanceof SessionWriteError) throw error;
              const errMsg = error instanceof Error ? error.message : String(error);
              verifierState = abortSignal.aborted ? "aborted" : "unavailable";
              this.eventBus.emit({ type: "system_notice", level: "warn", message: `独立验收未能执行（${errMsg.slice(0, 180)}），本次改动尚未通过独立验收（状态：${verifierState}）。` });
              transitions.push("independent_verifier_gate");
            }
          }

          // 3f. Stop Hook Gate (in-loop, guarded by stopHookActive to prevent infinite loops)
          // Note: deliberately do NOT reset emergencyCompacted here to prevent compact->error->stop_hook spirals.
          if (this.onBeforeStop && !stopHookActive && !abortSignal.aborted && (stepLimit === 0 || step < stepLimit)) {
            try {
              const stopRes = await this.onBeforeStop(stepResult.text, false, {
                stopHookActive,
                abortSignal,
              });
              for (const warning of stopRes?.warnings ?? []) {
                this.eventBus.emit({
                  type: "system_notice",
                  level: "warn",
                  message: warning,
                });
              }
              if (abortSignal.aborted) {
                aborted = true;
                finalText = stepResult.text;
                break;
              }
              if (stopRes?.preventContinuation) {
                if (stopRes.stopReason) {
                  this.eventBus.emit({
                    type: "system_notice",
                    level: "info",
                    message: `Stop Hook 结束了当前回合：${stopRes.stopReason}`,
                  });
                }
                finalText = stepResult.text;
                break;
              }
              const blockReason =
                stopRes?.blockingReasons && stopRes.blockingReasons.length > 0
                  ? stopRes.blockingReasons.join("\n")
                  : stopRes?.reason;
              if (stopRes?.block && blockReason) {
                stopHookActive = true;
                maxOutputTokensRecoveryCount = 0;
                transitions.push("stop_hook_blocking");
                await session.appendMessageAsync({
                  role: "user",
                  content: `<system-reminder>Stop Hook Blocked Completion:\n${blockReason}\nAddress the issue above before finishing.</system-reminder>`,
                });
                this.eventBus.emit({
                  type: "system_notice",
                  level: "warn",
                  message: `Stop Hook 要求继续执行：${blockReason}`,
                });
                continue;
              }
            } catch (hookErr) {
              if (hookErr instanceof SessionWriteError) throw hookErr;
              const msg = hookErr instanceof Error ? hookErr.message : String(hookErr);
              this.eventBus.emit({
                type: "system_notice",
                level: "warn",
                message: `Stop Hook 执行失败：${msg}`,
              });
            }
          }

          // 3g. Optional Turn Token Budget Gate with diminishing-returns circuit breaker
          if (
            this.config.turnTokenBudget &&
            this.config.turnTokenBudget > 0 &&
            !abortSignal.aborted &&
            (stepLimit === 0 || step < stepLimit) &&
            this.config.permissionMode !== "plan" &&
            !this.hasActiveBackgroundWork?.()
          ) {
            const budgetDecision = evaluateTurnTokenBudget(turnBudgetTracker, {
              budget: this.config.turnTokenBudget,
              usedTokens: turnCompletionTokens,
            });
            if (budgetDecision.action === "continue") {
              transitions.push("token_budget_continuation");
              await session.appendMessageAsync({
                role: "user",
                content: `<system-reminder>${budgetDecision.nudgeMessage}</system-reminder>`,
              });
              this.eventBus.emit({
                type: "system_notice",
                level: "info",
                message: `任务预算进度 ${budgetDecision.pct}% (${budgetDecision.usedTokens.toLocaleString()}/${budgetDecision.budget.toLocaleString()} tokens)，继续推进第 ${budgetDecision.continuationCount} 次深度续跑...`,
              });
              continue;
            }
            if (budgetDecision.summary?.diminishingReturns) {
              this.eventBus.emit({
                type: "system_notice",
                level: "info",
                message: `任务预算检测到连续低增量输出（收益递减熔断），在 ${budgetDecision.summary.pct}% 处自动收尾。`,
              });
            }
          }

          finalText = stepResult.text;
          break;
        }

        // 4. Dispatch ToolCallBatch (with per-call repeat-failure circuit breaker + StreamingToolExecutor)
        this.emitStatus("tool_running", step, built.estimatedTokens, activeModelOverride);
        const execToFinalize = activeStreamExec;
        activeStreamExec = undefined;

        const allowedCalls: ToolCall[] = [];
        const breakerResultsById = new Map<string, ToolResultBatch["results"][number]>();
        for (const tc of stepResult.toolCalls) {
          const callKey = computeSingleCallKey(tc);
          const priorFails = consecutiveCallFailures.get(callKey) ?? 0;
          if (priorFails >= REPEAT_FAILURE_CIRCUIT_BREAKER_THRESHOLD) {
            const msg =
              `CircuitBreaker: ${tc.name} with identical arguments already failed ${priorFails} times in a row. ` +
              `Execution skipped to prevent an infinite retry loop. Diagnose the root cause, inspect relevant files/output, and try a different approach.`;
            this.eventBus.emit({
              type: "tool_start",
              callId: tc.id,
              toolName: tc.name,
              args: tc.arguments,
            });
            this.eventBus.emit({
              type: "tool_end",
              callId: tc.id,
              toolName: tc.name,
              isError: true,
              summary: msg.slice(0, 120),
              output: msg,
              durationMs: 0,
            });
            breakerResultsById.set(tc.id, {
              callId: tc.id,
              toolName: tc.name,
              content: msg,
              isError: true,
              durationMs: 0,
            });
          } else {
            allowedCalls.push(tc);
          }
        }

        if (breakerResultsById.size > 0) {
          transitions.push("repeat_failure_circuit_breaker");
          this.eventBus.emit({
            type: "system_notice",
            level: "warn",
            message: `重复失败熔断器已拦截 ${breakerResultsById.size} 个连续失败的相同工具调用，强制模型切换策略。`,
          });
        }

        if (gitDirtyBaseline === undefined && allowedCalls.some((c) => resolveCanonicalToolName(c.name) === "run_shell")) {
          gitDirtyBaseline = snapshotGitDirtyFiles(this.config.workspaceRoot);
        }

        const executedBatch =
          allowedCalls.length === 0
            ? (execToFinalize?.discard(), { turnId, step, results: [] })
            : execToFinalize
              ? await execToFinalize.finalize(allowedCalls, turnId, step)
              : await this.toolPipeline.executeBatch({
                  turnId,
                  step,
                  calls: allowedCalls,
                  abortSignal,
                });

        const executedById = new Map(executedBatch.results.map((r) => [r.callId, r]));
        const mergedResults: ToolResultBatch["results"] = [];
        for (const tc of stepResult.toolCalls) {
          const r = breakerResultsById.get(tc.id) ?? executedById.get(tc.id);
          if (!r) continue;
          const callKey = computeSingleCallKey(tc);
          if (!breakerResultsById.has(tc.id)) {
            if (r.isError) {
              const nextFailCount = (consecutiveCallFailures.get(callKey) ?? 0) + 1;
              consecutiveCallFailures.set(callKey, nextFailCount);
              if (nextFailCount === REPEAT_FAILURE_CIRCUIT_BREAKER_THRESHOLD) {
                mergedResults.push({
                  ...r,
                  content: `${r.content}\n\n[RepeatFailureWarning: identical ${r.toolName} call failed ${nextFailCount} times in a row. Next identical retry will be blocked by circuit breaker — change strategy or inspect the underlying error first.]`,
                });
                continue;
              }
            } else {
              consecutiveCallFailures.delete(callKey);
            }
          }
          mergedResults.push(r);
        }
        const batchResult: ToolResultBatch = { turnId, step, results: mergedResults };

        // Enforce per-batch aggregate byte budget across parallel tool results before persisting
        const batchBudget = enforceBatchToolResultBudget(
          batchResult.results,
          session.outputsDir,
          { maxBatchBytes: Math.max(this.config.toolOutputMaxBytes * 3, 48_000) },
        );
        const resultsToPersist = batchBudget.results;
        if (batchBudget.trimmedCount > 0) {
          this.eventBus.emit({
            type: "system_notice",
            level: "info",
            message: `本步并行工具结果总计 ${batchBudget.originalTotalBytes.toLocaleString()} bytes，已按聚合预算压缩 ${batchBudget.trimmedCount} 项至 ${batchBudget.finalTotalBytes.toLocaleString()} bytes（完整日志已落盘）。`,
          });
        }

        // Persist all ToolResult messages strictly matched by toolCallId
        const answeredIds = new Set<string>();
        const callById = new Map(stepResult.toolCalls.map((tc) => [tc.id, tc]));
        const hoistedImages: ImageAttachment[] = [];
        const hoistedImageSources: string[] = [];
        await session.appendToolResultsAsync(resultsToPersist.map(res => ({
          role: "tool", toolCallId: res.callId, toolName: res.toolName,
          content: res.content, isError: res.isError, truncatedRef: res.truncatedRef,
          durationMs: res.durationMs, diff: res.diff,
        })));
        for (const res of resultsToPersist) {
          answeredIds.add(res.callId);
          if (res.images && res.images.length > 0 && hoistedImages.length < 4) {
            for (const img of res.images) {
              if (hoistedImages.length >= 4) break;
              hoistedImages.push(img);
              hoistedImageSources.push(`${res.toolName}(${res.callId})`);
            }
          }

          // Track code edits & verification sensor signals (normalize aliases so Bash/Edit work identically)
          const tc = callById.get(res.callId);
          const rawArgs = (tc?.arguments && typeof tc.arguments === "object" ? tc.arguments : {}) as Record<string, unknown>;
          const args = normalizeToolArguments(res.toolName, rawArgs);
          if (!res.isError && (res.toolName === "edit_file" || res.toolName === "write_file")) {
            const p = String(args.path ?? "");
            if (isTrackedCodeFilePath(p)) {
              codeFilesModified = true;
              if (p) modifiedCodePaths.add(p);
              verifiedAfterEdit = false;
              if (isFrontendUiFilePath(p)) uiBrowserVerified = false;
              verificationNudgeCount = 0;
            }
          } else if (isVerificationToolResult(res.toolName, args, Boolean(res.isError))) {
            verifiedAfterEdit = true;
            if (res.toolName === "run_shell" || res.toolName === "web_smoke_check" || res.toolName === "web_browser_snapshot" || res.toolName === "web_browser_act") {
              empiricalPassed = true;
              verificationEvidence.push(makeCommandEvidence(res.toolName === "run_shell" ? String(args.command ?? "run_shell") : res.toolName, 0, (res.content || "passed").slice(0, 180)));
            }
            if (isBrowserVerificationTool(res.toolName, args, Boolean(res.isError))) uiBrowserVerified = true;
          } else if (res.toolName === "run_shell" && !res.isError && gitDirtyBaseline !== undefined) {
            const shellDiff = detectShellCodeEdits(this.config.workspaceRoot, gitDirtyBaseline);
            gitDirtyBaseline = shellDiff.nextSnapshot;
            if (shellDiff.changedPaths.length > 0) {
              codeFilesModified = true;
              for (const cp of shellDiff.changedPaths) modifiedCodePaths.add(cp);
              verifiedAfterEdit = false;
              verificationNudgeCount = 0;
            }
          }

          // Record failed tool attempts into Failure Ledger (preserved across compactions)
          if (res.isError) {
            const firstErrLine = (res.content || "error").split(/\r?\n/)[0]?.trim().slice(0, 120) ?? "error";
            const argHint =
              typeof args.command === "string"
                ? ` (${args.command.slice(0, 48)})`
                : typeof args.path === "string"
                  ? ` (${args.path.slice(0, 48)})`
                  : "";
            this.contextManager.recordFailure(session.sessionId, `${res.toolName}${argHint}: ${firstErrLine}`);
          }
        }

        // Safety net: if aborted mid-batch, ensure every tool_call has a matching tool_result
        const missingCalls = stepResult.toolCalls.filter((tc) => !answeredIds.has(tc.id));
        if (missingCalls.length > 0) {
          await this.persistSyntheticAbortedResults(session, missingCalls);
        }

        // Multimodal tool image hoisting: strictly AFTER all role="tool" results so provider tool-pair invariants stay valid
        if (hoistedImages.length > 0 && !abortSignal.aborted) {
          await session.appendMessageAsync({
            role: "user",
            content: `<tool-image-attachment>\nAttached ${hoistedImages.length} image(s) produced by tool call(s): ${hoistedImageSources.join(", ")}. Inspect the image(s) directly before answering.\n</tool-image-attachment>`,
            images: hoistedImages,
          });
        }

        if (abortSignal.aborted) {
          aborted = true;
          break;
        }

        // 5. Soft Doom-Loop detection (exact repeat 3x OR oscillating same-tool failure 4x)
        const batchSig = this.computeBatchSignature(stepResult.toolCalls, batchResult);
        recentCallSignatures.push(batchSig);
        if (recentCallSignatures.length > 6) recentCallSignatures.shift();

        const failedToolKey = this.computeFailedToolKey(stepResult.toolCalls, batchResult);
        if (failedToolKey) {
          recentErrorTools.push(failedToolKey);
          if (recentErrorTools.length > 6) recentErrorTools.shift();
        } else {
          recentErrorTools.length = 0;
        }

        const oscillatingFail =
          recentErrorTools.length >= 4 &&
          recentErrorTools.slice(-4).every((k) => k === recentErrorTools[recentErrorTools.length - 1]);

        if (this.isDoomLoop(recentCallSignatures) || oscillatingFail) {
          if (!doomLoopWarned) {
            doomLoopWarned = true;
            transitions.push("doom_loop_reflect");
            await session.appendMessageAsync({
              role: "user",
              content: oscillatingFail
                ? "<system-reminder>The same tool has failed 4 consecutive steps with slightly varying arguments. Stop guessing, re-read the relevant files or command error output carefully, and switch strategy or ask the user for clarification.</system-reminder>"
                : "<system-reminder>You have repeated the exact same failing tool call multiple times. Stop repeating it, diagnose the root cause, and try a different approach or ask the user for help.</system-reminder>",
            });
            this.eventBus.emit({
              type: "system_notice",
              level: "warn",
              message: oscillatingFail
                ? "检测到工具连续震荡报错，已注入反思提示强制切换策略。"
                : "检测到重复失败调用（死循环风险），已注入反思提示。",
            });
            recentErrorTools.length = 0;
          } else {
            const decision = await this.eventBus.requestContinue(
              "再次检测到重复失败的工具调用（可能陷入死循环），是否仍要继续？",
              step,
              abortSignal,
            );
            if (!decision.continueRunning) {
              aborted = true;
              break;
            }
            recentCallSignatures.length = 0;
            recentErrorTools.length = 0;
            doomLoopWarned = false;
          }
        }
        // Forward tool turn completed: reset per-step recovery budgets for the next LLM iteration
        emergencyCompacted = false;
        maxOutputTokensRecoveryCount = 0;
        emptyRetryCount = 0;
        transitions.push("tool_results");
      } finally {
        activeStreamExec?.discard();
      }
    }

    this.emitStatus("idle", step, lastContextTokens, activeModelOverride);
    const finalVerificationState = deriveTurnVerificationState({
      codeFilesModified,
      aborted,
      empiricalPassed,
      reminderExhausted: codeFilesModified && !verifiedAfterEdit && verificationNudgeCount >= 2,
      verifierState,
    });
    this.eventBus.emit({ type: "turn_end", turnId, finalText, usage: this.getCumulativeUsage(), aborted, verificationState: finalVerificationState, verificationEvidence });
    return { finalText, aborted, usage: this.getCumulativeUsage(), transitions, usedFallbackModel, verificationState: finalVerificationState, verificationEvidence };
  }

  private persistSyntheticAbortedResults(session: SessionStore, calls: ToolCall[]): Promise<void> {
    return session.appendToolResultsAsync(calls.map(tc => ({
      role: "tool" as const,
      toolCallId: tc.id,
      toolName: tc.name,
      content: "Interrupted by user before tool execution completed.",
      isError: true,
    })));
  }

  private computeBatchSignature(calls: ToolCall[], results: ToolResultBatch): string {
    const anyErr = results.results.some((r) => r.isError);
    if (!anyErr) return `ok_${Date.now()}`;
    const raw = calls.map((c) => `${c.name}:${JSON.stringify(c.arguments)}`).join("|");
    return "err_" + crypto.createHash("sha1").update(raw).digest("hex").slice(0, 12);
  }

  private computeFailedToolKey(calls: ToolCall[], results: ToolResultBatch): string | null {
    const failed = results.results.filter((r) => r.isError);
    if (failed.length === 0) return null;
    const names = [...new Set(failed.map((r) => r.toolName))].sort();
    return names.join("+");
  }

  private isDoomLoop(sigs: string[]): boolean {
    if (sigs.length < 3) return false;
    const last = sigs[sigs.length - 1];
    if (!last.startsWith("err_")) return false;
    return sigs[sigs.length - 2] === last && sigs[sigs.length - 3] === last;
  }

  private accumulateUsage(delta: TokenUsage): void {
    this.totalUsage.promptTokens += delta.promptTokens; this.totalUsage.completionTokens += delta.completionTokens;
    this.totalUsage.totalTokens += delta.totalTokens;
    this.totalUsage.cachedTokens = (this.totalUsage.cachedTokens ?? 0) + (delta.cachedTokens ?? 0);
    if (delta.totalTokens > 0) this.eventBus.emit({ type: "step_usage", usage: delta, cumulative: { ...this.totalUsage } });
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
