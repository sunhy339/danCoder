import type { Edge } from "@xyflow/react";
import { getSpatialEdgeKind } from "./spatialConvergence";
import type { SpatialWindowState } from "./types";

export interface PlannedLeadTask {
  id: string;
  title: string;
  agent: string;
  prompt: string;
  isolateWorktree: boolean;
}

export type CanvasApplyMode = "append" | "replace";

export function hasRunningSpatialWindows(windows: readonly SpatialWindowState[]): boolean {
  return windows.some((w) => w.status === "running");
}

function computeAppendOrigin(existing: readonly SpatialWindowState[]): { x: number; y: number } {
  if (existing.length === 0) return { x: 40, y: 80 };
  const maxY = Math.max(...existing.map((w) => w.position.y));
  return { x: 40, y: maxY + 470 };
}

/**
 * Applies a confirmed Lead decomposition plan onto the current canvas.
 * - Rejects `replace` when any existing window is currently running.
 * - Defaults to non-destructive `append` below existing windows.
 */
export function applyLeadPlanToScene(opts: {
  existingWindows: SpatialWindowState[];
  existingEdges: Edge[];
  goal: string;
  tasks: PlannedLeadTask[];
  mode: CanvasApplyMode;
  stamp?: string;
}):
  | {
      ok: true;
      windows: SpatialWindowState[];
      edges: Edge[];
      createdTasks: Array<{ windowId: string; prompt: string }>;
    }
  | { ok: false; error: string } {
  if (opts.tasks.length === 0) {
    return { ok: false, error: "规划中至少需要保留 1 个子任务" };
  }
  if (opts.mode === "replace" && hasRunningSpatialWindows(opts.existingWindows)) {
    return { ok: false, error: "当前画布有正在运行中的窗口，禁止直接替换覆盖；请改用「追加」或等待运行结束。" };
  }

  const stamp = opts.stamp ?? Date.now().toString(36);
  const origin = opts.mode === "replace" ? { x: 40, y: 80 } : computeAppendOrigin(opts.existingWindows);
  const noteId = `lead_prd_${stamp}`;
  const noteWin: SpatialWindowState = {
    id: noteId,
    kind: "note",
    title: "Lead 总需求",
    agent: "note",
    isolateWorktree: false,
    status: "idle",
    activeTab: "chat",
    messages: [],
    noteContent: opts.goal,
    lastOutput: opts.goal,
    position: { x: origin.x, y: origin.y + 80 },
  };

  const childWins: SpatialWindowState[] = opts.tasks.map((t, idx) => ({
    id: `lead_w_${stamp}_${idx}`,
    kind: "agent",
    title: t.title.trim() || `子任务 ${idx + 1}`,
    agent: t.agent,
    isolateWorktree: t.isolateWorktree,
    status: "idle",
    activeTab: "chat",
    messages: [],
    position: {
      x: origin.x + 410 + Math.floor(idx / 2) * 550,
      y: origin.y + (idx % 2) * 460,
    },
  }));

  const newEdges: Edge[] = childWins.map((cw) => ({
    id: `e_${noteId}_${cw.id}`,
    source: noteId,
    target: cw.id,
    style: { stroke: "#71717a", strokeWidth: 1.8 },
  }));

  const nextWindows =
    opts.mode === "replace" ? [noteWin, ...childWins] : [...opts.existingWindows, noteWin, ...childWins];
  const nextEdges = opts.mode === "replace" ? newEdges : [...opts.existingEdges, ...newEdges];

  return {
    ok: true,
    windows: nextWindows,
    edges: nextEdges,
    createdTasks: childWins.map((cw, idx) => ({ windowId: cw.id, prompt: opts.tasks[idx].prompt })),
  };
}

/**
 * Applies a scene template safely with append/replace guardrails.
 */
export function applyTemplateToScene(opts: {
  existingWindows: SpatialWindowState[];
  existingEdges: Edge[];
  templateWindows: SpatialWindowState[];
  templateEdges: Edge[];
  mode: CanvasApplyMode;
  stamp?: string;
}): { ok: true; windows: SpatialWindowState[]; edges: Edge[] } | { ok: false; error: string } {
  if (opts.mode === "replace") {
    if (hasRunningSpatialWindows(opts.existingWindows)) {
      return { ok: false, error: "当前画布有正在运行中的窗口，禁止直接替换；请改用「追加」或先等待完成。" };
    }
    return { ok: true, windows: opts.templateWindows, edges: opts.templateEdges };
  }

  const stamp = opts.stamp ?? Date.now().toString(36);
  const origin = computeAppendOrigin(opts.existingWindows);
  const idMap = new Map<string, string>();
  const remappedWindows = opts.templateWindows.map((w, idx) => {
    const nextId = `${w.id}_${stamp}_${idx}`;
    idMap.set(w.id, nextId);
    return {
      ...w,
      id: nextId,
      position: { x: w.position.x + origin.x - 40, y: w.position.y + origin.y - 40 },
    };
  });
  const remappedEdges = opts.templateEdges.map((e, idx) => ({
    ...e,
    id: `${e.id}_${stamp}_${idx}`,
    source: idMap.get(e.source) ?? e.source,
    target: idMap.get(e.target) ?? e.target,
  }));

  return {
    ok: true,
    windows: [...opts.existingWindows, ...remappedWindows],
    edges: [...opts.existingEdges, ...remappedEdges],
  };
}

