import type { Edge } from "@xyflow/react";
import type {
  SpatialConvergenceBadge,
  SpatialEdgeKind,
  SpatialJoinPolicy,
  SpatialResultRecord,
  SpatialWindowState,
} from "./types";

export interface ConvergenceEvaluation {
  ready: boolean;
  blocked: boolean;
  policy: SpatialJoinPolicy;
  signature: string;
  alreadyTriggered: boolean;
  satisfiedCount: number;
  totalRequired: number;
  hasDependencyEdges: boolean;
  consumedInputs: SpatialResultRecord[];
  noteUpstreams: SpatialWindowState[];
  pendingUpstreamIds: string[];
  failedUpstreamIds: string[];
  staleUpstreamIds: string[];
  reason: string;
}

/**
 * Returns the explicit edge kind. Existing/legacy edges default to "context"
 * so they are NEVER silently upgraded into auto-triggering dependency edges.
 */
export function getSpatialEdgeKind(edge: Edge): SpatialEdgeKind {
  const kind = (edge.data as Record<string, unknown> | undefined)?.edgeKind;
  return kind === "dependency" ? "dependency" : "context";
}

export function createSpatialRunId(windowId: string, attempt: number): string {
  return `sp_${windowId}_${attempt}_${Date.now().toString(36)}`;
}

export function nextResultVersion(win: SpatialWindowState): number {
  return (win.lastResult?.resultVersion ?? 0) + 1;
}

export function buildResultRecord(opts: {
  window: SpatialWindowState;
  runId: string;
  attempt: number;
  status: "done" | "stuck" | "error" | "cancelled";
  output: string;
  producedAt?: number;
}): SpatialResultRecord {
  return {
    sourceNodeId: opts.window.id,
    sourceTitle: opts.window.title,
    runId: opts.runId,
    attempt: opts.attempt,
    status: opts.status,
    resultVersion: nextResultVersion(opts.window),
    output: opts.output,
    producedAt: opts.producedAt ?? Date.now(),
  };
}

/**
 * Cycle-safe transitive propagation: whenever an upstream window is re-run,
 * mark all reachable downstream windows that already produced a result as stale
 * and clear their lastTriggeredSignature so the new round can converge cleanly.
 */
export function markDownstreamStale(
  windows: SpatialWindowState[],
  edges: Edge[],
  sourceId: string,
  reason: string,
): SpatialWindowState[] {
  const downstreamIds = new Set<string>();
  const queue = [sourceId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const e of edges) {
      if (e.source === cur && getSpatialEdgeKind(e) === "dependency" && e.target !== sourceId && !downstreamIds.has(e.target)) {
        downstreamIds.add(e.target);
        queue.push(e.target);
      }
    }
  }
  if (downstreamIds.size === 0) return windows;
  return windows.map((w) => {
    if (!downstreamIds.has(w.id) || w.kind === "note") return w;
    const hasPreviousResult = Boolean(w.lastResult || w.lastOutput || w.status === "done");
    return {
      ...w,
      stale: hasPreviousResult ? true : w.stale,
      staleReason: hasPreviousResult ? reason : w.staleReason,
      lastTriggeredSignature: undefined,
    };
  });
}

function buildSignature(policy: SpatialJoinPolicy, inputs: SpatialResultRecord[]): string {
  if (inputs.length === 0) return "";
  const canonical = [...inputs]
    .sort((a, b) => a.sourceNodeId.localeCompare(b.sourceNodeId))
    .map((r) => `${r.sourceNodeId}@${r.runId}:v${r.resultVersion}:a${r.attempt}:${r.status}`)
    .join("|");
  return `${policy}::${canonical}`;
}

/**
 * Evaluates fan-in convergence for `targetId` under `ALL` or `ANY` join policy.
 *
 * - `mode: "auto"` inspects only `dependency` edges (notes are attached as context).
 * - `mode: "manual"` inspects `dependency` edges if any exist; otherwise falls back to
 *   all incoming edges for context assembly without blocking free-form collaboration.
 * - `expectedRoundRunIds`: optional map of `{ [upstreamId]: runId }` for strict round checks.
 */
