import path from "node:path";
import type { ImageAttachment } from "../contracts/types.js";
import { estimateUsageCostUsd } from "../core/costEstimator.js";
import { recordUsageEntry } from "../core/usageLedger.js";
import { isCatastrophicCommand } from "../tools/sandbox.js";
import { AcpTimeoutError, type AcpPromptResult } from "./acpProtocol.js";
import type { RunAcpAgentOptions } from "./acpAgentSession.js";
import {
  NodeExecutorRegistry,
  budgetTextValue,
  buildPermissionPrefix,
  classifyWorkflowError,
  enrichAgentNodeResult,
  extractWorkspaceImages,
  getWorkspaceGitDelta,
  getWorkspaceGitSnapshot,
  prepareAgentExecutionCwd,
  renderNodePrompt,
  runShellCommand,
  sleepAbortable,
  type AcpNodeRunResult,
  type AcpPipelineProgressEvent,
  type AcpPipelineRunReport,
  type AcpWorkflowDefinition,
  type AcpWorkflowNode,
  type AcpWorkflowNodeKind,
} from "../workflow/index.js";

export interface AcpNodeRunnerDeps {
  workspaceRoot: string;
  executorRegistry: NodeExecutorRegistry;
  pendingApprovals: Map<string, (decision: { approved: boolean; note?: string }) => void>;
  hooks?: import("../workflow/index.js").AcpHarnessHooks;
  resolveNodeCwd: (rawCwd?: string) => string;
  runAgent: (agentId: string, prompt: string, opts?: RunAcpAgentOptions) => Promise<AcpPromptResult>;
  listWorkflows: () => AcpWorkflowDefinition[];
  runSubPipeline: (opts: {
    workflowName: string;
    goal: string;
    inputs?: Record<string, string>;
    nodes: AcpWorkflowNode[];
    depth: number;
    abortSignal?: AbortSignal;
  }) => Promise<AcpPipelineRunReport>;
  formatPipelineReportMarkdown: (report: AcpPipelineRunReport) => string;
}

export interface ExecuteSingleNodeOptions {
  runId: string;
  inputs?: Readonly<Record<string, string>>;
  structuredOutputsById?: ReadonlyMap<string, Record<string, unknown>>;
  sysContext?: { workspace: string; branch: string; changedFiles: string[]; files?: string[]; chatSummary?: string };
  loopIteration?: number;
  loopLastError?: string;
  depth?: number;
  abortSignal?: AbortSignal;
  emit?: (ev: AcpPipelineProgressEvent) => void;
}

const clipInput = (s: string): string => (s.length > 8000 ? `${s.slice(0, 8000)}\n...(输入已截断)` : s);

/**
 * Executes a single ACP workflow node (custom executor, loop, approval, iteration,
 * subworkflow, or primary/fallback agent node) with bounded retry and unified CommandExecutionPolicy.
 */
