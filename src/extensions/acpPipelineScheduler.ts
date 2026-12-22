import fs from "node:fs";
import path from "node:path";
import {
  budgetTextValue,
  getWorkspaceGitSnapshot,
  validateWorkflowDag,
  type AcpAgentStatus,
  type AcpHarnessHooks,
  type AcpNodeRunResult,
  type AcpPipelineProgressEvent,
  type AcpPipelineRunReport,
  type AcpWorkflowDefinition,
  type AcpWorkflowNode,
  type AcpWorkflowNodeKind,
} from "../workflow/index.js";
import { effectiveInputs, resumeFingerprint } from "../workflow/resume.js";
import type { ExecuteSingleNodeOptions } from "./acpNodeRunner.js";

export interface RunAcpPipelineOptions {
  workflowId?: string;
  workflowName?: string;
  goal: string;
  inputs?: Record<string, string>;
  pinnedOutputs?: Record<string, string>;
  pinnedStructuredOutputs?: Record<string, Record<string, unknown>>;
  files?: string[];
  chatSummary?: string;
  skipPreflight?: boolean;
  nodes: AcpWorkflowNode[];
  depth?: number;
  abortSignal?: AbortSignal;
  onProgress?: (ev: AcpPipelineProgressEvent) => void;
}

export interface AcpPipelineSchedulerDeps {
  workspaceRoot: string;
  hooks?: AcpHarnessHooks;
  activeRunControllers: Map<string, AbortController>;
  listAgents: () => AcpAgentStatus[];
  listWorkflows: () => AcpWorkflowDefinition[];
  resolveNodeCwd: (rawCwd?: string) => string;
  persistRunReport: (report: AcpPipelineRunReport) => void;
  executeSingleNode: (
    node: AcpWorkflowNode,
    goal: string,
    outputsById: ReadonlyMap<string, string>,
    opts: ExecuteSingleNodeOptions,
  ) => Promise<AcpNodeRunResult>;
}

/**
 * Fast static pre-flight check before starting Wave 1 (zero LLM cost).
 */
