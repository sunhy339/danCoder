import type {
  DanCoderConfig,
  ImageAttachment,
  SandboxBackend,
  ToolCall,
  ToolDefinition,
  ToolResult,
} from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import { CODE_MODE_DISALLOWED_TOOLS, CODE_MODE_TOOL_NAME, type CodeModeSubcallResult } from "./codeModeTool.js";
import {
  CALL_DEFERRED_TOOL_NAME,
  isCallDeferredToolName,
  TOOL_SEARCH_NAME,
  unwrapDeferredToolCall,
} from "./deferredToolBridge.js";
import type { HookEngine } from "./hookEngine.js";
import { guardToolOutput } from "../core/outputGuard.js";
import type { PermissionGate } from "./permissionGate.js";
import { formatZodValidationErrorForLLM, normalizeToolArguments } from "../core/toolCallAdapter.js";
import { COORDINATOR_MODE_ALLOWED_TOOLS, prepareToolCallArguments } from "./toolBatchPartitioner.js";
import { runScheduled, WriteReservation } from "./toolScheduling.js";

export type SingleToolOptions = { isDiscarded?: () => boolean; onUserRejected?: () => void };

export interface SingleToolExecutionDeps {
  config: DanCoderConfig;
  registry: ReadonlyMap<string, ToolDefinition<any>>;
  activatedDeferred: ReadonlySet<string>;
  isCoordinatorMode: () => boolean;
  lookupTool: (name: string) => ToolDefinition<any> | undefined;
  hookEngine: HookEngine;
  permissionGate: PermissionGate;
  sandbox: SandboxBackend;
  eventBus: AgentEventBus;
  getOutputsDir: () => string;
  getSessionId: () => string;
}

