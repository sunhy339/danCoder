import type {
  DanCoderConfig,
  LLMToolSchema,
  SandboxBackend,
  ToolCall,
  ToolCallBatch,
  ToolDefinition,
  ToolResult,
  ToolResultBatch,
} from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import { resolveExecutionProfile } from "../core/executionProfile.js";
import { COMPACT_LOCAL_DEFERRED_TOOL_NAMES } from "../core/localModelProfile.js";
import type { ToolPipelineExecutor } from "../core/reactLoop.js";
import type { HookEngine } from "./hookEngine.js";
import type { PermissionGate } from "./permissionGate.js";
import {
  CODE_MODE_TOOL_NAME,
  createCodeModeTool,
  type CodeModeSubcallResult,
  type CodeModeToolInfo,
} from "./codeModeTool.js";
import {
  CALL_DEFERRED_TOOL_NAME,
  createCallDeferredToolDefinition,
  createToolSearchToolDefinition,
  resolveEffectiveSchedulingCall,
  searchDeferredTools,
  TOOL_SEARCH_NAME,
} from "./deferredToolBridge.js";
import { StreamingToolExecutor, type StreamingToolRunner } from "./streamingToolExecutor.js";
import { normalizeToolArguments, resolveCanonicalToolName } from "../core/toolCallAdapter.js";
import {
  COORDINATOR_MODE_ALLOWED_TOOLS,
  listReadOnlyCodeModeTools,
  partitionToolCallBatch,
  prepareToolCallArguments,
  SEQUENTIAL_SAFE_TOOLS,
  type ToolCallPartition,
} from "./toolBatchPartitioner.js";
import { getMaxToolConcurrency, runWithConcurrencyLimit, WriteReservation } from "./toolScheduling.js";
import {
  executeReadOnlyCodeModeSubcall,
  runSinglePipelineTool,
  type SingleToolExecutionDeps,
  type SingleToolOptions,
} from "./toolSingleExecutor.js";

export { DEFAULT_MAX_TOOL_CONCURRENCY, getMaxToolConcurrency, runWithConcurrencyLimit } from "./toolScheduling.js";
export { COORDINATOR_MODE_ALLOWED_TOOLS, partitionToolCallBatch, type ToolCallPartition };