export function createSpatialWindow(kind: "agent" | "terminal" | "note", count: number): SpatialWindowState {
  const col = count % 3;
  const row = Math.floor(count / 3);
  return {
    id: `win_${Date.now().toString(36)}`,
    kind,
    title: kind === "terminal" ? `终端 ${count + 1}` : kind === "note" ? `需求便签 ${count + 1}` : `Agent 窗口 ${count + 1}`,
    agent: kind === "terminal" ? "shell" : kind === "note" ? "note" : "dancoder",
    isolateWorktree: kind === "agent",
    status: "idle",
    activeTab: kind === "terminal" ? "terminal" : "chat",
    messages: [],
    noteContent: kind === "note" ? "" : undefined,
    position: { x: 60 + col * 540, y: 80 + row * 460 },
  };
}

/**
 * Finds all entry Agent windows on the canvas (those with no upstream Agent dependency)
 * so a single click on "Run Canvas" launches the whole graph cleanly in parallel.
 */
export function findCanvasEntryRunTargets(
  windows: readonly SpatialWindowState[],
  edges: readonly Edge[],
): Array<{ windowId: string; prompt: string }> {
  const byId = new Map(windows.map((w) => [w.id, w]));
  const targets: Array<{ windowId: string; prompt: string }> = [];
  for (const win of windows) {
    if (win.kind !== "agent" || win.status === "running") continue;
    const hasAgentUpstream = edges.some((e) => e.target === win.id &&
      getSpatialEdgeKind(e) === "dependency" && byId.get(e.source)?.kind === "agent");
    if (hasAgentUpstream) continue;
    const prompt =
      win.autoRunPrompt?.trim() ||
      `请基于上游需求与当前项目上下文，完成「${win.title}」的设计、代码实现与自测验证。`;
    targets.push({ windowId: win.id, prompt });
  }
  return targets;
}

export function acceptanceIssue(w: SpatialWindowState) {
  const rule = w.acceptance;
  if (rule && (typeof rule.value !== 'string' || !(rule.mode === 'json' || (rule.mode === 'exact' && rule.value.trim())))) {
    return `请为「${w.title}」填写有效的输出验收规则。`;
  }
}

export interface SpatialCanvasIssue {
  code: "acceptance" | "running" | "duplicate-id" | "invalid-endpoint" | "no-entry" | "cycle" | "unreachable";
  message: string;
  nodeIds: string[];
}

/** Validate the whole execution graph before starting even an independent branch. */
export function preflightSpatialCanvas(windows: readonly SpatialWindowState[], edges: readonly Edge[]) {
  const issues: SpatialCanvasIssue[] = [];
  const byId = new Map<string, SpatialWindowState>();
  const inputs = new Map<string, Set<string>>();
  const outputs = new Map<string, Set<string>>();
  for (const w of windows) {
    if (!w.id.trim() || byId.has(w.id)) {
      issues.push({ code: "duplicate-id", message: `窗口标识为空或重复：${w.title}`, nodeIds: [w.id] });
    }
    byId.set(w.id, w);
    if (w.kind === "agent") {
      const invalid = acceptanceIssue(w);
      if (invalid) issues.push({ code: 'acceptance', message: invalid, nodeIds: [w.id] });
      inputs.set(w.id, new Set());
      outputs.set(w.id, new Set());
    }
  }
  const names = (ids: string[]) => ids.map(id => byId.get(id)?.title || id).join("、");
  const running = windows.filter(w => w.status === "running").map(w => w.id);
  if (running.length) {
    issues.push({ code: "running", message: `请先停止或等待运行结束：${names(running)}`, nodeIds: running });
  }
  for (const edge of edges) {
    const { source, target } = edge;
    const dependency = getSpatialEdgeKind(edge) === "dependency";
    if (!byId.has(source) || !byId.has(target) || (dependency && (!outputs.has(source) || !inputs.has(target)))) {
      issues.push({ code: "invalid-endpoint", nodeIds: [source, target],
        message: `连线端点失效或执行依赖未连接两个 Agent：${names([source])} → ${names([target])}` });
    } else if (dependency) {
      outputs.get(source)!.add(target);
      inputs.get(target)!.add(source);
    }
  }
  const entries = findCanvasEntryRunTargets(windows, edges);
  // Running nodes are still structural roots. Don't misdiagnose a busy graph as cyclic.
  const roots = [...inputs.keys()].filter(id => !inputs.get(id)!.size);
  if (!roots.length) issues.push({ code: "no-entry", message: "没有可启动的入口 Agent，请添加 Agent 或检查执行依赖。", nodeIds: [] });
  const remaining = new Map([...inputs].map(([id, sources]) => [id, sources.size]));
  const sorted = [...roots];
  for (const id of sorted) {
    for (const next of outputs.get(id)!) {
      const count = remaining.get(next)! - 1;
      remaining.set(next, count);
      if (!count) sorted.push(next);
    }
  }
  const blocked = [...inputs.keys()].filter(id => remaining.get(id));
  if (blocked.length) {
    issues.push({ code: "cycle", message: `执行依赖存在循环，影响：${names(blocked)}`, nodeIds: blocked });
  }
  // ANY can proceed via a single path; ALL must be reachable via every dependency.
  const reachable = new Set(roots);
  for (const id of reachable) {
    for (const next of outputs.get(id)!) {
      if (byId.get(next)?.joinPolicy === "ANY" || [...inputs.get(next)!].every(src => reachable.has(src))) reachable.add(next);
    }
  }
  const unreachable = [...inputs.keys()].filter(id => !reachable.has(id));
  if (unreachable.length) {
    issues.push({ code: "unreachable", message: `从入口无法到达：${names(unreachable)}`, nodeIds: unreachable });
  }
  return { ok: !issues.length, issues, entries };
}

