import crypto from "node:crypto";
import { formatEstimatedPlanCost } from "../core/costEstimator.js";
import type { ExecutionMode } from "./executionRouter.js";
import {
  applyLlmDraftResult, applyLlmRevisionResult, draftTeamPlanWithLlm,
  loadPersistedTeamPlanDraft, persistTeamPlanDraft, reviseTeamPlanWithLlm, type TeamPlanLlmDeps,
} from "./teamPlanLlm.js";

export interface TeamPlanStep {
  id: string;
  title: string;
  description: string;
  owner: string;
  role: string;
  scope: "frontend" | "backend" | "test" | "review" | "general";
  dependsOn: string[];
  model?: string;
}

export interface TeamPlanDiff {
  fromVersion: number;
  toVersion: number;
  instruction: string;
  addedSteps: TeamPlanStep[];
  removedSteps: TeamPlanStep[];
  modifiedSteps: Array<{ before: TeamPlanStep; after: TeamPlanStep; fields: string[] }>;
  writeScopeAdded: string[];
  writeScopeRemoved: string[];
  summary: string;
}

export interface TeamPlanVersionSnapshot {
  version: number;
  writeScope: string[];
  isolatedCopy: boolean;
  steps: TeamPlanStep[];
  confirmations: string[];
  blockedNotice?: string;
  updatedAt: number;
}

export interface TeamPlanLaunchReceipt {
  runId: string;
  planId: string;
  version: number;
  idempotencyKey: string;
  createdIds: string[];
  spawned: number;
  launchedAt: number;
  deduplicated?: boolean;
}

export interface TeamPlanDraft {
  planId: string;
  projectRoot: string;
  version: number;
  status: "draft" | "launched" | "cancelled";
  goal: string;
  title: string;
  executionMode: ExecutionMode;
  recommendReason?: string;
  writeScope: string[];
  excludedScopes: string[];
  isolatedCopy: boolean;
  steps: TeamPlanStep[];
  model: string;
  budgetLimitUsd?: number;
  costKnown: boolean;
  estimatedCostUsd: number | null;
  costDisplay: string;
  confirmations: string[];
  blockedNotice?: string;
  lastDiff?: TeamPlanDiff;
  history: TeamPlanVersionSnapshot[];
  launchedReceipt?: TeamPlanLaunchReceipt;
  createdAt: number;
  updatedAt: number;
}

function summarizeGoalTitle(prompt: string): string {
  const clean = prompt.replace(/\s+/g, " ").trim();
  const firstClause = clean.split(/[，。！？；,.!?;]/)[0]?.trim() || clean;
  return firstClause.length > 28 ? `${firstClause.slice(0, 27)}…` : firstClause;
}

