import type {
  DanCoderConfig,
  VerificationEvidence,
  VerificationState,
} from "../contracts/types.js";
import type { AgentEventBus } from "./eventBus.js";
import type { SessionStore } from "./sessionStore.js";
import { SessionWriteError } from "./sessionWrites.js";
import { isMaxOutputTokensFinish } from "./llmProvider.js";
import { sleepWithAbort } from "./reactRecovery.js";
import { evaluateTurnTokenBudget, type TurnBudgetTracker } from "./tokenBudget.js";
import { buildDeliverableQualityReminder, inspectDocumentDeliverables } from "./deliverableQualityGate.js";
import { getCurrentEpochEvidence, makeCommandEvidence, parseVerificationFailureMeta } from "./verificationEvidence.js";
import {
  buildHardVerificationGateReminder,
  buildUiBrowserGateReminder,
  isGenuineHandbackToUser,
  needsUiBrowserVerification,
} from "./verificationGates.js";
import {
  MAX_OUTPUT_TOKENS_RECOVERY_LIMIT,
  type ActivePlanStatus,
  type LoopTransitionReason,
} from "./reactLoopHelpers.js";

export interface StopGateMutableState {
  maxOutputTokensRecoveryCount: number;
  emptyRetryCount: number;
  activeModelOverride?: string;
  usedFallbackModel?: string;
  codeFilesModified: boolean;
  editEpoch: number;
  modifiedCodePaths: Set<string>;
  modifiedDocPaths: Set<string>;
  usedWebResearch: boolean;
  docQualityNudged: boolean;
  verifiedAfterEdit: boolean;
  uiBrowserVerified: boolean;
  empiricalPassed: boolean;
  verificationNudgeCount: number;
  uiBrowserGateNudged: boolean;
  verifierState?: VerificationState;
  verificationEvidence: VerificationEvidence[];
  planCompletionNudged: boolean;
  verifierGateRan: boolean;
  stopHookActive: boolean;
  turnCompletionTokens: number;
  turnBudgetTracker: TurnBudgetTracker;
  transitions: LoopTransitionReason[];
}

export interface StopGateDeps {
  config: DanCoderConfig;
  eventBus: AgentEventBus;
  runAutoVerificationSensor?: (
    modifiedPaths: string[],
    abortSignal?: AbortSignal,
  ) => Promise<{ ran: boolean; command?: string; passed: boolean; exitCode?: number; timedOut?: boolean; output?: string }>;
  getPlanStatus?: () => ActivePlanStatus | null;
  onBeforeStop?: (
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
  }>;
  runIndependentVerifier?: (
    userGoal: string,
    modifiedPaths: string[],
    finalText: string,
    abortSignal?: AbortSignal,
    turnEvidence?: VerificationEvidence[],
  ) => Promise<{ passed: boolean; summary: string; blockingIssues: string[] }>;
  hasActiveBackgroundWork?: () => boolean;
  disableExitVerificationGates?: boolean;
}

export type StopGateDecision =
  | { action: "continue"; decrementStep?: boolean }
  | { action: "break"; finalText: string; aborted?: boolean };

/**
 * Evaluates Steps 3a–3g when an LLM turn completes with zero tool calls:
 * max-output continuation, empty retry/fallback, auto-verify sensor & hard verification gate,
 * UI browser gate, plan completion gate, independent fail-closed verifier gate,
 * stop hook gate, and turn token budget gate.
 */
