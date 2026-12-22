import fs from "node:fs";
import path from "node:path";
import type { AcpAgentConfig, LLMProvider, ToolDefinition } from "../contracts/types.js";
import type { AcpPromptResult } from "./acpProtocol.js";
import { AcpAgentSessionPool, type RunAcpAgentOptions } from "./acpAgentSession.js";
import { executeSingleAcpNode, type ExecuteSingleNodeOptions } from "./acpNodeRunner.js";
import {
  preflightCheckAcpPipeline,
  runAcpPipeline,
  type RunAcpPipelineOptions,
} from "./acpPipelineScheduler.js";
import {
  BUILTIN_ACP_WORKFLOWS,
  DEFAULT_ACP_AGENTS,
  NodeExecutorRegistry,
  WorkflowStore,
  budgetTextValue,
  buildExternalAcpByokEnv,
  buildNodeTestOutputs,
  classifyWorkflowError,
  createAcpWorkflowTools,
  extractWorkspaceImages,
  formatPipelineReportMarkdown as formatPipelineReportMarkdownImpl,
  generateWorkflowFromDescription as generateWorkflowFromDescriptionImpl,
  isCommandAvailable,
  parsePipeShorthand,
  registerBuiltinExecutors,
  validateWorkflowDag,
  type AcpAgentStatus,
  type AcpHarnessHooks,
  type AcpNodePermissionMode,
  type AcpNodeRunResult,
  type AcpPipelineProgressEvent,
  type AcpPipelineRunReport,
  type AcpProviderCredentials,
  type AcpStartInputField,
  type AcpWorkflowDefinition,
  type AcpWorkflowNode,
  type AcpWorkflowNodeKind,
  type LocalDanCoderRunner,
  type LocalReviewRunner,
  type LocalToolRunner,
  type WorkflowErrorClassification,
  type WorkflowNodeExecutor,
} from "../workflow/index.js";
import type { ResumeTarget } from "../workflow/resume.js";

export {
  BUILTIN_ACP_WORKFLOWS,
  DEFAULT_ACP_AGENTS,
  budgetTextValue,
  buildExternalAcpByokEnv,
  classifyWorkflowError,
  extractWorkspaceImages,
  parsePipeShorthand,
  validateWorkflowDag,
};
export type {
  AcpAgentStatus,
  AcpHarnessHooks,
  AcpNodePermissionMode,
  AcpNodeRunResult,
  AcpPipelineProgressEvent,
  AcpPipelineRunReport,
  AcpProviderCredentials,
  AcpStartInputField,
  AcpWorkflowDefinition,
  AcpWorkflowNode,
  AcpWorkflowNodeKind,
  LocalDanCoderRunner,
  LocalReviewRunner,
  LocalToolRunner,
  WorkflowErrorClassification,
};

/**
 * Facade managing built-in + custom ACP harnesses and orchestrating multi-harness DAG node workflows.
 * Delegates session pooling, single-node execution, and DAG scheduling to focused modules.
 */
export class AcpHarnessManager {
  private readonly configs = new Map<string, AcpAgentConfig>();
  private readonly sessionPool: AcpAgentSessionPool;
  private readonly activeRunControllers = new Map<string, AbortController>();
  private readonly pendingApprovals = new Map<string, (decision: { approved: boolean; note?: string }) => void>();
  private readonly store: WorkflowStore;
  private readonly executorRegistry = new NodeExecutorRegistry();

  constructor(
    private readonly workspaceRoot: string,
    customAgents: AcpAgentConfig[] = [],
    localRunner?: LocalDanCoderRunner,
    private readonly hooks?: AcpHarnessHooks,
  ) {
    this.store = new WorkflowStore(workspaceRoot);
    registerBuiltinExecutors(this.executorRegistry, {
      workspaceRoot,
      resolveNodeCwd: (rawCwd) => this.resolveNodeCwd(rawCwd),
      hooks,
    });
    for (const def of DEFAULT_ACP_AGENTS) {
      this.configs.set(def.id, { ...def });
    }
    for (const custom of customAgents) {
      if (!custom?.id?.trim()) continue;
      this.configs.set(custom.id.trim(), { ...custom, id: custom.id.trim() });
    }
    this.sessionPool = new AcpAgentSessionPool(workspaceRoot, this.configs, localRunner, hooks);
  }