function buildInitialSteps(prompt: string): {
  steps: TeamPlanStep[];
  writeScope: string[];
  isolatedCopy: boolean;
} {
  const text = prompt.trim();
  const isolatedCopy = /(?:不要改(?:我的)?原项目|不改原项目|独立副本|独立工作副本|隔离副本|worktree|先别改原文件)/i.test(text);
  const mentionsBackend = /(?:后端|服务端|接口|api|登录|鉴权|token|session|数据库|backend|server)/i.test(text);
  const mentionsFrontend = /(?:前端|页面|界面|样式|刷新|组件|登录|ui|web|frontend|react)/i.test(text);
  const isBugFix = /(?:修复|bug|报错|退出|崩溃|失败|异常|问题|fix)/i.test(text);
  const needsTest = /(?:测试|回归|单测|验收|test)/i.test(text) || isBugFix;

  const steps: TeamPlanStep[] = [];
  const writeScope: string[] = [];

  if (isBugFix) {
    steps.push({
      id: "S1",
      title: "复现与定位问题",
      description: `在工作副本中定位「${summarizeGoalTitle(text)}」的根因并记录复现步骤`,
      owner: "investigator",
      role: "explore",
      scope: "general",
      dependsOn: [],
    });
  }

  const rootDep = steps.length > 0 ? [steps[0]!.id] : [];
  const implIds: string[] = [];

  if (mentionsBackend && mentionsFrontend) {
    steps.push({
      id: `S${steps.length + 1}`,
      title: "修复后端逻辑",
      description: "检查并修复后端接口、会话/状态校验逻辑",
      owner: "backend",
      role: "general-purpose",
      scope: "backend",
      dependsOn: rootDep,
    });
    implIds.push(steps[steps.length - 1]!.id);
    writeScope.push("后端源码");

    steps.push({
      id: `S${steps.length + 1}`,
      title: "修复前端页面与状态",
      description: "修复前端状态持久化、刷新恢复与交互逻辑",
      owner: "frontend",
      role: "general-purpose",
      scope: "frontend",
      dependsOn: rootDep,
    });
    implIds.push(steps[steps.length - 1]!.id);
    writeScope.push("前端源码");
  } else if (mentionsFrontend) {
    steps.push({
      id: `S${steps.length + 1}`,
      title: isBugFix ? "修复前端问题" : "实现前端改动",
      description: "完成前端页面与状态逻辑改造",
      owner: "frontend",
      role: "general-purpose",
      scope: "frontend",
      dependsOn: rootDep,
    });
    implIds.push(steps[steps.length - 1]!.id);
    writeScope.push("前端源码");
  } else if (mentionsBackend) {
    steps.push({
      id: `S${steps.length + 1}`,
      title: isBugFix ? "修复后端问题" : "实现后端改动",
      description: "完成后端接口与业务逻辑改造",
      owner: "backend",
      role: "general-purpose",
      scope: "backend",
      dependsOn: rootDep,
    });
    implIds.push(steps[steps.length - 1]!.id);
    writeScope.push("后端源码");
  } else {
    steps.push({
      id: `S${steps.length + 1}`,
      title: isBugFix ? "实施核心修复" : "实施核心改动",
      description: `按需求落地实现：${summarizeGoalTitle(text)}`,
      owner: "developer",
      role: "general-purpose",
      scope: "general",
      dependsOn: rootDep,
    });
    implIds.push(steps[steps.length - 1]!.id);
    writeScope.push("项目源码");
  }

  if (needsTest) {
    steps.push({
      id: `S${steps.length + 1}`,
      title: "补充并运行回归测试",
      description: "补充自动化回归测试并在工作副本中执行验证",
      owner: "verifier",
      role: "general-purpose",
      scope: "test",
      dependsOn: implIds,
    });
    writeScope.push("测试文件");
  }

  steps.push({
    id: `S${steps.length + 1}`,
    title: "审查差异与生成交付报告",
    description: "汇总变更文件、验证结果与未覆盖项，等待你确认后再决定是否应用",
    owner: "reviewer",
    role: "explore",
    scope: "review",
    dependsOn: [steps[steps.length - 1]!.id],
  });

  return { steps, writeScope, isolatedCopy };
}

function buildConfirmations(isolatedCopy: boolean, writeScope: string[]): string[] {
  const list: string[] = [];
  if (isolatedCopy) {
    list.push("所有修改仅在独立工作副本中进行，不直接改动原项目");
  } else {
    list.push(`将在当前工作区修改：${writeScope.join("、") || "项目文件"}`);
  }
  list.push("确认前不会创建执行任务，也不会写入任何项目文件");
  list.push("完成后先展示差异和验收报告，由你决定是否应用到项目");
  return list;
}

