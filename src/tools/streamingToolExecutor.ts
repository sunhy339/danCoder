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
  /** Call IDs of speculative tools that were started early during streaming. */
  getEarlyStartedCallIds(): string[];
}

export interface StreamingToolExecutorHooks {
  /** Returns true only for concurrency-safe, read-only, non-interactive tools that never prompt. */
  canRunSpeculatively(call: ToolCall): boolean;
  /** Executes a single early-started tool call with a child AbortSignal and discard check. */
  executeSingle(call: ToolCall, abortSignal?: AbortSignal, isDiscarded?: () => boolean): Promise<ToolResult>;
  /** Executes remaining calls (from the first write/barrier onward) with full order preservation. */
  executeRemainingBatch(batch: ToolCallBatch): Promise<ToolResultBatch>;
  /** Optional callback fired once when the first early tool begins running during streaming. */
  onFirstEarlyStart?: () => void;
  /** Max concurrent speculative tool executions in flight (default 10). */
  maxConcurrency?: number;
}

/**
 * Speculative Streaming Tool Executor with strict Write-Barrier ordering & bounded concurrency:
 * - While the LLM is still streaming tool calls in a turn, consecutive leading
 *   read-only, safe, non-interactive tool calls start executing in parallel immediately
 *   (bounded by `maxConcurrency`).
 * - The moment any write / shell / sequential / unknown / invalid / approval-gated tool arrives,
 *   a write barrier is raised: that tool and every subsequent tool in the turn wait until
 *   stream completion and execute in strict causal order after the early reads finish.
 * - On stream error, fallback retry, or user abort, `discard()` aborts only the child
 *   controller for speculative reads without disturbing the outer turn signal, and suppresses
 *   late UI events from discarded runs.
 */
export class StreamingToolExecutor implements StreamingToolRunner {
  private readonly childAbort = new AbortController();
  private readonly onParentAbort?: () => void;
  private readonly earlyPromises = new Map<string, Promise<ToolResult>>();
  private readonly pendingQueue: Array<{
    call: ToolCall;
    resolve: (res: ToolResult) => void;
  }> = [];
  private activeCount = 0;
  private readonly maxConcurrency: number;
  private barrierEncountered = false;
  private discarded = false;
  private notifiedFirstStart = false;

  constructor(
    private readonly hooks: StreamingToolExecutorHooks,
    private readonly parentAbortSignal?: AbortSignal,
  ) {
    this.maxConcurrency = Math.max(1, hooks.maxConcurrency ?? 10);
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

    const promise = new Promise<ToolResult>((resolve) => {
      this.pendingQueue.push({ call, resolve });
      this.pumpQueue();
    });
    this.earlyPromises.set(call.id, promise);
  }

  private pumpQueue(): void {
    while (this.activeCount < this.maxConcurrency && this.pendingQueue.length > 0) {
      const next = this.pendingQueue.shift()!;
      if (this.discarded || this.childAbort.signal.aborted) {
        next.resolve({
          callId: next.call.id,
          toolName: next.call.name,
          content: "Cancelled: speculative stream execution discarded.",
          isError: true,
          durationMs: 0,
        });
        continue;
      }
      this.activeCount += 1;
      void this.hooks
        .executeSingle(next.call, this.childAbort.signal, () => this.discarded)
        .catch((err): ToolResult => ({
          callId: next.call.id,
          toolName: next.call.name,
          content: `Tool execution failed: ${err instanceof Error ? err.message : String(err)}`,
          isError: true,
          durationMs: 0,
        }))
        .then((res) => {
          this.activeCount -= 1;
          next.resolve(res);
          this.pumpQueue();
        });
    }
  }

  discard(): void {
    if (this.discarded) return;
    this.discarded = true;
    this.childAbort.abort();
    // Resolve any queued-but-unstarted speculative promises immediately so nothing hangs
    while (this.pendingQueue.length > 0) {
      const next = this.pendingQueue.shift()!;
      next.resolve({
        callId: next.call.id,
        toolName: next.call.name,
        content: "Cancelled: speculative stream execution discarded.",
        isError: true,
        durationMs: 0,
      });
    }
    this.cleanupParentListener();
  }

  getEarlyStartedCount(): number {
    return this.earlyPromises.size;
  }

  getEarlyStartedCallIds(): string[] {
    return [...this.earlyPromises.keys()];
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