  registerNodeExecutor(kind: AcpWorkflowNodeKind | string, executor: WorkflowNodeExecutor): this {
    this.executorRegistry.register(kind, executor);
    return this;
  }

  listAgents(): AcpAgentStatus[] {
    const builtinIds = new Set(DEFAULT_ACP_AGENTS.map((a) => a.id));
    const out: AcpAgentStatus[] = [];
    for (const cfg of this.configs.values()) {
      if (cfg.disabled) continue;
      const isLocal = cfg.id === "dancoder" && !cfg.command;
      out.push({
        ...cfg,
        builtin: builtinIds.has(cfg.id),
        available: isLocal ? true : isCommandAvailable(cfg.command ?? ""),
        active: isLocal ? true : this.sessionPool.isAgentActive(cfg.id),
      });
    }
    return out;
  }

  getAgentConfig(agentId: string): AcpAgentConfig | undefined {
    return this.configs.get(agentId.trim());
  }

  runAgent(agentId: string, prompt: string, opts?: RunAcpAgentOptions): Promise<AcpPromptResult> {
    return this.sessionPool.runAgent(agentId, prompt, opts);
  }

  listWorkflows(): AcpWorkflowDefinition[] {
    return this.store.listWorkflows();
  }

  saveWorkflow(def: AcpWorkflowDefinition): { ok: boolean; workflow?: AcpWorkflowDefinition; error?: string } {
    return this.store.saveWorkflow(def);
  }

  deleteWorkflow(workflowId: string): { ok: boolean; error?: string } {
    return this.store.deleteWorkflow(workflowId);
  }

  generateWorkflowFromDescription(
    description: string,
    provider: LLMProvider,
    model: string,
    abortSignal?: AbortSignal,
  ): Promise<{ ok: boolean; workflow?: AcpWorkflowDefinition; error?: string }> {
    return generateWorkflowFromDescriptionImpl(description, this.listAgents(), provider, model, abortSignal);
  }

  listRunHistory(limit = 25): AcpPipelineRunReport[] {
    return this.store.listRunHistory(limit);
  }

  getRunReport(runId: string): AcpPipelineRunReport | null {
    return this.store.getRunReport(runId);
  }

  buildResumePinnedMaps(report: AcpPipelineRunReport, target: ResumeTarget) {
    return this.store.buildResumePinnedMaps(report, target);
  }

  resolveApproval(runId: string, nodeId: string, approved: boolean, note?: string): boolean {
    const key = `${runId}:${nodeId}`;
    const resolver = this.pendingApprovals.get(key);
    if (!resolver) return false;
    this.pendingApprovals.delete(key);
    resolver({ approved, note });
    return true;
  }

  private resolveNodeCwd(rawCwd?: string): string {
    const trimmed = rawCwd?.trim();
    if (!trimmed) return this.workspaceRoot;
    const candidate = path.isAbsolute(trimmed) ? trimmed : path.resolve(this.workspaceRoot, trimmed);
    return fs.existsSync(candidate) ? candidate : this.workspaceRoot;
  }

  private executeSingleNode(
    node: AcpWorkflowNode,
    goal: string,
    outputsById: ReadonlyMap<string, string>,
    opts: ExecuteSingleNodeOptions,
  ): Promise<AcpNodeRunResult> {
    return executeSingleAcpNode(
      {
        workspaceRoot: this.workspaceRoot,
        executorRegistry: this.executorRegistry,
        pendingApprovals: this.pendingApprovals,
        hooks: this.hooks,
        resolveNodeCwd: (rawCwd) => this.resolveNodeCwd(rawCwd),
        runAgent: (id, p, o) => this.runAgent(id, p, o),
        listWorkflows: () => this.listWorkflows(),
        runSubPipeline: (subOpts) => this.runPipeline(subOpts),
        formatPipelineReportMarkdown: (r) => this.formatPipelineReportMarkdown(r),
      },
      node,
      goal,
      outputsById,
      opts,
    );
  }