export async function executeSingleAcpNode(
  depsCtx: AcpNodeRunnerDeps,
  node: AcpWorkflowNode,
  goal: string,
  outputsById: ReadonlyMap<string, string>,
  opts: ExecuteSingleNodeOptions,
): Promise<AcpNodeRunResult> {
  const kind: AcpWorkflowNodeKind = node.kind ?? "agent";
  const deps = node.dependsOn ?? [];
  const nodeStart = Date.now();
  const maxAttempts = Math.min(4, Math.max(1, (node.retries ?? 0) + 1));
  const baseSysContext = opts.sysContext ?? { workspace: depsCtx.workspaceRoot, branch: "", changedFiles: [], files: [] };
  const progressLogs: string[] = [];
  let lastPreparedWorktree: { worktreePath?: string; worktreeBranch?: string } | undefined;

  const emitProgress = (msg: string, extra?: { iteration?: number; maxIterations?: number }) => {
    const clean = msg.trim();
    if (!clean) return;
    const stamped = `[${((Date.now() - nodeStart) / 1000).toFixed(1)}s] ${clean}`;
    if (progressLogs.length < 40) progressLogs.push(stamped);
    opts.emit?.({ type: "node_progress", nodeId: node.id, message: clean, iteration: extra?.iteration, maxIterations: extra?.maxIterations });
  };

  const resolvedContextVal = node.contextVariable?.trim()
    ? renderNodePrompt(node.contextVariable.trim(), goal, outputsById, deps, {
        inputs: opts.inputs,
        structuredOutputsById: opts.structuredOutputsById,
        sysContext: baseSysContext,
      })
    : "";
  const renderExtra = {
    inputs: opts.inputs,
    structuredOutputsById: opts.structuredOutputsById,
    sysContext: baseSysContext,
    contextValue: resolvedContextVal,
    loopIteration: opts.loopIteration,
    loopLastError: opts.loopLastError,
  };

  opts.emit?.({ type: "node_start", nodeId: node.id, name: node.name, agent: kind === "agent" ? node.agent : kind });

  let lastError = "";
  let lastPartialOutput = "";
  let lastRenderedInput = "";

  const runAgentVariant = async (agentId: string, fallbackMeta?: { primaryErr: string }): Promise<AcpNodeRunResult> => {
    const agentRenderExtra = { ...renderExtra, maxVarChars: 16_000 };
    const budgetedContextVal = resolvedContextVal ? budgetTextValue(resolvedContextVal, 16_000) : "";
    let rendered = renderNodePrompt(node.promptTemplate || "{{goal}}", goal, outputsById, deps, {
      ...agentRenderExtra,
      contextValue: budgetedContextVal,
    });
    if (budgetedContextVal && !(node.promptTemplate || "").includes("{{context}}")) {
      rendered = `<context>\n${budgetedContextVal}\n</context>\n\n${rendered}`;
    }
    rendered = budgetTextValue(rendered, 36_000);
    lastRenderedInput = clipInput(rendered);
    const prompt = `${buildPermissionPrefix(node.permissionMode)}${rendered}`;
    const baseCwd = depsCtx.resolveNodeCwd(node.cwd);
    const preparedCwd = prepareAgentExecutionCwd(depsCtx.workspaceRoot, baseCwd, opts.runId, node, emitProgress);
    if (preparedCwd.worktreePath) {
      lastPreparedWorktree = { worktreePath: preparedCwd.worktreePath, worktreeBranch: preparedCwd.worktreeBranch };
    }
    const cwd = preparedCwd.effectiveCwd;
    const isPureChat = node.permissionMode === "chat";
    let attachedImages: ImageAttachment[] = [];
    if (node.visionEnabled !== false) {
      const visionSources = node.visionVariable?.trim()
        ? [renderNodePrompt(node.visionVariable.trim(), goal, outputsById, deps, renderExtra)]
        : [rendered, budgetedContextVal, ...(baseSysContext.files ?? [])];
      const extracted = extractWorkspaceImages(visionSources, depsCtx.workspaceRoot);
      attachedImages = extracted.images;
      if (!fallbackMeta && attachedImages.length > 0) {
        emitProgress(`已挂载 ${attachedImages.length} 张视觉图片：${attachedImages.map((i) => path.basename(i.path)).join("、")}`);
      }
      if (!fallbackMeta && extracted.skipped.length > 0) {
        emitProgress(`已跳过超限图片：${extracted.skipped.join("、")}`);
      }
    }
    const preSnap = isPureChat ? undefined : getWorkspaceGitSnapshot(cwd);
    if (!fallbackMeta) emitProgress(`启动 ${agentId} 执行节点...`);
    const prefix = fallbackMeta ? `[降级:${agentId}] ` : "";
    const res = await depsCtx.runAgent(agentId, prompt, {
      cwd,
      timeoutMs: node.timeoutMs,
      provider: fallbackMeta ? (agentId === "dancoder" ? node.provider : undefined) : node.provider,
      model: fallbackMeta ? (agentId === "dancoder" ? node.model : undefined) : node.model,
      permissionMode: node.permissionMode,
      maxSteps: node.maxSteps,
      images: attachedImages.length > 0 ? attachedImages : undefined,
      abortSignal: opts.abortSignal,
      onUpdate: (ev) => {
        if (ev.kind === "tool_call" && ev.toolName) emitProgress(`${prefix}调用工具：${ev.toolName}`);
      },
      onProgress: (m) => emitProgress(`${prefix}${m}`),
    });
    const gitSnap = isPureChat ? { branch: "", changedFiles: [], diff: "" } : getWorkspaceGitDelta(cwd, preSnap);
    const durationMs = Date.now() - nodeStart;
    const nodeCostUsd =
      !fallbackMeta && res.usage
        ? Number(estimateUsageCostUsd(res.model || node.model || "unknown", res.usage).toFixed(6))
        : undefined;
    if (!fallbackMeta && res.usage && res.usage.totalTokens > 0) {
      recordUsageEntry({
        source: "workflow",
        provider: res.provider || node.provider || node.agent,
        model: res.model || node.model || node.agent,
        promptTokens: res.usage.promptTokens,
        completionTokens: res.usage.completionTokens,
        cachedTokens: res.usage.cachedTokens ?? 0,
        totalTokens: res.usage.totalTokens,
        costUsd: nodeCostUsd,
        ttftMs: res.ttftMs,
        durationMs,
        steps: res.steps,
        toolCalls: res.toolCalls,
        toolErrors: res.toolErrors,
        ok: true,
        runId: opts.runId,
        nodeId: node.id,
        nodeName: node.name,
        workspace: depsCtx.workspaceRoot,
      });
    }
    const baseOutputs = isPureChat
      ? { text: res.text, duration_ms: durationMs, isSuccess: true, errorBody: "" }
      : { text: res.text, changed_files: gitSnap.changedFiles, git_diff: gitSnap.diff, duration_ms: durationMs, isSuccess: true, errorBody: "" };
    const doneRes: AcpNodeRunResult = enrichAgentNodeResult(
      {
        nodeId: node.id,
        name: node.name,
        agent: fallbackMeta ? `${node.agent}→${agentId}` : agentId,
        status: "done",
        renderedInput: lastRenderedInput,
        progressLogs: progressLogs.length > 0 ? progressLogs : undefined,
        output: res.text,
        outputs: fallbackMeta
          ? { ...baseOutputs, fallback_used: true, primary_error: fallbackMeta.primaryErr }
          : baseOutputs,
        durationMs,
        sessionId: res.sessionId,
        ...(fallbackMeta
          ? {}
          : {
              usage: res.usage,
              costUsd: nodeCostUsd,
              steps: res.steps,
              toolCalls: res.toolCalls,
              toolErrors: res.toolErrors,
              model: res.model,
              provider: res.provider,
              ttftMs: res.ttftMs,
            }),
      },
      preparedCwd,
    );
    opts.emit?.({ type: "node_done", result: doneRes });
    return doneRes;
  };

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const customExecutor = depsCtx.executorRegistry.get(kind);
      if (customExecutor) {
        const customRes = await customExecutor({
          runId: opts.runId ?? "",
          node,
          nodeStart,
          goal,
          deps,
          outputsById,
          structuredOutputsById: opts.structuredOutputsById ?? new Map(),
          inputs: opts.inputs,
          sysContext: baseSysContext,
          renderExtra,
          abortSignal: opts.abortSignal,
          emitProgress,
          setRenderedInput: (inp) => {
            lastRenderedInput = clipInput(inp);
          },
        });
        if (!customRes.renderedInput && lastRenderedInput) customRes.renderedInput = lastRenderedInput;
        if (!customRes.progressLogs && progressLogs.length > 0) customRes.progressLogs = [...progressLogs];
        opts.emit?.({ type: customRes.status === "error" ? "node_error" : "node_done", result: customRes });
        return customRes;
      }

      if (kind === "loop") {
        const maxIter = Math.min(10, Math.max(1, node.loopMaxIterations ?? 3));
        const verifyCmd = (node.loopVerifyCommand ?? "").trim();
        const stopPattern = (node.loopStopPattern ?? "").trim();
        const cwd = depsCtx.resolveNodeCwd(node.cwd);
        let loopLastError = "";
        let lastAgentText = "";
        let lastVerifyOut = "";
        let passed = false;
        let actualIter = 0;

        for (let iter = 1; iter <= maxIter; iter++) {
          if (opts.abortSignal?.aborted) throw new Error("Loop aborted.");
          actualIter = iter;
          emitProgress(`第 ${iter}/${maxIter} 轮：执行 ${node.agent}`, { iteration: iter, maxIterations: maxIter });
          const rendered = renderNodePrompt(node.promptTemplate || "{{goal}}", goal, outputsById, deps, {
            ...renderExtra,
            loopIteration: iter,
            loopLastError,
          });
          lastRenderedInput = clipInput(rendered);
          const prompt = `${buildPermissionPrefix(node.permissionMode)}${rendered}`;
          const agentRes = await depsCtx.runAgent(node.agent, prompt, {
            cwd,
            timeoutMs: node.timeoutMs,
            provider: node.provider,
            model: node.model,
            permissionMode: node.permissionMode,
            abortSignal: opts.abortSignal,
            onUpdate: (ev) => {
              if (ev.kind === "tool_call" && ev.toolName) emitProgress(`第 ${iter} 轮 · 工具：${ev.toolName}`);
            },
            onProgress: (m) => emitProgress(`第 ${iter} 轮 · ${m}`),
          });
          lastAgentText = agentRes.text;

          if (verifyCmd) {
            const renderedVerifyCmd = renderNodePrompt(verifyCmd, goal, outputsById, deps, {
              ...renderExtra,
              loopIteration: iter,
              loopLastError,
            });
            if (isCatastrophicCommand(renderedVerifyCmd)) {
              throw new Error("Loop 节点验证命令命中高危防护规则，已拦截执行");
            }
            emitProgress(`第 ${iter}/${maxIter} 轮：验证命令 ${renderedVerifyCmd}`, { iteration: iter, maxIterations: maxIter });
            const sh = await runShellCommand(renderedVerifyCmd, {
              cwd,
              workspaceRoot: depsCtx.workspaceRoot,
              allowedRoots: [depsCtx.workspaceRoot, cwd],
              permissionGate: depsCtx.hooks?.getPermissionGate?.(),
              source: "acp",
              timeoutMs: Math.min(node.timeoutMs ?? 120_000, 120_000),
              abortSignal: opts.abortSignal,
            });
            lastVerifyOut = [`$ ${renderedVerifyCmd} (exit: ${sh.exitCode})`, sh.stdout || "", sh.stderr || ""].filter(Boolean).join("\n");
            if (sh.exitCode === 0) {
              passed = true;
              break;
            }
            loopLastError = lastVerifyOut.slice(0, 2000);
          } else if (stopPattern) {
            if (lastAgentText.toLowerCase().includes(stopPattern.toLowerCase())) {
              passed = true;
              break;
            }
            loopLastError = `上一轮输出未包含退出关键字 "${stopPattern}"`;
          } else {
            passed = true;
            break;
          }
        }

        const summary = [
          `[Loop 完成：${passed ? "PASS" : "FAIL"}，共 ${actualIter}/${maxIter} 轮]`,
          lastAgentText,
          lastVerifyOut ? `\n[最终验证输出]\n${lastVerifyOut}` : "",
        ].filter(Boolean).join("\n\n");
        if (!passed && !node.continueOnError) {
          throw new Error(`自愈循环达到上限 (${maxIter} 轮) 仍未通过验证：\n${loopLastError.slice(0, 1200)}`);
        }
        const gitAfterLoop = getWorkspaceGitSnapshot(cwd);
        const doneRes: AcpNodeRunResult = {
          nodeId: node.id,
          name: node.name,
          agent: `loop:${node.agent}`,
          status: "done",
          iterations: actualIter,
          renderedInput: lastRenderedInput || undefined,
          progressLogs: progressLogs.length > 0 ? progressLogs : undefined,
          output: summary,
          outputs: {
            text: lastAgentText || summary,
            passed,
            iterations: actualIter,
            last_verify_output: lastVerifyOut,
            changed_files: gitAfterLoop.changedFiles,
            git_diff: gitAfterLoop.diff,
            isSuccess: passed,
            errorBody: passed ? "" : loopLastError,
          },
          durationMs: Date.now() - nodeStart,
        };
        opts.emit?.({ type: "node_done", result: doneRes });
        return doneRes;
      }

      if (kind === "approval") {
        const upstreamPreview = renderNodePrompt("{{prev_output}}", goal, outputsById, deps, renderExtra);
        const promptText = (node.approvalPrompt ?? "").trim() || "请确认上游节点产出是否符合预期，通过后将继续执行下游节点。";
        const key = `${opts.runId}:${node.id}`;
        opts.emit?.({
          type: "node_waiting_approval",
          runId: opts.runId,
          nodeId: node.id,
          name: node.name,
          prompt: promptText,
          upstreamPreview: upstreamPreview.slice(0, 1600),
        });
        const decision = await new Promise<{ approved: boolean; note?: string }>((resolve, reject) => {
          const onAbort = () => {
            depsCtx.pendingApprovals.delete(key);
            reject(new Error("审批已中止"));
          };
          if (opts.abortSignal?.aborted) {
            onAbort();
            return;
          }
          opts.abortSignal?.addEventListener("abort", onAbort, { once: true });
          depsCtx.pendingApprovals.set(key, (d) => {
            opts.abortSignal?.removeEventListener("abort", onAbort);
            resolve(d);
          });
        });
        if (!decision.approved) {
          throw new Error(decision.note ? `人工驳回：${decision.note}` : "人工审批未通过，已中止下游执行");
        }
        const approvalText = decision.note ? `[人工已批准] ${decision.note}\n\n${upstreamPreview}` : upstreamPreview || "[人工已批准继续]";
        const doneRes: AcpNodeRunResult = {
          nodeId: node.id,
          name: node.name,
          agent: "approval",
          status: "done",
          renderedInput: clipInput(upstreamPreview),
          output: approvalText,
          outputs: { approved: true, note: decision.note ?? "", text: approvalText, isSuccess: true },
          durationMs: Date.now() - nodeStart,
        };
        opts.emit?.({ type: "node_done", result: doneRes });
        return doneRes;
      }

      if (kind === "iteration") {
        const singleShellStdout =
          deps.length === 1 && typeof opts.structuredOutputsById?.get(deps[0]!)?.stdout === "string"
            ? String(opts.structuredOutputsById.get(deps[0]!)!.stdout).trim()
            : "";
        const upstreamRaw =
          resolvedContextVal.trim() || singleShellStdout || renderNodePrompt("{{prev_output}}", goal, outputsById, deps, renderExtra) || goal;
        const splitMode = node.iterationSplit ?? "lines";
        const maxItems = Math.min(20, Math.max(1, node.iterationMaxItems ?? 10));
        const concurrency = Math.min(5, Math.max(1, node.iterationConcurrency ?? 3));

        let items: string[] = [];
        if (splitMode === "json_array") {
          let jsonCandidate = upstreamRaw.trim();
          const fenceMatch = jsonCandidate.match(/```(?:json)?\s*([\s\S]*?)```/i);
          if (fenceMatch?.[1]) jsonCandidate = fenceMatch[1].trim();
          else {
            const firstBracket = jsonCandidate.indexOf("[");
            const lastBracket = jsonCandidate.lastIndexOf("]");
            if (firstBracket >= 0 && lastBracket > firstBracket) jsonCandidate = jsonCandidate.slice(firstBracket, lastBracket + 1);
          }
          const parsed = JSON.parse(jsonCandidate);
          if (!Array.isArray(parsed)) throw new Error("Iteration(json_array) 上游输出不是 JSON 数组");
          items = parsed.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).filter((s) => s.trim());
        } else if (splitMode === "comma") {
          items = upstreamRaw.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
        } else {
          items = upstreamRaw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        }
        items = items.slice(0, maxItems);
        if (items.length === 0) throw new Error("批量迭代节点未从上游提取到任何条目");

        const cwd = depsCtx.resolveNodeCwd(node.cwd);
        const results: string[] = new Array(items.length);
        let completed = 0;
        let cursor = 0;
        const worker = async () => {
          while (cursor < items.length) {
            if (opts.abortSignal?.aborted) throw new Error("Iteration aborted.");
            const idx = cursor++;
            const item = items[idx]!;
            opts.emit?.({
              type: "node_progress",
              nodeId: node.id,
              message: `批量迭代 ${completed + 1}/${items.length}：${item.slice(0, 32)}`,
              iteration: completed + 1,
              maxIterations: items.length,
            });
            const rendered = renderNodePrompt(node.promptTemplate || "请处理以下条目：\n{{iter.item}}", goal, outputsById, deps, {
              ...renderExtra,
              iterItem: item,
              iterIndex: idx + 1,
            });
            const r = await depsCtx.runAgent(node.agent, `${buildPermissionPrefix(node.permissionMode)}${rendered}`, {
              cwd,
              timeoutMs: node.timeoutMs,
              provider: node.provider,
              model: node.model,
              permissionMode: node.permissionMode,
              abortSignal: opts.abortSignal,
            });
            completed += 1;
            results[idx] = `### [${idx + 1}] ${item}\n${r.text}`;
          }
        };
        await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
        const doneRes: AcpNodeRunResult = {
          nodeId: node.id,
          name: node.name,
          agent: `iter:${node.agent}`,
          status: "done",
          iterations: items.length,
          output: results.join("\n\n---\n\n"),
          durationMs: Date.now() - nodeStart,
        };
        opts.emit?.({ type: "node_done", result: doneRes });
        return doneRes;
      }

      if (kind === "subworkflow") {
        const subId = (node.subWorkflowId ?? "").trim();
        if (!subId) throw new Error("子工作流节点未指定目标模板 ID");
        const depth = opts.depth ?? 0;
        if (depth >= 3) throw new Error("子工作流嵌套深度超过上限 (3 层)，已熔断防止死循环");
        const subWf = depsCtx.listWorkflows().find((w) => w.id === subId || w.name === subId);
        if (!subWf) throw new Error(`找不到子工作流模板：${subId}`);
        const subGoal = renderNodePrompt(node.promptTemplate || "{{prev_output}}", goal, outputsById, deps, renderExtra).trim() || goal;
        opts.emit?.({ type: "node_progress", nodeId: node.id, message: `执行子工作流：${subWf.name}` });
        const subReport = await depsCtx.runSubPipeline({
          workflowName: subWf.name,
          goal: subGoal,
          inputs: opts.inputs as Record<string, string> | undefined,
          nodes: subWf.nodes,
          depth: depth + 1,
          abortSignal: opts.abortSignal,
        });
        const lastDone = [...subReport.nodes].reverse().find((n) => n.status === "done");
        if (!subReport.ok) {
          const firstErr = subReport.nodes.find((n) => n.status === "error");
          throw new Error(`子工作流「${subWf.name}」执行失败：${firstErr?.error || "部分节点失败"}`);
        }
        const doneRes: AcpNodeRunResult = {
          nodeId: node.id,
          name: node.name,
          agent: `sub:${subWf.id}`,
          status: "done",
          output: lastDone?.output || depsCtx.formatPipelineReportMarkdown(subReport),
          durationMs: Date.now() - nodeStart,
        };
        opts.emit?.({ type: "node_done", result: doneRes });
        return doneRes;
      }

      return await runAgentVariant(node.agent);
    } catch (err) {
      lastError = (err as Error).message;
      if (err instanceof AcpTimeoutError && err.partialText) lastPartialOutput = err.partialText;
      const errInfo = classifyWorkflowError(lastError);
      if (
        opts.abortSignal?.aborted ||
        kind === "approval" ||
        kind === "condition" ||
        kind === "loop" ||
        kind === "start" ||
        kind === "merge" ||
        !errInfo.retryable ||
        attempt >= maxAttempts
      ) {
        if (!errInfo.retryable && attempt < maxAttempts) emitProgress(errInfo.hint);
        break;
      }
      const backoffMs = Math.min(8000, 1500 * Math.pow(2, attempt - 1));
      emitProgress(`${errInfo.hint}（${(backoffMs / 1000).toFixed(1)}s 后第 ${attempt + 1}/${maxAttempts} 次尝试）...`);
      try {
        await sleepAbortable(backoffMs, opts.abortSignal);
      } catch {
        break;
      }
    }
  }

  const fallbackAgent = kind === "agent" ? (node.fallbackAgent ?? "").trim() : "";
  if (fallbackAgent && fallbackAgent !== node.agent && !opts.abortSignal?.aborted) {
    const primaryErr = lastError;
    const errInfo = classifyWorkflowError(primaryErr);
    emitProgress(`主底座 ${node.agent} 失败（${errInfo.category}），自动降级至备选底座 ${fallbackAgent}...`);
    try {
      return await runAgentVariant(fallbackAgent, { primaryErr });
    } catch (fbErr) {
      lastError = `主底座(${node.agent})失败: ${primaryErr}；降级底座(${fallbackAgent})也失败: ${(fbErr as Error).message}`;
    }
  }

  const finalErrInfo = classifyWorkflowError(lastError);
  const errMsg = maxAttempts > 1 && finalErrInfo.retryable ? `[重试 ${maxAttempts - 1} 次后失败] ${lastError}` : lastError;
  const errRes: AcpNodeRunResult = {
    nodeId: node.id,
    name: node.name,
    agent: kind === "agent" ? node.agent : kind,
    status: "error",
    renderedInput: lastRenderedInput || undefined,
    progressLogs: progressLogs.length > 0 ? progressLogs : undefined,
    output: lastPartialOutput,
    outputs: { text: lastPartialOutput, isSuccess: false, errorBody: errMsg },
    error: errMsg,
    ...lastPreparedWorktree,
    durationMs: Date.now() - nodeStart,
  };
  opts.emit?.({ type: "node_error", result: errRes });
  return errRes;
}
