import { afterEach, describe, expect, it, vi } from "vitest";
import type { Edge } from "@xyflow/react";
import { buildResultRecord, evaluateConvergence, toConvergenceBadge } from "./spatialConvergence";
import { exportSpatialCanvasAsWorkflow, preflightSpatialCanvas } from "./spatialSceneOps";
import { useSpatialDispatch } from "./useSpatialDispatch";
import { useSpatialRunner } from "./useSpatialRunner";
import type { SpatialWindowState } from "./types";

vi.mock("react", () => ({
  useRef: (current: unknown) => ({ current }),
  useCallback: (fn: unknown) => fn,
  useLayoutEffect: () => {},
}));

afterEach(() => vi.unstubAllGlobals());

function agent(id: string, props: Partial<SpatialWindowState> = {}): SpatialWindowState {
  return {
    id, kind: "agent", title: id, status: "idle", agent: "dancoder", activeTab: "chat",
    isolateWorktree: false, messages: [], position: { x: 0, y: 0 }, ...props,
  };
}
function dep(source: string, target: string): Edge {
  return { id: `${source}-${target}`, source, target, data: { edgeKind: "dependency" } };
}

function harness(windows: SpatialWindowState[], edges: Edge[], validateAgents?: () => string) {
  const requests: { windowId: string; upstreamContext: string; workspaceRoot: string; signal: AbortSignal; finish: (output?: string) => Promise<void> }[] = [];
  vi.stubGlobal("fetch", vi.fn((_url, { body, signal }) => new Promise(resolve => {
    const data = JSON.parse(body);
    requests.push({ ...data, signal, finish: async (output = `result-${data.windowId}`) => {
      // Simulate a transport that still delivers a successful response after cancellation.
      resolve({ ok: true, json: async () => ({ ok: true, output }) });
      await new Promise(done => setTimeout(done, 0));
    } });
  })));
  const windowsRef = { current: windows };
  const edgesRef = { current: edges };
  const onWarning = vi.fn();
  // No React flush during dispatch: the scheduler must not depend on eager state updates.
  const runner = useSpatialRunner({ windowsRef, edgesRef, onWarning, setWindows: vi.fn(), workspaceRoot: "D:/review" });
  const dispatch = useSpatialDispatch({ windowsRef, edgesRef, ...runner, onWarning, validateAgents });
  return { ...dispatch, requests, windowsRef, onWarning, calls: () => requests.map(r => r.windowId) };
}