export function diffTeamPlans(
  prev: { version: number; steps: TeamPlanStep[]; writeScope: string[] },
  next: { version: number; steps: TeamPlanStep[]; writeScope: string[] },
  instruction: string,
): TeamPlanDiff {
  const prevMap = new Map(prev.steps.map((s) => [s.id, s]));
  const nextMap = new Map(next.steps.map((s) => [s.id, s]));

  const addedSteps = next.steps.filter((s) => !prevMap.has(s.id));
  const removedSteps = prev.steps.filter((s) => !nextMap.has(s.id));
  const modifiedSteps: TeamPlanDiff["modifiedSteps"] = [];

  for (const s of next.steps) {
    const old = prevMap.get(s.id);
    if (!old) continue;
    const fields: string[] = [];
    if (old.title !== s.title) fields.push("title");
    if (old.owner !== s.owner) fields.push("owner");
    if (old.model !== s.model) fields.push("model");
    if (old.dependsOn.join(",") !== s.dependsOn.join(",")) fields.push("dependsOn");
    if (fields.length > 0) modifiedSteps.push({ before: old, after: s, fields });
  }

  const prevScopes = new Set(prev.writeScope);
  const nextScopes = new Set(next.writeScope);
  const writeScopeAdded = next.writeScope.filter((x) => !prevScopes.has(x));
  const writeScopeRemoved = prev.writeScope.filter((x) => !nextScopes.has(x));

  const parts: string[] = [];
  if (removedSteps.length > 0) parts.push(`移除 ${removedSteps.map((s) => s.title).join("、")}`);
  if (addedSteps.length > 0) parts.push(`新增 ${addedSteps.map((s) => s.title).join("、")}`);
  if (modifiedSteps.length > 0) parts.push(`调整 ${modifiedSteps.length} 个步骤`);
  if (writeScopeRemoved.length > 0) parts.push(`排除写入范围：${writeScopeRemoved.join("、")}`);
  if (writeScopeAdded.length > 0) parts.push(`新增写入范围：${writeScopeAdded.join("、")}`);

  return {
    fromVersion: prev.version,
    toVersion: next.version,
    instruction,
    addedSteps,
    removedSteps,
    modifiedSteps,
    writeScopeAdded,
    writeScopeRemoved,
    summary: parts.join("；") || "已按补充要求更新计划说明",
  };
}

const MAX_CACHED_PLANS = 100;

function removeStepsAndRewire(
  steps: TeamPlanStep[],
  shouldRemove: (s: TeamPlanStep) => boolean,
): TeamPlanStep[] {
  const removedMap = new Map<string, TeamPlanStep>();
  for (const s of steps) {
    if (shouldRemove(s)) removedMap.set(s.id, s);
  }
  if (removedMap.size === 0) return steps;
  const resolveDeps = (deps: string[], seen = new Set<string>()): string[] => {
    const out: string[] = [];
    for (const d of deps) {
      if (seen.has(d)) continue;
      seen.add(d);
      const rem = removedMap.get(d);
      if (rem) {
        out.push(...resolveDeps(rem.dependsOn, seen));
      } else {
        out.push(d);
      }
    }
    return [...new Set(out)];
  };
  return steps
    .filter((s) => !removedMap.has(s.id))
    .map((s) => ({ ...s, dependsOn: resolveDeps(s.dependsOn) }));
}

export class TeamPlanStore {
  private readonly plans = new Map<string, TeamPlanDraft>();
  private readonly idempotencyMap = new Map<string, TeamPlanLaunchReceipt>();

  private capMap<K, V>(map: Map<K, V>, maxEntries = MAX_CACHED_PLANS): void {
    while (map.size > maxEntries) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  }