export function preflightCheckAcpPipeline(
  deps: Pick<AcpPipelineSchedulerDeps, "workspaceRoot" | "hooks" | "listAgents" | "listWorkflows">,
  nodes: AcpWorkflowNode[],
  pinnedOutputs?: Record<string, string>,
): { ok: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const agentById = new Map(deps.listAgents().map((a) => [a.id, a]));
  const workflows = deps.listWorkflows();

  for (const node of nodes) {
    if (pinnedOutputs && Object.prototype.hasOwnProperty.call(pinnedOutputs, node.id)) continue;
    const kind: AcpWorkflowNodeKind = node.kind ?? "agent";
    if (node.cwd?.trim()) {
      const candidate = path.isAbsolute(node.cwd.trim())
        ? node.cwd.trim()
        : path.resolve(deps.workspaceRoot, node.cwd.trim());
      if (!fs.existsSync(candidate)) {
        errors.push(`节点「${node.name}」的工作目录不存在：${node.cwd.trim()}`);
      }
    }
    if (kind === "agent") {
      const primary = agentById.get(node.agent);
      const fbId = (node.fallbackAgent ?? "").trim();
      const fb = fbId ? agentById.get(fbId) : undefined;
      if (!primary) {
        if (fb && fb.available) {
          warnings.push(`节点「${node.name}」的主底座 ${node.agent} 未注册，执行时将自动降级至 ${fbId}`);
        } else {
          errors.push(`节点「${node.name}」指定了未知底座：${node.agent}`);
        }
      } else if (!primary.available && node.agent !== "dancoder") {
        if (fb && (fb.available || fbId === "dancoder")) {
          warnings.push(`节点「${node.name}」的主底座 ${node.agent} 当前不可用，将自动降级至 ${fbId}`);
        } else {
          errors.push(`节点「${node.name}」的主底座 ${node.agent} 命令不可用（请安装对应 CLI 或配置备选底座 fallbackAgent）`);
        }
      }
    } else if (kind === "image_gen") {
      if (!deps.hooks?.runTool) {
        errors.push(`节点「${node.name}」需要生图工具，但当前运行环境未挂载工具执行器`);
      }
    } else if (kind === "subworkflow") {
      const subId = (node.subWorkflowId ?? "").trim();
      if (!subId || !workflows.some((w) => w.id === subId || w.name === subId)) {
        errors.push(`节点「${node.name}」引用的子工作流不存在：${subId || "(未指定)"}`);
      }
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

function isWriteCapableNode(n: AcpWorkflowNode): boolean {
  const k: AcpWorkflowNodeKind = n.kind ?? "agent";
  if (k === "loop" || k === "shell" || k === "subworkflow") return true;
  if (k === "agent" || k === "iteration") {
    const pm = n.permissionMode ?? "workspace-write";
    return pm === "workspace-write" || pm === "auto";
  }
  return false;
}

function buildPinnedNodeResult(
  node: AcpWorkflowNode,
  pinnedText: string,
  pinnedStructuredOutputs?: Record<string, Record<string, unknown>>,
): AcpNodeRunResult {
  const inferredBranch: "true" | "false" | undefined =
    node.kind === "condition" ? (/\bFALSE\b|未命中|未通过/i.test(pinnedText) ? "false" : "true") : undefined;
  let pinnedOutputsMap: Record<string, unknown> | undefined =
    pinnedStructuredOutputs && Object.prototype.hasOwnProperty.call(pinnedStructuredOutputs, node.id)
      ? { ...pinnedStructuredOutputs[node.id] }
      : undefined;
  if (!pinnedOutputsMap && node.kind === "image_gen") {
    const mdMatch = pinnedText.match(/!\[[^\]]*\]\(([^)]+)\)/);
    const pathMatch = pinnedText.match(/保存路径[：:]\s*([^\r\n]+)/);
    const imgPath = (mdMatch?.[1] || pathMatch?.[1] || "").trim();
    const md = mdMatch?.[0] || (imgPath ? `![${node.name}](${imgPath})` : "");
    pinnedOutputsMap = { text: pinnedText, image_path: imgPath, markdown: md, changed_files: imgPath ? [imgPath] : [], isSuccess: true };
  } else if (!pinnedOutputsMap && node.kind === "condition") {
    pinnedOutputsMap = { text: pinnedText, passed: inferredBranch === "true", branch: inferredBranch, isSuccess: true };
  }
  return {
    nodeId: node.id,
    name: node.name,
    agent: node.kind && node.kind !== "agent" ? node.kind : node.agent,
    status: "done",
    output: pinnedText,
    outputs: pinnedOutputsMap,
    branchResult:
      node.kind === "condition" && (pinnedOutputsMap?.branch === "true" || pinnedOutputsMap?.branch === "false")
        ? pinnedOutputsMap.branch
        : inferredBranch,
    durationMs: 0,
    pinned: true,
  };
}

/**
 * Executes a DAG workflow of nodes with event-driven ready-queue scheduling, same-cwd write serialization,
 * IF/ELSE dual-branch routing, pinned/resume outputs, bounded cross-node loopback, and incremental checkpoints.
 */
export async function runAcpPipeline(
  deps: AcpPipelineSchedulerDeps,
  opts: RunAcpPipelineOptions,
): Promise<AcpPipelineRunReport> {
  const startMs = Date.now();
  const runId = `acp_run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const check = validateWorkflowDag(opts.nodes);
  if (!check.ok) throw new Error(`Invalid ACP workflow DAG: ${check.error}`);
  if (!opts.skipPreflight) {
    const preflight = preflightCheckAcpPipeline(deps, opts.nodes, opts.pinnedOutputs);
    if (!preflight.ok) throw new Error(`工作流运行前预检未通过：\n- ${preflight.errors.join("\n- ")}`);
  }

  const runAbort = new AbortController();
  deps.activeRunControllers.set(runId, runAbort);
  const onExternalAbort = () => runAbort.abort();
  if (opts.abortSignal?.aborted) runAbort.abort();
  else opts.abortSignal?.addEventListener("abort", onExternalAbort, { once: true });

  const emit = (ev: AcpPipelineProgressEvent) => {
    try { opts.onProgress?.(ev); } catch { /* isolate progress listener */ }
    try { deps.hooks?.onProgressBroadcast?.(ev); } catch { /* isolate broadcast listener */ }
  };

  const mergedInputs = effectiveInputs(opts);
  const fingerprint = resumeFingerprint(opts, mergedInputs);
  const wfName = opts.workflowName?.trim() || "custom-pipeline";
  emit({ type: "pipeline_start", runId, workflowId: opts.workflowId, workflowName: wfName, totalNodes: opts.nodes.length });

  const remaining = new Map<string, AcpWorkflowNode>(opts.nodes.map((n) => [n.id, n]));
  const resultsById = new Map<string, AcpNodeRunResult>();
  const outputsById = new Map<string, string>();
  const structuredOutputsById = new Map<string, Record<string, unknown>>();
  const initialGit = getWorkspaceGitSnapshot(deps.workspaceRoot);
  const mentionedFiles = Array.from(
    new Set([
      ...(Array.isArray(opts.files) ? opts.files.map((f) => String(f || "").trim()).filter(Boolean) : []),
      ...opts.nodes.flatMap((n) =>
        n.kind === "start" && Array.isArray(n.inputSchema)
          ? n.inputSchema
              .filter((f) => f.type === "file")
              .flatMap((f) => String(mergedInputs[f.key] ?? "").split(/[\r\n,，]+/).map((p) => p.trim()).filter(Boolean))
          : [],
      ),
      ...(Array.from(opts.goal.matchAll(/@([a-zA-Z0-9_./\\-]+\.[a-zA-Z0-9]+)/g)).map((m) => m[1]?.trim()).filter(Boolean) as string[]),
    ]),
  );
  const sysContext = {
    workspace: deps.workspaceRoot,
    branch: initialGit.branch,
    changedFiles: initialGit.changedFiles,
    files: mentionedFiles,
    chatSummary: opts.chatSummary?.trim() ? budgetTextValue(opts.chatSummary.trim(), 3000) : "",
  };
  const orderedResults: AcpNodeRunResult[] = [];
  const effectivePinnedOutputs: Record<string, string> | undefined = opts.pinnedOutputs ? { ...opts.pinnedOutputs } : undefined;
  const loopbackRounds = new Map<string, number>();
  let activeLoopIteration = 1;
  let activeLoopLastError = "";

  const nodeGeneration = new Map<string, number>();
  const inFlight = new Map<string, Promise<{ nodeId: string; gen: number; res: AcpNodeRunResult }>>();
  const activeCwdChains = new Map<string, Promise<unknown>>();

  const executeReadyNode = async (node: AcpWorkflowNode): Promise<AcpNodeRunResult> => {
    const nodeDeps = node.dependsOn ?? [];
    const isConvergingNode = node.kind === "merge" || node.kind === "end";
    const activeDepCount = nodeDeps.filter((d) => {
      const depRes = resultsById.get(d);
      if (!depRes) return false;
      const depNode = opts.nodes.find((x) => x.id === d);
      const isConsumable = depRes.status === "done" || (depRes.status === "error" && Boolean(depNode?.continueOnError));
      if (!isConsumable) return false;
      if (depRes.branchResult) {
        const requiredBranch = node.dependsOnBranches?.[d] ?? "true";
        return depRes.branchResult === requiredBranch;
      }
      return true;
    }).length;

    const hasHardFailedDep = nodeDeps.some((d) => {
      const depRes = resultsById.get(d);
      const depNode = opts.nodes.find((x) => x.id === d);
      return depRes?.status === "error" && !depNode?.continueOnError;
    });
    const hasSkippedDep = nodeDeps.some((d) => resultsById.get(d)?.status === "skipped");
    const shouldSkip = nodeDeps.length > 0 && (hasHardFailedDep || (isConvergingNode ? activeDepCount === 0 : activeDepCount < nodeDeps.length));

    if (shouldSkip) {
      const skipped: AcpNodeRunResult = {
        nodeId: node.id,
        name: node.name,
        agent: node.kind && node.kind !== "agent" ? node.kind : node.agent,
        status: "skipped",
        output: "",
        error: hasHardFailedDep ? "上游节点执行失败，已跳过" : hasSkippedDep ? "上游节点已跳过，本节点自动跳过" : "未命中条件分支（IF/ELSE），已跳过",
        durationMs: 0,
      };
      emit({ type: "node_skipped", result: skipped });
      return skipped;
    }

    if (effectivePinnedOutputs && Object.prototype.hasOwnProperty.call(effectivePinnedOutputs, node.id)) {
      const pinnedRes = buildPinnedNodeResult(node, String(effectivePinnedOutputs[node.id] ?? ""), opts.pinnedStructuredOutputs);
      emit({ type: "node_done", result: pinnedRes });
      return pinnedRes;
    }

    return deps.executeSingleNode(node, opts.goal, outputsById, {
      runId,
      inputs: mergedInputs,
      structuredOutputsById,
      sysContext,
      loopIteration: activeLoopIteration,
      loopLastError: activeLoopLastError,
      depth: opts.depth ?? 0,
      abortSignal: runAbort.signal,
      emit,
    });
  };

  const launchNode = (node: AcpWorkflowNode): void => {
    const gen = nodeGeneration.get(node.id) ?? 0;
    const flightKey = `${node.id}#${gen}`;
    const isPinned = Boolean(effectivePinnedOutputs && Object.prototype.hasOwnProperty.call(effectivePinnedOutputs, node.id));
    if (!isPinned && isWriteCapableNode(node) && !node.isolateWorktree) {
      const dirKey = path.resolve(deps.resolveNodeCwd(node.cwd)).toLowerCase();
      const prevChain = activeCwdChains.get(dirKey);
      const task = prevChain
        ? (emit({ type: "node_progress", nodeId: node.id, message: "检测到同目录并发写节点，自动排队防冲突..." }),
          prevChain.catch(() => undefined).then(() => executeReadyNode(node)))
        : executeReadyNode(node);
      const tracked = task.finally(() => {
        if (activeCwdChains.get(dirKey) === tracked) activeCwdChains.delete(dirKey);
      });
      activeCwdChains.set(dirKey, tracked);
      inFlight.set(flightKey, tracked.then((res) => ({ nodeId: node.id, gen, res })));
    } else {
      inFlight.set(flightKey, executeReadyNode(node).then((res) => ({ nodeId: node.id, gen, res })));
    }
  };

  while (remaining.size > 0 || inFlight.size > 0) {
    if (runAbort.signal.aborted) {
      if (inFlight.size > 0) await Promise.allSettled([...inFlight.values()]);
      inFlight.clear();
      for (const n of remaining.values()) {
        const skipped: AcpNodeRunResult = {
          nodeId: n.id,
          name: n.name,
          agent: n.kind && n.kind !== "agent" ? n.kind : n.agent,
          status: "skipped",
          output: "",
          error: "Pipeline aborted.",
          durationMs: 0,
        };
        resultsById.set(n.id, skipped);
        orderedResults.push(skipped);
        emit({ type: "node_skipped", result: skipped });
      }
      break;
    }

    for (const n of [...remaining.values()]) {
      if ((n.dependsOn ?? []).every((d) => resultsById.has(d))) {
        remaining.delete(n.id);
        launchNode(n);
      }
    }
    if (inFlight.size === 0) break;

    const settled = await Promise.race(
      [...inFlight.entries()].map(([flightKey, p]) => p.then((payload) => ({ flightKey, ...payload }))),
    );
    inFlight.delete(settled.flightKey);
    if (settled.gen !== (nodeGeneration.get(settled.nodeId) ?? 0)) continue;

    const r = settled.res;
    resultsById.set(r.nodeId, r);
    const srcNode = opts.nodes.find((x) => x.id === r.nodeId);
    if (r.outputs) structuredOutputsById.set(r.nodeId, r.outputs);
    else if (r.status === "done") structuredOutputsById.set(r.nodeId, { text: r.output, isSuccess: true });

    if (r.status === "done") {
      outputsById.set(r.nodeId, r.output);
    } else if (r.status === "error" && srcNode?.continueOnError) {
      outputsById.set(r.nodeId, `FAIL: ${r.error || r.output || "节点执行失败"}`);
      if (!structuredOutputsById.has(r.nodeId)) {
        structuredOutputsById.set(r.nodeId, {
          text: `FAIL: ${r.error || r.output || "节点执行失败"}`,
          isSuccess: false,
          errorBody: r.error || "节点执行失败",
        });
      }
    }
    const existingIdx = orderedResults.findIndex((x) => x.nodeId === r.nodeId);
    if (existingIdx >= 0) orderedResults[existingIdx] = r;
    else orderedResults.push(r);

    // Bounded cross-node loopback with generation invalidation
    if (r.status === "done") {
      const condNode = opts.nodes.find((x) => x.id === r.nodeId);
      const targetId = condNode?.loopbackTargetNodeId?.trim();
      if (condNode && (condNode.kind ?? "agent") === "condition" && targetId && r.branchResult === (condNode.loopbackBranch ?? "false")) {
        const maxRounds = Math.min(3, Math.max(1, condNode.loopbackMaxRounds ?? 2));
        const usedRounds = loopbackRounds.get(condNode.id) ?? 0;
        if (usedRounds >= maxRounds) {
          emit({ type: "node_progress", nodeId: condNode.id, message: `已达到最大打回轮次 (${maxRounds}/${maxRounds})，不再回跳，进入后续分支` });
        } else {
          loopbackRounds.set(condNode.id, usedRounds + 1);
          activeLoopIteration = usedRounds + 2;
          const upstreamFeedback = (condNode.dependsOn ?? []).map((d) => outputsById.get(d) || "").filter(Boolean).join("\n\n");
          activeLoopLastError = upstreamFeedback || r.output;
          const resetSet = new Set<string>([targetId]);
          let grew = true;
          while (grew) {
            grew = false;
            for (const n of opts.nodes) {
              if (!resetSet.has(n.id) && (n.dependsOn ?? []).some((d) => resetSet.has(d))) {
                resetSet.add(n.id);
                grew = true;
              }
            }
          }
          const targetName = opts.nodes.find((n) => n.id === targetId)?.name ?? targetId;
          emit({ type: "node_progress", nodeId: condNode.id, message: `触发第 ${usedRounds + 1}/${maxRounds} 轮跨节点打回 → 回到「${targetName}」重新执行`, iteration: usedRounds + 1, maxIterations: maxRounds });
          for (const nid of resetSet) {
            nodeGeneration.set(nid, (nodeGeneration.get(nid) ?? 0) + 1);
            resultsById.delete(nid);
            outputsById.delete(nid);
            structuredOutputsById.delete(nid);
            if (effectivePinnedOutputs) delete effectivePinnedOutputs[nid];
            const nodeDef = opts.nodes.find((n) => n.id === nid);
            if (nodeDef) remaining.set(nid, nodeDef);
          }
        }
      }
    }

    if (remaining.size > 0 || inFlight.size > 0) {
      deps.persistRunReport({
        runId,
        workflowId: opts.workflowId,
        workflowName: wfName,
        goal: opts.goal,
        inputs: Object.keys(mergedInputs).length > 0 ? mergedInputs : undefined,
        createdAt: startMs,
        durationMs: Date.now() - startMs,
        ok: false,
        resumeFingerprint: fingerprint,
        inProgress: true,
        nodes: [...orderedResults],
      });
    }
  }

  deps.activeRunControllers.delete(runId);
  opts.abortSignal?.removeEventListener("abort", onExternalAbort);

  const endDone = [...orderedResults].reverse().find((r) => r.agent === "end" && r.status === "done");
  const lastDone = [...orderedResults].reverse().find((r) => r.status === "done");
  const totalUsage = orderedResults.reduce(
    (acc, n) => ({
      promptTokens: acc.promptTokens + (n.usage?.promptTokens ?? 0),
      completionTokens: acc.completionTokens + (n.usage?.completionTokens ?? 0),
      totalTokens: acc.totalTokens + (n.usage?.totalTokens ?? 0),
      cachedTokens: acc.cachedTokens + (n.usage?.cachedTokens ?? 0),
    }),
    { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 },
  );
  const totalCostUsd = Number(orderedResults.reduce((sum, n) => sum + (n.costUsd ?? 0), 0).toFixed(6));
  const hasUnhandledError = orderedResults.some((r) => {
    if (r.status !== "error") return false;
    const def = opts.nodes.find((x) => x.id === r.nodeId);
    return !def?.continueOnError;
  });
  const report: AcpPipelineRunReport = {
    runId,
    workflowId: opts.workflowId,
    workflowName: wfName,
    goal: opts.goal,
    inputs: Object.keys(mergedInputs).length > 0 ? mergedInputs : undefined,
    finalOutput: (endDone ?? lastDone)?.output || undefined,
    createdAt: startMs,
    durationMs: Date.now() - startMs,
    ok: !hasUnhandledError && remaining.size === 0 && !runAbort.signal.aborted,
    resumeFingerprint: fingerprint,
    inProgress: false,
    ...(totalUsage.totalTokens > 0 ? { totalUsage, totalCostUsd } : {}),
    nodes: orderedResults,
  };

  deps.persistRunReport(report);
  emit({ type: "pipeline_done", report });
  return report;
}
