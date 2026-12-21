import type {
  DanCoderConfig,
  ImageAttachment,
  LLMToolSchema,
  PermissionMode,
  SandboxBackend,
  ToolCall,
  ToolCallBatch,
  ToolDefinition,
  ToolResult,
  ToolResultBatch,
} from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import type { ToolPipelineExecutor } from "../core/reactLoop.js";
import type { HookEngine } from "./hookEngine.js";
import type { PermissionGate } from "./permissionGate.js";
import {
  CODE_MODE_DISALLOWED_TOOLS,
  CODE_MODE_TOOL_NAME,
  createCodeModeTool,
  type CodeModeSubcallResult,
  type CodeModeToolInfo,
} from "./codeModeTool.js";
import {
  CALL_DEFERRED_TOOL_NAME,
  createCallDeferredToolDefinition,
  createToolSearchToolDefinition,
  isCallDeferredToolName,
  resolveEffectiveSchedulingCall,
  searchDeferredTools,
  TOOL_SEARCH_NAME,
  unwrapDeferredToolCall,
} from "./deferredToolBridge.js";
import { guardToolOutput } from "./outputGuard.js";
import { StreamingToolExecutor, type StreamingToolRunner } from "./streamingToolExecutor.js";
import {
  formatZodValidationErrorForLLM,
  normalizeToolArguments,
  resolveCanonicalToolName,
  tryRepairMalformedJson,
} from "./toolCallAdapter.js";

import {
  getMaxToolConcurrency, normalizeCanonicalEditPath, runScheduled, runWithConcurrencyLimit, WriteReservation,
} from "./toolScheduling.js";
export { DEFAULT_MAX_TOOL_CONCURRENCY, getMaxToolConcurrency, runWithConcurrencyLimit } from "./toolScheduling.js";

type SingleOptions = { isDiscarded?: () => boolean; onUserRejected?: () => void };

const SEQUENTIAL_SAFE_TOOLS = new Set([
  "ask_user_question",
  "enter_plan_mode",
  "exit_plan_mode",
  "update_plan",
  "task_create",
  "task_update",
]);

/**
 * Tools physically exposed when Agent Team / Coordinator mode is active.
 * Direct file mutation (`write_file`, `edit_file`) and shell execution (`run_shell`)
 * are excluded so the coordinator delegates implementation & verification to subagents.
 */
export const COORDINATOR_MODE_ALLOWED_TOOLS = new Set([
  "delegate_subagent",
  "check_subagent",
  "send_subagent_message",
  "stop_subagent",
  "manage_subagent_worktree",
  "delegate_acp_agent",
  "run_acp_pipeline",
  "update_plan",
  "task_create",
  "task_update",
  "task_list",
  "enter_plan_mode",
  "exit_plan_mode",
  "ask_user_question",
  "read_file",
  "glob",
  "grep",
  "codebase_search",
  "tool_search",
  CALL_DEFERRED_TOOL_NAME,
  CODE_MODE_TOOL_NAME,
  "verify_changes",
  "web_smoke_check",
  "web_browser_open",
  "web_browser_snapshot",
  "web_browser_act",
  "web_browser_close",
  "load_skill",
  "adversarial_review",
  "list_sessions",
  "read_session",
  "memory_read",
  "memory_write",
]);

export interface ToolCallPartition {
  kind: "read" | "edit" | "serial";
  mode: "parallel" | "serial";
  calls: ToolCall[];
}

/**
 * Order-preserving batch partitioner:
 * - Groups consecutive concurrency-safe read-only tools into a parallel batch
 * - In auto-edit/bypass mode, groups consecutive disjoint file-edit calls (distinct paths) into a parallel batch
 * - Keeps side-effect / shell / sequential-safe tools strictly in order so read-after-write causality is never violated
 */