  async testNode(opts: {
    node: AcpWorkflowNode;
    goal: string;
    inputs?: Record<string, string>;
    mockUpstream?: string;
    mockUpstreamByNode?: Record<string, string>;
    mockStructuredByNode?: Record<string, Record<string, unknown>>;
    abortSignal?: AbortSignal;
  }): Promise<AcpNodeRunResult> {
    const { outputs, structuredOutputs } = buildNodeTestOutputs({
      dependsOn: opts.node.dependsOn,
      mockUpstream: opts.mockUpstream,
      mockUpstreamByNode: opts.mockUpstreamByNode,
      mockStructuredByNode: opts.mockStructuredByNode,
    });
    if ((opts.node.kind ?? "agent") === "approval") {
      return {
        nodeId: opts.node.id,
        name: opts.node.name,
        agent: "approval",
        status: "done",
        output: `[试跑预览] 审批提示：${opts.node.approvalPrompt || "人工确认通过"}\n\n[上游内容]\n${opts.mockUpstream ?? "(空)"}`,
        durationMs: 1,
      };
    }
    return this.executeSingleNode(opts.node, opts.goal, outputs, {
      runId: `test_${Date.now()}`,
      inputs: opts.inputs,
      structuredOutputsById: structuredOutputs,
      abortSignal: opts.abortSignal,
    });
  }

  preflightCheckPipeline(
    nodes: AcpWorkflowNode[],
    pinnedOutputs?: Record<string, string>,
  ): { ok: boolean; errors: string[]; warnings: string[] } {
    return preflightCheckAcpPipeline(
      {
        workspaceRoot: this.workspaceRoot,
        hooks: this.hooks,
        listAgents: () => this.listAgents(),
        listWorkflows: () => this.listWorkflows(),
      },
      nodes,
      pinnedOutputs,
    );
  }

  runPipeline(opts: RunAcpPipelineOptions): Promise<AcpPipelineRunReport> {
    return runAcpPipeline(
      {
        workspaceRoot: this.workspaceRoot,
        hooks: this.hooks,
        activeRunControllers: this.activeRunControllers,
        listAgents: () => this.listAgents(),
        listWorkflows: () => this.listWorkflows(),
        resolveNodeCwd: (rawCwd) => this.resolveNodeCwd(rawCwd),
        persistRunReport: (r) => this.store.persistRunReport(r),
        executeSingleNode: (node, goal, outputsById, nodeOpts) =>
          this.executeSingleNode(node, goal, outputsById, nodeOpts),
      },
      opts,
    );
  }

  formatStatusSummary(): string {
    const agents = this.listAgents();
    return [
      "### ACP 外部 Harness 与节点编排清单",
      ...agents.map((a) => {
        const badge = a.available ? "✅ 可用" : "⚪ 未检测到命令";
        const cmd = a.command ? `\`${a.command}${a.args?.length ? " " + a.args.join(" ") : ""}\`` : "内置进程";
        return `- **${a.id}**（${a.name}） · ${badge} · ${cmd}`;
      }),
      "",
      "快捷用法：",
      "- `/acp run <agent> <任务描述>` — 单步调用指定 Harness",
      "- `/acp pipe gemini -> claude-code -> codex :: <目标>` — 跨 Harness 串行接力",
      "- `/acp workflows` — 查看可用 DAG 节点工作流模板",
    ].join("\n");
  }

  formatPipelineReportMarkdown(report: AcpPipelineRunReport): string {
    return formatPipelineReportMarkdownImpl(report);
  }

  createTools(): ToolDefinition<any>[] {
    return createAcpWorkflowTools({
      runAgent: this.runAgent.bind(this),
      listConfiguredAgents: () => [...this.configs.values()],
      listWorkflows: this.listWorkflows.bind(this),
      runPipeline: this.runPipeline.bind(this),
      formatPipelineReportMarkdown: this.formatPipelineReportMarkdown.bind(this),
    });
  }

  cancelActiveRuns(runId?: string): number {
    if (runId) {
      const ac = this.activeRunControllers.get(runId);
      if (!ac) return 0;
      ac.abort();
      this.activeRunControllers.delete(runId);
      return 1;
    }
    const count = this.activeRunControllers.size;
    for (const ac of this.activeRunControllers.values()) ac.abort();
    this.activeRunControllers.clear();
    return count;
  }

  dispose(): void {
    this.cancelActiveRuns();
    this.sessionPool.dispose();
  }
}
