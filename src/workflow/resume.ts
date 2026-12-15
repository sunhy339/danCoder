import { createHash } from "node:crypto";
import type { AcpPipelineRunReport, AcpWorkflowNode } from "./types.js";

export interface ResumeTarget {
  workflowId?: string;
  goal: string;
  inputs?: Record<string, string>;
  files?: string[];
  chatSummary?: string;
  nodes: AcpWorkflowNode[];
  rerunFromNodeId?: string;
}

export function effectiveInputs({ nodes, inputs }: ResumeTarget): Record<string, string> {
  const merged: Record<string, string> = Object.create(null);
  for (const node of nodes) {
    if (node.kind !== "start" || !Array.isArray(node.inputSchema)) continue;
    for (const f of node.inputSchema) {
      if (f.key && f.defaultValue !== undefined) merged[f.key] = String(f.defaultValue);
    }
  }
  for (const [key, value] of Object.entries(inputs ?? {})) {
    if (value !== undefined) merged[key] = String(value);
  }
  return merged;
}

// Preserve array order (including dependency order), but ignore JSON object key order.
// Never persist the serialized configuration: it can contain authorization headers.
function digest(value: unknown) {
  const json = JSON.stringify(value, (_, v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
  return createHash("sha256").update(json).digest("hex");
}

export function resumeFingerprint(target: ResumeTarget, inputs = effectiveInputs(target)) {
  return {
    version: 1 as const,
    context: digest({ workflowId: target.workflowId, goal: target.goal, inputs,
      files: target.files ?? [], chatSummary: target.chatSummary?.trim() ?? "" }),
    nodes: Object.fromEntries(target.nodes.map(({ position: _, ...config }) => [config.id, digest(config)])),
  };
}

function downstream(nodes: AcpWorkflowNode[], seeds: string[]) {
  const affected = new Set(seeds);
  const children = new Map<string, string[]>();
  const link = (from: string, to: string) => {
    const list = children.get(from) ?? [];
    list.push(to);
    children.set(from, list);
  };
  for (const node of nodes) {
    for (const dep of node.dependsOn ?? []) link(dep, node.id);
    if (node.loopbackTargetNodeId) link(node.id, node.loopbackTargetNodeId);
    // Explicit template references can also read outputs outside the direct parent list.
    for (const value of Object.values(node)) {
      if (typeof value !== "string") continue;
      for (const match of value.matchAll(/\{\{\s*node\.([\w-]+)\./g)) link(match[1], node.id);
    }
  }
  for (const id of affected) for (const child of children.get(id) ?? []) affected.add(child);
  return affected;
}

export function buildResumePinnedMaps(report: AcpPipelineRunReport, target: ResumeTarget) {
  const previous = report.resumeFingerprint;
  const current = resumeFingerprint(target);
  const pinnedOutputs: Record<string, string> = Object.create(null);
  const pinnedStructuredOutputs: Record<string, Record<string, unknown>> = Object.create(null);
  const completedNodeIds: string[] = [];
  const invalidatedNodeIds: string[] = [];
  const confirmationRequired: string[] = [];
  const maps = { pinnedOutputs, pinnedStructuredOutputs, completedNodeIds, invalidatedNodeIds, confirmationRequired };
  if (previous?.version !== 1 || !previous.nodes || !previous.context ||
      report.nodes.some(n => !/^[a-f0-9]{64}$/.test(previous.nodes[n.nodeId]) ||
        (n.status === "done" && typeof n.output !== "string"))) {
    return { ...maps, error: "此报告缺少可验证的执行指纹，不能续跑。请检查副作用后手动新建运行。" };
  }
  if (previous.context !== current.context || report.workflowId !== target.workflowId || report.goal !== target.goal) {
    return { ...maps, error: "工作流、目标、输入或附件与原运行不一致，不能复用。请检查后手动新建运行。" };
  }
  const from = target.rerunFromNodeId;
  if (from !== undefined && !target.nodes.some(n => n.id === from)) {
    return { ...maps, error: "续跑起点不存在，请重新选择节点。" };
  }
  const results = new Map(report.nodes.map(n => [n.nodeId, n]));
  const changed = target.nodes.filter(n => {
    const result = results.get(n.id);
    return previous.nodes[n.id] !== current.nodes[n.id] || !result || result.status === "error";
  }).map(n => n.id);
  const removed = Object.keys(previous.nodes).filter(id => !Object.hasOwn(current.nodes, id));
  const stale = downstream(target.nodes, [...changed, ...removed]);
  const requested = downstream(target.nodes, from === undefined ? [] : [from]);
  for (const { id } of target.nodes) {
    const result = results.get(id);
    if (result?.status !== "done") continue;
    if (stale.has(id) || requested.has(id) || typeof result.output !== "string") {
      invalidatedNodeIds.push(id);
      if (!requested.has(id)) confirmationRequired.push(id);
      continue;
    }
    completedNodeIds.push(id);
    pinnedOutputs[id] = result.output;
    if (result.outputs) pinnedStructuredOutputs[id] = { ...result.outputs };
  }
  return { ...maps, error: undefined };
}

export interface ResumePreviewNode {
  id: string;
  name: string;
  action: "reuse" | "rerun";
  reason: string;
  hasSideEffects: boolean;
}

export interface ResumePreviewReport {
  ok: boolean;
  error?: string;
  reusableNodes: ResumePreviewNode[];
  invalidatedNodes: ResumePreviewNode[];
  confirmationRequired: string[];
  hasSideEffects: boolean;
}

/**
 * Dry-run preview for partial workflow rerun (P0 Task 12 / E09):
 * explains exactly which nodes will be reused vs invalidated and why.
 */
export function buildResumePreview(report: AcpPipelineRunReport, target: ResumeTarget): ResumePreviewReport {
  const maps = buildResumePinnedMaps(report, target);
  if (maps.error) {
    return {
      ok: false,
      error: maps.error,
      reusableNodes: [],
      invalidatedNodes: [],
      confirmationRequired: [],
      hasSideEffects: false,
    };
  }

  const previous = report.resumeFingerprint!;
  const current = resumeFingerprint(target);
  const results = new Map(report.nodes.map((n) => [n.nodeId, n]));
  const reusedSet = new Set(maps.completedNodeIds);
  const from = target.rerunFromNodeId;

  const reusableNodes: ResumePreviewNode[] = [];
  const invalidatedNodes: ResumePreviewNode[] = [];

  for (const node of target.nodes) {
    const sideEffect =
      node.kind === "agent" ||
      node.kind === "shell" ||
      node.kind === "http" ||
      node.permissionMode === "workspace-write" ||
      node.permissionMode === "auto";
    if (reusedSet.has(node.id)) {
      reusableNodes.push({
        id: node.id,
        name: node.name || node.id,
        action: "reuse",
        reason: "输入与节点配置未变化，安全复用上次结果",
        hasSideEffects: false,
      });
      continue;
    }
    const prevResult = results.get(node.id);
    let reason = "上游节点失效导致级联重跑";
    if (from && node.id === from) {
      reason = "指定为本次局部重跑起点";
    } else if (previous.nodes[node.id] !== current.nodes[node.id]) {
      reason = "节点配置已变更";
    } else if (!prevResult) {
      reason = "上次运行尚未执行";
    } else if (prevResult.status === "error") {
      reason = "上次执行失败，需要重新执行";
    }
    invalidatedNodes.push({
      id: node.id,
      name: node.name || node.id,
      action: "rerun",
      reason,
      hasSideEffects: sideEffect,
    });
  }

  return {
    ok: true,
    reusableNodes,
    invalidatedNodes,
    confirmationRequired: maps.confirmationRequired,
    hasSideEffects: invalidatedNodes.some((n) => n.hasSideEffects),
  };
}