export function evaluateConvergence(opts: {
  targetId: string;
  windows: SpatialWindowState[];
  edges: Edge[];
  mode?: "auto" | "manual";
  expectedRoundRunIds?: Record<string, string>;
}): ConvergenceEvaluation {
  const { targetId, windows, edges, mode = "auto", expectedRoundRunIds } = opts;
  const target = windows.find((w) => w.id === targetId);
  const policy: SpatialJoinPolicy = target?.joinPolicy ?? "ALL";

  const incomingEdges = edges.filter((e) => e.target === targetId);
  const depEdges = incomingEdges.filter((e) => getSpatialEdgeKind(e) === "dependency");
  const hasDependencyEdges = depEdges.length > 0;

  const byId = new Map(windows.map((w) => [w.id, w]));
  const noteUpstreams: SpatialWindowState[] = [];
  const relevantUpstreams: SpatialWindowState[] = [];

  const edgesToInspect = mode === "auto" ? depEdges : hasDependencyEdges ? depEdges : incomingEdges;
  const seenIds = new Set<string>();
  for (const e of incomingEdges) {
    const src = byId.get(e.source);
    if (src && src.kind === "note" && src.noteContent?.trim() && !seenIds.has(src.id)) {
      noteUpstreams.push(src);
      seenIds.add(src.id);
    }
  }
  const seenUp = new Set<string>();
  for (const e of edgesToInspect) {
    const src = byId.get(e.source);
    if (!src || src.kind === "note" || seenUp.has(src.id)) continue;
    seenUp.add(src.id);
    relevantUpstreams.push(src);
  }

  // Deterministic order by ID so out-of-order completions produce identical signatures
  relevantUpstreams.sort((a, b) => a.id.localeCompare(b.id));

  if (relevantUpstreams.length === 0) {
    return {
      ready: mode === "manual",
      blocked: false,
      policy,
      signature: "",
      alreadyTriggered: false,
      satisfiedCount: 0,
      totalRequired: 0,
      hasDependencyEdges,
      consumedInputs: [],
      noteUpstreams,
      pendingUpstreamIds: [],
      failedUpstreamIds: [],
      staleUpstreamIds: [],
      reason: hasDependencyEdges ? "无上游执行依赖" : "自由协作模式",
    };
  }

  const freshSucceeded: SpatialResultRecord[] = [];
  const pendingUpstreamIds: string[] = [];
  const failedUpstreamIds: string[] = [];
  const staleUpstreamIds: string[] = [];

  for (const up of relevantUpstreams) {
    const expectedRun = expectedRoundRunIds?.[up.id];
    const rec = up.lastResult;

    // Currently running or marked stale -> never consume old output
    if (up.status === "running") {
      pendingUpstreamIds.push(up.id);
      if (rec) staleUpstreamIds.push(up.id);
      continue;
    }
    if (up.stale) {
      staleUpstreamIds.push(up.id);
      continue;
    }
    if (up.status === "error" || up.status === "stuck" || up.status === "cancelled") {
      failedUpstreamIds.push(up.id);
      continue;
    }
    if (!rec || rec.status !== "done" || up.status !== "done") {
      pendingUpstreamIds.push(up.id);
      continue;
    }
    if (expectedRun && rec.runId !== expectedRun) {
      staleUpstreamIds.push(up.id);
      continue;
    }
    freshSucceeded.push(rec);
  }

  const total = relevantUpstreams.length;
  const satisfiedCount = freshSucceeded.length;
  const titlesOf = (ids: string[]) => ids.map((id) => byId.get(id)?.title || id).join("、");

  const failedDetails = failedUpstreamIds.map(id => {
    const up = byId.get(id)!;
    const detail = up.status === "cancelled" ? "已取消" : up.status === "stuck" ? "卡住" : "失败";
    return `${up.title || id}：${detail}`;
  }).join("、");
  let conditionMet = false;
  let blocked = false;
  let reason = "";

  if (policy === "ALL") {
    conditionMet = satisfiedCount === total;
    if (conditionMet) {
      reason = `全部 ${total}/${total} 个上游已本轮成功`;
    } else if (failedUpstreamIds.length > 0) {
      blocked = true;
      reason = `上游未成功（${failedDetails}），ALL 汇合已阻塞`;
    } else if (staleUpstreamIds.length > 0) {
      blocked = true;
      reason = `上游结果已过期或运行中（${titlesOf(staleUpstreamIds)}），等待本轮新结果`;
    } else {
      blocked = true;
      reason = `等待上游完成（${satisfiedCount}/${total}）：${titlesOf(pendingUpstreamIds)}`;
    }
  } else {
    // ANY: at least one fresh succeeded upstream; consume only fresh succeeded records
    conditionMet = satisfiedCount >= 1;
    if (conditionMet) {
      reason = `ANY 汇合就绪（已成功 ${satisfiedCount}/${total}）`;
    } else if (pendingUpstreamIds.length === 0 && staleUpstreamIds.length === 0 && failedUpstreamIds.length > 0) {
      blocked = true;
      reason = `全部上游均失败或已取消（${failedDetails}）`;
    } else if (staleUpstreamIds.length > 0) {
      blocked = true;
      reason = `上游结果已过期或运行中（${titlesOf(staleUpstreamIds)}），等待任一上游完成`;
    } else {
      blocked = true;
      reason = `等待任一上游完成（0/${total}）：${titlesOf(pendingUpstreamIds)}`;
    }
  }

  // Free-form context-only edges in manual mode never block user execution
  if (mode === "manual" && !hasDependencyEdges) {
    return {
      ready: true,
      blocked: false,
      policy,
      signature: buildSignature(policy, freshSucceeded),
      alreadyTriggered: false,
      satisfiedCount,
      totalRequired: total,
      hasDependencyEdges: false,
      consumedInputs: freshSucceeded,
      noteUpstreams,
      pendingUpstreamIds,
      failedUpstreamIds,
      staleUpstreamIds,
      reason: satisfiedCount > 0 ? `将附带 ${satisfiedCount} 个上游最新上下文` : "自由协作（上游尚无输出）",
    };
  }

  const signature = conditionMet ? buildSignature(policy, freshSucceeded) : "";
  // A later success expands the ANY input set, but is not a new round.
  const previous = target?.consumedInputs ?? [];
  const anyAlreadyConsumed = policy === "ANY" && previous.length > 0 &&
    target?.lastTriggeredSignature === buildSignature(policy, previous) &&
    previous.every(input => freshSucceeded.some(rec => rec.sourceNodeId === input.sourceNodeId && rec.runId === input.runId));
  const alreadyTriggered = Boolean(signature && (target?.lastTriggeredSignature === signature || anyAlreadyConsumed));

  return {
    ready: conditionMet && !alreadyTriggered,
    blocked,
    policy,
    signature,
    alreadyTriggered,
    satisfiedCount,
    totalRequired: total,
    hasDependencyEdges,
    consumedInputs: freshSucceeded,
    noteUpstreams,
    pendingUpstreamIds,
    failedUpstreamIds,
    staleUpstreamIds,
    reason: alreadyTriggered ? "本轮汇合已触发（已去重）" : reason,
  };
}

