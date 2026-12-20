import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LLMProvider } from "../contracts/types.js";
import { collectAssistantStep } from "../core/llmProvider.js";
import type { TeamPlanDraft, TeamPlanStep } from "./teamPlanStore.js";

export interface TeamPlanLlmDeps {
  provider: LLMProvider;
  model: string;
  timeoutMs?: number;
}

const VALID_SCOPES = new Set<TeamPlanStep["scope"]>(["frontend", "backend", "test", "review", "general"]);

function getPlansDir(): string {
  return path.join(os.homedir(), ".dancoder", "teams", "_plans");
}

export function persistTeamPlanDraft(draft: TeamPlanDraft): void {
  try {
    const dir = getPlansDir();
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `${draft.planId.replace(/[^a-zA-Z0-9._-]/g, "_")}.json`);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(draft, null, 2), "utf8");
    try {
      fs.renameSync(tmp, target);
    } catch {
      fs.copyFileSync(tmp, target);
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
  } catch {
    // best-effort persistence
  }
}

export function loadPersistedTeamPlanDraft(planId: string): TeamPlanDraft | null {
  try {
    const target = path.join(getPlansDir(), `${planId.replace(/[^a-zA-Z0-9._-]/g, "_")}.json`);
    if (!fs.existsSync(target)) return null;
    const parsed = JSON.parse(fs.readFileSync(target, "utf8")) as TeamPlanDraft;
    return parsed && parsed.planId === planId && Array.isArray(parsed.steps) ? parsed : null;
  } catch {
    return null;
  }
}

