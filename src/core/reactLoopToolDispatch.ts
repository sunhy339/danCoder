import type {
  DanCoderConfig,
  ImageAttachment,
  ToolCall,
  ToolResultBatch,
  VerificationEvidence,
  VerificationState,
} from "../contracts/types.js";
import type { AgentEventBus } from "./eventBus.js";
import type { ContextManager } from "./contextManager.js";
import type { SessionStore } from "./sessionStore.js";
import type { StreamingToolRunner } from "../tools/streamingToolExecutor.js";
import { enforceBatchToolResultBudget } from "../tools/outputGuard.js";
import { normalizeToolArguments, resolveCanonicalToolName } from "../tools/toolCallAdapter.js";
import { isTrackedDocumentDeliverablePath } from "./deliverableQualityGate.js";
import { makeCommandEvidence, parseVerificationFailureMeta } from "./verificationEvidence.js";
import {
  detectShellCodeEdits,
  isBrowserVerificationTool,
  isFrontendUiFilePath,
  isTrackedCodeFilePath,
  isVerificationToolResult,
  snapshotGitDirtyFiles,
} from "./verificationGates.js";
import {
  computeBatchSignature,
  computeFailedToolKey,
  computeSingleCallKey,
  isDoomLoop,
  persistSyntheticAbortedResults,
  REPEAT_FAILURE_CIRCUIT_BREAKER_THRESHOLD,
  type LoopTransitionReason,
  type ToolPipelineExecutor,
} from "./reactLoopHelpers.js";

export interface ToolDispatchState {
  consecutiveCallFailures: Map<string, number>;
  gitDirtyBaseline: Set<string> | null | undefined;
  codeFilesModified: boolean;
  editEpoch: number;
  modifiedCodePaths: Set<string>;
  modifiedDocPaths: Set<string>;
  usedWebResearch: boolean;
  verifiedAfterEdit: boolean;
  uiBrowserVerified: boolean;
  empiricalPassed: boolean;
  verifierState?: VerificationState;
  verificationNudgeCount: number;
  verificationEvidence: VerificationEvidence[];
  recentCallSignatures: string[];
  recentErrorTools: string[];
  doomLoopWarned: boolean;
  transitions: LoopTransitionReason[];
}

/**
 * Executes Steps 4 & 5 for a tool-calling assistant step:
 * per-call repeat-failure circuit breaker, streaming finalize/executeBatch,
 * aggregate byte budget, JSONL persistence, multimodal image hoisting,
 * code-edit / verification tracking, failure ledger, and soft doom-loop detection.
 */
