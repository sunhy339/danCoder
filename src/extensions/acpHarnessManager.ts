import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AcpAgentConfig, ImageAttachment, LLMProvider, McpServerConfig, ToolDefinition } from "../contracts/types.js";
import { estimateUsageCostUsd } from "../core/costEstimator.js";
import { recordUsageEntry } from "../core/usageLedger.js";
import { isCatastrophicCommand } from "../tools/sandbox.js";
import { AcpClient, AcpTimeoutError, type AcpPromptResult, type AcpSessionUpdateEvent } from "./acpProtocol.js";
import { buildBridgedAcpMcpServers, type AcpPermissionHandler } from "./acpClientHelpers.js";
import { loadLocalRuntimePrefs } from "./localRuntimeAuth.js";
import {
  BUILTIN_ACP_WORKFLOWS,
  DEFAULT_ACP_AGENTS,
  NodeExecutorRegistry,
  WorkflowStore,
  budgetTextValue,
  buildExternalAcpByokEnv,
  buildNodeTestOutputs,
  buildPermissionPrefix,
  classifyWorkflowError,
  createAcpWorkflowTools,
  enrichAgentNodeResult,
  extractWorkspaceImages,
  formatPipelineReportMarkdown as formatPipelineReportMarkdownImpl,
  generateWorkflowFromDescription as generateWorkflowFromDescriptionImpl,
  getWorkspaceGitDelta,
  getWorkspaceGitSnapshot,
  isCommandAvailable,
  parsePipeShorthand,
  prepareAgentExecutionCwd,
  registerBuiltinExecutors,
  renderNodePrompt,
  runShellCommand,
  sleepAbortable,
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
import { effectiveInputs, resumeFingerprint, type ResumeTarget } from "../workflow/resume.js";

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
 * Manages built-in + custom ACP harnesses and executes multi-harness DAG node workflows.
 */
export class AcpHarnessManager {
  private readonly configs = new Map<string, AcpAgentConfig>();
  private readonly clients = new Map<string, AcpClient>();
  private readonly sessions = new Map<string, string>(); // agentId -> latest sessionId
  private readonly activeRunControllers = new Map<string, AbortController>();
  private readonly pendingApprovals = new Map<string, (decision: { approved: boolean; note?: string }) => void>();
  private readonly byokDirs = new Set<string>();
  private readonly store: WorkflowStore;
  private readonly executorRegistry = new NodeExecutorRegistry();

  constructor(
    private readonly workspaceRoot: string,
    customAgents: AcpAgentConfig[] = [],
    private readonly localRunner?: LocalDanCoderRunner,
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
  }

  /** Register a custom pluggable node executor (Strategy + Registry extension point). */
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
      const client = this.clients.get(cfg.id);
      out.push({
        ...cfg,
        builtin: builtinIds.has(cfg.id),
        available: isLocal ? true : isCommandAvailable(cfg.command ?? ""),
        active: isLocal ? true : Boolean(client?.isAlive()),
      });
    }
    return out;
  }

  getAgentConfig(agentId: string): AcpAgentConfig | undefined {
    return this.configs.get(agentId.trim());
  }

  private async getOrCreateClient(
    agentId: string,
    byok?: { provider?: string; model?: string },
  ): Promise<{ client: AcpClient; poolKey: string; usingByok: boolean }> {
    const cfg = this.configs.get(agentId);
    if (!cfg) {
      throw new Error(
        `Unknown ACP agent "${agentId}". Available: ${[...this.configs.keys()].join(", ")}`,
      );
    }
    if (cfg.disabled) {
      throw new Error(`ACP agent "${agentId}" is disabled.`);
    }

    let effectiveCfg: AcpAgentConfig = cfg;
    let poolKey = agentId;
    let usingByok = false;

    const wantsByok = Boolean((byok?.provider?.trim() || byok?.model?.trim()) && agentId !== "antigravity");
    if (wantsByok) {
      const creds = this.hooks?.resolveProviderCredentials?.(byok?.provider?.trim() || undefined);
      if (creds && creds.apiKey) {
        const effectiveModel = byok?.model?.trim() || creds.defaultModel || "";
        const byokEnv = buildExternalAcpByokEnv(agentId, {
          apiKey: creds.apiKey,
          baseUrl: creds.baseUrl,
          model: effectiveModel,
          protocol: creds.protocol,
        });
        const credHash = crypto
          .createHash("sha256")
          .update(`${creds.apiKey}|${creds.baseUrl}|${effectiveModel}`)
          .digest("hex")
          .slice(0, 10);
        poolKey = `${agentId}::${creds.name}::${effectiveModel}::${credHash}`;
        usingByok = true;
        const existingClient = this.clients.get(poolKey);
        if (existingClient) {
          return { client: existingClient, poolKey, usingByok };
        }
        // External harnesses read their own global config (~/.claude/settings.json, ~/.codex/config.toml)
        // which can override process.env model/baseUrl. Point BYOK sessions to an isolated config dir
        // under ~/.dancoder/acp-byok/ (avoiding OS temp dir, which Codex refuses for helper binaries).
        const byokRoot = path.join(os.homedir(), ".dancoder", "acp-byok");
        if (agentId === "claude-code") {
          try {
            const byokConfigDir = path.join(byokRoot, `claude-${credHash}`);
            fs.mkdirSync(byokConfigDir, { recursive: true, mode: 0o700 });
            fs.writeFileSync(
              path.join(byokConfigDir, "settings.json"),
              JSON.stringify(
                {
                  skipAutoPermissionPrompt: true,
                  ...(effectiveModel ? { model: effectiveModel } : {}),
                  env: byokEnv,
                },
                null,
                2,
              ),
              { encoding: "utf8", mode: 0o600 },
            );
            byokEnv.CLAUDE_CONFIG_DIR = byokConfigDir;
            this.byokDirs.add(byokConfigDir);
          } catch {
            // fallback to env-only injection if dir is not writable
          }
        } else if (agentId === "codex") {
          try {
            const codexHome = path.join(byokRoot, `codex-${credHash}`);
            fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
            fs.writeFileSync(
              path.join(codexHome, "auth.json"),
              JSON.stringify({ OPENAI_API_KEY: creds.apiKey.trim() }, null, 2),
              { encoding: "utf8", mode: 0o600 },
            );
            const cleanBase = creds.baseUrl.trim().replace(/\/+$/, "");
            const tomlLines = [
              `model_provider = "dancoder_byok"`,
              ...(effectiveModel ? [`model = ${JSON.stringify(effectiveModel)}`] : []),
              `sandbox_mode = "workspace-write"`,
              ``,
              `[model_providers.dancoder_byok]`,
              `name = "DanCoder BYOK"`,
              ...(cleanBase ? [`base_url = ${JSON.stringify(cleanBase)}`] : []),
              `env_key = "OPENAI_API_KEY"`,
              `wire_api = "responses"`,
            ];
            fs.writeFileSync(path.join(codexHome, "config.toml"), tomlLines.join("\n") + "\n", {
              encoding: "utf8",
              mode: 0o600,
            });
            byokEnv.CODEX_HOME = codexHome;
            this.byokDirs.add(codexHome);
          } catch {
            // fallback to env-only injection if dir is not writable
          }
        }
        effectiveCfg = {
          ...cfg,
          env: { ...(cfg.env ?? {}), ...byokEnv },
        };
      }
    }

    let client = this.clients.get(poolKey);
    if (!client) {
      client = new AcpClient(effectiveCfg, this.workspaceRoot);
      this.clients.set(poolKey, client);
    }
    await client.connect();
    return { client, poolKey, usingByok };
  }

  async runAgent(
    agentId: string,
    prompt: string,
    opts?: {
      sessionId?: string; sessionKey?: string; reuseSession?: boolean; cwd?: string; timeoutMs?: number; idleTimeoutMs?: number; mcpServers?: McpServerConfig[]; onPermissionRequest?: AcpPermissionHandler;
      provider?: string;
      model?: string;
      effort?: string;
      permissionMode?: AcpNodePermissionMode | string;
      maxSteps?: number;
      images?: ImageAttachment[];
      abortSignal?: AbortSignal;
      onUpdate?: (ev: AcpSessionUpdateEvent) => void;
      onProgress?: (message: string) => void;
    },
  ): Promise<AcpPromptResult> {
    const cleanId = agentId.trim();
    const cfg = this.configs.get(cleanId);
    if (!cfg) {
      throw new Error(
        `Unknown ACP agent "${cleanId}". Available: ${[...this.configs.keys()].join(", ")}`,
      );
    }

    // Built-in local DanCoder runner (in-process, zero spawn overhead)
    if (cleanId === "dancoder" && !cfg.command) {
      if (!this.localRunner) {
        throw new Error("Local DanCoder runner is not attached to AcpHarnessManager.");
      }
      const startMs = Date.now();
      const effectiveTimeoutMs = opts?.timeoutMs ?? cfg.timeoutMs ?? 300_000;
      const timeoutSignal = AbortSignal.timeout(effectiveTimeoutMs);
      const localSignal = opts?.abortSignal ? AbortSignal.any([opts.abortSignal, timeoutSignal]) : timeoutSignal;
      const res = await this.localRunner(prompt, localSignal, { provider: opts?.provider, model: opts?.model, cwd: opts?.cwd, permissionMode: opts?.permissionMode as AcpNodePermissionMode | undefined, maxSteps: opts?.maxSteps, images: opts?.images, onProgress: opts?.onProgress });
      if (timeoutSignal.aborted && !opts?.abortSignal?.aborted) {
        throw new AcpTimeoutError(`DanCoder local node timed out after ${effectiveTimeoutMs}ms`, { partialText: res.text, toolEvents: [], timeoutMs: effectiveTimeoutMs });
      }
      return { sessionId: res.sessionId ?? "dancoder-local", stopReason: opts?.abortSignal?.aborted ? "cancelled" : "end_turn", text: res.text, thoughts: "", toolEvents: [], durationMs: Date.now() - startMs, usage: res.usage, steps: res.steps, toolCalls: res.toolCalls, toolErrors: res.toolErrors, model: res.model, provider: res.provider, ttftMs: res.ttftMs };
    }

    const effectiveCwd = opts?.cwd ?? this.workspaceRoot;
    const { client, poolKey, usingByok } = await this.getOrCreateClient(cleanId, {
      provider: opts?.provider,
      model: opts?.model,
    });
    if (usingByok && opts?.model) {
      opts?.onProgress?.(`已注入所选模型 [${opts.provider || "默认"}/${opts.model}] 免登录驱动 ${cleanId}...`);
    }
    const sk = opts?.sessionKey ? `${poolKey}::${opts.sessionKey}` : poolKey;
    let sid = opts?.sessionId || (opts?.reuseSession ? this.sessions.get(sk) : undefined);
    if (!sid) { sid = await client.createSession(effectiveCwd, buildBridgedAcpMcpServers(opts?.mcpServers, loadLocalRuntimePrefs().bridgeMcpToRuntimes)); this.sessions.set(sk, sid); }
    if (!usingByok && (opts?.model || opts?.effort || opts?.permissionMode)) {
      const applied = await client.applySessionPreferences(sid, { model: opts.model, effort: opts.effort, permissionMode: opts.permissionMode });
      if (applied.appliedModel) opts?.onProgress?.(`已切换 ${cleanId} 模型为 ${applied.appliedModel}`);
    }

    const hasCustomCwd =
      Boolean(opts?.cwd) && path.resolve(effectiveCwd).toLowerCase() !== path.resolve(this.workspaceRoot).toLowerCase();
    const finalPrompt = hasCustomCwd
      ? `[当前任务工作目录: ${effectiveCwd} — 请严格在该目录下读取或修改文件]\n\n${prompt}`
      : prompt;
    return client.prompt(sid, finalPrompt, {
      timeoutMs: opts?.timeoutMs ?? cfg.timeoutMs, idleTimeoutMs: opts?.idleTimeoutMs, images: opts?.images,
      abortSignal: opts?.abortSignal, onUpdate: opts?.onUpdate, permissionHandler: opts?.onPermissionRequest,
    });
  }

  // ============================================================
  // Workflow Templates Persistence (.dancoder/workflows/*.json)
  // ============================================================

  listWorkflows(): AcpWorkflowDefinition[] {
    return this.store.listWorkflows();
  }

  saveWorkflow(def: AcpWorkflowDefinition): { ok: boolean; workflow?: AcpWorkflowDefinition; error?: string } {
    return this.store.saveWorkflow(def);
  }

  deleteWorkflow(workflowId: string): { ok: boolean; error?: string } {
    return this.store.deleteWorkflow(workflowId);
  }

  async generateWorkflowFromDescription(
    description: string,
    provider: LLMProvider,
    model: string,
    abortSignal?: AbortSignal,
  ): Promise<{ ok: boolean; workflow?: AcpWorkflowDefinition; error?: string }> {
    return generateWorkflowFromDescriptionImpl(description, this.listAgents(), provider, model, abortSignal);
  }

  private persistRunReport(report: AcpPipelineRunReport): void {
    this.store.persistRunReport(report);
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

  private async executeSingleNode(
    node: AcpWorkflowNode,
    goal: string,
    outputsById: ReadonlyMap<string, string>,
    opts: {
      runId: string;
      inputs?: Readonly<Record<string, string>>;
      structuredOutputsById?: ReadonlyMap<string, Record<string, unknown>>;
      sysContext?: { workspace: string; branch: string; changedFiles: string[]; files?: string[]; chatSummary?: string };
      loopIteration?: number;
      loopLastError?: string;
      depth?: number;
      abortSignal?: AbortSignal;
      emit?: (ev: AcpPipelineProgressEvent) => void;
    },
  ): Promise<AcpNodeRunResult> {
    const kind: AcpWorkflowNodeKind = node.kind ?? "agent";
    const deps = node.dependsOn ?? [];
    const nodeStart = Date.now();
    const maxAttempts = Math.min(4, Math.max(1, (node.retries ?? 0) + 1));
    const baseSysContext = opts.sysContext ?? { workspace: this.workspaceRoot, branch: "", changedFiles: [], files: [] };
    const progressLogs: string[] = [];
    let lastPreparedWorktree: { worktreePath?: string; worktreeBranch?: string } | undefined;
    const emitProgress = (msg: string, extra?: { iteration?: number; maxIterations?: number }) => {
      const clean = msg.trim();
      if (!clean) return;
      const stamped = `[${((Date.now() - nodeStart) / 1000).toFixed(1)}s] ${clean}`;
      if (progressLogs.length < 40) progressLogs.push(stamped);
      opts.emit?.({
        type: "node_progress",
        nodeId: node.id,
        message: clean,
        iteration: extra?.iteration,
        maxIterations: extra?.maxIterations,
      });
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
    const clipInput = (s: string): string => (s.length > 8000 ? `${s.slice(0, 8000)}\n...(输入已截断)` : s);
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const customExecutor = this.executorRegistry.get(kind);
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
          if (!customRes.renderedInput && lastRenderedInput) {
            customRes.renderedInput = lastRenderedInput;
          }
          if (!customRes.progressLogs && progressLogs.length > 0) {
            customRes.progressLogs = [...progressLogs];
          }
          opts.emit?.({
            type: customRes.status === "error" ? "node_error" : "node_done",
            result: customRes,
          });
          return customRes;
        }

        if (kind === "loop") {
          const maxIter = Math.min(10, Math.max(1, node.loopMaxIterations ?? 3));
          const verifyCmd = (node.loopVerifyCommand ?? "").trim();
          const stopPattern = (node.loopStopPattern ?? "").trim();
          const cwd = this.resolveNodeCwd(node.cwd);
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
            const agentRes = await this.runAgent(node.agent, prompt, {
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
              emitProgress(`第 ${iter}/${maxIter} 轮：验证命令 ${renderedVerifyCmd}`, {
                iteration: iter,
                maxIterations: maxIter,
              });
              const sh = await runShellCommand(renderedVerifyCmd, {
                cwd, workspaceRoot: this.workspaceRoot, allowedRoots: [this.workspaceRoot, cwd], source: "acp",
                timeoutMs: Math.min(node.timeoutMs ?? 120_000, 120_000), abortSignal: opts.abortSignal,
              });
              lastVerifyOut = [
                `$ ${renderedVerifyCmd} (exit: ${sh.exitCode})`,
                sh.stdout ? sh.stdout : "",
                sh.stderr ? sh.stderr : "",
              ]
                .filter(Boolean)
                .join("\n");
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
          ]
            .filter(Boolean)
            .join("\n\n");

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
          const promptText =
            (node.approvalPrompt ?? "").trim() || "请确认上游节点产出是否符合预期，通过后将继续执行下游节点。";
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
              this.pendingApprovals.delete(key);
              reject(new Error("审批已中止"));
            };
            if (opts.abortSignal?.aborted) {
              onAbort();
              return;
            }
            opts.abortSignal?.addEventListener("abort", onAbort, { once: true });
            this.pendingApprovals.set(key, (d) => {
              opts.abortSignal?.removeEventListener("abort", onAbort);
              resolve(d);
            });
          });
          if (!decision.approved) {
            throw new Error(decision.note ? `人工驳回：${decision.note}` : "人工审批未通过，已中止下游执行");
          }
          const approvalText = decision.note
            ? `[人工已批准] ${decision.note}\n\n${upstreamPreview}`
            : upstreamPreview || "[人工已批准继续]";
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: "approval",
            status: "done",
            renderedInput: clipInput(upstreamPreview),
            output: approvalText,
            outputs: {
              approved: true,
              note: decision.note ?? "",
              text: approvalText,
              isSuccess: true,
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        if (kind === "iteration") {
          // Prefer explicit contextVariable, or raw shell stdout when single upstream is a shell node, before falling back to {{prev_output}}
          const singleShellStdout =
            deps.length === 1 && typeof opts.structuredOutputsById?.get(deps[0]!)?.stdout === "string"
              ? String(opts.structuredOutputsById.get(deps[0]!)!.stdout).trim()
              : "";
          const upstreamRaw =
            resolvedContextVal.trim() ||
            singleShellStdout ||
            renderNodePrompt("{{prev_output}}", goal, outputsById, deps, renderExtra) ||
            goal;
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
              if (firstBracket >= 0 && lastBracket > firstBracket) {
                jsonCandidate = jsonCandidate.slice(firstBracket, lastBracket + 1);
              }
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
          if (items.length === 0) {
            throw new Error("批量迭代节点未从上游提取到任何条目");
          }

          const cwd = this.resolveNodeCwd(node.cwd);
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
              const rendered = renderNodePrompt(
                node.promptTemplate || "请处理以下条目：\n{{iter.item}}",
                goal,
                outputsById,
                deps,
                { ...renderExtra, iterItem: item, iterIndex: idx + 1 },
              );
              const prompt = `${buildPermissionPrefix(node.permissionMode)}${rendered}`;
              const r = await this.runAgent(node.agent, prompt, {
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
          const subWf = this.listWorkflows().find((w) => w.id === subId || w.name === subId);
          if (!subWf) throw new Error(`找不到子工作流模板：${subId}`);
          const subGoal =
            renderNodePrompt(node.promptTemplate || "{{prev_output}}", goal, outputsById, deps, renderExtra).trim() ||
            goal;
          opts.emit?.({ type: "node_progress", nodeId: node.id, message: `执行子工作流：${subWf.name}` });
          const subReport = await this.runPipeline({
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
            output: lastDone?.output || this.formatPipelineReportMarkdown(subReport),
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        // Default: kind === "agent"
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
        const baseCwd = this.resolveNodeCwd(node.cwd);
        const preparedCwd = prepareAgentExecutionCwd(this.workspaceRoot, baseCwd, opts.runId, node, emitProgress);
        if (preparedCwd.worktreePath) lastPreparedWorktree = { worktreePath: preparedCwd.worktreePath, worktreeBranch: preparedCwd.worktreeBranch };
        const cwd = preparedCwd.effectiveCwd;
        const isPureChat = node.permissionMode === "chat";
        const visionEnabled = node.visionEnabled !== false;
        let attachedImages: ImageAttachment[] = [];
        if (visionEnabled) {
          const visionSources = node.visionVariable?.trim()
            ? [renderNodePrompt(node.visionVariable.trim(), goal, outputsById, deps, renderExtra)]
            : [rendered, budgetedContextVal, ...(baseSysContext.files ?? [])];
          const extracted = extractWorkspaceImages(visionSources, this.workspaceRoot);
          attachedImages = extracted.images;
          if (attachedImages.length > 0) {
            emitProgress(`已挂载 ${attachedImages.length} 张视觉图片：${attachedImages.map((i) => path.basename(i.path)).join("、")}`);
          }
          if (extracted.skipped.length > 0) {
            emitProgress(`已跳过超限图片：${extracted.skipped.join("、")}`);
          }
        }
        const preSnap = isPureChat ? undefined : getWorkspaceGitSnapshot(cwd);
        emitProgress(`启动 ${node.agent} 执行节点...`);
        const res = await this.runAgent(node.agent, prompt, {
          cwd,
          timeoutMs: node.timeoutMs,
          provider: node.provider,
          model: node.model,
          permissionMode: node.permissionMode,
          maxSteps: node.maxSteps,
          images: attachedImages.length > 0 ? attachedImages : undefined,
          abortSignal: opts.abortSignal,
          onUpdate: (ev) => {
            if (ev.kind === "tool_call" && ev.toolName) emitProgress(`调用工具：${ev.toolName}`);
          },
          onProgress: (m) => emitProgress(m),
        });
        const gitSnap = isPureChat ? { branch: "", changedFiles: [], diff: "" } : getWorkspaceGitDelta(cwd, preSnap);
        const durationMs = Date.now() - nodeStart;
        const nodeCostUsd = res.usage ? Number(estimateUsageCostUsd(res.model || node.model || "unknown", res.usage).toFixed(6)) : undefined;
        if (res.usage && res.usage.totalTokens > 0) {
          recordUsageEntry({ source: "workflow", provider: res.provider || node.provider || node.agent, model: res.model || node.model || node.agent, promptTokens: res.usage.promptTokens, completionTokens: res.usage.completionTokens, cachedTokens: res.usage.cachedTokens ?? 0, totalTokens: res.usage.totalTokens, costUsd: nodeCostUsd, ttftMs: res.ttftMs, durationMs, steps: res.steps, toolCalls: res.toolCalls, toolErrors: res.toolErrors, ok: true, runId: opts.runId, nodeId: node.id, nodeName: node.name, workspace: this.workspaceRoot });
        }
        const doneRes: AcpNodeRunResult = enrichAgentNodeResult({
          nodeId: node.id,
          name: node.name,
          agent: node.agent,
          status: "done",
          renderedInput: lastRenderedInput,
          progressLogs: progressLogs.length > 0 ? progressLogs : undefined,
          output: res.text,
          outputs: isPureChat
            ? { text: res.text, duration_ms: durationMs, isSuccess: true, errorBody: "" }
            : { text: res.text, changed_files: gitSnap.changedFiles, git_diff: gitSnap.diff, duration_ms: durationMs, isSuccess: true, errorBody: "" },
          durationMs,
          sessionId: res.sessionId,
          usage: res.usage,
          costUsd: nodeCostUsd,
          steps: res.steps,
          toolCalls: res.toolCalls,
          toolErrors: res.toolErrors,
          model: res.model,
          provider: res.provider,
          ttftMs: res.ttftMs,
        }, preparedCwd);
        opts.emit?.({ type: "node_done", result: doneRes });
        return doneRes;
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
          if (!errInfo.retryable && attempt < maxAttempts) {
            emitProgress(`${errInfo.hint}`);
          }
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

    // Automatic degradation to fallbackAgent for agent nodes when primary agent failed
    const fallbackAgent = kind === "agent" ? (node.fallbackAgent ?? "").trim() : "";
    if (fallbackAgent && fallbackAgent !== node.agent && !opts.abortSignal?.aborted) {
      const primaryErr = lastError;
      const errInfo = classifyWorkflowError(primaryErr);
      emitProgress(`主底座 ${node.agent} 失败（${errInfo.category}），自动降级至备选底座 ${fallbackAgent}...`);
      try {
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
        const baseCwd = this.resolveNodeCwd(node.cwd);
        const preparedCwd = prepareAgentExecutionCwd(this.workspaceRoot, baseCwd, opts.runId, node, emitProgress);
        if (preparedCwd.worktreePath) lastPreparedWorktree = { worktreePath: preparedCwd.worktreePath, worktreeBranch: preparedCwd.worktreeBranch };
        const cwd = preparedCwd.effectiveCwd;
        const isPureChat = node.permissionMode === "chat";
        const fbVisionEnabled = node.visionEnabled !== false;
        const fbImages = fbVisionEnabled
          ? extractWorkspaceImages(
              node.visionVariable?.trim()
                ? [renderNodePrompt(node.visionVariable.trim(), goal, outputsById, deps, renderExtra)]
                : [rendered, budgetedContextVal, ...(baseSysContext.files ?? [])],
              this.workspaceRoot,
            ).images
          : [];
        const preSnap = isPureChat ? undefined : getWorkspaceGitSnapshot(cwd);
        const res = await this.runAgent(fallbackAgent, prompt, {
          cwd,
          timeoutMs: node.timeoutMs,
          provider: fallbackAgent === "dancoder" ? node.provider : undefined,
          model: fallbackAgent === "dancoder" ? node.model : undefined,
          permissionMode: node.permissionMode,
          maxSteps: node.maxSteps,
          images: fbImages.length > 0 ? fbImages : undefined,
          abortSignal: opts.abortSignal,
          onUpdate: (ev) => {
            if (ev.kind === "tool_call" && ev.toolName) emitProgress(`[降级:${fallbackAgent}] 调用工具：${ev.toolName}`);
          },
          onProgress: (m) => emitProgress(`[降级:${fallbackAgent}] ${m}`),
        });
        const gitSnap = isPureChat ? { branch: "", changedFiles: [], diff: "" } : getWorkspaceGitDelta(cwd, preSnap);
        const durationMs = Date.now() - nodeStart;
        const doneRes: AcpNodeRunResult = enrichAgentNodeResult({ nodeId: node.id, name: node.name, agent: `${node.agent}→${fallbackAgent}`, status: "done", renderedInput: lastRenderedInput, progressLogs: progressLogs.length > 0 ? progressLogs : undefined, output: res.text, outputs: isPureChat ? { text: res.text, duration_ms: durationMs, fallback_used: true, primary_error: primaryErr, isSuccess: true, errorBody: "" } : { text: res.text, changed_files: gitSnap.changedFiles, git_diff: gitSnap.diff, duration_ms: durationMs, fallback_used: true, primary_error: primaryErr, isSuccess: true, errorBody: "" }, durationMs, sessionId: res.sessionId }, preparedCwd);
        opts.emit?.({ type: "node_done", result: doneRes });
        return doneRes;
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

  /** Executes a single workflow node in isolation using the exact same structured resolver as production runs. */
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

  /**
   * Fast static pre-flight check before starting Wave 1 (zero LLM cost).
   * Catches missing agents (without fallback), nonexistent custom cwd, missing subworkflows, or unattached image tools early.
   */
  preflightCheckPipeline(
    nodes: AcpWorkflowNode[],
    pinnedOutputs?: Record<string, string>,
  ): { ok: boolean; errors: string[]; warnings: string[] } {
    const errors: string[] = [];
    const warnings: string[] = [];
    const agents = this.listAgents();
    const agentById = new Map(agents.map((a) => [a.id, a]));
    const workflows = this.listWorkflows();

    for (const node of nodes) {
      if (pinnedOutputs && Object.prototype.hasOwnProperty.call(pinnedOutputs, node.id)) continue;
      const kind: AcpWorkflowNodeKind = node.kind ?? "agent";
      if (node.cwd?.trim()) {
        const candidate = path.isAbsolute(node.cwd.trim())
          ? node.cwd.trim()
          : path.resolve(this.workspaceRoot, node.cwd.trim());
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
            errors.push(
              `节点「${node.name}」的主底座 ${node.agent} 命令不可用（请安装对应 CLI 或配置备选底座 fallbackAgent）`,
            );
          }
        }
      } else if (kind === "image_gen") {
        if (!this.hooks?.runTool) {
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

  /**
   * Executes a DAG workflow of nodes supporting parallel waves, true IF/ELSE dual-branch routing,
   * self-healing Loop nodes, Merge convergence, Start structured inputs, and End output actions.
   */
  async runPipeline(opts: {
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
  }): Promise<AcpPipelineRunReport> {
    const startMs = Date.now();
    const runId = `acp_run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const check = validateWorkflowDag(opts.nodes);
    if (!check.ok) {
      throw new Error(`Invalid ACP workflow DAG: ${check.error}`);
    }
    if (!opts.skipPreflight) {
      const preflight = this.preflightCheckPipeline(opts.nodes, opts.pinnedOutputs);
      if (!preflight.ok) {
        throw new Error(`工作流运行前预检未通过：\n- ${preflight.errors.join("\n- ")}`);
      }
    }

    const runAbort = new AbortController();
    this.activeRunControllers.set(runId, runAbort);
    const onExternalAbort = () => runAbort.abort();
    if (opts.abortSignal?.aborted) runAbort.abort();
    else opts.abortSignal?.addEventListener("abort", onExternalAbort, { once: true });

    const emit = (ev: AcpPipelineProgressEvent) => {
      try {
        opts.onProgress?.(ev);
      } catch {
        // never let progress listener crash pipeline execution
      }
      try {
        this.hooks?.onProgressBroadcast?.(ev);
      } catch {
        // never let broadcast listener crash pipeline execution
      }
    };

    const mergedInputs = effectiveInputs(opts);
    const fingerprint = resumeFingerprint(opts, mergedInputs);

    const wfName = opts.workflowName?.trim() || "custom-pipeline";
    emit({ type: "pipeline_start", runId, workflowId: opts.workflowId, workflowName: wfName, totalNodes: opts.nodes.length });

    const remaining = new Map<string, AcpWorkflowNode>();
    for (const n of opts.nodes) remaining.set(n.id, n);

    const resultsById = new Map<string, AcpNodeRunResult>();
    const outputsById = new Map<string, string>();
    const structuredOutputsById = new Map<string, Record<string, unknown>>();
    const initialGit = getWorkspaceGitSnapshot(this.workspaceRoot);
    const mentionedFiles = Array.from(
      new Set([
        ...(Array.isArray(opts.files) ? opts.files.map((f) => String(f || "").trim()).filter(Boolean) : []),
        ...opts.nodes.flatMap((n) =>
          n.kind === "start" && Array.isArray(n.inputSchema)
            ? n.inputSchema
                .filter((f) => f.type === "file")
                .flatMap((f) =>
                  String(mergedInputs[f.key] ?? "")
                    .split(/[\r\n,，]+/)
                    .map((p) => p.trim())
                    .filter(Boolean),
                )
            : [],
        ),
        ...(Array.from(opts.goal.matchAll(/@([a-zA-Z0-9_./\\-]+\.[a-zA-Z0-9]+)/g))
          .map((m) => m[1]?.trim())
          .filter(Boolean) as string[]),
      ]),
    );
    const sysContext = {
      workspace: this.workspaceRoot,
      branch: initialGit.branch,
      changedFiles: initialGit.changedFiles,
      files: mentionedFiles,
      chatSummary: opts.chatSummary?.trim() ? budgetTextValue(opts.chatSummary.trim(), 3000) : "",
    };
    const orderedResults: AcpNodeRunResult[] = [];
    const effectivePinnedOutputs: Record<string, string> | undefined = opts.pinnedOutputs
      ? { ...opts.pinnedOutputs }
      : undefined;
    const loopbackRounds = new Map<string, number>();
    let activeLoopIteration = 1;
    let activeLoopLastError = "";

    const isWriteCapableNode = (n: AcpWorkflowNode): boolean => {
      const k: AcpWorkflowNodeKind = n.kind ?? "agent";
      if (k === "loop" || k === "shell" || k === "subworkflow") return true;
      if (k === "agent" || k === "iteration") {
        const pm = n.permissionMode ?? "workspace-write";
        return pm === "workspace-write" || pm === "auto";
      }
      return false;
    };

    // Event-driven ready-queue DAG scheduler with per-node generation guards against stale loopback results.
    const nodeGeneration = new Map<string, number>();
    const inFlight = new Map<string, Promise<{ nodeId: string; gen: number; res: AcpNodeRunResult }>>();
    const activeCwdChains = new Map<string, Promise<unknown>>();
    const executeReadyNode = async (node: AcpWorkflowNode): Promise<AcpNodeRunResult> => {
          const deps = node.dependsOn ?? [];
          const isConvergingNode = node.kind === "merge" || node.kind === "end";

          // Evaluate upstream readiness + IF/ELSE branch routing (allow error deps marked continueOnError)
          const activeDepCount = deps.filter((d) => {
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

          const hasHardFailedDep = deps.some((d) => {
            const depRes = resultsById.get(d);
            const depNode = opts.nodes.find((x) => x.id === d);
            return depRes?.status === "error" && !depNode?.continueOnError;
          });
          const hasSkippedDep = deps.some((d) => resultsById.get(d)?.status === "skipped");

          const shouldSkip =
            deps.length > 0 &&
            (hasHardFailedDep ||
              (isConvergingNode ? activeDepCount === 0 : activeDepCount < deps.length));

          if (shouldSkip) {
            const skipped: AcpNodeRunResult = {
              nodeId: node.id,
              name: node.name,
              agent: node.kind && node.kind !== "agent" ? node.kind : node.agent,
              status: "skipped",
              output: "",
              error: hasHardFailedDep
                ? "上游节点执行失败，已跳过"
                : hasSkippedDep
                  ? "上游节点已跳过，本节点自动跳过"
                  : "未命中条件分支（IF/ELSE），已跳过",
              durationMs: 0,
            };
            emit({ type: "node_skipped", result: skipped });
            return skipped;
          }

          // Reuse pinned / cached output immediately (zero LLM cost, supports Pin Data & Resume from Node)
          if (effectivePinnedOutputs && Object.prototype.hasOwnProperty.call(effectivePinnedOutputs, node.id)) {
            const pinnedText = String(effectivePinnedOutputs[node.id] ?? "");
            const inferredBranch: "true" | "false" | undefined =
              node.kind === "condition"
                ? /\bFALSE\b|未命中|未通过/i.test(pinnedText)
                  ? "false"
                  : "true"
                : undefined;
            let pinnedOutputsMap: Record<string, unknown> | undefined =
              opts.pinnedStructuredOutputs &&
              Object.prototype.hasOwnProperty.call(opts.pinnedStructuredOutputs, node.id)
                ? { ...opts.pinnedStructuredOutputs[node.id] }
                : undefined;
            if (!pinnedOutputsMap && node.kind === "image_gen") {
              const mdMatch = pinnedText.match(/!\[[^\]]*\]\(([^)]+)\)/);
              const pathMatch = pinnedText.match(/保存路径[：:]\s*([^\r\n]+)/);
              const imgPath = (mdMatch?.[1] || pathMatch?.[1] || "").trim();
              const md = mdMatch?.[0] || (imgPath ? `![${node.name}](${imgPath})` : "");
              pinnedOutputsMap = {
                text: pinnedText,
                image_path: imgPath,
                markdown: md,
                changed_files: imgPath ? [imgPath] : [],
                isSuccess: true,
              };
            } else if (!pinnedOutputsMap && node.kind === "condition") {
              pinnedOutputsMap = {
                text: pinnedText,
                passed: inferredBranch === "true",
                branch: inferredBranch,
                isSuccess: true,
              };
            }
            const pinnedRes: AcpNodeRunResult = {
              nodeId: node.id,
              name: node.name,
              agent: node.kind && node.kind !== "agent" ? node.kind : node.agent,
              status: "done",
              output: pinnedText,
              outputs: pinnedOutputsMap,
              branchResult: node.kind === "condition" && (pinnedOutputsMap?.branch === "true" || pinnedOutputsMap?.branch === "false")
                ? pinnedOutputsMap.branch : inferredBranch,
              durationMs: 0,
              pinned: true,
            };
            emit({ type: "node_done", result: pinnedRes });
            return pinnedRes;
          }

          return this.executeSingleNode(node, opts.goal, outputsById, {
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
      let task: Promise<AcpNodeRunResult>;
      if (!isPinned && isWriteCapableNode(node) && !node.isolateWorktree) {
        const dirKey = path.resolve(this.resolveNodeCwd(node.cwd)).toLowerCase();
        const prevChain = activeCwdChains.get(dirKey);
        if (prevChain) {
          emit({ type: "node_progress", nodeId: node.id, message: "检测到同目录并发写节点，自动排队防冲突..." });
          task = prevChain.catch(() => undefined).then(() => executeReadyNode(node));
        } else {
          task = executeReadyNode(node);
        }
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
        const deps = n.dependsOn ?? [];
        if (deps.every((d) => resultsById.has(d))) {
          remaining.delete(n.id);
          launchNode(n);
        }
      }
      if (inFlight.size === 0) break;

      const settled = await Promise.race(
        [...inFlight.entries()].map(([flightKey, p]) => p.then((payload) => ({ flightKey, ...payload }))),
      );
      inFlight.delete(settled.flightKey);
      if (settled.gen !== (nodeGeneration.get(settled.nodeId) ?? 0)) {
        continue;
      }
      const r = settled.res;
      resultsById.set(r.nodeId, r);
      const srcNode = opts.nodes.find((x) => x.id === r.nodeId);
      if (r.outputs) {
        structuredOutputsById.set(r.nodeId, r.outputs);
      } else if (r.status === "done") {
        structuredOutputsById.set(r.nodeId, { text: r.output, isSuccess: true });
      }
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

      // Bounded cross-node loopback: if a condition node hits its loopback branch within maxRounds,
      // reset the target node and its downstream closure so the loop re-executes cleanly with feedback.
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

      // Incremental checkpoint: persist completed progress immediately so crashes/refreshes never lose work
      if (remaining.size > 0 || inFlight.size > 0) {
        this.persistRunReport({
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

    this.activeRunControllers.delete(runId);
    opts.abortSignal?.removeEventListener("abort", onExternalAbort);

    const endDone = [...orderedResults].reverse().find((r) => r.agent === "end" && r.status === "done");
    const lastDone = [...orderedResults].reverse().find((r) => r.status === "done");
    const totalUsage = orderedResults.reduce((acc, n) => ({ promptTokens: acc.promptTokens + (n.usage?.promptTokens ?? 0), completionTokens: acc.completionTokens + (n.usage?.completionTokens ?? 0), totalTokens: acc.totalTokens + (n.usage?.totalTokens ?? 0), cachedTokens: acc.cachedTokens + (n.usage?.cachedTokens ?? 0) }), { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 });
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

    this.persistRunReport(report);
    emit({ type: "pipeline_done", report });
    return report;
  }

  formatStatusSummary(): string {
    const agents = this.listAgents();
    const lines = [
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
    ];
    return lines.join("\n");
  }

  formatPipelineReportMarkdown(report: AcpPipelineRunReport): string {
    return formatPipelineReportMarkdownImpl(report);
  }

  createTools(): ToolDefinition<any>[] {
    return createAcpWorkflowTools({ runAgent: this.runAgent.bind(this), listConfiguredAgents: () => [...this.configs.values()], listWorkflows: this.listWorkflows.bind(this), runPipeline: this.runPipeline.bind(this), formatPipelineReportMarkdown: this.formatPipelineReportMarkdown.bind(this) });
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
    for (const ac of this.activeRunControllers.values()) {
      ac.abort();
    }
    this.activeRunControllers.clear();
    return count;
  }

  dispose(): void {
    this.cancelActiveRuns();
    for (const client of this.clients.values()) {
      client.dispose();
    }
    this.clients.clear();
    this.sessions.clear();
    for (const dir of this.byokDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // best-effort cleanup of temp BYOK credential dirs
      }
    }
    this.byokDirs.clear();
  }
}
