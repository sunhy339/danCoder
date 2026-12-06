import type { ToolCall, ToolCallBatch, ToolResult, ToolResultBatch } from "../contracts/types.js";

export interface StreamingToolRunner {
  /** Called as soon as a tool call finishes streaming from the LLM. */
  enqueue(call: ToolCall): void;
  /** Cancels any speculative in-flight early tool runs (e.g. stream error/fallback/abort). */
  discard(): void;
  /**
   * Awaits any early-started read-only tools, executes remaining queued tools via the
   * order-preserving batch executor, and returns results strictly in original `allCalls` order.
   */
  finalize(allCalls: ToolCall[], turnId: string, step: number): Promise<ToolResultBatch>;
  /** Diagnostic count of tool calls that launched early during LLM streaming. */
  getEarlyStartedCount(): number;
}

export interface StreamingToolExecutorHooks {
  /** Returns true only for concurrency-safe, read-only, non-interactive tools that never prompt. */
  canRunSpeculatively(call: ToolCall): boolean;
  /** Executes a single early-started tool call with a child AbortSignal. */
  executeSingle(call: ToolCall, abortSignal?: AbortSignal): Promise<ToolResult>;
  /** Executes remaining calls (from the first write/barrier onward) with full order preservation. */
  executeRemainingBatch(batch: ToolCallBatch): Promise<ToolResultBatch>;
  /** Optional callback fired once when the first early tool begins running during streaming. */
  onFirstEarlyStart?: () => void;
}

/**
 * Speculative Streaming Tool Executor with strict Write-Barrier ordering:
 * - While the LLM is still streaming tool calls in a turn, consecutive leading
 *   read-only, safe, non-interactive tool calls start executing in parallel immediately.
 * - The moment any write / shell / sequential / unknown / approval-gated tool arrives,
 *   a write barrier is raised: that tool and every subsequent tool in the turn wait until
 *   stream completion and execute in strict causal order after the early reads finish.
 * - On stream error, fallback retry, or user abort, `discard()` aborts only the child
 *   controller for speculative reads without disturbing the outer turn signal.
 */
export class StreamingToolExecutor implements StreamingToolRunner {
  private readonly childAbort = new AbortController();
  private readonly onParentAbort?: () => void;
  private readonly earlyPromises = new Map<string, Promise<ToolResult>>();
  private barrierEncountered = false;
  private discarded = false;
  private notifiedFirstStart = false;

  constructor(
    private readonly hooks: StreamingToolExecutorHooks,
    private readonly parentAbortSignal?: AbortSignal,
  ) {
    if (parentAbortSignal) {
      if (parentAbortSignal.aborted) {
        this.childAbort.abort();
      } else {
        this.onParentAbort = () => this.childAbort.abort();
        parentAbortSignal.addEventListener("abort", this.onParentAbort, { once: true });
      }
    }
  }

  enqueue(call: ToolCall): void {
    if (this.discarded || this.barrierEncountered || this.childAbort.signal.aborted) {
      return;
    }
    if (this.earlyPromises.has(call.id)) {
      return;
    }

    if (!this.hooks.canRunSpeculatively(call)) {
      // Raise strict write barrier: do not run this or any later call ahead of it
      this.barrierEncountered = true;
      return;
    }

    if (!this.notifiedFirstStart) {
      this.notifiedFirstStart = true;
      this.hooks.onFirstEarlyStart?.();
    }

    const promise = this.hooks
      .executeSingle(call, this.childAbort.signal)
      .catch((err): ToolResult => ({
        callId: call.id,
        toolName: call.name,
        content: `Tool execution failed: ${err instanceof Error ? err.message : String(err)}`,
        isError: true,
        durationMs: 0,
      }));
    this.earlyPromises.set(call.id, promise);
  }

  discard(): void {
    if (this.discarded) return;
    this.discarded = true;
    this.childAbort.abort();
    this.cleanupParentListener();
  }

  getEarlyStartedCount(): number {
    return this.earlyPromises.size;
  }

  async finalize(allCalls: ToolCall[], turnId: string, step: number): Promise<ToolResultBatch> {
    try {
      const resultMap = new Map<string, ToolResult>();

      // 1. Await all early-started leading read-only tools before crossing any write barrier
      if (this.earlyPromises.size > 0) {
        const earlyEntries = [...this.earlyPromises.entries()];
        const settled = await Promise.all(earlyEntries.map(([, p]) => p));
        for (let i = 0; i < earlyEntries.length; i++) {
          resultMap.set(earlyEntries[i][0], settled[i]);
        }
      }

      // 2. Execute remaining calls (from the barrier onward, or any that weren't streamed early)
      const remaining = allCalls.filter((c) => !resultMap.has(c.id));
      if (remaining.length > 0 && !this.parentAbortSignal?.aborted && !this.discarded) {
        const restBatch = await this.hooks.executeRemainingBatch({
          turnId,
          step,
          calls: remaining,
          abortSignal: this.parentAbortSignal,
        });
        for (const r of restBatch.results) {
          resultMap.set(r.callId, r);
        }
      }

      // 3. Reassemble strictly in the original emission order of `allCalls`
      const ordered: ToolResult[] = [];
      for (const call of allCalls) {
        const r = resultMap.get(call.id);
        if (r) ordered.push(r);
      }
      return { turnId, step, results: ordered };
    } finally {
      this.cleanupParentListener();
    }
  }

  private cleanupParentListener(): void {
    if (this.parentAbortSignal && this.onParentAbort) {
      this.parentAbortSignal.removeEventListener("abort", this.onParentAbort);
    }
  }
}