export function partitionToolCallBatch(
  calls: ToolCall[],
  registry: ReadonlyMap<string, Pick<ToolDefinition<any>, "readOnly">>,
  permissionMode: PermissionMode,
  workspaceRoot?: string,
): ToolCallPartition[] {
  const canParallelEdit = permissionMode === "bypass" || permissionMode === "auto-edit";
  const partitions: ToolCallPartition[] = [];
  let editClaimedPaths = new Set<string>();

  for (const call of calls) {
    const { effectiveCall, canonicalName } = resolveEffectiveSchedulingCall(call, registry);
    const def = registry.get(effectiveCall.name) ?? registry.get(canonicalName);
    const effectiveName = def ? (registry.has(effectiveCall.name) ? effectiveCall.name : canonicalName) : effectiveCall.name;
    const isParallelRead = Boolean(def?.readOnly && !SEQUENTIAL_SAFE_TOOLS.has(effectiveName));
    if (isParallelRead) {
      const prev = partitions[partitions.length - 1];
      if (prev && prev.kind === "read") {
        prev.calls.push(call);
      } else {
        partitions.push({ kind: "read", mode: "parallel", calls: [call] });
      }
      editClaimedPaths = new Set<string>();
      continue;
    }

    const isFileEdit = effectiveName === "edit_file" || effectiveName === "write_file";
    const rawArgsObj =
      isFileEdit && effectiveCall.arguments && typeof effectiveCall.arguments === "object"
        ? (effectiveCall.arguments as Record<string, unknown>)
        : null;
    const rawPath = rawArgsObj
      ? String(rawArgsObj.path ?? rawArgsObj.file_path ?? rawArgsObj.filepath ?? rawArgsObj.filePath ?? "")
      : "";
    const canonicalPath = rawPath ? normalizeCanonicalEditPath(rawPath, workspaceRoot) : "";

    if (canParallelEdit && isFileEdit && canonicalPath) {
      const prev = partitions[partitions.length - 1];
      if (prev && prev.kind === "edit" && !editClaimedPaths.has(canonicalPath)) {
        prev.calls.push(call);
        editClaimedPaths.add(canonicalPath);
      } else {
        partitions.push({ kind: "edit", mode: "parallel", calls: [call] });
        editClaimedPaths = new Set<string>([canonicalPath]);
      }
      continue;
    }

    partitions.push({ kind: "serial", mode: "serial", calls: [call] });
    editClaimedPaths = new Set<string>();
  }

  return partitions;
}

/**
 * Orchestrates tool_pipeline_in -> tool_pipeline_core -> tool_pipeline_out.
 * Runs read-only tools in parallel and side-effect tools sequentially.
 */
export class ToolPipeline implements ToolPipelineExecutor {
  private registry = new Map<string, ToolDefinition<any>>();
  private activatedDeferred = new Set<string>();
  private activatedDeferredOrder: string[] = [];
  private coordinatorMode = false;

  setCoordinatorMode(enabled: boolean): void {
    this.coordinatorMode = enabled;
  }

  isCoordinatorMode(): boolean {
    return this.coordinatorMode;
  }

  constructor(
    private readonly config: DanCoderConfig,
    tools: ToolDefinition<any>[],
    private readonly hookEngine: HookEngine,
    private readonly permissionGate: PermissionGate,
    private readonly sandbox: SandboxBackend,
    private readonly eventBus: AgentEventBus,
    private readonly getOutputsDir: () => string,
    private readonly getSessionId: () => string,
  ) {
    for (const t of tools) {
      this.registry.set(t.name, t);
    }
    this.registry.set(
      TOOL_SEARCH_NAME,
      createToolSearchToolDefinition({
        searchDeferred: (query, limit) => this.searchAndActivateDeferred(query, limit),
        listVisibleDeferredNames: () =>
          [...this.registry.values()]
            .filter((t) => t.deferred && this.isToolVisibleInCurrentMode(t))
            .map((t) => t.name)
            .sort(),
      }),
    );
    this.registry.set(CALL_DEFERRED_TOOL_NAME, createCallDeferredToolDefinition());
    this.registry.set(
      CODE_MODE_TOOL_NAME,
      createCodeModeTool({
        listReadOnlyTools: (query) => this.listReadOnlyTools(query),
        executeReadOnlySubcall: (toolName, args, abortSignal) =>
          this.executeReadOnlySubcall(toolName, args, abortSignal),
      }),
    );
  }

  searchAndActivateDeferred(query: string, limit = 8): ToolDefinition<any>[] {
    const top = searchDeferredTools(this.registry, query, limit, (t) => this.isToolVisibleInCurrentMode(t));
    for (const t of top) {
      if (!this.activatedDeferred.has(t.name)) {
        this.activatedDeferred.add(t.name);
        this.activatedDeferredOrder.push(t.name);
      }
    }
    return top;
  }