export async function executeReadOnlyCodeModeSubcall(
  deps: SingleToolExecutionDeps,
  toolName: string,
  args: Record<string, unknown>,
  abortSignal?: AbortSignal,
): Promise<CodeModeSubcallResult> {
  const tool = deps.lookupTool(toolName);
  if (!tool) return { content: `Unknown tool "${toolName}". Use listTools() to inspect callable read-only tools.`, isError: true };
  if (!tool.readOnly || CODE_MODE_DISALLOWED_TOOLS.has(tool.name)) {
    return { content: `CodeMode policy: "${tool.name}" is not a read-only callable tool inside ${CODE_MODE_TOOL_NAME}.`, isError: true };
  }
  if (abortSignal?.aborted) return { content: "Cancelled: tool execution aborted before starting.", isError: true };

  const normalized = normalizeToolArguments(tool.name, args ?? {});
  const parsed = tool.schema.safeParse(normalized);
  if (!parsed.success) return { content: formatZodValidationErrorForLLM(tool.name, parsed.error, tool.jsonSchema), isError: true };

  let finalArgs = parsed.data;
  let hookPermission: { decision: "allow" | "ask"; reason?: string } | undefined;
  try {
    const preHook = await deps.hookEngine.runPreToolUse(tool.name, parsed.data, abortSignal);
    if (preHook.action === "block" || preHook.permissionDecision === "deny") {
      return { content: `Blocked by PreToolUse hook: ${preHook.reason ?? preHook.permissionDecisionReason ?? "denied"}`, isError: true };
    }
    if (preHook.permissionDecision === "allow" || preHook.permissionDecision === "ask") {
      hookPermission = { decision: preHook.permissionDecision, reason: preHook.permissionDecisionReason };
    }
    if (preHook.modifiedArgs) {
      const reparsed = tool.schema.safeParse(preHook.modifiedArgs);
      if (!reparsed.success) {
        const issues = reparsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
        return { content: `PreToolUse hook produced invalid arguments for ${tool.name}: ${issues}`, isError: true };
      }
      finalArgs = reparsed.data;
    }
  } catch { /* isolate hook errors */ }

  const syntheticCall: ToolCall = {
    id: `codemode_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    name: tool.name,
    arguments: finalArgs as Record<string, unknown>,
  };
  const decision = await deps.permissionGate.authorize(syntheticCall, tool, finalArgs, abortSignal, hookPermission);
  if (decision.decision === "deny") {
    return { content: `Permission denied by policy for ${tool.name}: ${decision.reason ?? "rejected"}`, isError: true };
  }

  let rawOutput = "";
  let isError = false;
  try {
    const outcome = await runScheduled(tool.name, abortSignal, () =>
      tool.execute(finalArgs, {
        workspaceRoot: deps.config.workspaceRoot,
        additionalDirs: deps.config.additionalDirs,
        sessionId: deps.getSessionId(),
        abortSignal,
        sandbox: deps.sandbox,
      }),
    );
    rawOutput = outcome.output;
    isError = Boolean(outcome.isError);
  } catch (err) {
    rawOutput = `Tool execution threw an error: ${(err as Error).message}`;
    isError = true;
  }

  try {
    const postHook = await deps.hookEngine.runPostToolUse(tool.name, finalArgs, rawOutput, isError, abortSignal);
    if (typeof postHook.updatedMcpOutput === "string" && (tool.name.startsWith("mcp_") || tool.name.startsWith("mcp__"))) {
      rawOutput = postHook.updatedMcpOutput;
    }
  } catch { /* ignore post-hook failures */ }
  if (isError) {
    try { await deps.hookEngine.runPostToolUseFailure(tool.name, finalArgs, rawOutput, Boolean(abortSignal?.aborted), abortSignal); } catch { /* ignore */ }
  }

  const MAX_SUBCALL_BYTES = 131_072;
  if (Buffer.byteLength(rawOutput, "utf8") > MAX_SUBCALL_BYTES) {
    rawOutput = `${rawOutput.slice(0, MAX_SUBCALL_BYTES)}\n...(sub-call output truncated at 128KB)`;
  }
  return { content: rawOutput, isError };
}

export async function runSinglePipelineTool(
  deps: SingleToolExecutionDeps,
  rawCall: ToolCall,
  scope: { write?: WriteReservation },
  abortSignal?: AbortSignal,
  opts?: SingleToolOptions,
): Promise<ToolResult> {
  const startMs = Date.now();
  const isSuppressed = () => Boolean(opts?.isDiscarded?.());
  let call = rawCall;
  if (isCallDeferredToolName(rawCall.name)) {
    const unwrapped = unwrapDeferredToolCall(rawCall);
    if (!unwrapped.ok) {
      if (!isSuppressed()) {
        deps.eventBus.emit({ type: "tool_start", callId: rawCall.id, toolName: rawCall.name, args: rawCall.arguments });
        deps.eventBus.emit({ type: "tool_end", callId: rawCall.id, toolName: rawCall.name, isError: true, summary: unwrapped.error.slice(0, 120), output: unwrapped.error, durationMs: Date.now() - startMs });
      }
      return { callId: rawCall.id, toolName: rawCall.name, content: unwrapped.error, isError: true, durationMs: Date.now() - startMs };
    }
    call = unwrapped.unwrapped;
  }

  if (!isSuppressed()) {
    deps.eventBus.emit({ type: "tool_start", callId: call.id, toolName: call.name, args: call.arguments });
  }

  const emitAndReturn = (result: ToolResult): ToolResult => {
    if (!isSuppressed()) {
      const firstLine = result.content.split(/\r?\n/)[0]?.slice(0, 120) ?? "";
      deps.eventBus.emit({
        type: "tool_end",
        callId: result.callId,
        toolName: result.toolName,
        isError: result.isError,
        summary: firstLine,
        output: result.content.slice(0, 16_000),
        durationMs: result.durationMs,
        truncatedRef: result.truncatedRef,
        diff: result.diff,
        images: result.images && result.images.length > 0 ? result.images.slice(0, 4).map((i) => i.dataUrl) : undefined,
      });
    }
    return result;
  };

  const tool = deps.lookupTool(call.name);
  if (!tool) {
    return emitAndReturn({ callId: call.id, toolName: call.name, content: `Unknown tool "${call.name}". Available tools: ${[...deps.registry.keys()].join(", ")}`, isError: true, durationMs: Date.now() - startMs });
  }
  if (deps.isCoordinatorMode() && !COORDINATOR_MODE_ALLOWED_TOOLS.has(tool.name) && !tool.name.startsWith("team_") && !tool.readOnly) {
    return emitAndReturn({
      callId: call.id,
      toolName: tool.name,
      content: `CoordinatorModeGuard: "${tool.name}" is disabled while Agent Team / Coordinator mode is active. Delegate file edits and shell commands to a subagent via delegate_subagent(read_only=false).`,
      isError: true,
      durationMs: Date.now() - startMs,
    });
  }
  if (abortSignal?.aborted) {
    return emitAndReturn({ callId: call.id, toolName: tool.name, content: "Cancelled: tool execution aborted before starting.", isError: true, durationMs: Date.now() - startMs });
  }

  const prepared = prepareToolCallArguments(tool.name, call);
  if (!prepared.ok) {
    const raw = typeof call.rawArguments === "string" ? call.rawArguments : "";
    const rawLen = Buffer.byteLength(raw, "utf8");
    const preview = raw ? `\nRaw unparsed input (first ${Math.min(512, raw.length)} of ${rawLen} bytes): ${raw.slice(0, 512)}` : "";
    return emitAndReturn({
      callId: call.id,
      toolName: tool.name,
      content:
        `InputValidationError: ${tool.name} was called with unparsed/malformed JSON arguments (${prepared.parseError}).${preview}\n` +
        `Execution was aborted (never coerced to empty {}). Fix unescaped backslashes (use / or \\\\), unclosed quotes, or truncated JSON and retry with a valid JSON object.`,
      isError: true,
      durationMs: Date.now() - startMs,
    });
  }

  const parsed = tool.schema.safeParse(prepared.args);
  if (!parsed.success) {
    const formattedErr = formatZodValidationErrorForLLM(tool.name, parsed.error, tool.jsonSchema);
    const deferredHint =
      tool.deferred && !deps.activatedDeferred.has(tool.name)
        ? `\n\nThis tool is deferred and its full schema has not been inspected yet. Call ${TOOL_SEARCH_NAME} with query "${tool.name}" to inspect its schema, then invoke it via ${CALL_DEFERRED_TOOL_NAME}.`
        : "";
    return emitAndReturn({ callId: call.id, toolName: tool.name, content: `${formattedErr}${deferredHint}`, isError: true, durationMs: Date.now() - startMs });
  }

  if (tool.name === "write_file" || tool.name === "edit_file") {
    scope.write = new WriteReservation(deps.config.workspaceRoot, abortSignal);
    scope.write.setPath(parsed.data.path);
  }

  let finalArgs = parsed.data;
  let hookPermission: { decision: "allow" | "ask"; reason?: string } | undefined;
  let preHookAdditionalContexts: string[] = [];
  try {
    const preHook = await deps.hookEngine.runPreToolUse(tool.name, parsed.data, abortSignal);
    if (preHook.additionalContexts && preHook.additionalContexts.length > 0) preHookAdditionalContexts = preHook.additionalContexts;
    if (preHook.action === "block" || preHook.permissionDecision === "deny") {
      return emitAndReturn({ callId: call.id, toolName: tool.name, content: `Blocked by PreToolUse hook: ${preHook.reason ?? preHook.permissionDecisionReason ?? "denied"}`, isError: true, durationMs: Date.now() - startMs });
    }
    if (preHook.permissionDecision === "allow" || preHook.permissionDecision === "ask") {
      hookPermission = { decision: preHook.permissionDecision, reason: preHook.permissionDecisionReason };
    }
    if (preHook.modifiedArgs) {
      const reparsed = tool.schema.safeParse(preHook.modifiedArgs);
      if (!reparsed.success) {
        const issues = reparsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
        return emitAndReturn({ callId: call.id, toolName: tool.name, content: `PreToolUse hook produced invalid arguments for ${tool.name}: ${issues}`, isError: true, durationMs: Date.now() - startMs });
      }
      finalArgs = reparsed.data;
    }
  } catch { /* isolate PreToolUse hook errors */ }

  if (scope.write) {
    scope.write.setPath(finalArgs.path);
    await scope.write.wait();
  }
  if (abortSignal?.aborted) {
    return emitAndReturn({ callId: call.id, toolName: tool.name, isError: true, content: "Cancelled: tool execution aborted before approval.", durationMs: 0 });
  }

  const decision = await deps.permissionGate.authorize(call, tool, finalArgs, abortSignal, hookPermission);
  if (decision.decision === "deny") {
    if (decision.userRejected) opts?.onUserRejected?.();
    return emitAndReturn({ callId: call.id, toolName: tool.name, content: `Permission denied by user/policy for ${tool.name}: ${decision.reason ?? "rejected"}`, isError: true, durationMs: Date.now() - startMs });
  }

  let execStartMs: number | undefined;
  let rawOutput = "";
  let isError = false;
  let exitCode: number | undefined;
  let timedOut: boolean | undefined;
  let diff: string | undefined;
  let resultImages: ImageAttachment[] | undefined;
  try {
    const outcome = await runScheduled(tool.name, abortSignal, () => {
      execStartMs = Date.now();
      return tool.execute(finalArgs, {
        workspaceRoot: deps.config.workspaceRoot,
        additionalDirs: deps.config.additionalDirs,
        sessionId: deps.getSessionId(),
        abortSignal,
        sandbox: deps.sandbox,
        onOutput: (chunk) => {
          if (!isSuppressed()) deps.eventBus.emit({ type: "tool_output_delta", callId: call.id, toolName: tool.name, chunk });
        },
      });
    });
    rawOutput = outcome.output;
    isError = Boolean(outcome.isError);
    exitCode = outcome.exitCode;
    timedOut = outcome.timedOut;
    diff = outcome.diff;
    resultImages = outcome.images && outcome.images.length > 0 ? outcome.images : undefined;
  } catch (err) {
    if (execStartMs === undefined && abortSignal?.aborted) {
      return emitAndReturn({ callId: call.id, toolName: tool.name, isError: true, content: "Cancelled: tool execution aborted while queued.", durationMs: 0 });
    }
    rawOutput = `Tool execution threw an error: ${(err as Error).message}`;
    isError = true;
  }

  if (decision.feedback && decision.feedback.trim()) {
    rawOutput = `${rawOutput}\n\n[User approval feedback]: ${decision.feedback.trim()}`;
  }

  try {
    const postHook = await deps.hookEngine.runPostToolUse(tool.name, finalArgs, rawOutput, isError, abortSignal);
    if (typeof postHook.updatedMcpOutput === "string" && (tool.name.startsWith("mcp_") || tool.name.startsWith("mcp__"))) {
      rawOutput = postHook.updatedMcpOutput;
    }
    if (preHookAdditionalContexts.length > 0) {
      rawOutput = `${rawOutput}\n\n${preHookAdditionalContexts.map((c) => `[PreToolUse Context]: ${c}`).join("\n")}`;
    }
    if (postHook.extraNotes && postHook.extraNotes.length > 0) {
      rawOutput = `${rawOutput}\n\n${postHook.extraNotes.join("\n")}`;
    }
  } catch { /* isolate PostToolUse hook errors */ }

  if (isError) {
    try {
      const failHook = await deps.hookEngine.runPostToolUseFailure(tool.name, finalArgs, rawOutput, Boolean(abortSignal?.aborted), abortSignal);
      if (failHook.extraNotes && failHook.extraNotes.length > 0) rawOutput = `${rawOutput}\n\n${failHook.extraNotes.join("\n")}`;
    } catch { /* isolate PostToolUseFailure hook errors */ }
  }

  const guarded = guardToolOutput(rawOutput, call.id, deps.getOutputsDir(), {
    maxLines: deps.config.toolOutputMaxLines,
    maxBytes: deps.config.toolOutputMaxBytes,
  });

  return emitAndReturn({
    callId: call.id,
    toolName: tool.name,
    content: guarded.content,
    isError,
    ...(typeof exitCode === "number" ? { exitCode } : {}),
    ...(timedOut ? { timedOut } : {}),
    truncatedRef: guarded.truncatedRef,
    diff,
    images: resultImages,
    durationMs: execStartMs === undefined ? 0 : Date.now() - execStartMs,
  });
}