export function formatVersionedUpstreamContext(
  consumedInputs: SpatialResultRecord[],
  noteUpstreams: SpatialWindowState[],
): string {
  const parts: string[] = [];
  for (const note of noteUpstreams) {
    if (note.noteContent?.trim()) {
      parts.push(`### 来自上游「${note.title}」(需求便签)\n${note.noteContent.trim()}`);
    }
  }
  for (const rec of consumedInputs) {
    parts.push(
      `### 来自上游「${rec.sourceTitle}」(run: ${rec.runId} · attempt #${rec.attempt} · v${rec.resultVersion} · status: ${rec.status})\n${rec.output}`,
    );
  }
  return parts.join("\n\n");
}

/**
 * Finds downstream windows connected via `dependency` edges that are newly ready
 * to auto-trigger after `sourceId` completed, with strict deduplication.
 */
export function findAutoTriggerTargets(opts: {
  sourceId: string;
  windows: SpatialWindowState[];
  edges: Edge[];
  expectedRoundRunIds?: Record<string, string>;
}): Array<{ target: SpatialWindowState; evaluation: ConvergenceEvaluation }> {
  const { sourceId, windows, edges, expectedRoundRunIds } = opts;
  const candidateIds = Array.from(
    new Set(
      edges
        .filter((e) => e.source === sourceId && getSpatialEdgeKind(e) === "dependency")
        .map((e) => e.target),
    ),
  );
  const results: Array<{ target: SpatialWindowState; evaluation: ConvergenceEvaluation }> = [];
  for (const tid of candidateIds) {
    const target = windows.find((w) => w.id === tid);
    if (!target || target.kind !== "agent" || target.status === "running") continue;
    const evaluation = evaluateConvergence({
      targetId: tid,
      windows,
      edges,
      mode: "auto",
      expectedRoundRunIds,
    });
    if (evaluation.ready && !evaluation.alreadyTriggered) {
      results.push({ target, evaluation });
    }
  }
  return results;
}

export function toConvergenceBadge(ev: ConvergenceEvaluation): SpatialConvergenceBadge | undefined {
  if (!ev.hasDependencyEdges || ev.totalRequired === 0) return undefined;
  return {
    policy: ev.policy,
    ready: ev.ready || ev.alreadyTriggered,
    blocked: ev.blocked,
    satisfiedCount: ev.satisfiedCount,
    totalRequired: ev.totalRequired,
    hasDependencyEdges: ev.hasDependencyEdges,
    reason: ev.reason,
  };
}