export async function runPostReplyStopGates(params: {
  deps: StopGateDeps;
  state: StopGateMutableState;
  session: SessionStore;
  userText: string;
  stepText: string;
  stepThinking: string;
  finishReason?: string;
  streamedAnyToUI: boolean;
  step: number;
  stepLimit: number;
  abortSignal: AbortSignal;
}): Promise<StopGateDecision> {
  const { deps, state, session, userText, stepText, stepThinking, finishReason, streamedAnyToUI, step, stepLimit, abortSignal } = params;
  const { config, eventBus } = deps;

  // 3a. Max-Output-Tokens Auto-Continuation Recovery (up to 3 attempts)
  if (
    isMaxOutputTokensFinish(finishReason) &&
    state.maxOutputTokensRecoveryCount < MAX_OUTPUT_TOKENS_RECOVERY_LIMIT &&
    !abortSignal.aborted &&
    (stepLimit === 0 || step < stepLimit)
  ) {
    state.maxOutputTokensRecoveryCount += 1;
    state.transitions.push("max_output_tokens_recovery");
    await session.appendMessageAsync({
      role: "user",
      content:
        "<system-reminder>Output token limit reached mid-response. Continue directly from where you were cut off—no apology, no recap. Break any remaining file edits or tool calls into smaller steps.</system-reminder>",
    });
    eventBus.emit({
      type: "system_notice",
      level: "info",
      message: `单次输出达到上限，正在自动续写 (${state.maxOutputTokensRecoveryCount}/${MAX_OUTPUT_TOKENS_RECOVERY_LIMIT})...`,
    });
    return { action: "continue" };
  }

  // 3b. Empty 0-token response silent retry (up to 2 attempts with backoff, then optional fallbackModel)
  if (!stepText.trim() && !stepThinking.trim()) {
    if (state.emptyRetryCount < 2 && !abortSignal.aborted) {
      state.emptyRetryCount += 1;
      state.transitions.push("empty_response_retry");
      if (streamedAnyToUI) {
        eventBus.emit({ type: "stream_reset", reason: "empty_retry" });
      }
      await sleepWithAbort(state.emptyRetryCount === 1 ? 800 : 2000, abortSignal);
      return { action: "continue", decrementStep: true };
    }
    const candidateFallback = (config.fallbackModel ?? "").trim();
    const currentEffectiveModel = state.activeModelOverride ?? config.model;
    if (
      candidateFallback &&
      candidateFallback !== currentEffectiveModel &&
      !state.usedFallbackModel &&
      !abortSignal.aborted
    ) {
      state.activeModelOverride = candidateFallback;
      state.usedFallbackModel = candidateFallback;
      state.emptyRetryCount = 0;
      state.transitions.push("model_fallback_retry");
      if (streamedAnyToUI) {
        eventBus.emit({ type: "stream_reset", reason: "model_fallback" });
      }
      await sleepWithAbort(600, abortSignal);
      return { action: "continue", decrementStep: true };
    }
    const emptyMsg = "上游模型返回了空响应（0 token），可能是中转站分组不可用、限流或连接中断，请检查渠道后重试。";
    await session.appendNoticeAsync(emptyMsg, true);
    eventBus.emit({ type: "error", message: emptyMsg, recoverable: true });
    return { action: "break", finalText: "" };
  }

  // 3c. Deterministic Auto-Verification Sensor & Hard Verification Gate (up to 2 blocks; deferred while background subagents are active or inside partial worktree slices)
  const bgActive = Boolean(deps.hasActiveBackgroundWork?.());
  const skipExitVerifyGates = Boolean(deps.disableExitVerificationGates);
  if (
    !skipExitVerifyGates &&
    !bgActive &&
    state.codeFilesModified &&
    !state.verifiedAfterEdit &&
    state.verificationNudgeCount < 2 &&
    (stepLimit === 0 || step < stepLimit) &&
    config.permissionMode !== "plan"
  ) {
    if (deps.runAutoVerificationSensor && state.verificationNudgeCount === 0) {
      try {
        const sensor = await deps.runAutoVerificationSensor([...state.modifiedCodePaths], abortSignal);
        if (sensor.ran && sensor.passed) {
          state.verifiedAfterEdit = true;
          state.empiricalPassed = true;
          state.verificationEvidence.push(
            makeCommandEvidence(sensor.command ?? "verify", 0, sensor.output ?? "passed", { editEpoch: state.editEpoch }),
          );
          eventBus.emit({ type: "system_notice", level: "info", message: `自动验证通过（${sensor.command}），未消耗额外模型轮次。` });
        } else if (sensor.ran && !sensor.passed) {
          const fallbackMeta = parseVerificationFailureMeta(sensor.output ?? "");
          const timedOut = typeof sensor.timedOut === "boolean" ? sensor.timedOut : fallbackMeta.timedOut;
          const exitCode =
            typeof sensor.exitCode === "number" && sensor.exitCode !== 0
              ? sensor.exitCode
              : timedOut
                ? 124
                : fallbackMeta.exitCode;
          state.empiricalPassed = false;
          state.verificationEvidence.push(
            makeCommandEvidence(sensor.command ?? "verify", exitCode, sensor.output ?? "failed", {
              timedOut,
              editEpoch: state.editEpoch,
            }),
          );
          state.verificationNudgeCount += 1;
          state.transitions.push("verification_gate");
          await session.appendMessageAsync({
            role: "user",
            content: `<system-reminder>Auto-verification sensor FAILED (${sensor.command}):\n${(sensor.output ?? "").slice(0, 1500)}\nFix the failure above and re-verify before giving your final answer.</system-reminder>`,
          });
          eventBus.emit({ type: "system_notice", level: "warn", message: `自动验证未通过（${sensor.command}），已将报错反馈给模型修复。` });
          return { action: "continue" };
        }
      } catch (error) {
        if (error instanceof SessionWriteError) throw error;
      }
    }
    if (!state.verifiedAfterEdit) {
      state.verificationNudgeCount += 1;
      state.transitions.push("verification_gate");
      await session.appendMessageAsync({
        role: "user",
        content: buildHardVerificationGateReminder(state.verificationNudgeCount, [...state.modifiedCodePaths], config.verifyCommands),
      });
      eventBus.emit({ type: "system_notice", level: "info", message: `Verification gate: (${state.verificationNudgeCount}/2) nudging agent to execute real verification before finishing.` });
      return { action: "continue" };
    }
  } else if (state.codeFilesModified && !state.verifiedAfterEdit && state.verificationNudgeCount >= 2) {
    eventBus.emit({ type: "system_notice", level: "warn", message: "⚠️ 代码已修改，但连续 2 次门禁后仍未观测到实测验证通过，请人工复核改动。" });
  }

  // 3c-unified. Coalesced Exit Quality Gate (UI Browser + Document Deliverable Depth + Plan Completion)
  // Evaluates all applicable post-verify exit checks in one pass and merges any triggered reminders
  // into a single combined self-audit prompt so mixed code+doc turns never get interrupted 3 times in a row.
  if (
    (stepLimit === 0 || step < stepLimit) &&
    config.permissionMode !== "plan" &&
    stepText.trim().length > 0 &&
    !isGenuineHandbackToUser(stepText)
  ) {
    const coalescedReminders: string[] = [];
    const coalescedNotices: string[] = [];

    if (
      !skipExitVerifyGates &&
      !bgActive &&
      state.codeFilesModified &&
      state.verifiedAfterEdit &&
      !state.uiBrowserGateNudged &&
      needsUiBrowserVerification([...state.modifiedCodePaths], state.uiBrowserVerified)
    ) {
      state.uiBrowserGateNudged = true;
      state.transitions.push("verification_gate");
      coalescedReminders.push(buildUiBrowserGateReminder([...state.modifiedCodePaths]));
      coalescedNotices.push("UI 无头浏览器死按钮与截图验收");
    }

    if (!bgActive && state.modifiedDocPaths.size > 0 && !state.docQualityNudged) {
      const docAudit = inspectDocumentDeliverables({
        workspaceRoot: config.workspaceRoot,
        modifiedDocPaths: [...state.modifiedDocPaths],
        userGoal: userText,
        usedWebResearch: state.usedWebResearch,
      });
      if (docAudit.applicable && !docAudit.passed) {
        state.docQualityNudged = true;
        state.transitions.push("deliverable_quality_gate");
        coalescedReminders.push(buildDeliverableQualityReminder(docAudit));
        coalescedNotices.push(`文档深度缺口 ${docAudit.issues.length} 项 (${docAudit.issues.map((i) => i.code).join(", ")})`);
      }
    }

    if (deps.getPlanStatus && !state.planCompletionNudged) {
      const planStatus = deps.getPlanStatus();
      if (planStatus && planStatus.incompleteCount > 0) {
        if (bgActive) {
          eventBus.emit({
            type: "system_notice",
            level: "info",
            message: `后台子代理仍在运行，暂停催促剩余 ${planStatus.incompleteCount} 项计划任务，待后台回报后继续推进。`,
          });
        } else {
          state.planCompletionNudged = true;
          state.transitions.push("plan_completion_gate");
          coalescedReminders.push(
            `<system-reminder>Plan Completion Gate: You are about to finish while ${planStatus.incompleteCount} task(s) in your plan are still incomplete:\n${planStatus.incompleteSummary}\nIf you meant to pause for user confirmation or report a blocker, state the question/blocker clearly. Otherwise, continue implementing and mark finished tasks via task_update(status="done") or remove obsolete items with task_update(status="deleted").</system-reminder>`,
          );
          coalescedNotices.push(`剩余 ${planStatus.incompleteCount} 项未完成计划任务`);
        }
      }
    }

    if (coalescedReminders.length > 0) {
      await session.appendMessageAsync({
        role: "user",
        content: coalescedReminders.join("\n\n"),
      });
      eventBus.emit({
        type: "system_notice",
        level: "info",
        message: `统一收尾门禁：检测到 ${coalescedNotices.join(" + ")}，已合并为单次返工清单。`,
      });
      return { action: "continue" };
    }
  }

  // 3e. Independent Read-Only Verifier Gate (fail-closed; deferred while background subagents are active)
  if (
    !bgActive &&
    config.autoVerify &&
    deps.runIndependentVerifier &&
    !state.verifierGateRan &&
    !abortSignal.aborted &&
    (stepLimit === 0 || step < stepLimit) &&
    config.permissionMode !== "plan" &&
    state.modifiedCodePaths.size >= 1
  ) {
    state.verifierGateRan = true;
    try {
      eventBus.emit({ type: "system_notice", level: "info", message: `独立只读 Verifier 正在核查 ${state.modifiedCodePaths.size} 个改动文件...` });
      const verdict = await deps.runIndependentVerifier(
        userText,
        [...state.modifiedCodePaths],
        stepText,
        abortSignal,
        getCurrentEpochEvidence(state.verificationEvidence, state.editEpoch),
      );
      const verdictState = (verdict as { state?: VerificationState }).state;
      const verdictEv = (verdict as { evidence?: VerificationEvidence[] }).evidence;
      if (Array.isArray(verdictEv)) {
        state.verificationEvidence.push(
          ...verdictEv.map((ev) => (ev.editEpoch === undefined ? { ...ev, editEpoch: state.editEpoch } : ev)),
        );
      }
      if (!verdict.passed) {
        state.verifierState = verdictState ?? "blocked";
        state.transitions.push("independent_verifier_gate");
        if (state.verifierState === "unavailable" || state.verifierState === "aborted") {
          eventBus.emit({ type: "system_notice", level: "warn", message: `独立验收不可用（${verdict.summary}），未通过独立验收。` });
        } else {
          const issueList = (verdict.blockingIssues.length > 0 ? verdict.blockingIssues : [verdict.summary]).map((iss) => `- ${iss}`).join("\n");
          await session.appendMessageAsync({
            role: "user",
            content: `<system-reminder>Independent Verifier Gate FAILED (${verdict.summary}):\n${issueList}\nFix all blocking issues above and re-verify before giving your final answer.</system-reminder>`,
          });
          eventBus.emit({ type: "system_notice", level: "warn", message: `独立验收发现 ${verdict.blockingIssues.length} 项阻断问题：${verdict.summary}` });
          return { action: "continue" };
        }
      } else {
        state.verifierState = verdictState ?? "review_passed";
        eventBus.emit({ type: "system_notice", level: "info", message: `独立验收通过：${verdict.summary}` });
      }
    } catch (error) {
      if (error instanceof SessionWriteError) throw error;
      const errMsg = error instanceof Error ? error.message : String(error);
      state.verifierState = abortSignal.aborted ? "aborted" : "unavailable";
      eventBus.emit({ type: "system_notice", level: "warn", message: `独立验收未能执行（${errMsg.slice(0, 180)}），本次改动尚未通过独立验收（状态：${state.verifierState}）。` });
      state.transitions.push("independent_verifier_gate");
    }
  }

  // 3f. Stop Hook Gate (in-loop, guarded by stopHookActive)
  if (deps.onBeforeStop && !state.stopHookActive && !abortSignal.aborted && (stepLimit === 0 || step < stepLimit)) {
    try {
      const stopRes = await deps.onBeforeStop(stepText, false, { stopHookActive: state.stopHookActive, abortSignal });
      for (const warning of stopRes?.warnings ?? []) {
        eventBus.emit({ type: "system_notice", level: "warn", message: warning });
      }
      if (abortSignal.aborted) {
        return { action: "break", finalText: stepText, aborted: true };
      }
      if (stopRes?.preventContinuation) {
        if (stopRes.stopReason) {
          eventBus.emit({ type: "system_notice", level: "info", message: `Stop Hook 结束了当前回合：${stopRes.stopReason}` });
        }
        return { action: "break", finalText: stepText };
      }
      const blockReason =
        stopRes?.blockingReasons && stopRes.blockingReasons.length > 0
          ? stopRes.blockingReasons.join("\n")
          : stopRes?.reason;
      if (stopRes?.block && blockReason) {
        state.stopHookActive = true;
        state.maxOutputTokensRecoveryCount = 0;
        state.transitions.push("stop_hook_blocking");
        await session.appendMessageAsync({
          role: "user",
          content: `<system-reminder>Stop Hook Blocked Completion:\n${blockReason}\nAddress the issue above before finishing.</system-reminder>`,
        });
        eventBus.emit({ type: "system_notice", level: "warn", message: `Stop Hook 要求继续执行：${blockReason}` });
        return { action: "continue" };
      }
    } catch (hookErr) {
      if (hookErr instanceof SessionWriteError) throw hookErr;
      const msg = hookErr instanceof Error ? hookErr.message : String(hookErr);
      eventBus.emit({ type: "system_notice", level: "warn", message: `Stop Hook 执行失败：${msg}` });
    }
  }

  // 3g. Optional Turn Token Budget Gate with diminishing-returns circuit breaker
  if (
    config.turnTokenBudget &&
    config.turnTokenBudget > 0 &&
    !abortSignal.aborted &&
    (stepLimit === 0 || step < stepLimit) &&
    config.permissionMode !== "plan" &&
    !deps.hasActiveBackgroundWork?.()
  ) {
    const budgetDecision = evaluateTurnTokenBudget(state.turnBudgetTracker, {
      budget: config.turnTokenBudget,
      usedTokens: state.turnCompletionTokens,
    });
    if (budgetDecision.action === "continue") {
      state.transitions.push("token_budget_continuation");
      await session.appendMessageAsync({ role: "user", content: `<system-reminder>${budgetDecision.nudgeMessage}</system-reminder>` });
      eventBus.emit({
        type: "system_notice",
        level: "info",
        message: `任务预算进度 ${budgetDecision.pct}% (${budgetDecision.usedTokens.toLocaleString()}/${budgetDecision.budget.toLocaleString()} tokens)，继续推进第 ${budgetDecision.continuationCount} 次深度续跑...`,
      });
      return { action: "continue" };
    }
    if (budgetDecision.summary?.diminishingReturns) {
      eventBus.emit({
        type: "system_notice",
        level: "info",
        message: `任务预算检测到连续低增量输出（收益递减熔断），在 ${budgetDecision.summary.pct}% 处自动收尾。`,
      });
    }
  }

  return { action: "break", finalText: stepText };
}