/**
 * Orchestrates tool_pipeline_in -> tool_pipeline_core -> tool_pipeline_out.
 * Runs read-only and disjoint edit partitions in parallel and side-effect tools sequentially.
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
    for (const t of tools) this.registry.set(t.name, t);
    this.registry.set(
      TOOL_SEARCH_NAME,
      createToolSearchToolDefinition({
        searchDeferred: (query, limit) => this.searchAndActivateDeferred(query, limit),
        listVisibleDeferredNames: () =>
          [...this.registry.values()]
            .filter((t) => this.isToolEffectivelyDeferred(t) && this.isToolVisibleInCurrentMode(t))
            .map((t) => t.name)
            .sort(),
      }),
    );
    this.registry.set(CALL_DEFERRED_TOOL_NAME, createCallDeferredToolDefinition());
    this.registry.set(
      CODE_MODE_TOOL_NAME,
      createCodeModeTool({
        listReadOnlyTools: (query) => this.listReadOnlyTools(query),
        executeReadOnlySubcall: (toolName, args, abortSignal) => this.executeReadOnlySubcall(toolName, args, abortSignal),
      }),
    );
  }

  private singleDeps(): SingleToolExecutionDeps {
    return {
      config: this.config,
      registry: this.registry,
      activatedDeferred: this.activatedDeferred,
      isCoordinatorMode: () => this.coordinatorMode,
      lookupTool: (name) => this.lookupTool(name),
      hookEngine: this.hookEngine,
      permissionGate: this.permissionGate,
      sandbox: this.sandbox,
      eventBus: this.eventBus,
      getOutputsDir: this.getOutputsDir,
      getSessionId: this.getSessionId,
    };
  }

  searchAndActivateDeferred(query: string, limit = 8): ToolDefinition<any>[] {
    const top = searchDeferredTools(
      this.registry,
      query,
      limit,
      (t) => this.isToolVisibleInCurrentMode(t),
      (t) => this.isToolEffectivelyDeferred(t),
    );
    for (const t of top) {
      if (!this.activatedDeferred.has(t.name)) {
        this.activatedDeferred.add(t.name);
        this.activatedDeferredOrder.push(t.name);
      }
    }
    return top;
  }

  registerTools(tools: ToolDefinition<any>[]): void {
    for (const t of tools) this.registry.set(t.name, t);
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

  listReadOnlyTools(query?: string): CodeModeToolInfo[] {
    return listReadOnlyCodeModeTools(this.registry, query);
  }

  executeReadOnlySubcall(
    toolName: string,
    args: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ): Promise<CodeModeSubcallResult> {
    return executeReadOnlyCodeModeSubcall(this.singleDeps(), toolName, args, abortSignal);
  }

  private isToolVisibleInCurrentMode(t: ToolDefinition<any>): boolean {
    const isPlanMode = this.permissionGate.getMode() === "plan";
    if (this.coordinatorMode && !COORDINATOR_MODE_ALLOWED_TOOLS.has(t.name)) return false;
    if (isPlanMode) {
      if (t.name === "enter_plan_mode") return false;
      if (t.name === "exit_plan_mode" || t.name === CALL_DEFERRED_TOOL_NAME) return true;
      return Boolean(t.readOnly);
    }
    if (t.name === "exit_plan_mode") return false;
    return true;
  }

  private isToolEffectivelyDeferred(t: ToolDefinition<any>): boolean {
    if (t.deferred) return true;
    if (this.coordinatorMode) return false;
    if (resolveExecutionProfile(this.config, { teamMode: this.coordinatorMode }).isCompactMode) {
      if (this.permissionGate.getMode() === "plan" && t.name === "exit_plan_mode") return false;
      return COMPACT_LOCAL_DEFERRED_TOOL_NAMES.has(t.name);
    }
    return false;
  }

  getRuntimeToolManifest(): { eagerNames: string[]; deferredNames: string[] } {
    const isPlanMode = this.permissionGate.getMode() === "plan";
    const eagerNames: string[] = [];
    const deferredNames: string[] = [];
    for (const t of this.registry.values()) {
      if (!this.isToolVisibleInCurrentMode(t)) continue;
      if ((isPlanMode && t.name === "exit_plan_mode") || !this.isToolEffectivelyDeferred(t)) {
        eagerNames.push(t.name);
      } else {
        deferredNames.push(t.name);
      }
    }
    eagerNames.sort();
    deferredNames.sort();
    return { eagerNames, deferredNames };
  }

  getToolSchemas(): LLMToolSchema[] {
    const isPlanMode = this.permissionGate.getMode() === "plan";
    return [...this.registry.values()]
      .filter((t) => {
        if (!this.isToolVisibleInCurrentMode(t)) return false;
        if (isPlanMode && t.name === "exit_plan_mode") return true;
        return !this.isToolEffectivelyDeferred(t);
      })
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((t) => ({ name: t.name, description: t.description, parameters: t.jsonSchema }));
  }

  private lookupTool(name: string): ToolDefinition<any> | undefined {
    const direct = this.registry.get(name);
    if (direct) return direct;
    for (const t of this.registry.values()) {
      if (t.aliases?.includes(name)) return t;
    }
    const canonical = resolveCanonicalToolName(name);
    return canonical !== name ? this.registry.get(canonical) : undefined;
  }

  canRunSpeculatively(call: ToolCall): boolean {
    const { effectiveCall } = resolveEffectiveSchedulingCall(call, this.registry);
    const def = this.lookupTool(effectiveCall.name);
    if (!def || !def.readOnly || def.riskLevel !== "safe") return false;
    if (SEQUENTIAL_SAFE_TOOLS.has(def.name)) return false;
    const prepared = prepareToolCallArguments(def.name, effectiveCall);
    if (!prepared.ok) return false;
    try {
      const parsed = def.schema.safeParse(prepared.args);
      if (!parsed.success) return false;
      return this.permissionGate.wouldAutoAllow(def, parsed.data);
    } catch {
      return false;
    }
  }

  createStreamingExecutor(abortSignal?: AbortSignal, onFirstEarlyStart?: () => void): StreamingToolRunner {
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
    return `${call.name}(${cmd.length > 48 ? `${cmd.slice(0, 48)}…` : cmd})`;
  }

  async executeBatch(batch: ToolCallBatch): Promise<ToolResultBatch> {
    const partitions = partitionToolCallBatch(batch.calls, this.registry, this.permissionGate.getMode(), this.config.workspaceRoot);
    const resultMap = new Map<string, ToolResult>();
    const maxConcurrency = getMaxToolConcurrency();
    let failedShellDesc: string | null = null;
    let batchUserRejected = false;

    const emitSyntheticSkip = (call: ToolCall, content: string): ToolResult => {
      const res: ToolResult = { callId: call.id, toolName: call.name, content, isError: true, durationMs: 0 };
      this.eventBus.emit({ type: "tool_start", callId: call.id, toolName: call.name, args: call.arguments });
      this.eventBus.emit({ type: "tool_end", callId: res.callId, toolName: res.toolName, isError: true, summary: content.slice(0, 120), output: content, durationMs: 0 });
      return res;
    };

    for (const part of partitions) {
      if (batch.abortSignal?.aborted) break;
      if (part.mode === "parallel") {
        const settled = await runWithConcurrencyLimit(part.calls, maxConcurrency, (call) =>
          this.executeSingle(call, batch.abortSignal, { onUserRejected: () => { batchUserRejected = true; } }),
        );
        for (const r of settled) resultMap.set(r.callId, r);
      } else {
        for (const call of part.calls) {
          if (batch.abortSignal?.aborted) break;
          const canonicalCallName = resolveCanonicalToolName(call.name);
          if (failedShellDesc && canonicalCallName === "run_shell") {
            const skipped = emitSyntheticSkip(call, `Cancelled: earlier shell command ${failedShellDesc} errored.`);
            resultMap.set(skipped.callId, skipped);
            continue;
          }
          if (batchUserRejected) {
            const { effectiveCall } = resolveEffectiveSchedulingCall(call, this.registry);
            const def = this.lookupTool(effectiveCall.name);
            const autoAllowed = def
              ? this.permissionGate.wouldAutoAllow(def, normalizeToolArguments(def.name, effectiveCall.arguments ?? {}))
              : false;
            if (!autoAllowed) {
              const skipped = emitSyntheticSkip(call, "Cancelled: user rejected an earlier tool approval in this batch.");
              resultMap.set(skipped.callId, skipped);
              continue;
            }
          }
          const res = await this.executeSingle(call, batch.abortSignal, { onUserRejected: () => { batchUserRejected = true; } });
          resultMap.set(res.callId, res);
          if (canonicalCallName === "run_shell" && res.isError && !failedShellDesc) {
            failedShellDesc = this.describeShellCall(call);
          }
        }
      }
    }

    const ordered: ToolResult[] = [];
    for (const call of batch.calls) {
      const r = resultMap.get(call.id);
      if (r) ordered.push(r);
    }
    return { turnId: batch.turnId, step: batch.step, results: ordered };
  }

  private async executeSingle(call: ToolCall, abortSignal?: AbortSignal, opts?: SingleToolOptions): Promise<ToolResult> {
    const scope: { write?: WriteReservation } = {};
    try {
      return await runSinglePipelineTool(this.singleDeps(), call, scope, abortSignal, opts);
    } finally {
      scope.write?.release();
    }
  }
}