describe("canvas dispatch", () => {
  it('exports only execution dependencies when saving a DAG', async () => {
    const post = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ id: 'saved' }));
    vi.stubGlobal('fetch', post);
    const edges = [dep('A','C'), { ...dep('B','C'), data: { edgeKind: 'context' } }];
    expect((await exportSpatialCanvasAsWorkflow(['A','B','C'].map(id => agent(id)), edges)).ok).toBe(true);
    expect(JSON.parse(String(post.mock.calls[0][1].body)).nodes[2].dependsOn).toEqual(['A']);
  });
  it('preflights empty expectations before any node runs', () => {
    const h = harness([agent('A'),agent('B',{acceptance:{mode:'exact',value:' ',retry:false}})],[]);
    h.handleRunCanvas();
    expect(h.calls()).toEqual([]);
    expect(h.onWarning).toHaveBeenCalledWith(expect.stringContaining('验收'));
  });
  const price = (retry: boolean) => agent('B', { acceptance: { mode: 'exact', value: 'GROSS=945', retry } });
  it('rejects incorrect totals before handoff and retries only when enabled', async () => {
    for (const retry of [false, true]) {
      const h = harness([price(retry), agent('D')], [dep('B','D')]);
      h.handleRunCanvas();
      await h.requests[0].finish('GROSS=9450');
      if (retry) await h.requests[1].finish('GROSS=9450');
      expect(h.calls()).toEqual(retry ? ['B','B'] : ['B']);
      expect(h.windowsRef.current[0].status).toBe('error');
    }
  });
  it('hands off only the corrected output once', async () => {
    const h = harness([price(true), agent('D')], [dep('B','D')]);
    h.handleRunCanvas();
    await h.requests[0].finish('GROSS=9450');
    await h.requests[1].finish('GROSS=945');
    expect(h.calls()).toEqual(['B','B','D']);
    expect(h.requests[2].upstreamContext).toContain('GROSS=945');
    expect(h.requests[2].upstreamContext).not.toContain('9450');
  });
  it('blocks missing JSON fields, arrays and malformed results', async () => {
    for (const output of ['{}','[]','invalid','{"total":0}']) {
      const h = harness([agent('B',{ acceptance: {mode:'json',value:'total',retry:false} }),agent('D')],[dep('B','D')]);
      h.handleRunCanvas();
      await h.requests[0].finish(output);
      expect(h.calls()).toEqual(output.includes('total') ? ['B','D'] : ['B']);
    }
  });
  it('cancels a repair without releasing downstream nodes', async () => {
    const h = harness([price(true),agent('D')],[dep('B','D')]);
    h.handleRunCanvas();
    await h.requests[0].finish('wrong');
    h.handleStopAll();
    await h.requests[1].finish('GROSS=945');
    expect(h.calls()).toEqual(['B','B']);
    expect(h.windowsRef.current[0].status).toBe('cancelled');
  });
  it("starts both legacy and explicit context-only agents, even in a context cycle", async () => {
    const edges = [{ id: "ab", source: "a", target: "b" }, { id: "ba", source: "b", target: "a", data: { edgeKind: "context" } }];
    const h = harness([agent("a"), agent("b")], edges);
    h.handleRunCanvas();
    expect(h.calls()).toEqual(["a", "b"]);
    expect(h.requests[0].workspaceRoot).toBe("D:/review");
    await h.requests[0].finish();
    await h.requests[1].finish();
    expect(h.calls()).toEqual(["a", "b"]);
    expect(toConvergenceBadge(evaluateConvergence({ targetId: "b", windows: h.windowsRef.current, edges, mode: "manual" }))).toBeUndefined();
  });

  it("rejects disconnected dependency cycles and invalid endpoints before launching any root", () => {
    const windows = [agent("root"), agent("a"), agent("b")];
    const edges = [dep("a", "b"), dep("b", "a"), dep("root", "missing")];
    const result = preflightSpatialCanvas(windows, edges);
    expect(result.issues.map(i => i.code)).toEqual(expect.arrayContaining(["cycle", "unreachable", "invalid-endpoint"]));
    expect(result.issues.find(i => i.code === "unreachable")?.nodeIds).toEqual(["a", "b"]);
    const h = harness(windows, edges);
    h.handleRunCanvas();
    expect(h.calls()).toEqual([]);
    expect(h.onWarning).toHaveBeenCalledWith(expect.stringContaining("循环"));
  });

  it("rejects unavailable agents and overlapping launches", () => {
    const h = harness([agent("a")], [], () => "不可用");
    h.handleRunCanvas();
    expect(h.onWarning).toHaveBeenCalledWith("不可用");
    expect(h.calls()).toEqual([]);
    const busy = harness([agent("a")], []);
    busy.handleRunCanvas();
    busy.handleRunCanvas();
    expect(busy.onWarning).toHaveBeenCalledWith(expect.stringContaining("运行结束"));
    expect(busy.calls()).toEqual(["a"]);
  });

  it.each(["ALL", "ANY"] as const)("isolates %s across uneven branches and runs a join only once", async joinPolicy => {
    const mid = agent("mid", { status: "done" });
    mid.lastResult = buildResultRecord({ window: mid, status: "done", output: "OLD", attempt: 1, runId: "old" });
    const edges = [dep("slow", "mid"), dep("mid", "join"), dep("fast", "join")];
    const h = harness([agent("fast"), agent("slow"), mid, agent("join", { joinPolicy })], edges);
    h.handleRunCanvas();
    expect(h.calls()).toEqual(["fast", "slow"]);
    await h.requests[0].finish();
    if (joinPolicy === "ANY") {
      expect(h.calls()).toEqual(["fast", "slow", "join"]);
      await h.requests[2].finish();
    } else {
      expect(h.calls()).toEqual(["fast", "slow"]);
      const ev = evaluateConvergence({ targetId: "join", windows: h.windowsRef.current, edges });
      expect(toConvergenceBadge(ev)?.reason).toContain("mid");
    }
    await h.requests[1].finish();
    await h.requests.find(r => r.windowId === "mid")!.finish();
    const joins = h.requests.filter(r => r.windowId === "join");
    expect(joins).toHaveLength(1);
    expect(joins[0].upstreamContext).not.toContain("OLD");
    expect(joins[0].upstreamContext.includes("result-mid")).toBe(joinPolicy === "ALL");
    expect(h.windowsRef.current.find(w => w.id === "join")?.stale).toBe(false);
    expect(evaluateConvergence({ targetId: "join", windows: h.windowsRef.current, edges }).alreadyTriggered).toBe(true);
  });

  it("ignores late success after stop and preserves a replacement controller", async () => {
    const h = harness([agent("a"), agent("b")], [dep("a", "b")]);
    h.handleRunCanvas();
    h.handleStopAll();
    expect(h.requests[0].signal.aborted).toBe(true);
    h.handleRunCanvas();
    await h.requests[0].finish();
    expect(h.windowsRef.current[0].status).toBe("running");
    h.handleStopAll();
    expect(h.requests[1].signal.aborted).toBe(true);
    await h.requests[1].finish();
    expect(h.windowsRef.current[0].status).toBe("cancelled");
    expect(h.calls()).toEqual(["a", "a"]);
  });
});