/**
 * Finds all direct downstream Agent windows connected to a PRD Note card
 * so clicking "Dispatch to Downstream" on the Note kicks them off in parallel.
 */
export function findNoteDispatchTargets(
  noteId: string,
  windows: readonly SpatialWindowState[],
  edges: readonly Edge[],
): Array<{ windowId: string; prompt: string }> {
  const byId = new Map(windows.map((w) => [w.id, w]));
  const targets: Array<{ windowId: string; prompt: string }> = [];
  for (const e of edges) {
    if (e.source !== noteId) continue;
    const target = byId.get(e.target);
    if (!target || target.kind !== "agent" || target.status === "running") continue;
    const prompt =
      target.autoRunPrompt?.trim() ||
      `请基于上游需求便签，完成「${target.title}」的设计、代码实现与验证。`;
    targets.push({ windowId: target.id, prompt });
  }
  return targets;
}

export function createPairRaceWindows(existingWindows: SpatialWindowState[]): [SpatialWindowState, SpatialWindowState] {
  const baseY = existingWindows.length > 0 ? Math.max(...existingWindows.map((w) => w.position.y)) + 450 : 80;
  const now = Date.now();
  return [
    {
      id: `race_a_${now.toString(36)}`,
      kind: "agent",
      title: "赛马 A · Codex",
      agent: "codex",
      isolateWorktree: true,
      status: "idle",
      activeTab: "chat",
      messages: [],
      position: { x: 60, y: baseY },
    },
    {
      id: `race_b_${(now + 1).toString(36)}`,
      kind: "agent",
      title: "赛马 B · Antigravity",
      agent: "antigravity",
      isolateWorktree: true,
      status: "idle",
      activeTab: "chat",
      messages: [],
      position: { x: 600, y: baseY },
    },
  ];
}


/**
 * Promote a Spatial Canvas (Agent windows + dependency edges) into a reusable Classic DAG Workflow
 * via `POST /api/acp/workflows`, returning the saved workflow ID so the hub can open it immediately.
 */
export async function exportSpatialCanvasAsWorkflow(
  windows: SpatialWindowState[],
  edges: Edge[],
): Promise<{ ok: true; workflowId: string } | { ok: false; error: string }> {
  const agentWindows = windows.filter((w) => w.kind === "agent");
  if (agentWindows.length === 0) {
    return { ok: false, error: "当前画布没有可导出的 Agent 窗口" };
  }
  const agentIds = new Set(agentWindows.map((w) => w.id));
  const notePrompt = windows
    .filter((w) => w.kind === "note" && w.noteContent?.trim())
    .map((w) => w.noteContent!.trim())
    .join("\n\n");

  const nodes = agentWindows.map((w) => {
    const dependsOn = edges
      .filter((e) => e.target === w.id && agentIds.has(e.source) && getSpatialEdgeKind(e) === 'dependency')
      .map((e) => e.source);
    const lastUserMsg = [...w.messages].reverse().find((m) => m.role === "user")?.content;
    const promptTemplate = lastUserMsg || notePrompt || `执行「${w.title}」任务`;
    return {
      id: w.id,
      name: w.title,
      kind: "agent" as const,
      agent: w.agent,
      promptTemplate,
      dependsOn,
      isolateWorktree: Boolean(w.isolateWorktree),
    };
  });

  const stamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const idSlug = `spatial-${Date.now().toString(36)}`;
  const res = await fetch("/api/acp/workflows", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: idSlug,
      name: `空间画布沉淀 · ${stamp}`,
      description: `由空间指挥台 ${agentWindows.length} 个 Agent 窗口一键沉淀生成`,
      nodes,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as { workflow?: { id?: string }; id?: string; error?: string };
  const id = data.workflow?.id || data.id;
  if (!res.ok || !id) {
    return { ok: false, error: data.error ?? `保存流水线失败 (${res.status})` };
  }
  return { ok: true, workflowId: id };
}
