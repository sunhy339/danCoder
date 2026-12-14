import { describe, expect, it } from "vitest";
import type { Edge } from "@xyflow/react";
import {
  buildResultRecord,
  evaluateConvergence,
  findAutoTriggerTargets,
  formatVersionedUpstreamContext,
  getSpatialEdgeKind,
  markDownstreamStale,
} from "./spatialConvergence";
import type { SpatialWindowState } from "./types";

function makeWin(
  id: string,
  title: string,
  overrides: Partial<SpatialWindowState> = {},
): SpatialWindowState {
  return {
    id,
    kind: "agent",
    title,
    agent: "dancoder",
    isolateWorktree: false,
    status: "idle",
    activeTab: "chat",
    messages: [],
    position: { x: 0, y: 0 },
    ...overrides,
  };
}

function depEdge(source: string, target: string): Edge {
  return { id: `${source}->${target}`, source, target, data: { edgeKind: "dependency" } };
}

function ctxEdge(source: string, target: string): Edge {
  return { id: `${source}->${target}`, source, target };
}

describe("P1-6: Spatial multi-upstream convergence & result versioning", () => {
  it("handles one-success + one-failure differently for ALL vs ANY", () => {
    const winA = makeWin("a", "前端开发", { status: "done" });
    winA.lastResult = buildResultRecord({
      window: winA,
      runId: "run_a_1",
      attempt: 1,
      status: "done",
      output: "frontend ready",
    });

    const winB = makeWin("b", "后端开发", { status: "error" });
    winB.lastResult = buildResultRecord({
      window: winB,
      runId: "run_b_1",
      attempt: 1,
      status: "error",
      output: "compile failed",
    });

    const winCAll = makeWin("c", "联调测试", { joinPolicy: "ALL" });
    const winCAny = makeWin("c", "联调测试", { joinPolicy: "ANY" });
    const edges = [depEdge("a", "c"), depEdge("b", "c")];

    const evAll = evaluateConvergence({ targetId: "c", windows: [winA, winB, winCAll], edges, mode: "auto" });
    expect(evAll.ready).toBe(false);
    expect(evAll.blocked).toBe(true);
    expect(evAll.failedUpstreamIds).toEqual(["b"]);
    expect(evAll.reason).toContain("后端开发");

    const evAny = evaluateConvergence({ targetId: "c", windows: [winA, winB, winCAny], edges, mode: "auto" });
    expect(evAny.ready).toBe(true);
    expect(evAny.consumedInputs).toHaveLength(1);
    expect(evAny.consumedInputs[0].sourceNodeId).toBe("a");
    expect(evAny.consumedInputs[0].resultVersion).toBe(1);
  });

  it("produces identical canonical signature regardless of out-of-order completion", () => {
    const winA = makeWin("a", "前端开发", { status: "done" });
    winA.lastResult = buildResultRecord({ window: winA, runId: "rA", attempt: 1, status: "done", output: "A", producedAt: 200 });
    const winB = makeWin("b", "后端开发", { status: "done" });
    winB.lastResult = buildResultRecord({ window: winB, runId: "rB", attempt: 1, status: "done", output: "B", producedAt: 100 });
    const winC = makeWin("c", "联调测试", { joinPolicy: "ALL" });

    const evBA = evaluateConvergence({
      targetId: "c",
      windows: [winB, winA, winC],
      edges: [depEdge("b", "c"), depEdge("a", "c")],
      mode: "auto",
    });
    const evAB = evaluateConvergence({
      targetId: "c",
      windows: [winA, winB, winC],
      edges: [depEdge("a", "c"), depEdge("b", "c")],
      mode: "auto",
    });

    expect(evBA.ready).toBe(true);
    expect(evBA.signature).toBe(evAB.signature);
    expect(evBA.consumedInputs.map((r) => r.sourceNodeId)).toEqual(["a", "b"]);
  });

  it("rejects cancelled upstreams and stale/previous-round residue, and propagates stale downstream", () => {
    const winA = makeWin("a", "前端开发", { status: "done" });
    winA.lastResult = buildResultRecord({ window: winA, runId: "rA_round1", attempt: 1, status: "done", output: "A1" });

    const winB = makeWin("b", "后端开发", { status: "running" });
    winB.lastResult = buildResultRecord({ window: winB, runId: "rB_round1", attempt: 1, status: "done", output: "OLD_B1" });

    const winC = makeWin("c", "联调测试", {
      joinPolicy: "ALL",
      status: "done",
      lastOutput: "C1",
      lastTriggeredSignature: "old_sig",
    });
    const winD = makeWin("d", "验收", { status: "done", lastOutput: "D1" });
    const edges = [depEdge("a", "c"), depEdge("b", "c"), depEdge("c", "d")];

    // While B is running, its old round-1 lastResult MUST NOT be treated as fresh
    const evRunning = evaluateConvergence({ targetId: "c", windows: [winA, winB, winC, winD], edges, mode: "auto" });
    expect(evRunning.ready).toBe(false);
    expect(evRunning.staleUpstreamIds).toEqual(["b"]);

    // Strict expectedRoundRunIds rejects previous-round residue even if status is done
    const winBStaleRound = { ...winB, status: "done" as const };
    const evWrongRound = evaluateConvergence({
      targetId: "c",
      windows: [winA, winBStaleRound, winC],
      edges: [depEdge("a", "c"), depEdge("b", "c")],
      mode: "auto",
      expectedRoundRunIds: { a: "rA_round1", b: "rB_round2" },
    });
    expect(evWrongRound.ready).toBe(false);
    expect(evWrongRound.staleUpstreamIds).toEqual(["b"]);

    // Cancelled upstream blocks ALL and blocks ANY when all upstreams are cancelled
    const winBCancelled = { ...winB, status: "cancelled" as const };
    const evCancelledAll = evaluateConvergence({
      targetId: "c",
      windows: [winA, winBCancelled, winC],
      edges: [depEdge("a", "c"), depEdge("b", "c")],
      mode: "auto",
    });
    expect(evCancelledAll.ready).toBe(false);
    expect(evCancelledAll.failedUpstreamIds).toEqual(["b"]);

    // Re-running A transitively marks C and D stale and clears C's lastTriggeredSignature
    const afterStale = markDownstreamStale([winA, winB, winC, winD], edges, "a", "上游 A 已重跑");
    const cAfter = afterStale.find((w) => w.id === "c")!;
    const dAfter = afterStale.find((w) => w.id === "d")!;
    expect(cAfter.stale).toBe(true);
    expect(cAfter.lastTriggeredSignature).toBeUndefined();
    expect(dAfter.stale).toBe(true);
  });

  it("prevents duplicate convergence triggers and never auto-upgrades context edges", () => {
    const winA = makeWin("a", "前端开发", { status: "done" });
    winA.lastResult = buildResultRecord({ window: winA, runId: "rA", attempt: 1, status: "done", output: "A ok" });
    const winB = makeWin("b", "后端开发", { status: "done" });
    winB.lastResult = buildResultRecord({ window: winB, runId: "rB", attempt: 1, status: "done", output: "B ok" });
    const winC = makeWin("c", "联调测试", { joinPolicy: "ALL" });

    // Legacy/context edges default to "context" and NEVER auto-trigger
    const legacyEdges = [ctxEdge("a", "c"), ctxEdge("b", "c")];
    expect(getSpatialEdgeKind(legacyEdges[0])).toBe("context");
    expect(findAutoTriggerTargets({ sourceId: "a", windows: [winA, winB, winC], edges: legacyEdges })).toHaveLength(0);

    // Dependency edges auto-trigger ONCE, then duplicate notification is deduplicated
    const depEdges = [depEdge("a", "c"), depEdge("b", "c")];
    const first = findAutoTriggerTargets({ sourceId: "a", windows: [winA, winB, winC], edges: depEdges });
    expect(first).toHaveLength(1);
    const sig = first[0].evaluation.signature;

    const winCTriggered = { ...winC, lastTriggeredSignature: sig };
    const duplicate = findAutoTriggerTargets({ sourceId: "b", windows: [winA, winB, winCTriggered], edges: depEdges });
    expect(duplicate).toHaveLength(0);

    // Formatted context carries full provenance (runId, attempt, resultVersion, status)
    const note = makeWin("n", "总需求", { kind: "note", noteContent: "登录页联调" });
    const formatted = formatVersionedUpstreamContext(first[0].evaluation.consumedInputs, [note]);
    expect(formatted).toContain("run: rA");
    expect(formatted).toContain("attempt #1");
    expect(formatted).toContain("v1");
    expect(formatted).toContain("status: done");
    expect(formatted).toContain("登录页联调");
  });
});