export async function dispatchAndRecordToolBatch(params: {
  config: DanCoderConfig;
  contextManager: ContextManager;
  toolPipeline: ToolPipelineExecutor;
  eventBus: AgentEventBus;
  session: SessionStore;
  turnId: string;
  step: number;
  toolCalls: ToolCall[];
  execToFinalize?: StreamingToolRunner;
  abortSignal: AbortSignal;
  state: ToolDispatchState;
}): Promise<{ aborted: boolean }> {
  const { config, contextManager, toolPipeline, eventBus, session, turnId, step, toolCalls, execToFinalize, abortSignal, state } = params;

  const allowedCalls: ToolCall[] = [];
  const breakerResultsById = new Map<string, ToolResultBatch["results"][number]>();
  for (const tc of toolCalls) {
    const callKey = computeSingleCallKey(tc);
    const priorFails = state.consecutiveCallFailures.get(callKey) ?? 0;
    if (priorFails >= REPEAT_FAILURE_CIRCUIT_BREAKER_THRESHOLD) {
      const msg =
        `CircuitBreaker: ${tc.name} with identical arguments already failed ${priorFails} times in a row. ` +
        `Execution skipped to prevent an infinite retry loop. Diagnose the root cause, inspect relevant files/output, and try a different approach.`;
      eventBus.emit({ type: "tool_start", callId: tc.id, toolName: tc.name, args: tc.arguments });
      eventBus.emit({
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
    state.transitions.push("repeat_failure_circuit_breaker");
    eventBus.emit({
      type: "system_notice",
      level: "warn",
      message: `重复失败熔断器已拦截 ${breakerResultsById.size} 个连续失败的相同工具调用，强制模型切换策略。`,
    });
  }

  if (state.gitDirtyBaseline === undefined && allowedCalls.some((c) => resolveCanonicalToolName(c.name) === "run_shell")) {
    state.gitDirtyBaseline = snapshotGitDirtyFiles(config.workspaceRoot);
  }

  const executedBatch =
    allowedCalls.length === 0
      ? (execToFinalize?.discard(), { turnId, step, results: [] })
      : execToFinalize
        ? await execToFinalize.finalize(allowedCalls, turnId, step)
        : await toolPipeline.executeBatch({ turnId, step, calls: allowedCalls, abortSignal });

  const executedById = new Map(executedBatch.results.map((r) => [r.callId, r]));
  const mergedResults: ToolResultBatch["results"] = [];
  for (const tc of toolCalls) {
    const r = breakerResultsById.get(tc.id) ?? executedById.get(tc.id);
    if (!r) continue;
    const callKey = computeSingleCallKey(tc);
    if (!breakerResultsById.has(tc.id)) {
      if (r.isError) {
        const nextFailCount = (state.consecutiveCallFailures.get(callKey) ?? 0) + 1;
        state.consecutiveCallFailures.set(callKey, nextFailCount);
        if (nextFailCount === REPEAT_FAILURE_CIRCUIT_BREAKER_THRESHOLD) {
          mergedResults.push({
            ...r,
            content: `${r.content}\n\n[RepeatFailureWarning: identical ${r.toolName} call failed ${nextFailCount} times in a row. Next identical retry will be blocked by circuit breaker — change strategy or inspect the underlying error first.]`,
          });
          continue;
        }
      } else {
        state.consecutiveCallFailures.delete(callKey);
      }
    }
    mergedResults.push(r);
  }
  const batchResult: ToolResultBatch = { turnId, step, results: mergedResults };

  // Enforce per-batch aggregate byte budget across parallel tool results before persisting
  const batchBudget = enforceBatchToolResultBudget(
    batchResult.results,
    session.outputsDir,
    { maxBatchBytes: Math.max(config.toolOutputMaxBytes * 3, 48_000) },
  );
  const resultsToPersist = batchBudget.results;
  if (batchBudget.trimmedCount > 0) {
    eventBus.emit({
      type: "system_notice",
      level: "info",
      message: `本步并行工具结果总计 ${batchBudget.originalTotalBytes.toLocaleString()} bytes，已按聚合预算压缩 ${batchBudget.trimmedCount} 项至 ${batchBudget.finalTotalBytes.toLocaleString()} bytes（完整日志已落盘）。`,
    });
  }

  // Persist all ToolResult messages strictly matched by toolCallId
  const answeredIds = new Set<string>();
  const callById = new Map(toolCalls.map((tc) => [tc.id, tc]));
  const hoistedImages: ImageAttachment[] = [];
  const hoistedImageSources: string[] = [];
  await session.appendToolResultsAsync(resultsToPersist.map((res) => ({
    role: "tool",
    toolCallId: res.callId,
    toolName: res.toolName,
    content: res.content,
    isError: res.isError,
    truncatedRef: res.truncatedRef,
    durationMs: res.durationMs,
    diff: res.diff,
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

    const tc = callById.get(res.callId);
    const rawArgs = (tc?.arguments && typeof tc.arguments === "object" ? tc.arguments : {}) as Record<string, unknown>;
    const args = normalizeToolArguments(res.toolName, rawArgs);
    if (!res.isError && (res.toolName === "edit_file" || res.toolName === "write_file")) {
      const p = String(args.path ?? "");
      if (isTrackedDocumentDeliverablePath(p)) {
        state.modifiedDocPaths.add(p);
      }
      if (isTrackedCodeFilePath(p)) {
        state.codeFilesModified = true;
        state.editEpoch += 1;
        if (p) state.modifiedCodePaths.add(p);
        state.verifiedAfterEdit = false;
        state.empiricalPassed = false;
        state.verifierState = undefined;
        if (isFrontendUiFilePath(p)) state.uiBrowserVerified = false;
        state.verificationNudgeCount = 0;
        if (state.gitDirtyBaseline !== undefined) {
          state.gitDirtyBaseline = snapshotGitDirtyFiles(config.workspaceRoot);
        }
      }
    } else {
      if (!res.isError && (res.toolName === "web_search" || res.toolName === "web_fetch")) {
        state.usedWebResearch = true;
      }
      let shellMutatedCode = false;
      if (res.toolName === "run_shell" && state.gitDirtyBaseline !== undefined) {
        const shellDiff = detectShellCodeEdits(config.workspaceRoot, state.gitDirtyBaseline);
        state.gitDirtyBaseline = shellDiff.nextSnapshot;
        if (shellDiff.changedPaths.length > 0) {
          shellMutatedCode = true;
          state.codeFilesModified = true;
          state.editEpoch += 1;
          for (const cp of shellDiff.changedPaths) {
            state.modifiedCodePaths.add(cp);
            if (isFrontendUiFilePath(cp)) state.uiBrowserVerified = false;
          }
          state.verifiedAfterEdit = false;
          state.empiricalPassed = false;
          state.verifierState = undefined;
          state.verificationNudgeCount = 0;
        }
      }

      const verifyOpts = { configuredVerifyCommands: config.verifyCommands };
      if (!shellMutatedCode && isVerificationToolResult(res.toolName, args, Boolean(res.isError), verifyOpts)) {
        state.verifiedAfterEdit = true;
        if (
          res.toolName === "run_shell" ||
          res.toolName === "web_smoke_check" ||
          res.toolName === "web_browser_snapshot" ||
          res.toolName === "web_browser_act"
        ) {
          const exitCode = typeof res.exitCode === "number" ? res.exitCode : (res.timedOut ? 124 : 0);
          const timedOut = Boolean(res.timedOut);
          state.empiricalPassed = !timedOut && exitCode === 0;
          state.verificationEvidence.push(
            makeCommandEvidence(
              res.toolName === "run_shell" ? String(args.command ?? "run_shell") : res.toolName,
              exitCode,
              (res.content || "passed").slice(0, 180),
              { editEpoch: state.editEpoch, kind: res.toolName === "run_shell" ? "command" : "browser_smoke", timedOut },
            ),
          );
        }
        if (isBrowserVerificationTool(res.toolName, args, Boolean(res.isError))) state.uiBrowserVerified = true;
      } else if (res.isError && isVerificationToolResult(res.toolName, args, false, verifyOpts)) {
        if (
          res.toolName === "run_shell" ||
          res.toolName === "web_smoke_check" ||
          res.toolName === "web_browser_snapshot" ||
          res.toolName === "web_browser_act"
        ) {
          const fallbackMeta =
            typeof res.exitCode === "number" || typeof res.timedOut === "boolean"
              ? {
                  timedOut: Boolean(res.timedOut),
                  exitCode:
                    typeof res.exitCode === "number" && res.exitCode !== 0
                      ? res.exitCode
                      : res.timedOut
                        ? 124
                        : 1,
                }
              : parseVerificationFailureMeta(res.content);
          state.empiricalPassed = false;
          state.verifiedAfterEdit = false;
          state.verificationEvidence.push(
            makeCommandEvidence(
              res.toolName === "run_shell" ? String(args.command ?? "run_shell") : res.toolName,
              fallbackMeta.exitCode,
              (res.content || "failed").slice(0, 180),
              {
                timedOut: fallbackMeta.timedOut,
                editEpoch: state.editEpoch,
                kind: res.toolName === "run_shell" ? "command" : "browser_smoke",
              },
            ),
          );
        }
      }
    }

    if (res.isError) {
      const firstErrLine = (res.content || "error").split(/\r?\n/)[0]?.trim().slice(0, 120) ?? "error";
      const argHint =
        typeof args.command === "string"
          ? ` (${args.command.slice(0, 48)})`
          : typeof args.path === "string"
            ? ` (${args.path.slice(0, 48)})`
            : "";
      contextManager.recordFailure(session.sessionId, `${res.toolName}${argHint}: ${firstErrLine}`);
    }
  }

  // Safety net: if aborted mid-batch, ensure every tool_call has a matching tool_result
  const missingCalls = toolCalls.filter((tc) => !answeredIds.has(tc.id));
  if (missingCalls.length > 0) {
    await persistSyntheticAbortedResults(session, missingCalls);
  }

  // Multimodal tool image hoisting strictly AFTER all role="tool" results
  if (hoistedImages.length > 0 && !abortSignal.aborted) {
    await session.appendMessageAsync({
      role: "user",
      content: `<tool-image-attachment>\nAttached ${hoistedImages.length} image(s) produced by tool call(s): ${hoistedImageSources.join(", ")}. Inspect the image(s) directly before answering.\n</tool-image-attachment>`,
      images: hoistedImages,
    });
  }

  if (abortSignal.aborted) {
    await session.appendNoticeAsync("已停止", false);
    return { aborted: true };
  }

  // 5. Soft Doom-Loop detection (exact repeat 3x OR oscillating same-tool failure 4x)
  const batchSig = computeBatchSignature(toolCalls, batchResult);
  state.recentCallSignatures.push(batchSig);
  if (state.recentCallSignatures.length > 6) state.recentCallSignatures.shift();

  const failedToolKey = computeFailedToolKey(toolCalls, batchResult);
  if (failedToolKey) {
    state.recentErrorTools.push(failedToolKey);
    if (state.recentErrorTools.length > 6) state.recentErrorTools.shift();
  } else {
    state.recentErrorTools.length = 0;
  }

  const oscillatingFail =
    state.recentErrorTools.length >= 4 &&
    state.recentErrorTools.slice(-4).every((k) => k === state.recentErrorTools[state.recentErrorTools.length - 1]);

  if (isDoomLoop(state.recentCallSignatures) || oscillatingFail) {
    const isNoOpPollLoop = state.recentCallSignatures[state.recentCallSignatures.length - 1]?.startsWith("noop_");
    if (!state.doomLoopWarned) {
      state.doomLoopWarned = true;
      state.transitions.push("doom_loop_reflect");
      await session.appendMessageAsync({
        role: "user",
        content: oscillatingFail
          ? "<system-reminder>The same tool has failed 4 consecutive steps with slightly varying arguments. Stop guessing, re-read the relevant files or command error output carefully, and switch strategy or ask the user for clarification.</system-reminder>"
          : isNoOpPollLoop
            ? "<system-reminder>You have repeated the exact same read/polling tool call 3 consecutive steps with identical unchanged output. STOP polling or re-reading immediately and proceed with concrete edits, verification, or your final report.</system-reminder>"
            : "<system-reminder>You have repeated the exact same failing tool call multiple times. Stop repeating it, diagnose the root cause, and try a different approach or ask the user for help.</system-reminder>",
      });
      eventBus.emit({
        type: "system_notice",
        level: "warn",
        message: oscillatingFail
          ? "检测到工具连续震荡报错，已注入反思提示强制切换策略。"
          : isNoOpPollLoop
            ? "检测到重复无变更轮询空转，已注入反思提示强制推进任务。"
            : "检测到重复失败调用（死循环风险），已注入反思提示。",
      });
      state.recentErrorTools.length = 0;
    } else {
      const decision = await eventBus.requestContinue(
        isNoOpPollLoop
          ? "再次检测到重复空转轮询（可能陷入死循环），是否仍要继续？"
          : "再次检测到重复失败的工具调用（可能陷入死循环），是否仍要继续？",
        step,
        abortSignal,
      );
      if (!decision.continueRunning) {
        return { aborted: true };
      }
      state.recentCallSignatures.length = 0;
      state.recentErrorTools.length = 0;
      state.doomLoopWarned = false;
    }
  }

  return { aborted: false };
}
