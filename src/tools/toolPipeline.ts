import { z } from "zod";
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
import type { ToolPipelineExecutor } from "../core/reactLoop.js";
import type { HookEngine } from "./hookEngine.js";
import type { PermissionGate } from "./permissionGate.js";
import { guardToolOutput } from "./outputGuard.js";

/**
 * Orchestrates tool_pipeline_in -> tool_pipeline_core -> tool_pipeline_out.
 * Runs read-only tools in parallel and side-effect tools sequentially.
 */
export class ToolPipeline implements ToolPipelineExecutor {
  private registry = new Map<string, ToolDefinition<any>>();
  private activatedDeferred = new Set<string>();
  private activatedDeferredOrder: string[] = [];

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
    this.registry.set("tool_search", this.createToolSearchTool());
  }

  private createToolSearchTool(): ToolDefinition<{ query: string; limit?: number }> {
    return {
      name: "tool_search",
      description:
        "Search deferred/MCP tools by keyword and activate their full schemas for immediate use in the next step.",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        query: z.string().min(1),
        limit: z.number().int().positive().max(15).optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Keywords to search tool names and descriptions" },
          limit: { type: "integer", description: "Max tools to activate (default 8)" },
        },
        required: ["query"],
      },
      execute: async (args) => {
        const matched = this.searchAndActivateDeferred(args.query, args.limit ?? 8);
        if (matched.length === 0) {
          const allDeferred = [...this.registry.values()]
            .filter((t) => t.deferred)
            .map((t) => t.name);
          return {
            output:
              allDeferred.length === 0
                ? "No deferred tools are currently registered."
                : `No deferred tools matched "${args.query}". Available deferred tools: ${allDeferred.slice(0, 20).join(", ")}`,
          };
        }
        const lines = matched.map((t) => `- ${t.name}: ${t.description}`);
        return {
          output: `Activated ${matched.length} deferred tool(s) for this session (now callable):\n${lines.join("\n")}`,
        };
      },
    };
  }

  searchAndActivateDeferred(query: string, limit = 8): ToolDefinition<any>[] {
    const tokens = query
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    const scored: Array<{ tool: ToolDefinition<any>; score: number }> = [];

    for (const tool of this.registry.values()) {
      if (!tool.deferred) continue;
      const hay = `${tool.name} ${tool.description}`.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (tool.name.toLowerCase().includes(tok)) score += 3;
        else if (hay.includes(tok)) score += 1;
      }
      if (score > 0 || query.trim() === "*") {
        scored.push({ tool, score: Math.max(1, score) });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    const top = scored.slice(0, limit).map((s) => s.tool);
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
   * Returns KV-cache-stable tool schemas:
   * 1) Always-on tools first in deterministic alphabetical order
   * 2) Activated deferred tools appended strictly in activation order (append-only)
   */
  getToolSchemas(): LLMToolSchema[] {
    const baseTools = [...this.registry.values()]
      .filter((t) => !t.deferred)
      .sort((a, b) => a.name.localeCompare(b.name));
    const deferredTools: ToolDefinition<any>[] = [];
    for (const name of this.activatedDeferredOrder) {
      const t = this.registry.get(name);
      if (t && t.deferred) deferredTools.push(t);
    }
    return [...baseTools, ...deferredTools].map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.jsonSchema,
    }));
  }

  async executeBatch(batch: ToolCallBatch): Promise<ToolResultBatch> {
    const readOnlyCalls: ToolCall[] = [];
    const mutatingCalls: ToolCall[] = [];

    const SEQUENTIAL_SAFE_TOOLS = new Set([
      "ask_user_question",
      "exit_plan_mode",
      "update_plan",
      "task_create",
      "task_update",
    ]);
    for (const call of batch.calls) {
      const def = this.registry.get(call.name);
      if (def?.readOnly && !SEQUENTIAL_SAFE_TOOLS.has(call.name)) {
        readOnlyCalls.push(call);
      } else {
        mutatingCalls.push(call);
      }
    }

    const resultMap = new Map<string, ToolResult>();

    // Execute read-only tools in parallel
    if (readOnlyCalls.length > 0) {
      const settled = await Promise.all(
        readOnlyCalls.map((call) => this.executeSingle(call, batch.abortSignal)),
      );
      for (const r of settled) resultMap.set(r.callId, r);
    }

    // Execute mutating tools:
    // Disjoint file-edit calls (edit_file / write_file targeting distinct paths) can safely run in parallel
    // when permission mode does not require interactive per-edit prompts; all other mutating/shell calls run sequentially.
    const mode = this.permissionGate.getMode();
    const canParallelEdit = mode === "bypass" || mode === "auto-edit";
    const parallelFileEdits: ToolCall[] = [];
    const sequentialMutating: ToolCall[] = [];
    const claimedPaths = new Set<string>();

    for (const call of mutatingCalls) {
      const isFileEdit = call.name === "edit_file" || call.name === "write_file";
      const rawPath =
        isFileEdit && call.arguments && typeof call.arguments === "object"
          ? String((call.arguments as Record<string, unknown>).path ?? "").replace(/\\/g, "/").toLowerCase()
          : "";
      if (canParallelEdit && isFileEdit && rawPath && !claimedPaths.has(rawPath)) {
        claimedPaths.add(rawPath);
        parallelFileEdits.push(call);
      } else {
        sequentialMutating.push(call);
      }
    }

    if (parallelFileEdits.length > 0 && !batch.abortSignal?.aborted) {
      const settled = await Promise.all(
        parallelFileEdits.map((call) => this.executeSingle(call, batch.abortSignal)),
      );
      for (const r of settled) resultMap.set(r.callId, r);
    }

    for (const call of sequentialMutating) {
      if (batch.abortSignal?.aborted) break;
      const res = await this.executeSingle(call, batch.abortSignal);
      resultMap.set(res.callId, res);
    }

    // Preserve original call order
    const ordered: ToolResult[] = [];
    for (const call of batch.calls) {
      const r = resultMap.get(call.id);
      if (r) ordered.push(r);
    }

    return { turnId: batch.turnId, step: batch.step, results: ordered };
  }

  private async executeSingle(call: ToolCall, abortSignal?: AbortSignal): Promise<ToolResult> {
    const startMs = Date.now();
    this.eventBus.emit({
      type: "tool_start",
      callId: call.id,
      toolName: call.name,
      args: call.arguments,
    });

    const emitAndReturn = (result: ToolResult): ToolResult => {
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
      });
      return result;
    };

    // 1. Lookup tool
    const tool = this.registry.get(call.name);
    if (!tool) {
      return emitAndReturn({
        callId: call.id,
        toolName: call.name,
        content: `Unknown tool "${call.name}". Available tools: ${[...this.registry.keys()].join(", ")}`,
        isError: true,
        durationMs: Date.now() - startMs,
      });
    }

    // 2. JSON parse error or Zod Schema validation -> return recoverable error ToolResult
    if (typeof call.arguments.__parseError === "string") {
      return emitAndReturn({
        callId: call.id,
        toolName: call.name,
        content: `Invalid tool arguments: ${call.arguments.__parseError}. Please fix the JSON and retry.`,
        isError: true,
        durationMs: Date.now() - startMs,
      });
    }

    const parsed = tool.schema.safeParse(call.arguments);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      return emitAndReturn({
        callId: call.id,
        toolName: call.name,
        content: `Schema validation failed for ${call.name}: ${issues}`,
        isError: true,
        durationMs: Date.now() - startMs,
      });
    }

    // 3. PreToolUse Hook (dual-track)
    const preHook = await this.hookEngine.runPreToolUse(call.name, parsed.data);
    if (preHook.action === "block") {
      return emitAndReturn({
        callId: call.id,
        toolName: call.name,
        content: `Blocked by PreToolUse hook: ${preHook.reason ?? "denied"}`,
        isError: true,
        durationMs: Date.now() - startMs,
      });
    }
    const finalArgs = preHook.modifiedArgs ?? parsed.data;

    // 4. Permission Gate
    const decision = await this.permissionGate.authorize(call, tool, finalArgs, abortSignal);
    if (decision.decision === "deny") {
      return emitAndReturn({
        callId: call.id,
        toolName: call.name,
        content: `Permission denied by user/policy for ${call.name}: ${decision.reason ?? "rejected"}`,
        isError: true,
        durationMs: Date.now() - startMs,
      });
    }

    // 5. Execute inside tool_pipeline_core (measure execution duration excluding user approval wait time)
    const execStartMs = Date.now();
    let rawOutput = "";
    let isError = false;
    let diff: string | undefined;
    try {
      const outcome = await tool.execute(finalArgs, {
        workspaceRoot: this.config.workspaceRoot,
        sessionId: this.getSessionId(),
        abortSignal,
        sandbox: this.sandbox,
        onOutput: (chunk) =>
          this.eventBus.emit({
            type: "tool_output_delta",
            callId: call.id,
            toolName: call.name,
            chunk,
          }),
      });
      rawOutput = outcome.output;
      isError = Boolean(outcome.isError);
      diff = outcome.diff;
    } catch (err) {
      rawOutput = `Tool execution threw an error: ${(err as Error).message}`;
      isError = true;
    }

    // 6. PostToolUse Hook (dual-track)
    const postHook = await this.hookEngine.runPostToolUse(call.name, finalArgs, rawOutput, isError);
    if (postHook.extraNotes && postHook.extraNotes.length > 0) {
      rawOutput = `${rawOutput}\n\n${postHook.extraNotes.join("\n")}`;
    }

    // 7. Output Guard (head+tail truncation + spill to disk)
    const guarded = guardToolOutput(rawOutput, call.id, this.getOutputsDir(), {
      maxLines: this.config.toolOutputMaxLines,
      maxBytes: this.config.toolOutputMaxBytes,
    });

    return emitAndReturn({
      callId: call.id,
      toolName: call.name,
      content: guarded.content,
      isError,
      truncatedRef: guarded.truncatedRef,
      diff,
      durationMs: Date.now() - execStartMs,
    });
  }
}
