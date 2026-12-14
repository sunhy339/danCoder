import type { AcpWorkflowNode } from "./types.js";

export function sanitizeWorkflowId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/**
 * Validates DAG structure (unique IDs, valid dependency refs, acyclic via Kahn's algorithm,
 * and bounded loopback ancestor validity).
 */
export function validateWorkflowDag(nodes: readonly AcpWorkflowNode[]): { ok: boolean; error?: string } {
  if (nodes.length === 0) {
    return { ok: false, error: "Workflow must contain at least one node." };
  }
  const byId = new Map<string, AcpWorkflowNode>();
  for (const n of nodes) {
    if (!n.id?.trim()) return { ok: false, error: "Every workflow node must have a non-empty id." };
    if (byId.has(n.id)) return { ok: false, error: `Duplicate workflow node id: "${n.id}".` };
    byId.set(n.id, n);
  }

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    dependents.set(n.id, []);
  }
  for (const n of nodes) {
    for (const [source, branch] of Object.entries(n.dependsOnBranches ?? {})) {
      if (!n.dependsOn?.includes(source) || byId.get(source)?.kind !== 'condition') {
        return { ok: false, error: `Node "${n.id}" branch source "${source}" must be a direct condition dependency.` };
      }
      if (branch !== 'true' && branch !== 'false') {
        return { ok: false, error: `Node "${n.id}" has an invalid branch for "${source}"; expected "true" or "false".` };
      }
    }
    for (const dep of n.dependsOn ?? []) {
      if (!byId.has(dep)) {
        return { ok: false, error: `Node "${n.id}" depends on unknown node "${dep}".` };
      }
      if (dep === n.id) {
        return { ok: false, error: `Node "${n.id}" cannot depend on itself.` };
      }
      inDegree.set(n.id, (inDegree.get(n.id) ?? 0) + 1);
      dependents.get(dep)!.push(n.id);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  let visited = 0;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    visited += 1;
    for (const next of dependents.get(cur) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }
  if (visited !== nodes.length) {
    return { ok: false, error: "Workflow DAG contains a dependency cycle." };
  }

  const isAncestor = (candidateAncestor: string, nodeId: string): boolean => {
    const seen = new Set<string>();
    const stack = [...(byId.get(nodeId)?.dependsOn ?? [])];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur === candidateAncestor) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const p of byId.get(cur)?.dependsOn ?? []) stack.push(p);
    }
    return false;
  };
  for (const n of nodes) {
    const target = n.loopbackTargetNodeId?.trim();
    if (!target) continue;
    if ((n.kind ?? "agent") !== "condition") {
      return { ok: false, error: `Only condition nodes may declare loopbackTargetNodeId (node "${n.id}").` };
    }
    if (!byId.has(target)) {
      return { ok: false, error: `Condition node "${n.id}" loopbackTargetNodeId "${target}" does not exist.` };
    }
    if (!isAncestor(target, n.id)) {
      return {
        ok: false,
        error: `Condition node "${n.id}" loopbackTargetNodeId "${target}" must be an upstream ancestor of "${n.id}".`,
      };
    }
  }
  return { ok: true };
}

/**
 * Parses shorthand chain syntax:
 *   "gemini -> claude-code -> codex :: 实现登录限流"
 */
export function parsePipeShorthand(raw: string): { agents: string[]; goal: string } | null {
  const sepIdx = raw.indexOf("::");
  if (sepIdx === -1) return null;
  const chainPart = raw.slice(0, sepIdx).trim();
  const goal = raw.slice(sepIdx + 2).trim();
  if (!chainPart || !goal) return null;
  const agents = chainPart
    .split(/\s*->\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (agents.length === 0) return null;
  return { agents, goal };
}
