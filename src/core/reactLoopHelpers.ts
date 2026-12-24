import crypto from "node:crypto";
import type {
  AssistantStepResult,
  DanCoderConfig,
  ImageAttachment,
  LLMProvider,
  LLMToolSchema,
  ToolCall,
  ToolCallBatch,
  ToolResultBatch,
} from "../contracts/types.js";
import type { AgentEventBus } from "./eventBus.js";
import {
  shouldTripCompactBreaker,
  type AutoCompactBreakerState,
  type ContextManager,
} from "./contextManager.js";
import type { SessionStore } from "./sessionStore.js";
import { SessionWriteError } from "./sessionWrites.js";
import type { StreamingToolRunner } from "../tools/streamingToolExecutor.js";
import { resolveCanonicalToolName } from "../tools/toolCallAdapter.js";
import { rescueTextEmbeddedToolCalls } from "../tools/toolCallTextFallback.js";

import type { RuntimeToolManifest } from "./promptAdapter.js";

export interface ToolPipelineExecutor {
  getToolSchemas(): LLMToolSchema[];
  getRuntimeToolManifest?(): RuntimeToolManifest;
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
  | "deliverable_quality_gate"
  | "independent_verifier_gate"
  | "plan_completion_gate"
  | "stop_hook_blocking"
  | "token_budget_continuation"
  | "repeat_failure_circuit_breaker"
  | "doom_loop_reflect";

export function applyTextToolCallRescue(
  stepResult: AssistantStepResult,
  toolSchemas: readonly LLMToolSchema[],
): boolean {
  if (stepResult.aborted || stepResult.toolCalls.length > 0 || !stepResult.text) return false;
  const known = new Set(toolSchemas.map((t) => t.name));
  const rescued = rescueTextEmbeddedToolCalls(stepResult.text, known);
  if (rescued.toolCalls.length === 0) return false;
  stepResult.toolCalls = rescued.toolCalls;
  stepResult.text = rescued.cleanedText;
  return true;
}

export const REPEAT_FAILURE_CIRCUIT_BREAKER_THRESHOLD = 2;
export const MAX_OUTPUT_TOKENS_RECOVERY_LIMIT = 3;
export const TASK_REMINDER_TURN_INTERVAL = 10;

const TASK_MANAGEMENT_TOOLS = new Set(["update_plan", "task_create", "task_update"]);
const TASK_REMINDER_MARKER = "Task List Reminder:";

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

export function persistSyntheticAbortedResults(session: SessionStore, calls: ToolCall[]): Promise<void> {
  return session.appendToolResultsAsync(calls.map((tc) => ({
    role: "tool" as const,
    toolCallId: tc.id,
    toolName: tc.name,
    content: "Interrupted by user before tool execution completed.",
    isError: true,
  })));
}

const NOOP_POLL_TRACKED_TOOLS = new Set([
  "team_read_messages",
  "team_task_board",
  "check_subagent",
  "read_file",
  "glob",
  "grep",
  "list_dir",
  "read_task_output",
]);

export function computeBatchSignature(calls: ToolCall[], results: ToolResultBatch): string {
  const anyErr = results.results.some((r) => r.isError);
  if (anyErr) {
    const raw = calls.map((c) => `${c.name}:${JSON.stringify(c.arguments)}`).join("|");
    return "err_" + crypto.createHash("sha1").update(raw).digest("hex").slice(0, 12);
  }
  const allPollRead =
    calls.length > 0 &&
    calls.every((c) => {
      const canon = resolveCanonicalToolName(c.name);
      if (canon === "team_task_board") {
        const act = (c.arguments as Record<string, unknown> | undefined)?.action;
        return act === "list";
      }
      return NOOP_POLL_TRACKED_TOOLS.has(canon);
    });
  if (allPollRead) {
    const raw = calls
      .map((c) => {
        const r = results.results.find((x) => x.callId === c.id);
        return `${resolveCanonicalToolName(c.name)}:${stableJsonStringify(c.arguments ?? {})}=>${(r?.content ?? "").trim().slice(0, 240)}`;
      })
      .join("|");
    return "noop_" + crypto.createHash("sha1").update(raw).digest("hex").slice(0, 12);
  }
  return `ok_${Date.now()}`;
}

export function computeFailedToolKey(_calls: ToolCall[], results: ToolResultBatch): string | null {
  const failed = results.results.filter((r) => r.isError);
  if (failed.length === 0) return null;
  const names = [...new Set(failed.map((r) => r.toolName))].sort();
  return names.join("+");
}

export function isDoomLoop(sigs: string[]): boolean {
  if (sigs.length < 3) return false;
  const last = sigs[sigs.length - 1];
  if (!last.startsWith("err_") && !last.startsWith("noop_")) return false;
  return sigs[sigs.length - 2] === last && sigs[sigs.length - 3] === last;
}

export async function drainSteerNotesToSession(
  rawSteers: Array<string | { text: string; images?: ImageAttachment[] }>,
  session: SessionStore,
  eventBus: AgentEventBus,
): Promise<{ hasImages: boolean }> {
  if (rawSteers.length === 0) return { hasImages: false };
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
  await session.appendMessageAsync({
    role: "user",
    content: formatDrainedSteerNotes(steerNotes.length > 0 ? steerNotes : ["See attached image(s)."]),
    images: boundedImages.length > 0 ? boundedImages : undefined,
  });
  eventBus.emit({
    type: "system_notice",
    level: "info",
    message: `Injected & persisted ${rawSteers.length} queued update(s) (steer / task notifications).`,
  });
  return { hasImages: boundedImages.length > 0 };
}

export async function maybeInjectTaskReminder(
  config: DanCoderConfig,
  session: SessionStore,
  getPlanStatus?: () => ActivePlanStatus | null,
): Promise<void> {
  if (!getPlanStatus || config.permissionMode === "plan") return;
  const planStatus = getPlanStatus();
  if (!planStatus || planStatus.incompleteCount <= 0) return;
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

export async function runPreStepAutoCompaction(params: {
  contextManager: ContextManager;
  session: SessionStore;
  provider: LLMProvider;
  eventBus: AgentEventBus;
  toolSchemas: LLMToolSchema[];
  reminders: string[];
  built: ReturnType<ContextManager["buildPayload"]>;
  step: number;
  activeModelOverride?: string;
  stripImagesForTurn: boolean;
  abortSignal: AbortSignal;
  compactBreaker: AutoCompactBreakerState;
  compactBreakerNotified: boolean;
  emitCompactingStatus: (beforeTokens: number) => void;
  onBeforeCompact?: (trigger: "auto" | "emergency") => Promise<string | undefined>;
  getDurableAnchor?: () => string | null;
  getRecentFilePaths?: () => string[];
  onCompacted?: (recordCount: number, step: number) => void;
}): Promise<{
  built: ReturnType<ContextManager["buildPayload"]>;
  compactBreakerNotified: boolean;
  shouldBreak: boolean;
  aborted: boolean;
}> {
  let { built, compactBreakerNotified } = params;
  const { contextManager, session, provider, eventBus, activeModelOverride, abortSignal, compactBreaker, step } = params;
  if (!contextManager.shouldCompact(built.estimatedTokens, activeModelOverride)) {
    return { built, compactBreakerNotified, shouldBreak: false, aborted: false };
  }
  const thresholdTokens = contextManager.getAutoCompactThresholdTokens(activeModelOverride);
  const breakerCheck = shouldTripCompactBreaker(compactBreaker, step, thresholdTokens);
  if (breakerCheck.tripped) {
    if (breakerCheck.reason === "rapid_refill_thrashing") {
      const msg =
        "自动压缩触发保护熔断：压缩后上下文窗口仍迅速回满，已停止继续请求以避免无效 413 报错。建议关闭多余 MCP 工具、切换更大上下文窗口或执行 /clear。";
      await session.appendNoticeAsync(msg, true);
      eventBus.emit({ type: "system_notice", level: "error", message: msg });
      eventBus.emit({ type: "error", message: msg, recoverable: true });
      return { built, compactBreakerNotified, shouldBreak: true, aborted: false };
    }
    if (!compactBreakerNotified) {
      compactBreakerNotified = true;
      eventBus.emit({
        type: "system_notice",
        level: "warn",
        message: "自动压缩连续失败达到上限，已暂停本轮自动压缩以避免无效重试。",
      });
    }
    return { built, compactBreakerNotified, shouldBreak: false, aborted: false };
  }

  const beforeTokens = built.estimatedTokens;
  params.emitCompactingStatus(beforeTokens);
  eventBus.emit({
    type: "system_notice",
    level: "info",
    message: `上下文约 ${beforeTokens.toLocaleString()} tokens 达到自动压缩阈值，正在压缩历史对话...`,
  });
  try {
    const preCompactHint = await params.onBeforeCompact?.("auto").catch(() => undefined);
    await contextManager.compact(
      session,
      provider,
      preCompactHint,
      abortSignal,
      params.getDurableAnchor?.(),
      params.getRecentFilePaths?.(),
      true,
    );
    params.onCompacted?.(session.getRecordCount(), step);
    built = contextManager.buildPayload(session, params.toolSchemas, params.reminders, abortSignal, {
      modelOverride: activeModelOverride,
      stripImages: params.stripImagesForTurn,
      stripThinking: Boolean(activeModelOverride),
    });
    const savedPct =
      beforeTokens > 0
        ? Math.max(0, Math.round(((beforeTokens - built.estimatedTokens) / beforeTokens) * 100))
        : 0;
    const rapidRefill =
      compactBreaker.lastCompactStep > 0 &&
      step - compactBreaker.lastCompactStep <= 3 &&
      built.estimatedTokens >= thresholdTokens * 0.75;
    compactBreaker.consecutiveFailures = 0;
    compactBreaker.consecutiveRapidRefills = rapidRefill ? compactBreaker.consecutiveRapidRefills + 1 : 0;
    compactBreaker.lastCompactStep = step;
    compactBreaker.lastPostCompactTokens = built.estimatedTokens;
    eventBus.emit({
      type: "system_notice",
      level: "info",
      message: `上下文自动压缩完成：${beforeTokens.toLocaleString()} → ${built.estimatedTokens.toLocaleString()} tokens（释放约 ${savedPct}% 窗口）。`,
    });
  } catch (error) {
    if (error instanceof SessionWriteError) throw error;
    if (abortSignal.aborted) {
      return { built, compactBreakerNotified, shouldBreak: true, aborted: true };
    }
    compactBreaker.consecutiveFailures += 1;
  }
  return { built, compactBreakerNotified, shouldBreak: false, aborted: false };
}