export function collectWorkspaceOutline(projectRoot: string): string {
  const entries: string[] = [];
  const skip = new Set(["node_modules", ".git", "dist", "build", "target", ".next", ".venv", "__pycache__"]);
  const scan = (dir: string, prefix: string, depth: number) => {
    if (entries.length >= 36 || depth > 1) return;
    try {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entries.length >= 36) break;
        if (ent.name.startsWith(".") || skip.has(ent.name)) continue;
        const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
        entries.push(ent.isDirectory() ? `${rel}/` : rel);
        if (ent.isDirectory() && depth === 0 && /^(src|web|app|server|client|packages|test|tests)$/i.test(ent.name)) {
          scan(path.join(dir, ent.name), rel, depth + 1);
        }
      }
    } catch {
      // ignore unreadable dirs
    }
  };
  scan(projectRoot, "", 0);
  return entries.join(", ") || "(empty workspace)";
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = (raw || "").trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const first = candidate.indexOf("{");
  const last = candidate.lastIndexOf("}");
  if (first < 0 || last <= first) return null;
  try {
    return JSON.parse(candidate.slice(first, last + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function removeCyclicDependencies(steps: TeamPlanStep[]): void {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const maxPasses = steps.length + 1;
  for (let pass = 0; pass < maxPasses; pass++) {
    const inDeg = new Map<string, number>();
    const children = new Map<string, string[]>();
    for (const s of steps) {
      inDeg.set(s.id, s.dependsOn.length);
      for (const dep of s.dependsOn) {
        const list = children.get(dep) ?? [];
        list.push(s.id);
        children.set(dep, list);
      }
    }
    const queue = steps.filter((s) => (inDeg.get(s.id) ?? 0) === 0).map((s) => s.id);
    const visited = new Set<string>();
    while (queue.length > 0) {
      const cur = queue.shift()!;
      visited.add(cur);
      for (const nxt of children.get(cur) ?? []) {
        const d = (inDeg.get(nxt) ?? 1) - 1;
        inDeg.set(nxt, d);
        if (d === 0) queue.push(nxt);
      }
    }
    if (visited.size === steps.length) return; // Acyclic DAG!
    // Break cycle deterministically by stripping cyclic deps from the last unvisited step
    for (let i = steps.length - 1; i >= 0; i--) {
      const s = steps[i]!;
      if (!visited.has(s.id) && s.dependsOn.some((d) => !visited.has(d) && byId.has(d))) {
        s.dependsOn = s.dependsOn.filter((d) => visited.has(d));
        break;
      }
    }
  }
}

function sanitizeSteps(rawSteps: unknown): TeamPlanStep[] | null {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) return null;
  const seenIds = new Set<string>();
  const steps: TeamPlanStep[] = [];
  for (let i = 0; i < Math.min(rawSteps.length, 8); i++) {
    const item = rawSteps[i] as Record<string, unknown> | null;
    if (!item || typeof item !== "object") continue;
    const title = String(item.title ?? "").trim();
    if (!title) continue;
    let id = String(item.id ?? `S${i + 1}`).trim() || `S${i + 1}`;
    while (seenIds.has(id)) id = `${id}_${i + 1}`;
    seenIds.add(id);
    const rawScope = String(item.scope ?? "general").trim().toLowerCase() as TeamPlanStep["scope"];
    const scope: TeamPlanStep["scope"] = VALID_SCOPES.has(rawScope) ? rawScope : "general";
    const rawRole = String(item.role ?? "general-purpose").trim() || "general-purpose";
    const owner = String(item.owner ?? `worker-${i + 1}`).trim().replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 24) || `worker-${i + 1}`;
    const rawDeps = Array.isArray(item.dependsOn) ? item.dependsOn.map((d) => String(d ?? "").trim()).filter(Boolean) : [];
    const model = typeof item.model === "string" && item.model.trim() ? item.model.trim() : undefined;
    steps.push({
      id,
      title: title.slice(0, 48),
      description: String(item.description ?? title).trim().slice(0, 240),
      owner,
      role: rawRole,
      scope,
      dependsOn: rawDeps,
      model,
    });
  }
  if (steps.length === 0) return null;
  // Drop unknown/self deps, then break any cyclic dependency chains via Kahn's pass
  const validIdSet = new Set(steps.map((s) => s.id));
  for (const s of steps) {
    s.dependsOn = [...new Set(s.dependsOn.filter((d) => d !== s.id && validIdSet.has(d)))];
  }
  removeCyclicDependencies(steps);
  return steps;
}

export async function draftTeamPlanWithLlm(params: {
  llm: TeamPlanLlmDeps;
  projectRoot: string;
  prompt: string;
  isolatedCopy?: boolean;
}): Promise<{ title?: string; steps: TeamPlanStep[]; writeScope: string[]; isolatedCopy: boolean } | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), params.llm.timeoutMs ?? 12_000);
  try {
    const outline = collectWorkspaceOutline(params.projectRoot);
    const userMsg = [
      `Workspace files: ${outline}`,
      `User goal: ${params.prompt.trim()}`,
      `Requested isolatedCopy: ${params.isolatedCopy === undefined ? "auto" : String(params.isolatedCopy)}`,
      "",
      "Design a concise, realistic multi-agent execution plan (2 to 6 parallelizable DAG steps) tailored to this real workspace.",
      'Output ONLY JSON: { "title": "short title <=28 chars", "isolatedCopy": boolean, "writeScope": ["..."], "steps": [{ "id": "S1", "title": "...", "description": "...", "owner": "backend|frontend|tester|reviewer|...", "role": "general-purpose|explore", "scope": "frontend|backend|test|review|general", "dependsOn": ["S1"] }] }',
    ].join("\n");

    const res = await collectAssistantStep(
      params.llm.provider.stream({
        model: params.llm.model,
        reasoningEffort: "low",
        stablePrefix: "You are DanCoder Team Architect. Output strictly valid JSON for a multi-agent DAG execution plan.",
        messages: [{ role: "user", content: userMsg }],
        tools: [],
        abortSignal: ac.signal,
      }),
      {},
      ac.signal,
    );
    const parsed = extractJsonObject(res.text);
    if (!parsed) return null;
    const steps = sanitizeSteps(parsed.steps);
    if (!steps) return null;
    const writeScope = Array.isArray(parsed.writeScope)
      ? parsed.writeScope.map((w) => String(w ?? "").trim()).filter(Boolean)
      : ["项目源码"];
    const isolatedCopy =
      params.isolatedCopy !== undefined
        ? params.isolatedCopy
        : typeof parsed.isolatedCopy === "boolean"
          ? parsed.isolatedCopy
          : steps.filter((s) => s.role !== "explore").length >= 2;
    return {
      title: typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim().slice(0, 32) : undefined,
      steps,
      writeScope: writeScope.length > 0 ? writeScope : ["项目源码"],
      isolatedCopy,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function reviseTeamPlanWithLlm(params: {
  llm: TeamPlanLlmDeps;
  draft: TeamPlanDraft;
  instruction: string;
}): Promise<{
  steps: TeamPlanStep[];
  writeScope: string[];
  excludedScopes: string[];
  isolatedCopy: boolean;
  blockedNotice?: string;
} | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), params.llm.timeoutMs ?? 12_000);
  try {
    const userMsg = [
      `Current plan (v${params.draft.version}) for goal "${params.draft.goal}":`,
      JSON.stringify({
        writeScope: params.draft.writeScope,
        excludedScopes: params.draft.excludedScopes,
        isolatedCopy: params.draft.isolatedCopy,
        steps: params.draft.steps,
      }, null, 2),
      "",
      `User revision instruction: ${params.instruction.trim()}`,
      "",
      "Apply the user's revision faithfully (add/remove/split/reorder steps, update owners/models/dependencies/writeScope/excludedScopes/isolatedCopy).",
      'Output ONLY JSON: { "writeScope": ["..."], "excludedScopes": ["..."], "isolatedCopy": boolean, "blockedNotice": "optional string", "steps": [{ "id": "...", "title": "...", "description": "...", "owner": "...", "role": "general-purpose|explore", "scope": "frontend|backend|test|review|general", "dependsOn": [...], "model": "optional" }] }',
    ].join("\n");

    const res = await collectAssistantStep(
      params.llm.provider.stream({
        model: params.llm.model,
        reasoningEffort: "low",
        stablePrefix: "You are DanCoder Team Architect. Revise the multi-agent DAG plan accurately and output ONLY valid JSON.",
        messages: [{ role: "user", content: userMsg }],
        tools: [],
        abortSignal: ac.signal,
      }),
      {},
      ac.signal,
    );
    const parsed = extractJsonObject(res.text);
    if (!parsed) return null;
    const steps = sanitizeSteps(parsed.steps);
    if (!steps) return null;
    const writeScope = Array.isArray(parsed.writeScope)
      ? parsed.writeScope.map((w) => String(w ?? "").trim()).filter(Boolean)
      : params.draft.writeScope;
    const excludedScopes = Array.isArray(parsed.excludedScopes)
      ? parsed.excludedScopes.map((w) => String(w ?? "").trim()).filter(Boolean)
      : params.draft.excludedScopes;
    const isolatedCopy =
      typeof parsed.isolatedCopy === "boolean" ? parsed.isolatedCopy : params.draft.isolatedCopy;
    const blockedNotice =
      typeof parsed.blockedNotice === "string" && parsed.blockedNotice.trim()
        ? parsed.blockedNotice.trim()
        : params.draft.blockedNotice;
    return { steps, writeScope, excludedScopes, isolatedCopy, blockedNotice };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function applyLlmDraftResult(
  draft: TeamPlanDraft,
  llmPlan: { title?: string; steps: TeamPlanStep[]; writeScope: string[]; isolatedCopy: boolean },
  cost: { known: boolean; estimatedUsd: number | null; display: string },
  confirmations: string[],
): TeamPlanDraft {
  if (llmPlan.title) draft.title = llmPlan.title;
  draft.steps = llmPlan.steps;
  draft.writeScope = llmPlan.writeScope;
  draft.isolatedCopy = llmPlan.isolatedCopy;
  draft.costKnown = cost.known;
  draft.estimatedCostUsd = cost.estimatedUsd;
  draft.costDisplay = cost.display;
  draft.confirmations = confirmations;
  draft.history[0] = {
    version: 1,
    writeScope: [...llmPlan.writeScope],
    isolatedCopy: llmPlan.isolatedCopy,
    steps: llmPlan.steps.map((s) => ({ ...s, dependsOn: [...s.dependsOn] })),
    confirmations: [...confirmations],
    updatedAt: Date.now(),
  };
  persistTeamPlanDraft(draft);
  return draft;
}

export function applyLlmRevisionResult(
  draft: TeamPlanDraft,
  revised: { steps: TeamPlanStep[]; writeScope: string[]; excludedScopes: string[]; isolatedCopy: boolean; blockedNotice?: string },
  cost: { known: boolean; estimatedUsd: number | null; display: string },
  confirmations: string[],
  diff: NonNullable<TeamPlanDraft["lastDiff"]>,
): TeamPlanDraft {
  const now = Date.now();
  draft.version += 1;
  draft.steps = revised.steps;
  draft.writeScope = revised.writeScope;
  draft.excludedScopes = revised.excludedScopes;
  draft.isolatedCopy = revised.isolatedCopy;
  draft.costKnown = cost.known;
  draft.estimatedCostUsd = cost.estimatedUsd;
  draft.costDisplay = cost.display;
  draft.confirmations = confirmations;
  draft.blockedNotice = revised.blockedNotice;
  draft.lastDiff = diff;
  draft.updatedAt = now;
  draft.history.push({
    version: draft.version,
    writeScope: [...revised.writeScope],
    isolatedCopy: revised.isolatedCopy,
    steps: revised.steps.map((s) => ({ ...s, dependsOn: [...s.dependsOn] })),
    confirmations: [...confirmations],
    blockedNotice: revised.blockedNotice,
    updatedAt: now,
  });
  persistTeamPlanDraft(draft);
  return draft;
}
