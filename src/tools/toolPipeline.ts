import path from "node:path";
import { z } from "zod";
import type {
  DanCoderConfig,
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
import { guardToolOutput } from "./outputGuard.js";
import { StreamingToolExecutor, type StreamingToolRunner } from "./streamingToolExecutor.js";

export const DEFAULT_MAX_TOOL_CONCURRENCY = 10;

export function getMaxToolConcurrency(): number {
  const raw = Number.parseInt(process.env.DANCODER_MAX_TOOL_CONCURRENCY || "", 10);
  if (Number.isFinite(raw) && raw >= 1 && raw <= 64) {
    return raw;
  }
  return DEFAULT_MAX_TOOL_CONCURRENCY;
}

/**
 * Bounded concurrency pool: runs at most `limit` async tasks simultaneously while preserving
 * input order in the returned array.
 */
export async function runWithConcurrencyLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const cap = Math.max(1, Math.min(limit, items.length));
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  const runWorker = async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  };

  await Promise.all(Array.from({ length: cap }, () => runWorker()));
  return results;
}

function normalizeCanonicalEditPath(rawPath: string, workspaceRoot?: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  const resolved = path.resolve(workspaceRoot || process.cwd(), trimmed);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

const SEQUENTIAL_SAFE_TOOLS = new Set([
  "ask_user_question",
  "exit_plan_mode",
  "update_plan",
  "task_create",
  "task_update",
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
    const def = registry.get(call.name);
    const isParallelRead = Boolean(def?.readOnly && !SEQUENTIAL_SAFE_TOOLS.has(call.name));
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

    const isFileEdit = call.name === "edit_file" || call.name === "write_file";
    const rawPath =
      isFileEdit && call.arguments && typeof call.arguments === "object"
        ? String((call.arguments as Record<string, unknown>).path ?? "")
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

  /**
   * Returns true if a tool call is safe to start speculatively while the LLM is still streaming:
   * - Registered read-only tool
   * - Not in SEQUENTIAL_SAFE_TOOLS
   * - Risk level is "safe" and PermissionGate immediately allows it without interactive approval
   */
  canRunSpeculatively(call: ToolCall): boolean {
    const def = this.registry.get(call.name);
    if (!def || !def.readOnly || def.riskLevel !== "safe") return false;
    if (SEQUENTIAL_SAFE_TOOLS.has(call.name)) return false;
    if (call.arguments && typeof call.arguments === "object" && "__parseError" in call.arguments) {
      return false;
    }
    try {
      const parsed = def.schema.safeParse(call.arguments ?? {});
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
          if (failedShellDesc && call.name === "run_shell") {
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
            const def = this.registry.get(call.name);
            const autoAllowed = def
              ? this.permissionGate.wouldAutoAllow(def, call.arguments ?? {})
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
          if (call.name === "run_shell" && res.isError && !failedShellDesc) {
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
    opts?: { isDiscarded?: () => boolean; onUserRejected?: () => void },
  ): Promise<ToolResult> {
    const startMs = Date.now();
    const isSuppressed = () => Boolean(opts?.isDiscarded?.());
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
        });
      }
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
    const preHook = await this.hookEngine.runPreToolUse(call.name, parsed.data, abortSignal);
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
      if (decision.userRejected) {
        opts?.onUserRejected?.();
      }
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
        onOutput: (chunk) => {
          if (!isSuppressed()) {
            this.eventBus.emit({
              type: "tool_output_delta",
              callId: call.id,
              toolName: call.name,
              chunk,
            });
          }
        },
      });
      rawOutput = outcome.output;
      isError = Boolean(outcome.isError);
      diff = outcome.diff;
    } catch (err) {
      rawOutput = `Tool execution threw an error: ${(err as Error).message}`;
      isError = true;
    }

    // 6. PostToolUse Hook (dual-track)
    const postHook = await this.hookEngine.runPostToolUse(
      call.name,
      finalArgs,
      rawOutput,
      isError,
      abortSignal,
    );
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