  registerTools(tools: ToolDefinition<any>[]): void {
    for (const t of tools) {
      this.registry.set(t.name, t);
    }
  }

  unregisterTool(name: string): void {
    this.registry.delete(name);
    this.activatedDeferred.delete(name);
    this.activatedDeferredOrder = this.activatedDeferredOrder.filter((n) => n !== name);
  }

  unregister(name: string): void {
    this.unregisterTool(name);
  }

  listTools(): ToolDefinition<any>[] {
    return [...this.registry.values()];
  }

  /**
   * Lists read-only tools callable from inside `run_code_tools` (including deferred read-only tools).
   */
  listReadOnlyTools(query?: string): CodeModeToolInfo[] {
    const tokens = (query ?? "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    const items: Array<{ info: CodeModeToolInfo; score: number }> = [];

    for (const tool of this.registry.values()) {
      if (!tool.readOnly || CODE_MODE_DISALLOWED_TOOLS.has(tool.name)) continue;
      const requiredRaw = tool.jsonSchema?.required;
      const requiredArgs = Array.isArray(requiredRaw)
        ? requiredRaw.filter((x): x is string => typeof x === "string")
        : [];
      const info: CodeModeToolInfo = {
        name: tool.name,
        description: tool.description,
        deferred: Boolean(tool.deferred),
        requiredArgs,
      };
      if (tokens.length === 0 || query?.trim() === "*") {
        items.push({ info, score: 1 });
        continue;
      }
      const hay = `${tool.name} ${tool.description}`.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (tool.name.toLowerCase().includes(tok)) score += 3;
        else if (hay.includes(tok)) score += 1;
      }
      if (score > 0) {
        items.push({ info, score });
      }
    }

    items.sort((a, b) => b.score - a.score || a.info.name.localeCompare(b.info.name));
    return items.map((x) => x.info);
  }