  createDraft(input: {
    projectRoot: string;
    prompt: string;
    model: string;
    executionMode?: ExecutionMode;
    recommendReason?: string;
    isolatedCopy?: boolean;
    budgetLimitUsd?: number;
  }): TeamPlanDraft {
    const now = Date.now();
    const planId = `plan_${now.toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    const initial = buildInitialSteps(input.prompt);
    const isolatedCopy = input.isolatedCopy ?? initial.isolatedCopy;
    const cost = formatEstimatedPlanCost(input.model, initial.steps.length * 18_000);
    const confirmations = buildConfirmations(isolatedCopy, initial.writeScope);

    const draft: TeamPlanDraft = {
      planId,
      projectRoot: input.projectRoot,
      version: 1,
      status: "draft",
      goal: input.prompt.trim(),
      title: summarizeGoalTitle(input.prompt),
      executionMode: input.executionMode ?? "team",
      recommendReason: input.recommendReason,
      writeScope: initial.writeScope,
      excludedScopes: [],
      isolatedCopy,
      steps: initial.steps,
      model: input.model,
      budgetLimitUsd: input.budgetLimitUsd,
      costKnown: cost.known,
      estimatedCostUsd: cost.estimatedUsd,
      costDisplay: cost.display,
      confirmations,
      history: [
        {
          version: 1,
          writeScope: [...initial.writeScope],
          isolatedCopy,
          steps: initial.steps.map((s) => ({ ...s, dependsOn: [...s.dependsOn] })),
          confirmations: [...confirmations],
          updatedAt: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };

    this.plans.set(planId, draft);
    this.capMap(this.plans);
    persistTeamPlanDraft(draft);
    return draft;
  }

  async createDraftAsync(input: Parameters<TeamPlanStore["createDraft"]>[0], llm?: TeamPlanLlmDeps): Promise<TeamPlanDraft> {
    const draft = this.createDraft(input);
    const llmPlan = llm ? await draftTeamPlanWithLlm({ llm, projectRoot: input.projectRoot, prompt: input.prompt, isolatedCopy: input.isolatedCopy }) : null;
    if (!llmPlan) return draft;
    return applyLlmDraftResult(draft, llmPlan, formatEstimatedPlanCost(input.model, llmPlan.steps.length * 18_000), buildConfirmations(llmPlan.isolatedCopy, llmPlan.writeScope));
  }

  get(planId: string): TeamPlanDraft | null {
    const mem = this.plans.get(planId);
    if (mem) return mem;
    const loaded = loadPersistedTeamPlanDraft(planId);
    if (loaded) { this.plans.set(planId, loaded); this.capMap(this.plans); }
    return loaded;
  }

  revise(planId: string, instruction: string): { ok: true; plan: TeamPlanDraft } | { ok: false; code: number; error: string } {
    const draft = this.plans.get(planId);
    if (!draft) return { ok: false, code: 404, error: `计划 ${planId} 不存在` };
    if (draft.status !== "draft") {
      return { ok: false, code: 409, error: `计划当前状态为 ${draft.status}，无法修改` };
    }
    const clean = instruction.trim();
    if (!clean) return { ok: false, code: 400, error: "请输入修改要求" };

    const prevSnapshot = {
      version: draft.version,
      steps: draft.steps.map((s) => ({ ...s, dependsOn: [...s.dependsOn] })),
      writeScope: [...draft.writeScope],
    };

    let nextSteps = draft.steps.map((s) => ({ ...s, dependsOn: [...s.dependsOn] }));
    let nextWriteScope = [...draft.writeScope];
    const excludedScopes = new Set(draft.excludedScopes);
    let nextIsolated = draft.isolatedCopy;
    let blockedNotice: string | undefined = draft.blockedNotice;

    const noBackend = /(?:不要改后端|别改后端|不改后端|仅改前端|只改前端|不动后端)/i.test(clean);
    const noFrontend = /(?:不要改前端|别改前端|不改前端|仅改后端|只改后端|不动前端)/i.test(clean);
    const noTest = /(?:不要测试|跳过测试|删掉测试|不需要测试)/i.test(clean);
    const wantIsolated = /(?:独立副本|独立工作副本|不改原项目|隔离副本)/i.test(clean);
    const wantShared = /(?:直接改原项目|共享目录|不用独立副本|不用副本)/i.test(clean);

    if (noBackend) {
      nextSteps = removeStepsAndRewire(nextSteps, (s) => s.scope === "backend");
      nextWriteScope = nextWriteScope.filter((w) => !w.includes("后端"));
      if (nextWriteScope.length === 0) nextWriteScope.push("前端源码");
      excludedScopes.add("后端源码");
      if (/登录|鉴权|session|token/i.test(draft.goal)) {
        blockedNotice = "已按要求排除后端修改；若定位发现根因位于后端鉴权/Cookie 配置，将明确提示阻塞原因，不会擅自修改后端文件。";
      }
    }

    if (noFrontend) {
      nextSteps = removeStepsAndRewire(nextSteps, (s) => s.scope === "frontend");
      nextWriteScope = nextWriteScope.filter((w) => !w.includes("前端"));
      if (nextWriteScope.length === 0) nextWriteScope.push("后端源码");
      excludedScopes.add("前端源码");
    }

    if (noTest) {
      nextSteps = removeStepsAndRewire(nextSteps, (s) => s.scope === "test");
      nextWriteScope = nextWriteScope.filter((w) => !w.includes("测试"));
    }

    if (/加一个|增加|补充/.test(clean) && !noBackend && !noFrontend) {
      const title = clean.replace(/^(?:请|帮我)?(?:加一个|增加一个|增加|补充)/, "").trim().slice(0, 24) || "补充专项步骤";
      const lastNonReview = [...nextSteps].reverse().find((s) => s.scope !== "review");
      const newId = `S${nextSteps.length + 1}_${draft.version + 1}`;
      const newStep: TeamPlanStep = {
        id: newId,
        title,
        description: `按补充要求执行：${clean}`,
        owner: /安全|审查|review/i.test(clean) ? "security-reviewer" : `specialist-${draft.version + 1}`,
        role: "general-purpose",
        scope: /测试|验收/i.test(clean) ? "test" : "general",
        dependsOn: lastNonReview ? [lastNonReview.id] : [],
      };
      const reviewIdx = nextSteps.findIndex((s) => s.scope === "review");
      if (reviewIdx >= 0) {
        nextSteps.splice(reviewIdx, 0, newStep);
        nextSteps[reviewIdx + 1]!.dependsOn = [newId];
      } else {
        nextSteps.push(newStep);
      }
    }

    if (wantIsolated) nextIsolated = true;
    if (wantShared) nextIsolated = false;

    const now = Date.now();
    const nextVersion = draft.version + 1;
    const cost = formatEstimatedPlanCost(draft.model, Math.max(1, nextSteps.length) * 18_000);
    const confirmations = buildConfirmations(nextIsolated, nextWriteScope);
    const diff = diffTeamPlans(
      prevSnapshot,
      { version: nextVersion, steps: nextSteps, writeScope: nextWriteScope },
      clean,
    );

    draft.version = nextVersion;
    draft.steps = nextSteps;
    draft.writeScope = nextWriteScope;
    draft.excludedScopes = Array.from(excludedScopes);
    draft.isolatedCopy = nextIsolated;
    draft.costKnown = cost.known;
    draft.estimatedCostUsd = cost.estimatedUsd;
    draft.costDisplay = cost.display;
    draft.confirmations = confirmations;
    draft.blockedNotice = blockedNotice;
    draft.lastDiff = diff;
    draft.updatedAt = now;
    draft.history.push({
      version: nextVersion,
      writeScope: [...nextWriteScope],
      isolatedCopy: nextIsolated,
      steps: nextSteps.map((s) => ({ ...s, dependsOn: [...s.dependsOn] })),
      confirmations: [...confirmations],
      blockedNotice,
      updatedAt: now,
    });

    persistTeamPlanDraft(draft);
    return { ok: true, plan: draft };
  }

  async reviseAsync(planId: string, instruction: string, llm?: TeamPlanLlmDeps): Promise<{ ok: true; plan: TeamPlanDraft } | { ok: false; code: number; error: string }> {
    const draft = this.get(planId);
    if (!draft) return { ok: false, code: 404, error: `计划 ${planId} 不存在` };
    if (draft.status !== "draft") return { ok: false, code: 409, error: `计划当前状态为 ${draft.status}，无法修改` };
    const clean = instruction.trim();
    if (!clean) return { ok: false, code: 400, error: "请输入修改要求" };
    const revised = llm ? await reviseTeamPlanWithLlm({ llm, draft, instruction: clean }) : null;
    if (!revised) return this.revise(planId, clean);
    const prevSnap = { version: draft.version, steps: draft.steps.map((s) => ({ ...s, dependsOn: [...s.dependsOn] })), writeScope: [...draft.writeScope] };
    const diff = diffTeamPlans(prevSnap, { version: draft.version + 1, steps: revised.steps, writeScope: revised.writeScope }, clean);
    return { ok: true, plan: applyLlmRevisionResult(draft, revised, formatEstimatedPlanCost(draft.model, Math.max(1, revised.steps.length) * 18_000), buildConfirmations(revised.isolatedCopy, revised.writeScope), diff) };
  }

  cancel(planId: string): { ok: true; plan: TeamPlanDraft } | { ok: false; code: number; error: string } {
    const draft = this.get(planId);
    if (!draft) return { ok: false, code: 404, error: `计划 ${planId} 不存在` };
    if (draft.status === "launched") {
      return { ok: false, code: 409, error: "该计划已经启动，无法取消草案" };
    }
    draft.status = "cancelled";
    draft.updatedAt = Date.now();
    persistTeamPlanDraft(draft);
    return { ok: true, plan: draft };
  }

  async confirmAndLaunch(
    planId: string,
    opts: { projectRoot: string; expectedVersion: number; idempotencyKey: string },
    launcher: (plan: TeamPlanDraft) => Promise<{ createdIds: string[]; spawned: number }>,
  ): Promise<
    | { ok: true; receipt: TeamPlanLaunchReceipt; plan: TeamPlanDraft }
    | { ok: false; code: number; reason: string; error: string }
  > {
    const draft = this.get(planId);
    if (!draft) {
      return { ok: false, code: 404, reason: "not_found", error: `计划 ${planId} 不存在` };
    }
    if (draft.projectRoot !== opts.projectRoot) {
      return { ok: false, code: 409, reason: "project_mismatch", error: "当前项目已切换，旧项目计划不可启动" };
    }

    const dedupKey = `${planId}:${opts.idempotencyKey}`;
    const existingReceipt = this.idempotencyMap.get(dedupKey);
    if (existingReceipt) {
      return { ok: true, receipt: { ...existingReceipt, deduplicated: true }, plan: draft };
    }

    if (draft.status === "cancelled") {
      return { ok: false, code: 409, reason: "plan_cancelled", error: "该计划已取消，不会执行" };
    }
    if (draft.status === "launched" && draft.launchedReceipt) {
      return { ok: true, receipt: { ...draft.launchedReceipt, deduplicated: true }, plan: draft };
    }
    if (opts.expectedVersion !== draft.version) {
      return {
        ok: false,
        code: 409,
        reason: "plan_version_stale",
        error: `计划已更新至 v${draft.version}，旧版本 v${opts.expectedVersion} 确认已失效，请确认最新版本`,
      };
    }

    // Reserve launch synchronously before awaiting to prevent concurrent double-click races
    const runId = `run_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    draft.status = "launched";
    draft.updatedAt = Date.now();
    const pendingReceipt: TeamPlanLaunchReceipt = {
      runId,
      planId,
      version: draft.version,
      idempotencyKey: opts.idempotencyKey,
      createdIds: [],
      spawned: 0,
      launchedAt: draft.updatedAt,
    };
    this.idempotencyMap.set(dedupKey, pendingReceipt);
    this.capMap(this.idempotencyMap);
    draft.launchedReceipt = pendingReceipt;

    try {
      const launched = await launcher(draft);
      pendingReceipt.createdIds = launched.createdIds;
      pendingReceipt.spawned = launched.spawned;
      persistTeamPlanDraft(draft);
      return { ok: true, receipt: pendingReceipt, plan: draft };
    } catch (err) {
      // Roll back draft status on launcher failure so user can retry cleanly
      draft.status = "draft";
      draft.launchedReceipt = undefined;
      this.idempotencyMap.delete(dedupKey);
      throw err;
    }
  }
}

export const defaultTeamPlanStore = new TeamPlanStore();
