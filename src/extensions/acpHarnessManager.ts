import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AcpAgentConfig, ImageAttachment, LLMProvider, ToolDefinition } from "../contracts/types.js";
import { AcpClient, type AcpPromptResult, type AcpSessionUpdateEvent } from "./acpProtocol.js";
import {
  BUILTIN_ACP_WORKFLOWS,
  DEFAULT_ACP_AGENTS,
  NodeExecutorRegistry,
  WorkflowStore,
  budgetTextValue,
  buildExternalAcpByokEnv,
  buildPermissionPrefix,
  classifyWorkflowError,
  createAcpWorkflowTools,
  extractWorkspaceImages,
  formatPipelineReportMarkdown as formatPipelineReportMarkdownImpl,
  formatStructuredValue,
  generateWorkflowFromDescription as generateWorkflowFromDescriptionImpl,
  getWorkspaceGitDelta,
  getWorkspaceGitSnapshot,
  isBlockedPrivateHost,
  isCommandAvailable,
  parsePipeShorthand,
  renderNodePrompt,
  runShellCommand,
  sanitizeWorkflowId,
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
  type WorkspaceGitSnapshot,
} from "../workflow/index.js";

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
  private readonly store: WorkflowStore;
  private readonly executorRegistry = new NodeExecutorRegistry();

  constructor(
    private readonly workspaceRoot: string,
    customAgents: AcpAgentConfig[] = [],
    private readonly localRunner?: LocalDanCoderRunner,
    private readonly hooks?: AcpHarnessHooks,
  ) {
    this.store = new WorkflowStore(workspaceRoot);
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
          } catch {
            // fallback to env-only injection if dir is not writable
          }
        }
        effectiveCfg = {
          ...cfg,
          env: { ...(cfg.env ?? {}), ...byokEnv },
        };
        poolKey = `${agentId}::${creds.name}::${effectiveModel}::${credHash}`;
        usingByok = true;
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
      sessionId?: string;
      reuseSession?: boolean;
      cwd?: string;
      timeoutMs?: number;
      provider?: string;
      model?: string;
      permissionMode?: AcpNodePermissionMode;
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
      const res = await this.localRunner(prompt, opts?.abortSignal, {
        provider: opts?.provider,
        model: opts?.model,
        cwd: opts?.cwd,
        permissionMode: opts?.permissionMode,
        images: opts?.images,
        onProgress: opts?.onProgress,
      });
      return {
        sessionId: res.sessionId ?? "dancoder-local",
        stopReason: opts?.abortSignal?.aborted ? "cancelled" : "end_turn",
        text: res.text,
        thoughts: "",
        toolEvents: [],
        durationMs: Date.now() - startMs,
      };
    }

    const effectiveCwd = opts?.cwd ?? this.workspaceRoot;
    const { client, poolKey, usingByok } = await this.getOrCreateClient(cleanId, {
      provider: opts?.provider,
      model: opts?.model,
    });
    if (usingByok && opts?.model) {
      opts?.onProgress?.(`已注入所选模型 [${opts.provider || "默认"}/${opts.model}] 免登录驱动 ${cleanId}...`);
    }
    let sid = opts?.sessionId;
    if (!sid && opts?.reuseSession) {
      sid = this.sessions.get(poolKey);
    }
    if (!sid) {
      sid = await client.createSession(effectiveCwd);
      this.sessions.set(poolKey, sid);
    }

    const hasCustomCwd =
      Boolean(opts?.cwd) && path.resolve(effectiveCwd).toLowerCase() !== path.resolve(this.workspaceRoot).toLowerCase();
    const finalPrompt = hasCustomCwd
      ? `[当前任务工作目录: ${effectiveCwd} — 请严格在该目录下读取或修改文件]\n\n${prompt}`
      : prompt;
    return client.prompt(sid, finalPrompt, {
      timeoutMs: opts?.timeoutMs ?? cfg.timeoutMs,
      abortSignal: opts?.abortSignal,
      onUpdate: opts?.onUpdate,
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
    let lastRenderedInput = "";
    const clipInput = (s: string): string => (s.length > 8000 ? `${s.slice(0, 8000)}\n...(输入已截断)` : s);
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const customExecutor = this.executorRegistry.get(kind);
        if (customExecutor) {
          const customRes = await customExecutor({
            runId: opts.runId ?? "",
            node,
            goal,
            deps,
            outputsById,
            structuredOutputsById: opts.structuredOutputsById ?? new Map(),
            inputs: opts.inputs,
            sysContext: baseSysContext,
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

        if (kind === "start") {
          const entries = Object.entries(opts.inputs ?? {}).filter(([, v]) => String(v ?? "").trim() !== "");
          const filesList = baseSysContext.files ?? [];
          const summary = [
            `目标：${goal}`,
            ...entries.map(([k, v]) => `- ${k}: ${v}`),
            ...(filesList.length > 0 ? [`- 附带文件: ${filesList.join(", ")}`] : []),
          ].join("\n");
          lastRenderedInput = clipInput(summary);
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: "start",
            status: "done",
            renderedInput: lastRenderedInput,
            output: summary,
            outputs: {
              goal,
              workspace: baseSysContext.workspace,
              branch: baseSysContext.branch,
              changed_files: baseSysContext.changedFiles,
              files: baseSysContext.files ?? [],
              ...(opts.inputs ?? {}),
              isSuccess: true,
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        if (kind === "merge") {
          const strategy = node.mergeStrategy ?? "concat";
          const available = deps
            .filter((d) => outputsById.has(d))
            .map((d) => ({ id: d, text: outputsById.get(d) ?? "" }));
          lastRenderedInput = clipInput(
            `合并策略：${strategy}\n收到 ${available.length} 路上游输出：${available.map((a) => a.id).join(", ") || "(无)"}`,
          );
          let merged = "";
          if (strategy === "first_success") {
            const firstOk = available.find(
              (item) =>
                opts.structuredOutputsById?.get(item.id)?.isSuccess !== false &&
                !item.text.startsWith("FAIL:"),
            );
            merged = (firstOk ?? available[0])?.text ?? "";
          } else if (strategy === "json") {
            const obj: Record<string, string> = {};
            for (const item of available) obj[item.id] = item.text;
            merged = JSON.stringify(obj, null, 2);
          } else {
            merged = available.map((item) => `### [${item.id}]\n${item.text}`).join("\n\n---\n\n");
          }
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: "merge",
            status: "done",
            renderedInput: lastRenderedInput,
            output: merged,
            outputs: {
              text: merged,
              branch_count: available.length,
              isSuccess: true,
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        if (kind === "end") {
          const tpl = (node.promptTemplate ?? "").trim() || node.contextVariable?.trim() || "{{prev_output}}";
          const finalOutput = renderNodePrompt(tpl, goal, outputsById, deps, renderExtra);
          lastRenderedInput = clipInput(finalOutput);
          let fileNote = "";
          const outRel = (node.outputFilePath ?? "").trim();
          if (outRel) {
            const targetPath = path.resolve(this.workspaceRoot, outRel);
            const relCheck = path.relative(this.workspaceRoot, targetPath);
            if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
              throw new Error(`End 节点输出路径不允许越出工作区：${outRel}`);
            }
            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            fs.writeFileSync(targetPath, finalOutput, "utf8");
            fileNote = `\n\n[已写入文件: ${outRel}]`;
          }
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: "end",
            status: "done",
            renderedInput: lastRenderedInput,
            outputFilePath: outRel || undefined,
            output: `${finalOutput}${fileNote}`,
            outputs: {
              text: finalOutput,
              output_file: outRel || "",
              isSuccess: true,
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        if (kind === "shell") {
          const cmdTemplate = (node.shellCommand ?? node.promptTemplate ?? "").trim();
          if (!cmdTemplate) throw new Error("Shell 节点未配置执行命令");
          const renderedCmd = renderNodePrompt(cmdTemplate, goal, outputsById, deps, renderExtra);
          const cwd = this.resolveNodeCwd(node.cwd);
          lastRenderedInput = clipInput(`$ ${renderedCmd}\n(工作目录: ${cwd})`);
          const res = await runShellCommand(renderedCmd, {
            cwd,
            timeoutMs: node.timeoutMs ?? 120_000,
            abortSignal: opts.abortSignal,
          });
          const combined = [
            `$ ${renderedCmd}  (cwd: ${cwd}, exit: ${res.exitCode})`,
            res.stdout ? `\n[stdout]\n${res.stdout}` : "",
            res.stderr ? `\n[stderr]\n${res.stderr}` : "",
          ]
            .filter(Boolean)
            .join("\n");
          if (res.exitCode !== 0 && !node.continueOnError) {
            throw new Error(`命令退出码 ${res.exitCode}\n${combined.slice(0, 1500)}`);
          }
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: "shell",
            status: res.exitCode === 0 ? "done" : "error",
            renderedInput: lastRenderedInput,
            output: combined,
            error: res.exitCode === 0 ? undefined : `命令退出码 ${res.exitCode}`,
            outputs: {
              exit_code: res.exitCode,
              stdout: res.stdout,
              stderr: res.stderr,
              passed: res.exitCode === 0,
              text: combined,
              isSuccess: res.exitCode === 0,
              errorBody: res.exitCode === 0 ? "" : res.stderr || combined.slice(0, 1000),
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: res.exitCode === 0 ? "node_done" : "node_error", result: doneRes });
          return doneRes;
        }

        if (kind === "condition") {
          const varExpr = (node.conditionVariable ?? "").trim() || "{{prev_output}}";
          const targetVal = renderNodePrompt(varExpr, goal, outputsById, deps, renderExtra) || (varExpr === "{{prev_output}}" ? goal : "");
          const pattern = (node.conditionPattern ?? "").trim();
          const mode = node.conditionMode ?? "contains";
          lastRenderedInput = clipInput(
            `判断变量：${varExpr}\n判断规则：${mode}${pattern ? ` ("${pattern}")` : ""}\n\n[变量实际值]\n${targetVal}`,
          );
          let matched = true;
          if (mode === "non_empty") {
            matched = targetVal.trim().length > 0;
          } else if (mode === "is_true") {
            const low = targetVal.trim().toLowerCase();
            matched = low === "true" || low === "1" || low === "yes" || low === "pass";
          } else if (mode === "is_false") {
            const low = targetVal.trim().toLowerCase();
            matched = low === "false" || low === "0" || low === "no" || low === "" || low === "fail";
          } else if (pattern) {
            if (mode === "contains") {
              matched = targetVal.toLowerCase().includes(pattern.toLowerCase());
            } else if (mode === "not_contains") {
              matched = !targetVal.toLowerCase().includes(pattern.toLowerCase());
            } else if (mode === "equals") {
              matched = targetVal.trim().toLowerCase() === pattern.toLowerCase();
            } else if (mode === "not_equals") {
              matched = targetVal.trim().toLowerCase() !== pattern.toLowerCase();
            } else if (mode === "gt") {
              matched = Number(targetVal.trim()) > Number(pattern);
            } else if (mode === "lt") {
              matched = Number(targetVal.trim()) < Number(pattern);
            } else if (mode === "regex") {
              matched = new RegExp(pattern, "i").test(targetVal);
            }
          }
          const branchResult: "true" | "false" = matched ? "true" : "false";
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: "condition",
            status: "done",
            branchResult,
            renderedInput: lastRenderedInput,
            output: targetVal,
            outputs: {
              matched,
              branch: branchResult,
              text: targetVal,
              isSuccess: true,
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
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
              emitProgress(`第 ${iter}/${maxIter} 轮：验证命令 ${renderedVerifyCmd}`, {
                iteration: iter,
                maxIterations: maxIter,
              });
              const sh = await runShellCommand(renderedVerifyCmd, {
                cwd,
                timeoutMs: Math.min(node.timeoutMs ?? 120_000, 120_000),
                abortSignal: opts.abortSignal,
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

        if (kind === "image_gen") {
          if (!this.hooks?.runTool) {
            throw new Error("当前运行环境未挂载工具执行器（localToolRunner），无法调用图片生成");
          }
          const renderedPrompt = renderNodePrompt(
            node.promptTemplate || node.contextVariable || "{{prev_output}}",
            goal,
            outputsById,
            deps,
            renderExtra,
          ).trim() || goal;
          const renderedOutPath = node.imageOutputPath?.trim()
            ? renderNodePrompt(node.imageOutputPath.trim(), goal, outputsById, deps, renderExtra).trim()
            : undefined;
          const size = node.imageSize?.trim()
            ? renderNodePrompt(node.imageSize.trim(), goal, outputsById, deps, renderExtra).trim() || "1024x1024"
            : "1024x1024";
          lastRenderedInput = clipInput(
            `提示词：${renderedPrompt}\n尺寸：${size}${renderedOutPath ? `\n保存路径：${renderedOutPath}` : ""}`,
          );
          emitProgress(`调用生图工具 (${size})...`);
          const toolArgs: Record<string, unknown> = { prompt: renderedPrompt, size };
          if (renderedOutPath) toolArgs.output_path = renderedOutPath;
          const res = await this.hooks.runTool("generate_image", toolArgs, opts.abortSignal);
          if (!res.ok) {
            throw new Error(res.output || "图片生成失败");
          }
          // Extract saved workspace-relative image path from generate_image output (e.g. ![...](assets/xxx.png))
          const mdImgMatch = /!\[[^\]]*\]\(([^)]+)\)/.exec(res.output);
          const pathMatch = /(?:saved to|已保存至|路径[:：])\s*`?([^\s`)\n]+\.(?:png|jpg|jpeg|webp))`?/i.exec(res.output);
          const imagePath = (mdImgMatch?.[1] || pathMatch?.[1] || renderedOutPath || "").trim();
          const markdown = mdImgMatch?.[0] || (imagePath ? `![${node.name}](${imagePath})` : res.output);
          emitProgress(imagePath ? `生图完成：${imagePath}` : "生图完成");
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: "image_gen",
            status: "done",
            renderedInput: lastRenderedInput,
            progressLogs: progressLogs.length > 0 ? progressLogs : undefined,
            output: res.output,
            outputs: {
              image_path: imagePath,
              markdown,
              text: res.output,
              prompt: renderedPrompt,
              changed_files: imagePath ? [imagePath] : [],
              isSuccess: true,
              errorBody: "",
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        if (kind === "tool") {
          const toolName = (node.toolName ?? "").trim();
          if (!toolName) throw new Error("Tool / MCP 节点未选择要调用的工具名称");
          if (!this.hooks?.runTool) {
            throw new Error("当前运行环境未挂载工具执行器（localToolRunner）");
          }
          const rawArgs = (node.toolArgsJson ?? "{}").trim() || "{}";
          let parsedArgs: Record<string, unknown>;
          try {
            const p = JSON.parse(rawArgs);
            if (!p || typeof p !== "object" || Array.isArray(p)) {
              throw new Error("工具参数必须是 JSON 对象");
            }
            const renderDeep = (val: unknown): unknown => {
              if (typeof val === "string") {
                return renderNodePrompt(val, goal, outputsById, deps, renderExtra);
              }
              if (Array.isArray(val)) return val.map(renderDeep);
              if (val && typeof val === "object") {
                const out: Record<string, unknown> = {};
                for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
                  out[k] = renderDeep(v);
                }
                return out;
              }
              return val;
            };
            parsedArgs = renderDeep(p) as Record<string, unknown>;
          } catch (e) {
            throw new Error(`工具参数 JSON 解析失败：${(e as Error).message}`);
          }
          lastRenderedInput = clipInput(`${toolName}(${JSON.stringify(parsedArgs, null, 2)})`);
          const res = await this.hooks.runTool(toolName, parsedArgs, opts.abortSignal);
          if (!res.ok) {
            throw new Error(res.output || `工具 ${toolName} 执行失败`);
          }
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: `tool:${toolName}`,
            status: "done",
            renderedInput: lastRenderedInput,
            output: res.output,
            outputs: {
              output: res.output,
              text: res.output,
              ok: res.ok,
              isSuccess: res.ok,
              errorBody: res.ok ? "" : res.output,
            },
            durationMs: Date.now() - nodeStart,
          };
          opts.emit?.({ type: "node_done", result: doneRes });
          return doneRes;
        }

        if (kind === "review") {
          if (!this.hooks?.runReview) {
            throw new Error("当前运行环境未挂载对抗代码审查执行器");
          }
          const res = await this.hooks.runReview({
            ref: node.reviewRef?.trim() || undefined,
            staged: Boolean(node.reviewStaged),
            abortSignal: opts.abortSignal,
          });
          if (!res.ok) {
            throw new Error(res.markdown || "对抗代码审查执行失败");
          }
          const issueMatches = res.markdown.match(/(?:^|\n)\s*(?:[-*]|\d+\.)\s*(?:\*\*\[?(?:P0|P1|P2|高危|中危|严重|问题|缺陷|Bug))/gi);
          const issueCount = issueMatches ? issueMatches.length : 0;
          const doneRes: AcpNodeRunResult = {
            nodeId: node.id,
            name: node.name,
            agent: "review",
            status: "done",
            renderedInput: clipInput(`reviewRef=${node.reviewRef || "(当前工作区)"} · staged=${Boolean(node.reviewStaged)}`),
            output: res.markdown,
            outputs: {
              report: res.markdown,
              text: res.markdown,
              passed: issueCount === 0,
              issue_count: issueCount,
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

        if (kind === "http") {
          const method = (node.httpMethod ?? "POST").toUpperCase();
          const renderedUrl = renderNodePrompt(node.httpUrl || "", goal, outputsById, deps, renderExtra).trim();
          if (!renderedUrl) throw new Error("HTTP 节点未配置请求 URL");
          let parsedUrl: URL;
          try {
            parsedUrl = new URL(renderedUrl);
          } catch {
            throw new Error(`HTTP 节点 URL 格式无效：${renderedUrl}`);
          }
          if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
            throw new Error(`HTTP 节点仅支持 http/https 协议，不支持：${parsedUrl.protocol}`);
          }
          if (!node.httpAllowLocal && isBlockedPrivateHost(parsedUrl.hostname)) {
            throw new Error(`HTTP 节点默认拦截内网/本机地址 (${parsedUrl.hostname})，如需调试请开启「允许本机/内网」`);
          }
          let headers: Record<string, string> = {};
          if (node.httpHeadersJson?.trim()) {
            const renderedHeaders = renderNodePrompt(node.httpHeadersJson, goal, outputsById, deps, renderExtra);
            const parsed = JSON.parse(renderedHeaders);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              for (const [k, v] of Object.entries(parsed)) headers[k] = String(v ?? "");
            }
          }
          const renderedBody =
            method !== "GET" && method !== "HEAD" && (node.httpBodyTemplate?.trim() || node.promptTemplate?.trim())
              ? renderNodePrompt(node.httpBodyTemplate || node.promptTemplate || "", goal, outputsById, deps, renderExtra)
              : undefined;
          if (renderedBody !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
            const trimmed = renderedBody.trim();
            headers["Content-Type"] =
              (trimmed.startsWith("{") || trimmed.startsWith("[")) ? "application/json; charset=utf-8" : "text/plain; charset=utf-8";
          }
          lastRenderedInput = clipInput(`${method} ${renderedUrl}${renderedBody ? `\n\n${renderedBody}` : ""}`);
          emitProgress(`发送 ${method} 请求至 ${parsedUrl.host}...`);
          const timeoutMs = Math.max(1000, Math.min(60_000, node.timeoutMs ?? 15_000));
          const reqAbort = new AbortController();
          const onOuterAbort = () => reqAbort.abort();
          opts.abortSignal?.addEventListener("abort", onOuterAbort, { once: true });
          const timer = setTimeout(() => reqAbort.abort(), timeoutMs);
          try {
            // Manual redirect handling so every redirect hop is validated against SSRF rules
            let currentUrl = renderedUrl;
            let resp: Response | null = null;
            for (let hop = 0; hop <= 5; hop += 1) {
              const hopUrl = new URL(currentUrl);
              if (hopUrl.protocol !== "http:" && hopUrl.protocol !== "https:") {
                throw new Error(`HTTP 重定向协议非法：${hopUrl.protocol}`);
              }
              if (!node.httpAllowLocal && isBlockedPrivateHost(hopUrl.hostname)) {
                throw new Error(`HTTP 节点拦截重定向至内网/本机地址 (${hopUrl.hostname})`);
              }
              resp = await fetch(currentUrl, {
                method: hop === 0 ? method : "GET",
                headers,
                body: hop === 0 ? renderedBody : undefined,
                redirect: "manual",
                signal: reqAbort.signal,
              });
              if (resp.status >= 300 && resp.status < 400) {
                const loc = resp.headers.get("location");
                if (!loc) break;
                if (hop === 5) throw new Error("HTTP 节点重定向次数超过上限 (5)");
                currentUrl = new URL(loc, currentUrl).toString();
                continue;
              }
              break;
            }
            if (!resp) throw new Error("HTTP 请求未收到响应");
            const rawText = await resp.text();
            const bodyClipped = rawText.length > 16_000 ? budgetTextValue(rawText, 16_000) : rawText;
            const ok = resp.status >= 200 && resp.status < 300;
            if (!ok) {
              throw new Error(`HTTP ${resp.status} ${resp.statusText}: ${bodyClipped.slice(0, 400)}`);
            }
            emitProgress(`HTTP ${resp.status} 成功 (${rawText.length} chars)`);
            const doneRes: AcpNodeRunResult = {
              nodeId: node.id,
              name: node.name,
              agent: "http",
              status: "done",
              renderedInput: lastRenderedInput,
              progressLogs: progressLogs.length > 0 ? progressLogs : undefined,
              output: bodyClipped || `HTTP ${resp.status} OK`,
              outputs: {
                status_code: resp.status,
                body: bodyClipped,
                text: bodyClipped || `HTTP ${resp.status} OK`,
                isSuccess: true,
                errorBody: "",
              },
              durationMs: Date.now() - nodeStart,
            };
            opts.emit?.({ type: "node_done", result: doneRes });
            return doneRes;
          } finally {
            clearTimeout(timer);
            opts.abortSignal?.removeEventListener("abort", onOuterAbort);
          }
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
        const cwd = this.resolveNodeCwd(node.cwd);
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
          images: attachedImages.length > 0 ? attachedImages : undefined,
          abortSignal: opts.abortSignal,
          onUpdate: (ev) => {
            if (ev.kind === "tool_call" && ev.toolName) emitProgress(`调用工具：${ev.toolName}`);
          },
          onProgress: (m) => emitProgress(m),
        });
        const gitSnap = isPureChat ? { branch: "", changedFiles: [], diff: "" } : getWorkspaceGitDelta(cwd, preSnap);
        const durationMs = Date.now() - nodeStart;
        const doneRes: AcpNodeRunResult = {
          nodeId: node.id,
          name: node.name,
          agent: node.agent,
          status: "done",
          renderedInput: lastRenderedInput,
          progressLogs: progressLogs.length > 0 ? progressLogs : undefined,
          output: res.text,
          outputs: isPureChat
            ? {
                text: res.text,
                duration_ms: durationMs,
                isSuccess: true,
                errorBody: "",
              }
            : {
                text: res.text,
                changed_files: gitSnap.changedFiles,
                git_diff: gitSnap.diff,
                duration_ms: durationMs,
                isSuccess: true,
                errorBody: "",
              },
          durationMs,
          sessionId: res.sessionId,
        };
        opts.emit?.({ type: "node_done", result: doneRes });
        return doneRes;
      } catch (err) {
        lastError = (err as Error).message;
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
        const cwd = this.resolveNodeCwd(node.cwd);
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
          images: fbImages.length > 0 ? fbImages : undefined,
          abortSignal: opts.abortSignal,
          onUpdate: (ev) => {
            if (ev.kind === "tool_call" && ev.toolName) emitProgress(`[降级:${fallbackAgent}] 调用工具：${ev.toolName}`);
          },
          onProgress: (m) => emitProgress(`[降级:${fallbackAgent}] ${m}`),
        });
        const gitSnap = isPureChat ? { branch: "", changedFiles: [], diff: "" } : getWorkspaceGitDelta(cwd, preSnap);
        const durationMs = Date.now() - nodeStart;
        const doneRes: AcpNodeRunResult = {
          nodeId: node.id,
          name: node.name,
          agent: `${node.agent}→${fallbackAgent}`,
          status: "done",
          renderedInput: lastRenderedInput,
          progressLogs: progressLogs.length > 0 ? progressLogs : undefined,
          output: res.text,
          outputs: isPureChat
            ? {
                text: res.text,
                duration_ms: durationMs,
                fallback_used: true,
                primary_error: primaryErr,
                isSuccess: true,
                errorBody: "",
              }
            : {
                text: res.text,
                changed_files: gitSnap.changedFiles,
                git_diff: gitSnap.diff,
                duration_ms: durationMs,
                fallback_used: true,
                primary_error: primaryErr,
                isSuccess: true,
                errorBody: "",
              },
          durationMs,
          sessionId: res.sessionId,
        };
        opts.emit?.({ type: "node_done", result: doneRes });
        return doneRes;
      } catch (fbErr) {
        lastError = `主底座(${node.agent})失败: ${primaryErr}；降级底座(${fallbackAgent})也失败: ${(fbErr as Error).message}`;
      }
    }

    const finalErrInfo = classifyWorkflowError(lastError);
    const errMsg =
      maxAttempts > 1 && finalErrInfo.retryable
        ? `[重试 ${maxAttempts - 1} 次后失败] ${lastError}`
        : lastError;
    const errRes: AcpNodeRunResult = {
      nodeId: node.id,
      name: node.name,
      agent: kind === "agent" ? node.agent : kind,
      status: "error",
      renderedInput: lastRenderedInput || undefined,
      progressLogs: progressLogs.length > 0 ? progressLogs : undefined,
      output: "",
      outputs: {
        text: "",
        isSuccess: false,
        errorBody: errMsg,
      },
      error: errMsg,
      durationMs: Date.now() - nodeStart,
    };
    opts.emit?.({ type: "node_error", result: errRes });
    return errRes;
  }

  /**
   * Executes a single workflow node in isolation for quick testing/debugging (like n8n "Test Step").
   */
  async testNode(opts: {
    node: AcpWorkflowNode;
    goal: string;
    inputs?: Record<string, string>;
    mockUpstream?: string;
    abortSignal?: AbortSignal;
  }): Promise<AcpNodeRunResult> {
    const outputs = new Map<string, string>();
    if (opts.mockUpstream !== undefined) {
      for (const dep of opts.node.dependsOn ?? []) {
        outputs.set(dep, opts.mockUpstream);
      }
    }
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

    // Merge default values from any Start node's inputSchema with caller-supplied inputs
    const mergedInputs: Record<string, string> = {};
    for (const n of opts.nodes) {
      if (n.kind === "start" && Array.isArray(n.inputSchema)) {
        for (const f of n.inputSchema) {
          if (f.key && f.defaultValue !== undefined) mergedInputs[f.key] = String(f.defaultValue);
        }
      }
    }
    if (opts.inputs) {
      for (const [k, v] of Object.entries(opts.inputs)) {
        if (v !== undefined) mergedInputs[k] = String(v);
      }
    }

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
      if (k === "loop" || k === "shell") return true;
      if (k === "agent") {
        const pm = n.permissionMode ?? "workspace-write";
        return pm === "workspace-write" || pm === "auto";
      }
      return false;
    };

    while (remaining.size > 0) {
      if (runAbort.signal.aborted) {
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

      const ready: AcpWorkflowNode[] = [];
      for (const n of remaining.values()) {
        const deps = n.dependsOn ?? [];
        const allDepsSettled = deps.every((d) => resultsById.has(d));
        if (allDepsSettled) ready.push(n);
      }
      if (ready.length === 0) break;

      for (const n of ready) remaining.delete(n.id);

      // Same-directory write mutex: serialize write-capable nodes targeting the same cwd within the same wave
      // while still running non-conflicting nodes in parallel.
      const cwdChains = new Map<string, Promise<unknown>>();
      const cwdWriteCount = new Map<string, number>();
      for (const n of ready) {
        if (isWriteCapableNode(n) && !(effectivePinnedOutputs && Object.prototype.hasOwnProperty.call(effectivePinnedOutputs, n.id))) {
          const dirKey = path.resolve(this.resolveNodeCwd(n.cwd)).toLowerCase();
          cwdWriteCount.set(dirKey, (cwdWriteCount.get(dirKey) ?? 0) + 1);
        }
      }

      const executeWaveNode = async (node: AcpWorkflowNode): Promise<AcpNodeRunResult> => {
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
              branchResult: inferredBranch,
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

      const waveResults = await Promise.all(
        ready.map(async (node): Promise<AcpNodeRunResult> => {
          const isPinned = Boolean(effectivePinnedOutputs && Object.prototype.hasOwnProperty.call(effectivePinnedOutputs, node.id));
          if (!isPinned && isWriteCapableNode(node)) {
            const dirKey = path.resolve(this.resolveNodeCwd(node.cwd)).toLowerCase();
            if ((cwdWriteCount.get(dirKey) ?? 0) > 1) {
              const prevChain = cwdChains.get(dirKey) ?? Promise.resolve();
              if (cwdChains.has(dirKey)) {
                emit({ type: "node_progress", nodeId: node.id, message: "检测到同目录并发写节点，自动排队防冲突..." });
              }
              const nextTask = prevChain.catch(() => undefined).then(() => executeWaveNode(node));
              cwdChains.set(dirKey, nextTask);
              return nextTask;
            }
          }
          return executeWaveNode(node);
        }),
      );

      for (const r of waveResults) {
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
      }

      // Bounded cross-node loopback: if a condition node hits its loopback branch within maxRounds,
      // reset the target node and its downstream closure so the loop re-executes cleanly with feedback.
      for (const r of waveResults) {
        if (r.status !== "done") continue;
        const condNode = opts.nodes.find((x) => x.id === r.nodeId);
        const targetId = condNode?.loopbackTargetNodeId?.trim();
        if (!condNode || (condNode.kind ?? "agent") !== "condition" || !targetId) continue;
        const triggerBranch = condNode.loopbackBranch ?? "false";
        if (r.branchResult !== triggerBranch) continue;
        const maxRounds = Math.min(3, Math.max(1, condNode.loopbackMaxRounds ?? 2));
        const usedRounds = loopbackRounds.get(condNode.id) ?? 0;
        if (usedRounds >= maxRounds) {
          emit({
            type: "node_progress",
            nodeId: condNode.id,
            message: `已达到最大打回轮次 (${maxRounds}/${maxRounds})，不再回跳，进入后续分支`,
          });
          continue;
        }
        loopbackRounds.set(condNode.id, usedRounds + 1);
        activeLoopIteration = usedRounds + 2;
        const upstreamFeedback = (condNode.dependsOn ?? [])
          .map((d) => outputsById.get(d) || "")
          .filter(Boolean)
          .join("\n\n");
        activeLoopLastError = upstreamFeedback || r.output;

        // Collect downstream closure of targetId (including targetId itself)
        const resetSet = new Set<string>([targetId]);
        let grew = true;
        while (grew) {
          grew = false;
          for (const n of opts.nodes) {
            if (resetSet.has(n.id)) continue;
            if ((n.dependsOn ?? []).some((d) => resetSet.has(d))) {
              resetSet.add(n.id);
              grew = true;
            }
          }
        }
        const targetName = opts.nodes.find((n) => n.id === targetId)?.name ?? targetId;
        emit({
          type: "node_progress",
          nodeId: condNode.id,
          message: `触发第 ${usedRounds + 1}/${maxRounds} 轮跨节点打回 → 回到「${targetName}」重新执行`,
          iteration: usedRounds + 1,
          maxIterations: maxRounds,
        });
        for (const nid of resetSet) {
          resultsById.delete(nid);
          outputsById.delete(nid);
          structuredOutputsById.delete(nid);
          if (effectivePinnedOutputs) delete effectivePinnedOutputs[nid];
          const nodeDef = opts.nodes.find((n) => n.id === nid);
          if (nodeDef) remaining.set(nid, nodeDef);
        }
        break;
      }

      // Incremental checkpoint: persist completed wave progress immediately so crashes/refreshes never lose work
      if (remaining.size > 0) {
        this.persistRunReport({
          runId,
          workflowId: opts.workflowId,
          workflowName: wfName,
          goal: opts.goal,
          inputs: Object.keys(mergedInputs).length > 0 ? mergedInputs : undefined,
          createdAt: startMs,
          durationMs: Date.now() - startMs,
          ok: false,
          inProgress: true,
          nodes: [...orderedResults],
        });
      }
    }

    this.activeRunControllers.delete(runId);
    opts.abortSignal?.removeEventListener("abort", onExternalAbort);

    const endDone = [...orderedResults].reverse().find((r) => r.agent === "end" && r.status === "done");
    const lastDone = [...orderedResults].reverse().find((r) => r.status === "done");
    const report: AcpPipelineRunReport = {
      runId,
      workflowId: opts.workflowId,
      workflowName: wfName,
      goal: opts.goal,
      inputs: Object.keys(mergedInputs).length > 0 ? mergedInputs : undefined,
      finalOutput: (endDone ?? lastDone)?.output || undefined,
      createdAt: startMs,
      durationMs: Date.now() - startMs,
      ok: !orderedResults.some((r) => r.status === "error") && !runAbort.signal.aborted,
      inProgress: false,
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
    return createAcpWorkflowTools(this);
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
  }
}