  /**
   * Executes a single read-only sub-call originating from `run_code_tools`.
   * Enforces read-only whitelist, Zod validation, PreToolUse hooks, PermissionGate, and PostToolUse hooks.
   */
  async executeReadOnlySubcall(
    toolName: string,
    args: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ): Promise<CodeModeSubcallResult> {
    const tool = this.lookupTool(toolName);
    if (!tool) {
      return {
        content: `Unknown tool "${toolName}". Use listTools() to inspect callable read-only tools.`,
        isError: true,
      };
    }
    if (!tool.readOnly || CODE_MODE_DISALLOWED_TOOLS.has(tool.name)) {
      return {
        content: `CodeMode policy: "${tool.name}" is not a read-only callable tool inside ${CODE_MODE_TOOL_NAME}.`,
        isError: true,
      };
    }
    if (abortSignal?.aborted) {
      return { content: "Cancelled: tool execution aborted before starting.", isError: true };
    }

    const normalized = normalizeToolArguments(tool.name, args ?? {});
    const parsed = tool.schema.safeParse(normalized);
    if (!parsed.success) {
      return {
        content: formatZodValidationErrorForLLM(tool.name, parsed.error, tool.jsonSchema),
        isError: true,
      };
    }

    let finalArgs = parsed.data;
    let hookPermission: { decision: "allow" | "ask"; reason?: string } | undefined;
    try {
      const preHook = await this.hookEngine.runPreToolUse(tool.name, parsed.data, abortSignal);
      if (preHook.action === "block" || preHook.permissionDecision === "deny") {
        return {
          content: `Blocked by PreToolUse hook: ${preHook.reason ?? preHook.permissionDecisionReason ?? "denied"}`,
          isError: true,
        };
      }
      if (preHook.permissionDecision === "allow" || preHook.permissionDecision === "ask") {
        hookPermission = {
          decision: preHook.permissionDecision,
          reason: preHook.permissionDecisionReason,
        };
      }
      if (preHook.modifiedArgs) {
        const reparsed = tool.schema.safeParse(preHook.modifiedArgs);
        if (!reparsed.success) {
          const issues = reparsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
          return {
            content: `PreToolUse hook produced invalid arguments for ${tool.name}: ${issues}`,
            isError: true,
          };
        }
        finalArgs = reparsed.data;
      }
    } catch {
      // PreToolUse hook errors must not crash sub-call
    }

    const syntheticCall: ToolCall = {
      id: `codemode_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: tool.name,
      arguments: finalArgs as Record<string, unknown>,
    };
    const decision = await this.permissionGate.authorize(
      syntheticCall,
      tool,
      finalArgs,
      abortSignal,
      hookPermission,
    );
    if (decision.decision === "deny") {
      return {
        content: `Permission denied by policy for ${tool.name}: ${decision.reason ?? "rejected"}`,
        isError: true,
      };
    }

    let rawOutput = "";
    let isError = false;
    try {
      const outcome = await runScheduled(tool.name, abortSignal, () => tool.execute(finalArgs, {
        workspaceRoot: this.config.workspaceRoot,
        sessionId: this.getSessionId(),
        abortSignal,
        sandbox: this.sandbox,
      }));
      rawOutput = outcome.output;
      isError = Boolean(outcome.isError);
    } catch (err) {
      rawOutput = `Tool execution threw an error: ${(err as Error).message}`;
      isError = true;
    }

    try {
      const postHook = await this.hookEngine.runPostToolUse(
        tool.name,
        finalArgs,
        rawOutput,
        isError,
        abortSignal,
      );
      if (
        typeof postHook.updatedMcpOutput === "string" &&
        (tool.name.startsWith("mcp_") || tool.name.startsWith("mcp__"))
      ) {
        rawOutput = postHook.updatedMcpOutput;
      }
    } catch {
      // ignore post-hook failures
    }
    if (isError) {
      try {
        await this.hookEngine.runPostToolUseFailure(
          tool.name,
          finalArgs,
          rawOutput,
          Boolean(abortSignal?.aborted),
          abortSignal,
        );
      } catch {
        // ignore failure hook errors
      }
    }

    const MAX_SUBCALL_BYTES = 131_072;
    if (Buffer.byteLength(rawOutput, "utf8") > MAX_SUBCALL_BYTES) {
      rawOutput = `${rawOutput.slice(0, MAX_SUBCALL_BYTES)}\n...(sub-call output truncated at 128KB)`;
    }
    return { content: rawOutput, isError };
  }

  private isToolVisibleInCurrentMode(t: ToolDefinition<any>): boolean {
    const isPlanMode = this.permissionGate.getMode() === "plan";
    if (this.coordinatorMode && !COORDINATOR_MODE_ALLOWED_TOOLS.has(t.name)) {
      return false;
    }
    if (isPlanMode) {
      if (t.name === "enter_plan_mode") return false;
      if (t.name === "exit_plan_mode" || t.name === CALL_DEFERRED_TOOL_NAME) return true;
      return Boolean(t.readOnly);
    }
    if (t.name === "exit_plan_mode") return false;
    return true;
  }

  /**
   * Returns 100% KV-cache-frozen, capability-gated top-level tool schemas:
   * 1) In `plan` mode, physically strips all non-readOnly tools (keeping `exit_plan_mode`,
   *    `tool_search`, and `call_deferred_tool`; non-readOnly targets are still blocked at runtime).
   * 2) In execution modes, hides `exit_plan_mode` and keeps always-on tools in alphabetical order.
   * 3) Deferred tools NEVER mutate top-level `payload.tools` — `tool_search` emits their full JSON
   *    schemas into append-only conversation history and `call_deferred_tool` dispatches them cleanly,
   *    preventing mid-session prompt KV-cache invalidation.
   */
  getToolSchemas(): LLMToolSchema[] {
    const isPlanMode = this.permissionGate.getMode() === "plan";
    const baseTools = [...this.registry.values()]
      .filter((t) => {
        if (!this.isToolVisibleInCurrentMode(t)) return false;
        if (isPlanMode && t.name === "exit_plan_mode") return true;
        return !t.deferred;
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    return baseTools.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.jsonSchema,
    }));
  }

  private lookupTool(name: string): ToolDefinition<any> | undefined {
    const direct = this.registry.get(name);
    if (direct) return direct;
    for (const t of this.registry.values()) {
      if (t.aliases?.includes(name)) return t;
    }
    const canonical = resolveCanonicalToolName(name);
    if (canonical !== name) {
      return this.registry.get(canonical);
    }
    return undefined;
  }

  /**
   * Attempts JSON repair (if rawArguments failed initial parse) and applies cross-model
   * parameter alias normalization before Zod schema validation.
   */
  private prepareCallArguments(
    canonicalToolName: string,
    call: ToolCall,
  ): { ok: true; args: Record<string, unknown> } | { ok: false; parseError: string } {
    let rawObj: Record<string, unknown> = call.arguments ?? {};
    if (typeof rawObj.__parseError === "string") {
      const repaired =
        typeof call.rawArguments === "string"
          ? tryRepairMalformedJson(call.rawArguments)
          : null;
      if (!repaired) {
        return { ok: false, parseError: rawObj.__parseError };
      }
      rawObj = repaired;
    }
    return { ok: true, args: normalizeToolArguments(canonicalToolName, rawObj) };
  }

  /**
   * Returns true if a tool call is safe to start speculatively while the LLM is still streaming:
   * - Registered read-only tool
   * - Not in SEQUENTIAL_SAFE_TOOLS
   * - Risk level is "safe" and PermissionGate immediately allows it without interactive approval
   */
  canRunSpeculatively(call: ToolCall): boolean {
    const { effectiveCall } = resolveEffectiveSchedulingCall(call, this.registry);
    const def = this.lookupTool(effectiveCall.name);
    if (!def || !def.readOnly || def.riskLevel !== "safe") return false;
    if (SEQUENTIAL_SAFE_TOOLS.has(def.name)) return false;
    const prepared = this.prepareCallArguments(def.name, effectiveCall);
    if (!prepared.ok) return false;
    try {
      const parsed = def.schema.safeParse(prepared.args);
      if (!parsed.success) return false;
      return this.permissionGate.wouldAutoAllow(def, parsed.data);
    } catch {
      return false;
    }
  }

  createStreamingExecutor(
    abortSignal?: AbortSignal,
    onFirstEarlyStart?: () => void,
  ): StreamingToolRunner {
    return new StreamingToolExecutor(
      {
        canRunSpeculatively: (call) => this.canRunSpeculatively(call),
        executeSingle: (call, sig, isDiscarded) => this.executeSingle(call, sig, { isDiscarded }),
        executeRemainingBatch: (batch) => this.executeBatch(batch),
        onFirstEarlyStart,
        maxConcurrency: getMaxToolConcurrency(),
      },
      abortSignal,
    );
  }

  private describeShellCall(call: ToolCall): string {
    const cmd =
      call.arguments && typeof call.arguments === "object"
        ? String((call.arguments as Record<string, unknown>).command ?? "").trim()
        : "";
    if (!cmd) return call.name;
    const short = cmd.length > 48 ? `${cmd.slice(0, 48)}…` : cmd;
    return `${call.name}(${short})`;
  }

  async executeBatch(batch: ToolCallBatch): Promise<ToolResultBatch> {
    const mode = this.permissionGate.getMode();
    const partitions = partitionToolCallBatch(
      batch.calls,
      this.registry,
      mode,
      this.config.workspaceRoot,
    );
    const resultMap = new Map<string, ToolResult>();
    const maxConcurrency = getMaxToolConcurrency();
    let failedShellDesc: string | null = null;
    let batchUserRejected = false;

    const emitSyntheticSkip = (call: ToolCall, content: string): ToolResult => {
      const res: ToolResult = {
        callId: call.id,
        toolName: call.name,
        content,
        isError: true,
        durationMs: 0,
      };
      this.eventBus.emit({
        type: "tool_start",
        callId: call.id,
        toolName: call.name,
        args: call.arguments,
      });
      this.eventBus.emit({
        type: "tool_end",
        callId: res.callId,
        toolName: res.toolName,
        isError: true,
        summary: content.slice(0, 120),
        output: content,
        durationMs: 0,
      });
      return res;
    };

    for (const part of partitions) {
      if (batch.abortSignal?.aborted) break;
      if (part.mode === "parallel") {
        const settled = await runWithConcurrencyLimit(
          part.calls,
          maxConcurrency,
          (call) =>
            this.executeSingle(call, batch.abortSignal, {
              onUserRejected: () => {
                batchUserRejected = true;
              },
            }),
        );
        for (const r of settled) resultMap.set(r.callId, r);
      } else {
        for (const call of part.calls) {
          if (batch.abortSignal?.aborted) break;

          // Shell sibling cascade: if an earlier run_shell in this batch failed, skip dependent subsequent run_shell calls
          const canonicalCallName = resolveCanonicalToolName(call.name);
          if (failedShellDesc && canonicalCallName === "run_shell") {
            const skipped = emitSyntheticSkip(
              call,
              `Cancelled: earlier shell command ${failedShellDesc} errored.`,
            );
            resultMap.set(skipped.callId, skipped);
            continue;
          }

          // Interactive rejection cascade: if the user explicitly rejected an approval dialog in this batch,
          // don't bombard them with more approval prompts for remaining approval-gated tools in the same batch.
          if (batchUserRejected) {
            const { effectiveCall } = resolveEffectiveSchedulingCall(call, this.registry);
            const def = this.lookupTool(effectiveCall.name);
            const autoAllowed = def
              ? this.permissionGate.wouldAutoAllow(def, normalizeToolArguments(def.name, effectiveCall.arguments ?? {}))
              : false;
            if (!autoAllowed) {
              const skipped = emitSyntheticSkip(
                call,
                "Cancelled: user rejected an earlier tool approval in this batch.",
              );
              resultMap.set(skipped.callId, skipped);
              continue;
            }
          }

          const res = await this.executeSingle(call, batch.abortSignal, {
            onUserRejected: () => {
              batchUserRejected = true;
            },
          });
          resultMap.set(res.callId, res);
          if (canonicalCallName === "run_shell" && res.isError && !failedShellDesc) {
            failedShellDesc = this.describeShellCall(call);
          }
        }
      }
    }

    // Preserve original call order
    const ordered: ToolResult[] = [];
    for (const call of batch.calls) {
      const r = resultMap.get(call.id);
      if (r) ordered.push(r);
    }

    return { turnId: batch.turnId, step: batch.step, results: ordered };
  }

  private async executeSingle(
    call: ToolCall,
    abortSignal?: AbortSignal,
    opts?: SingleOptions,
  ): Promise<ToolResult> {
    const scope: { write?: WriteReservation } = {};
    try {
      return await this.runSingle(call, scope, abortSignal, opts);
    } finally {
      scope.write?.release();
    }
  }

  private async runSingle(
    rawCall: ToolCall,
    scope: { write?: WriteReservation },
    abortSignal?: AbortSignal,
    opts?: SingleOptions,
  ): Promise<ToolResult> {
    const startMs = Date.now();
    const isSuppressed = () => Boolean(opts?.isDiscarded?.());
    let call = rawCall;
    if (isCallDeferredToolName(rawCall.name)) {
      const unwrapped = unwrapDeferredToolCall(rawCall);
      if (!unwrapped.ok) {
        if (!isSuppressed()) {
          this.eventBus.emit({ type: "tool_start", callId: rawCall.id, toolName: rawCall.name, args: rawCall.arguments });
          this.eventBus.emit({
            type: "tool_end",
            callId: rawCall.id,
            toolName: rawCall.name,
            isError: true,
            summary: unwrapped.error.slice(0, 120),
            output: unwrapped.error,
            durationMs: Date.now() - startMs,
          });
        }
        return {
          callId: rawCall.id,
          toolName: rawCall.name,
          content: unwrapped.error,
          isError: true,
          durationMs: Date.now() - startMs,
        };
      }
      call = unwrapped.unwrapped;
    }

    if (!isSuppressed()) {
      this.eventBus.emit({
        type: "tool_start",
        callId: call.id,
        toolName: call.name,
        args: call.arguments,
      });
    }

    const emitAndReturn = (result: ToolResult): ToolResult => {
      if (!isSuppressed()) {
        const firstLine = result.content.split(/\r?\n/)[0]?.slice(0, 120) ?? "";
        this.eventBus.emit({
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

    // 1. Lookup tool (with compatibility alias fallback)
    const tool = this.lookupTool(call.name);
    if (!tool) {
      return emitAndReturn({
        callId: call.id,
        toolName: call.name,
        content: `Unknown tool "${call.name}". Available tools: ${[...this.registry.keys()].join(", ")}`,
        isError: true,
        durationMs: Date.now() - startMs,
      });
    }

    // 1b. Coordinator Mode physical enforcement: block direct write/shell execution in coordinator role
    if (this.coordinatorMode && !COORDINATOR_MODE_ALLOWED_TOOLS.has(tool.name) && !tool.name.startsWith("team_") && !tool.readOnly) {
      return emitAndReturn({
        callId: call.id,
        toolName: tool.name,
        content: `CoordinatorModeGuard: "${tool.name}" is disabled while Agent Team / Coordinator mode is active. Delegate file edits and shell commands to a subagent via delegate_subagent(read_only=false).`,
        isError: true,
        durationMs: Date.now() - startMs,
      });
    }

    // 1c. Short-circuit immediately if already aborted before running schema/hooks/permissions
    if (abortSignal?.aborted) {
      return emitAndReturn({
        callId: call.id,
        toolName: tool.name,
        content: "Cancelled: tool execution aborted before starting.",
        isError: true,
        durationMs: Date.now() - startMs,
      });
    }

    // 2. JSON repair + cross-model parameter alias normalization + Zod Schema validation
    const prepared = this.prepareCallArguments(tool.name, call);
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
        tool.deferred && !this.activatedDeferred.has(tool.name)
          ? `\n\nThis tool is deferred and its full schema has not been inspected yet. Call ${TOOL_SEARCH_NAME} with query "${tool.name}" to inspect its schema, then invoke it via ${CALL_DEFERRED_TOOL_NAME}.`
          : "";
      return emitAndReturn({
        callId: call.id,
        toolName: tool.name,
        content: `${formattedErr}${deferredHint}`,
        isError: true,
        durationMs: Date.now() - startMs,
      });
    }

    if (tool.name === "write_file" || tool.name === "edit_file") {
      scope.write = new WriteReservation(this.config.workspaceRoot, abortSignal);
      scope.write.setPath(parsed.data.path);
    }
    // 3. PreToolUse Hook (dual-track, crash-safe)
    let finalArgs = parsed.data;
    let hookPermission: { decision: "allow" | "ask"; reason?: string } | undefined;
    let preHookAdditionalContexts: string[] = [];
    try {
      const preHook = await this.hookEngine.runPreToolUse(tool.name, parsed.data, abortSignal);
      if (preHook.additionalContexts && preHook.additionalContexts.length > 0) {
        preHookAdditionalContexts = preHook.additionalContexts;
      }
      if (preHook.action === "block" || preHook.permissionDecision === "deny") {
        return emitAndReturn({
          callId: call.id,
          toolName: tool.name,
          content: `Blocked by PreToolUse hook: ${preHook.reason ?? preHook.permissionDecisionReason ?? "denied"}`,
          isError: true,
          durationMs: Date.now() - startMs,
        });
      }
      if (preHook.permissionDecision === "allow" || preHook.permissionDecision === "ask") {
        hookPermission = {
          decision: preHook.permissionDecision,
          reason: preHook.permissionDecisionReason,
        };
      }
      if (preHook.modifiedArgs) {
        const reparsed = tool.schema.safeParse(preHook.modifiedArgs);
        if (!reparsed.success) {
          const issues = reparsed.error.issues
            .map((i) => `${i.path.join(".")}: ${i.message}`)
            .join("; ");
          return emitAndReturn({
            callId: call.id,
            toolName: tool.name,
            content: `PreToolUse hook produced invalid arguments for ${tool.name}: ${issues}`,
            isError: true,
            durationMs: Date.now() - startMs,
          });
        }
        finalArgs = reparsed.data;
      }
    } catch {
      // PreToolUse hook errors must not crash tool execution
    }

    if (scope.write) {
      scope.write.setPath(finalArgs.path);
      await scope.write.wait();
    }
    if (abortSignal?.aborted) {
      return emitAndReturn({ callId: call.id, toolName: tool.name, isError: true,
        content: "Cancelled: tool execution aborted before approval.", durationMs: 0 });
    }
    // 4. Permission Gate (enforces invariant: static deny / catastrophic / plan mode NEVER bypassed by hook allow)
    const decision = await this.permissionGate.authorize(
      call,
      tool,
      finalArgs,
      abortSignal,
      hookPermission,
    );
    if (decision.decision === "deny") {
      if (decision.userRejected) {
        opts?.onUserRejected?.();
      }
      return emitAndReturn({
        callId: call.id,
        toolName: tool.name,
        content: `Permission denied by user/policy for ${tool.name}: ${decision.reason ?? "rejected"}`,
        isError: true,
        durationMs: Date.now() - startMs,
      });
    }

    // 5. Execute inside tool_pipeline_core (measure execution duration excluding user approval wait time)
    let execStartMs: number | undefined;
    let rawOutput = "";
    let isError = false;
    let diff: string | undefined;
    let resultImages: ImageAttachment[] | undefined;
    try {
      const outcome = await runScheduled(tool.name, abortSignal, () => {
        execStartMs = Date.now();
        return tool.execute(finalArgs, {
          workspaceRoot: this.config.workspaceRoot,
          sessionId: this.getSessionId(),
          abortSignal,
          sandbox: this.sandbox,
          onOutput: (chunk) => {
            if (!isSuppressed()) {
              this.eventBus.emit({ type: "tool_output_delta", callId: call.id, toolName: tool.name, chunk });
            }
          },
        });
      });
      rawOutput = outcome.output;
      isError = Boolean(outcome.isError);
      diff = outcome.diff;
      resultImages = outcome.images && outcome.images.length > 0 ? outcome.images : undefined;
    } catch (err) {
      if (execStartMs === undefined && abortSignal?.aborted) {
        return emitAndReturn({ callId: call.id, toolName: tool.name, isError: true,
          content: "Cancelled: tool execution aborted while queued.", durationMs: 0 });
      }
      rawOutput = `Tool execution threw an error: ${(err as Error).message}`;
      isError = true;
    }

    if (decision.feedback && decision.feedback.trim()) {
      rawOutput = `${rawOutput}\n\n[User approval feedback]: ${decision.feedback.trim()}`;
    }

    // 6. PostToolUse / PostToolUseFailure Hooks (dual-track, crash-safe)
    try {
      const postHook = await this.hookEngine.runPostToolUse(
        tool.name,
        finalArgs,
        rawOutput,
        isError,
        abortSignal,
      );
      if (
        typeof postHook.updatedMcpOutput === "string" &&
        (tool.name.startsWith("mcp_") || tool.name.startsWith("mcp__"))
      ) {
        rawOutput = postHook.updatedMcpOutput;
      }
      if (preHookAdditionalContexts.length > 0) {
        rawOutput = `${rawOutput}\n\n${preHookAdditionalContexts.map((c) => `[PreToolUse Context]: ${c}`).join("\n")}`;
      }
      if (postHook.extraNotes && postHook.extraNotes.length > 0) {
        rawOutput = `${rawOutput}\n\n${postHook.extraNotes.join("\n")}`;
      }
    } catch {
      // PostToolUse hook errors must not discard tool output
    }
    if (isError) {
      try {
        const failHook = await this.hookEngine.runPostToolUseFailure(
          tool.name,
          finalArgs,
          rawOutput,
          Boolean(abortSignal?.aborted),
          abortSignal,
        );
        if (failHook.extraNotes && failHook.extraNotes.length > 0) {
          rawOutput = `${rawOutput}\n\n${failHook.extraNotes.join("\n")}`;
        }
      } catch {
        // PostToolUseFailure hook errors must not discard tool output
      }
    }

    // 7. Output Guard (head+tail truncation + spill to disk)
    const guarded = guardToolOutput(rawOutput, call.id, this.getOutputsDir(), {
      maxLines: this.config.toolOutputMaxLines,
      maxBytes: this.config.toolOutputMaxBytes,
    });

    return emitAndReturn({
      callId: call.id,
      toolName: tool.name,
      content: guarded.content,
      isError,
      truncatedRef: guarded.truncatedRef,
      diff,
      images: resultImages,
      durationMs: execStartMs === undefined ? 0 : Date.now() - execStartMs,
    });
  }
}
