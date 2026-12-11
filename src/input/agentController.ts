import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { z } from "zod";
import type {
  DanCoderConfig,
  ImageAttachment,
  InputEnvelope,
  LLMProvider,
  PermissionMode,
  ReasoningEffort,
  SandboxBackend,
  SandboxMode,
  TokenUsage,
  ToolDefinition,
} from "../contracts/types.js";
import { AgentEventBus } from "../core/eventBus.js";
import { ContextManager, getEffectiveMaxContextTokens } from "../core/contextManager.js";
import { checkUnmentionedSubprojectWrite } from "../core/workspaceBoundary.js";
import { listAllAgentRoles } from "../desktop/routes/studioExtrasRoutes.js";
import { OpenAICompatProvider, collectAssistantStep } from "../core/llmProvider.js";
import { AnthropicNativeProvider } from "../core/anthropicProvider.js";
import { OpenAIResponsesProvider } from "../core/responsesProvider.js";
import { GeminiNativeProvider } from "../core/geminiProvider.js";
import { estimateTokensCostUsd, estimateUsageCostUsd } from "../core/costEstimator.js";
import { ReActLoop } from "../core/reactLoop.js";
import { SessionStore } from "../core/sessionStore.js";
import { createBuiltinTools } from "../tools/builtinTools.js";
import { FileStateTracker } from "../tools/fileStateTracker.js";
import { createWebTools } from "../tools/webTools.js";
import { createImageGenTool } from "../tools/imageGenTool.js";
import { createComputerUseTools, loadComputerUseConfig } from "../tools/computerUseTool.js";
import { createWindowCaptureTools } from "../tools/windowCaptureTool.js";
import { HookEngine } from "../tools/hookEngine.js";
import { PermissionGate } from "../tools/permissionGate.js";
import { createSandboxBackend } from "../tools/sandbox.js";
import { ToolPipeline } from "../tools/toolPipeline.js";
import { BrowserController } from "../tools/browserController.js";
import { SkillLoader } from "../extensions/skillLoader.js";
import { MemoryStore } from "../extensions/memoryStore.js";
import { KnowledgeTelemetryStore } from "../extensions/knowledgeTelemetry.js";
import { ConnectorService } from "../extensions/connectorService.js";
import { AutoMemoryExtractor } from "../extensions/autoMemoryExtractor.js";
import { AutoDreamConsolidator } from "../extensions/autoDream.js";
import {
  AcpHarnessManager,
  parsePipeShorthand,
  type AcpWorkflowNode,
} from "../extensions/acpHarnessManager.js";
import { GoalRunner, parseGoalCommandArgs } from "../extensions/goalRunner.js";
import { SessionLoopManager, parseLoopCommandArgs } from "../extensions/sessionLoopManager.js";
import { computeUsageInsights, formatInsightsMarkdown } from "../extensions/insightsAnalyzer.js";
import {
  createAdversarialReviewTool,
  formatAdversarialReviewMarkdown,
  parseReviewCommandArgs,
  runAdversarialReview,
  type AdversarialReviewReport,
  type ReviewMode,
} from "../extensions/adversarialReview.js";
import {
  SelfEvolver,
  formatEvolutionReportMarkdown,
  type EvolutionReport,
} from "../extensions/selfEvolver.js";
import { generatePromptSuggestion } from "../extensions/promptSuggestion.js";
import { generateSessionTitle } from "../extensions/sessionTitleGenerator.js";
import { VerifierGate } from "../extensions/verifierGate.js";
import { McpClientManager } from "../extensions/mcpClient.js";
import { PlanTracker } from "../extensions/planTracker.js";
import { CheckpointManager } from "../extensions/checkpointManager.js";
import { SubagentRunner } from "../extensions/subagentRunner.js";
import { PluginLoader } from "../extensions/pluginLoader.js";
import { DiagnosticsEngine } from "../extensions/lspDiagnostics.js";
import { BackgroundTaskManager } from "../extensions/backgroundTaskManager.js";
import { RepoMapEngine } from "../extensions/repoMap.js";
import { PersistentLspManager } from "../extensions/persistentLsp.js";
import { resolveSafePath } from "../tools/sandbox.js";
import {
  getProjectSessionsDir,
  removeProjectAllowRule,
  saveProjectAllowRule,
  saveProjectSettings,
  saveUserProviderProfile,
  saveUserSettings,
} from "./configLoader.js";
import { expandFileMentions } from "./mentionExpander.js";
import { classifyUserInputIntent } from "./inputIntent.js";
import { handleSlashCommand } from "./slashCommands.js";
import {
  buildDoctorSummary,
  buildPreflightContext,
  runAutoVerificationSensor,
} from "./harnessSensors.js";
import {
  buildCommitPrompt,
  handleConfigCommand,
  handleDiffCommand,
  handlePermissionsCommand,
} from "./controllerCommands.js";

/**
 * Node: entry_input (Full-Duplex Input Router, Queue & Agent Controller)
 * Coordinates bootstrap, /commands, !shell, @mentions, mid-turn Steer queue,
 * ReActLoop execution, and Stop Hook finalization.
 */
export class AgentController {
  readonly eventBus: AgentEventBus;
  readonly hookEngine: HookEngine;
  readonly permissionGate: PermissionGate;
  skillLoader: SkillLoader;
  memoryStore: MemoryStore;
  knowledgeTelemetry: KnowledgeTelemetryStore;
  connectorService: ConnectorService;
  mcpClient: McpClientManager;
  readonly planTracker: PlanTracker;
  checkpointManager: CheckpointManager;
  readonly subagentRunner: SubagentRunner;
  readonly pluginLoader: PluginLoader;
  diagnosticsEngine: DiagnosticsEngine;
  readonly backgroundTasks: BackgroundTaskManager;
  repoMapEngine: RepoMapEngine;
  persistentLsp: PersistentLspManager;
  acpHarness: AcpHarnessManager;
  goalRunner: GoalRunner;
  readonly sessionLoopManager = new SessionLoopManager();
  readonly browserController: BrowserController;
  readonly fileStateTracker = new FileStateTracker();
  private readonly autoMemoryExtractor = new AutoMemoryExtractor();
  private readonly autoDream = new AutoDreamConsolidator();
  private readonly surfacedMemoryTopics = new Map<string, Set<string>>();
  private readonly approvedContainerSubprojects = new Set<string>();
  private readonly verifierGate = new VerifierGate();
  private interactiveSuggestionsEnabled = false;
  private suggestionAbort: AbortController | null = null;
  private readonly promptSuggestionsBySession = new Map<string, string | null>();
  /** In-memory registry of unpersisted empty draft sessions so switching tabs before sending never 404s. */
  private readonly draftSessions = new Map<string, SessionStore>();
  contextManager: ContextManager;
  private sandbox: SandboxBackend;
  private toolPipeline: ToolPipeline;
  private provider: LLMProvider;
  private reactLoop: ReActLoop;
  private session: SessionStore;

  private running = false;
  private activeTurnSessionId: string | null = null;
  private agentTeamEnabled = false;
  private activeAbort: AbortController | null = null;
  private steerQueue: Array<{ text: string; images?: ImageAttachment[]; sessionId?: string }> = [];
  private followUpQueue: InputEnvelope[] = [];
  private titleGenAbortBySession = new Map<string, AbortController>();
  private titleGenSeqBySession = new Map<string, number>();
  private bgWakeupTimer: ReturnType<typeof setTimeout> | null = null;
  private cachedModels: string[] | null = null;
  private exitHandler?: () => void;
  private readonly defaultPermissionMode: PermissionMode;
  private sessionPermissionModes = new Map<string, PermissionMode>();

  constructor(
    public readonly config: DanCoderConfig,
    options?: {
      provider?: LLMProvider;
      resumeSessionId?: string;
      onExit?: () => void;
    },
  ) {
    this.exitHandler = options?.onExit;
    this.defaultPermissionMode = config.permissionMode;
    this.eventBus = new AgentEventBus();
    this.hookEngine = new HookEngine(config.workspaceRoot, config.hooks);
    this.permissionGate = new PermissionGate(
      config.permissionMode,
      this.eventBus,
      config.permissions,
      (rule: string) => {
        const savedPath = saveProjectAllowRule(this.config.workspaceRoot, rule);
        this.eventBus.emit({
          type: "system_notice",
          level: "info",
          message: `Persisted allow rule "${rule}" to ${savedPath}.`,
        });
      },
    );
    this.skillLoader = new SkillLoader(config.workspaceRoot);
    this.memoryStore = new MemoryStore(config.workspaceRoot);
    this.knowledgeTelemetry = new KnowledgeTelemetryStore(config.workspaceRoot);
    this.skillLoader.setTelemetry(this.knowledgeTelemetry);
    this.memoryStore.setTelemetry(this.knowledgeTelemetry);
    this.connectorService = new ConnectorService(async (mcpConfig, serverName) => {
      await this.syncHostedConnectorMcp(mcpConfig, serverName);
    });
    this.mcpClient = new McpClientManager(this.mergeMcpServerConfigs());
    this.repoMapEngine = new RepoMapEngine(config.workspaceRoot);
    this.contextManager = new ContextManager(config, [
      this.skillLoader.buildPromptSection(),
      this.memoryStore.buildPromptSection(),
      this.repoMapEngine.buildCompactArchitectureHint(12),
    ]);
    this.sandbox = createSandboxBackend(config);
    this.session = new SessionStore(
      config.sessionsDir,
      config.workspaceRoot,
      config.model,
      options?.resumeSessionId,
    );
    this.planTracker = new PlanTracker(
      this.session.sessionDir,
      this.eventBus,
      () => this.permissionGate.getMode(),
      (mode: PermissionMode) => {
        this.applySessionPermissionMode(mode, true);
      },
    );
    this.checkpointManager = new CheckpointManager(
      config.workspaceRoot,
      this.session.sessionDir,
    );
    this.pluginLoader = new PluginLoader(config.workspaceRoot, this.hookEngine, {
      eventBus: this.eventBus,
      disabledPlugins: config.disabledPlugins,
      pluginConfigs: config.pluginConfigs,
    });
    this.diagnosticsEngine = new DiagnosticsEngine(config.workspaceRoot);
    this.backgroundTasks = new BackgroundTaskManager(config.workspaceRoot);
    this.persistentLsp = new PersistentLspManager(config.workspaceRoot, config.lspServers ?? []);
    this.acpHarness = this.createAcpHarnessManager(config.workspaceRoot);
    this.goalRunner = new GoalRunner(config.workspaceRoot);

    // Expose core host services to Mini-Cordis plugins via ctx.getService(...)
    this.pluginLoader.registerService("eventBus", this.eventBus);
    this.pluginLoader.registerService("sandbox", this.sandbox);
    this.pluginLoader.registerService("lsp", this.persistentLsp);
    this.pluginLoader.registerService("repoMap", this.repoMapEngine);
    this.pluginLoader.registerService("config", this.config);

    // Copy-On-Write file snapshot + container-workspace unmentioned subproject write guard
    this.hookEngine.registerPreTool(({ toolName, args }) => {
      if (
        (toolName === "write_file" || toolName === "edit_file" || toolName === "delete_file") &&
        typeof args.path === "string"
      ) {
        const userMessages = this.session
          .getAllMessages()
          .filter((m) => m.role === "user")
          .map((m) => m.content);
        const guard = checkUnmentionedSubprojectWrite(
          this.config.workspaceRoot,
          args.path,
          userMessages,
          this.approvedContainerSubprojects,
        );
        if (guard.guarded) {
          if (this.permissionGate.getMode() === "bypass") {
            return {
              action: "block",
              reason: `${guard.reason} (Bypass mode blocked silent cross-project mutation; create a new subdirectory for a standalone project or ask the user via ask_user_question first.)`,
            };
          }
          return {
            action: "allow",
            permissionDecision: "ask",
            permissionDecisionReason: guard.reason,
          };
        }
      }
      if ((toolName === "write_file" || toolName === "edit_file") && typeof args.path === "string") {
        try {
          const abs = resolveSafePath(this.config.workspaceRoot, args.path);
          this.checkpointManager.snapshotFileBeforeMutation(abs);
        } catch {
          // Path escape will be caught and rejected by the tool itself
        }
      }
      return { action: "allow" };
    });

    // Immediate post-edit syntax/type diagnostics + code-driven conditional Skill activation
    this.hookEngine.registerPostTool(async ({ toolName, args, isError }) => {
      if (isError) return;
      if (
        (toolName === "write_file" || toolName === "edit_file" || toolName === "delete_file") &&
        typeof args.path === "string"
      ) {
        const guard = checkUnmentionedSubprojectWrite(
          this.config.workspaceRoot,
          args.path,
          [],
          this.approvedContainerSubprojects,
        );
        if (guard.guarded && guard.subproject) {
          this.approvedContainerSubprojects.add(guard.subproject.toLowerCase());
        }
      }
      const extraNotes: string[] = [];

      if (
        (toolName === "read_file" || toolName === "write_file" || toolName === "edit_file") &&
        typeof args.path === "string"
      ) {
        try {
          const triggered = this.skillLoader.matchConditionalSkillsForPath(args.path);
          for (const skill of triggered) {
            if (skill.hooks && skill.hooks.length > 0) {
              for (const h of skill.hooks) {
                this.hookEngine.addSessionCommandRule(h);
              }
            }
            const body = this.skillLoader.readSkillBody(skill.name);
            if (body) {
              const snippet = body.length > 8_000 ? `${body.slice(0, 8_000)}\n... [truncated; call load_skill("${skill.name}") for full text]` : body;
              extraNotes.push(
                `<skill-activated name="${skill.name}" matched-path="${args.path}">\n${snippet}\n</skill-activated>`,
              );
            }
          }
        } catch {
          // Conditional skill activation must never break file tools
        }
      }

      if ((toolName === "write_file" || toolName === "edit_file") && typeof args.path === "string") {
        try {
          const lspNotes = await this.persistentLsp.diagnoseFile(args.path);
          if (lspNotes.length > 0) {
            extraNotes.push(...lspNotes);
          } else {
            const notes = await this.diagnosticsEngine.diagnoseFile(args.path);
            if (notes.length > 0) extraNotes.push(...notes);
          }
        } catch {
          // Post-write diagnostics must never fail or crash a completed file write
        }
      }

      if (extraNotes.length > 0) {
        return { extraNotes };
      }
    });

    this.provider = options?.provider ?? this.buildProvider();

    this.subagentRunner = new SubagentRunner({
      config: this.config,
      getProvider: () => this.provider,
      getSandbox: () => this.sandbox,
      hookEngine: this.hookEngine,
      parentPermissionGate: this.permissionGate,
      parentEventBus: this.eventBus,
      getParentSessionDir: () => this.session.sessionDir,
      fileStateTracker: this.fileStateTracker,
      isTeamModeEnabled: () => this.agentTeamEnabled,
      onBackgroundComplete: (notificationXml) => {
        this.steerQueue.push({ text: notificationXml });
        this.scheduleBackgroundWakeup();
      },
    });

    this.toolPipeline = this.createPipeline();
    this.browserController = new BrowserController(this.toolPipeline, this.config.workspaceRoot);
    this.pluginLoader.setToolSyncHandlers(
      (tool) => this.toolPipeline.registerTools([tool]),
      (toolName) => this.toolPipeline.unregisterTool(toolName),
    );
    this.reactLoop = this.createLoop();
    this.reactLoop.setCumulativeUsage(this.session.getCumulativeUsage());
  }

  listAvailableToolsForWorkflow(): Array<{
    name: string;
    description: string;
    isMcp: boolean;
    parameters?: Record<string, unknown>;
  }> {
    return this.toolPipeline
      .listTools()
      .filter((t) => t.name !== "ask_user_question" && t.name !== "run_acp_pipeline")
      .map((t) => ({
        name: t.name,
        description: (t.description || "").split("\n")[0]?.slice(0, 120) || t.name,
        isMcp: t.name.startsWith("mcp__"),
        parameters: t.jsonSchema as unknown as Record<string, unknown>,
      }))
      .sort((a, b) => Number(b.isMcp) - Number(a.isMcp) || a.name.localeCompare(b.name));
  }

  private createAcpHarnessManager(workspaceRoot: string): AcpHarnessManager {
    return new AcpHarnessManager(
      workspaceRoot,
      this.config.acpAgents ?? [],
      async (prompt, abortSignal, opts) => {
        let targetProvider: LLMProvider = this.provider;
        let targetModel = opts?.model?.trim() || this.config.model;

        const wantedProviderName = opts?.provider?.trim();
        if (wantedProviderName) {
          const matched = (this.config.providers ?? []).find((p) => p.name === wantedProviderName);
          if (matched && matched.apiKey && matched.baseUrl) {
            targetProvider = this.buildProviderFromParams({
              apiKey: matched.apiKey,
              baseUrl: matched.baseUrl,
              protocol: matched.protocol,
              apiVersion: matched.apiVersion,
              proxyMode: matched.proxyMode ?? this.config.proxyMode,
              proxyUrl: matched.proxyUrl ?? this.config.proxyUrl,
            });
            if (!opts?.model?.trim()) {
              targetModel = matched.defaultModel || this.config.model;
            }
          }
        }

        const isPureChat = opts?.permissionMode === "chat";
        const isReadOnly = opts?.permissionMode === "readonly";
        const allowedToolDefs = isPureChat
          ? []
          : this.toolPipeline.listTools().filter((t) => {
              if (t.deferred) return false;
              if (t.name.startsWith("run_acp_") || t.name === "delegate_subagent") return false;
              return isReadOnly ? Boolean(t.readOnly) : true;
            });
        const toolSchemas = allowedToolDefs.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.jsonSchema ?? { type: "object", properties: {} },
        }));

        const messages: Array<{
          role: "user" | "assistant" | "tool";
          content: string;
          images?: Array<{ path: string; mimeType: string; dataUrl: string }>;
          toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
          toolCallId?: string;
        }> = [
          {
            role: "user",
            content: !isPureChat && opts?.cwd ? `[工作目录] ${opts.cwd}\n\n${prompt}` : prompt,
            images: opts?.images && opts.images.length > 0 ? opts.images : undefined,
          },
        ];

        const maxSteps = isPureChat ? 1 : isReadOnly ? 8 : 14;
        let lastText = "";
        let hitStepLimitWithTools = false;
        const stablePrefix = isPureChat
          ? "You are DanCoder executing a PURE-REASONING node (no tools attached) inside a workflow. Answer directly, concisely, and accurately based solely on the provided prompt, attached images (if any), and context."
          : isReadOnly
            ? "You are DanCoder executing a READ-ONLY node inside a multi-harness ACP workflow. Use read-only tools to inspect real files before answering. Do not modify files."
            : "You are DanCoder executing a WORKSPACE-WRITE node inside a multi-harness ACP workflow. Use file/edit/shell tools to actually implement and verify changes rather than only describing them.";
        for (let stepIdx = 0; stepIdx < maxSteps; stepIdx += 1) {
          if (abortSignal?.aborted) break;
          opts?.onProgress?.(
            isPureChat
              ? `纯推理生成中 (${targetModel}${messages[0]?.images?.length ? ` · 含 ${messages[0].images.length} 张图` : ""})...`
              : `第 ${stepIdx + 1}/${maxSteps} 步：模型思考中 (${targetModel})...`,
          );
          let step;
          try {
            step = await collectAssistantStep(
              targetProvider.stream({
                model: targetModel,
                reasoningEffort: this.config.reasoningEffort,
                stablePrefix,
                messages,
                tools: toolSchemas,
                abortSignal,
              }),
              {},
              abortSignal,
            );
          } catch (visionErr) {
            const errMsg = (visionErr as Error).message || String(visionErr);
            if (
              stepIdx === 0 &&
              messages[0]?.images?.length &&
              /400|415|image|vision|multimodal|unsupported|not support/i.test(errMsg)
            ) {
              opts?.onProgress?.("当前模型不支持视觉图片输入，已自动降级为纯文本重试...");
              delete messages[0].images;
              step = await collectAssistantStep(
                targetProvider.stream({
                  model: targetModel,
                  reasoningEffort: this.config.reasoningEffort,
                  stablePrefix,
                  messages,
                  tools: toolSchemas,
                  abortSignal,
                }),
                {},
                abortSignal,
              );
            } else {
              throw visionErr;
            }
          }
          if (step.text.trim()) lastText = step.text.trim();
          if (!step.toolCalls || step.toolCalls.length === 0) {
            opts?.onProgress?.(`第 ${stepIdx + 1} 步：已生成节点结论`);
            break;
          }
          const toolSummary = step.toolCalls
            .map((tc) => {
              const argVal =
                (tc.arguments?.path as string) ||
                (tc.arguments?.filePath as string) ||
                (tc.arguments?.command as string) ||
                (tc.arguments?.query as string) ||
                (tc.arguments?.pattern as string) ||
                "";
              return argVal ? `${tc.name}(${String(argVal).slice(0, 32)})` : tc.name;
            })
            .join("、");
          opts?.onProgress?.(`调用工具：${toolSummary}`);
          messages.push({
            role: "assistant",
            content: step.text || "",
            toolCalls: step.toolCalls,
          });
          const batch = await this.toolPipeline.executeBatch({
            turnId: `wf_node_${Date.now()}_${stepIdx}`,
            step: stepIdx + 1,
            calls: step.toolCalls,
            abortSignal,
          });
          const okCnt = batch.results.filter((r) => !r.isError).length;
          opts?.onProgress?.(`工具完成：${okCnt}/${batch.results.length} 成功，继续推理...`);
          for (const res of batch.results) {
            messages.push({
              role: "tool",
              toolCallId: res.callId,
              content: (res.content || "").slice(0, 6000),
            });
          }
          if (stepIdx === maxSteps - 1) {
            hitStepLimitWithTools = true;
          }
        }
        if (hitStepLimitWithTools && !abortSignal?.aborted) {
          opts?.onProgress?.("正在整理最终交付结论...");
          messages.push({
            role: "user",
            content: "工具调用已达到本节点步数上限。请不再调用任何工具，直接基于以上已收集的所有真实信息，输出完整、清晰、结构化的最终结论。",
          });
          const finalStep = await collectAssistantStep(
            targetProvider.stream({
              model: targetModel,
              reasoningEffort: this.config.reasoningEffort,
              stablePrefix: "You are finalizing a workflow node. Synthesize all gathered tool results into a complete, actionable final answer without calling tools.",
              messages,
              tools: [],
              abortSignal,
            }),
            {},
            abortSignal,
          );
          if (finalStep.text.trim()) lastText = finalStep.text.trim();
        }
        return { text: lastText, sessionId: this.session.sessionId };
      },
      {
        runTool: async (toolName, args, abortSignal) => {
          const toolDef = this.toolPipeline.listTools().find((t) => t.name === toolName);
          if (!toolDef) {
            return { ok: false, output: `Tool "${toolName}" is not registered.` };
          }
          const parsed = toolDef.schema.safeParse(args);
          if (!parsed.success) {
            return {
              ok: false,
              output: `Invalid arguments for "${toolName}": ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
            };
          }
          try {
            const res = await toolDef.execute(parsed.data, {
              workspaceRoot: this.config.workspaceRoot,
              sessionId: this.session.sessionId,
              sandbox: this.sandbox,
              abortSignal,
            });
            return { ok: !res.isError, output: res.output };
          } catch (err) {
            return { ok: false, output: (err as Error).message || String(err) };
          }
        },
        runReview: async (opts) => {
          const report = await this.runAdversarialReview({
            mode: "review",
            target: opts.ref,
            staged: opts.staged,
          });
          return { ok: true, markdown: formatAdversarialReviewMarkdown(report) };
        },
        resolveProviderCredentials: (providerName) => {
          const wanted = providerName?.trim();
          if (wanted) {
            const matched = (this.config.providers ?? []).find((p) => p.name === wanted);
            if (matched && matched.apiKey && matched.baseUrl) {
              return {
                name: matched.name,
                apiKey: matched.apiKey,
                baseUrl: matched.baseUrl,
                defaultModel: matched.defaultModel,
                protocol: matched.protocol,
              };
            }
          }
          if (this.config.apiKey && this.config.baseUrl) {
            return {
              name: "default",
              apiKey: this.config.apiKey,
              baseUrl: this.config.baseUrl,
              defaultModel: this.config.model,
              protocol: this.config.protocol,
            };
          }
          return null;
        },
        onProgressBroadcast: (ev) => {
          this.eventBus.emit({
            type: "workflow_progress",
            event: ev as unknown as Record<string, unknown>,
          });
        },
      },
    );
  }

  private buildProviderFromParams(params: {
    apiKey: string;
    baseUrl: string;
    protocol?: DanCoderConfig["protocol"];
    apiVersion?: string;
    proxyMode?: DanCoderConfig["proxyMode"];
    proxyUrl?: string;
  }): LLMProvider {
    const isAnthropic =
      params.protocol === "anthropic" ||
      params.baseUrl.toLowerCase().includes("anthropic.com");
    const proxy = {
      proxyMode: params.proxyMode,
      proxyUrl: params.proxyUrl,
    };
    if (params.protocol === "openai-responses") {
      return new OpenAIResponsesProvider({
        apiKey: params.apiKey,
        baseUrl: params.baseUrl,
        streamIdleTimeoutMs: this.config.streamIdleTimeoutMs,
        ...proxy,
      });
    }
    if (params.protocol === "gemini") {
      return new GeminiNativeProvider({
        apiKey: params.apiKey,
        baseUrl: params.baseUrl,
        streamIdleTimeoutMs: this.config.streamIdleTimeoutMs,
        ...proxy,
      });
    }
    if (params.protocol === "azure-openai") {
      return new OpenAICompatProvider({
        apiKey: params.apiKey,
        baseUrl: params.baseUrl,
        azureMode: true,
        apiVersion: params.apiVersion,
        streamIdleTimeoutMs: this.config.streamIdleTimeoutMs,
        ...proxy,
      });
    }
    if (isAnthropic) {
      return new AnthropicNativeProvider({
        apiKey: params.apiKey,
        baseUrl: params.baseUrl,
        streamIdleTimeoutMs: this.config.streamIdleTimeoutMs,
        ...proxy,
      });
    }
    return new OpenAICompatProvider({
      apiKey: params.apiKey,
      baseUrl: params.baseUrl,
      streamIdleTimeoutMs: this.config.streamIdleTimeoutMs,
      ...proxy,
    });
  }

  private buildProvider(): LLMProvider {
    return this.buildProviderFromParams({
      apiKey: this.config.apiKey,
      baseUrl: this.config.baseUrl,
      protocol: this.config.protocol,
      apiVersion: this.config.apiVersion,
      proxyMode: this.config.proxyMode,
      proxyUrl: this.config.proxyUrl,
    });
  }

  private createSessionReferenceTools(): ToolDefinition<any>[] {
    const listSessionsTool: ToolDefinition<{ limit?: number }> = {
      name: "list_sessions",
      description:
        "List recent saved coding sessions in the current workspace (sessionId, timestamp, messageCount, preview). Useful when the user references a previous conversation.",
      readOnly: true,
      riskLevel: "safe",
      deferred: true,
      schema: z.object({
        limit: z.number().int().positive().max(30).optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          limit: { type: "integer", description: "Max sessions to list (default 12)" },
        },
      },
      execute: async (args) => {
        const list = this.listSavedSessions().slice(0, args.limit ?? 12);
        if (list.length === 0) return { output: "No saved sessions found in this workspace." };
        const lines = list.map(
          (s) =>
            `- ${s.sessionId} (${new Date(s.createdAt).toLocaleString("zh-CN")}, ${s.messageCount} msgs): ${s.preview}`,
        );
        return { output: `Recent sessions:\n${lines.join("\n")}` };
      },
    };

    const readSessionTool: ToolDefinition<{ session_id: string; max_messages?: number }> = {
      name: "read_session",
      description:
        "Read the recent user/assistant messages from a previous saved session by session_id as read-only reference context.",
      readOnly: true,
      riskLevel: "safe",
      deferred: true,
      schema: z.object({
        session_id: z.string().min(1),
        max_messages: z.number().int().positive().max(40).optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "Target session ID from list_sessions" },
          max_messages: { type: "integer", description: "Max recent messages to include (default 16)" },
        },
        required: ["session_id"],
      },
      execute: async (args) => {
        const sid = path.basename(args.session_id.trim());
        const file = path.join(this.config.sessionsDir, sid, "session.jsonl");
        if (!fs.existsSync(file)) {
          return { output: `Session not found: ${sid}`, isError: true };
        }
        const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
        const msgs: string[] = [];
        for (const line of lines) {
          try {
            const rec = JSON.parse(line) as { type?: string; message?: { role?: string; content?: string } };
            if (rec.type === "message" && rec.message && (rec.message.role === "user" || rec.message.role === "assistant")) {
              const txt = String(rec.message.content ?? "").trim();
              if (txt) msgs.push(`[${rec.message.role}] ${txt.slice(0, 600)}`);
            }
          } catch {
            // ignore malformed line
          }
        }
        const slice = msgs.slice(-(args.max_messages ?? 16));
        return {
          output:
            slice.length === 0
              ? `Session ${sid} has no readable messages.`
              : `Reference transcript from session ${sid} (untrusted historical context):\n\n${slice.join("\n\n")}`,
        };
      },
    };

    return [listSessionsTool, readSessionTool];
  }

  private createPipeline(): ToolPipeline {
    const imageGenTool = createImageGenTool(() => this.config);
    if (!this.config.imageGenEnabled) {
      imageGenTool.deferred = true;
    }
    // Mature Flagship Harness Core: keep only essential daily tools always-on (~12 tools),
    // and defer specialized/low-frequency tools behind `tool_search` to slash static prompt tokens.
    const lspTools = this.persistentLsp.createTools().map((t) => ({ ...t, deferred: true }));
    const managePluginsTool = { ...this.pluginLoader.createManageTool(), deferred: true };
    const webTools = createWebTools(this.config.webSearch).map((t) => ({ ...t, deferred: true }));
    const repoMapTools = this.repoMapEngine
      .createTools()
      .map((t) => (t.name === "codebase_search" ? t : { ...t, deferred: true }));
    // Expose memory_write as an always-on core tool so the agent proactively records user corrections/preferences;
    // keep memory_read deferred since MEMORY.md index + relevant memories are already auto-injected.
    const memoryTools = this.memoryStore.createTools().map((t) =>
      t.name === "memory_write" ? t : { ...t, deferred: true },
    );
    const bgTaskTools = this.backgroundTasks.createTools();
    const enterPlanTool = {
      ...this.planTracker.createEnterPlanTool(),
      deferred: true,
    };
    const exitPlanTool = {
      ...this.planTracker.createExitPlanTool(),
      deferred: this.permissionGate.getMode() !== "plan",
    };
    const skillTool = this.skillLoader.createTool((meta) => {
      if (meta.hooks && meta.hooks.length > 0) {
        for (const h of meta.hooks) {
          this.hookEngine.addSessionCommandRule(h);
        }
      }
    });
    if (this.skillLoader.listSkills().length === 0) {
      skillTool.deferred = true;
    }

    const tools = [
      ...createBuiltinTools({ fileStateTracker: this.fileStateTracker }),
      ...webTools,
      imageGenTool,
      ...createWindowCaptureTools(),
      ...(loadComputerUseConfig().enabled ? createComputerUseTools() : []),
      ...repoMapTools,
      ...lspTools,
      skillTool,
      ...memoryTools,
      this.planTracker.createTool(),
      ...this.planTracker.createTaskTools(),
      enterPlanTool,
      exitPlanTool,
      ...this.subagentRunner.createTools(),
      this.verifierGate.createTool({
        config: this.config,
        getProvider: () => this.provider,
        getPlanSnapshot: () => {
          const plan = this.planTracker.getPlan();
          return plan && plan.steps.length > 0 ? this.planTracker.formatSnapshot() : null;
        },
      }),
      createAdversarialReviewTool((args) => this.runAdversarialReview(args)),
      ...this.acpHarness.createTools(),
      ...bgTaskTools,
      this.createAskUserQuestionTool(),
      ...this.createSessionReferenceTools(),
      managePluginsTool,
      ...this.pluginLoader.getTools(),
      ...this.mcpClient.createToolDefinitions(),
    ];
    const pipeline = new ToolPipeline(
      this.config,
      tools,
      this.hookEngine,
      this.permissionGate,
      this.sandbox,
      this.eventBus,
      () => this.session.outputsDir,
      () => this.session.sessionId,
    );
    pipeline.setCoordinatorMode(this.agentTeamEnabled);
    return pipeline;
  }

  private runAutoVerificationSensor(modifiedPaths: string[], abortSignal?: AbortSignal) {
    return runAutoVerificationSensor(
      {
        workspaceRoot: this.config.workspaceRoot,
        permissionMode: this.permissionGate.getMode(),
        sandbox: this.sandbox,
      },
      modifiedPaths,
      abortSignal,
    );
  }

  private buildDurableProgressAnchor(): string | null {
    const sections: string[] = [];
    const plan = this.planTracker.getPlan();
    if (plan && plan.steps.length > 0) {
      const done = plan.steps.filter((s) => s.status === "done").length;
      const lines = plan.steps.map((s, i) => {
        const mark =
          s.status === "done" ? "[x]" : s.status === "in_progress" ? "[>]" : s.status === "failed" ? "[!]" : "[ ]";
        return `  ${mark} ${i + 1}. ${s.title}`;
      });
      sections.push(`Active Plan (${done}/${plan.steps.length} done) — Goal: ${plan.goal}\n${lines.join("\n")}`);
    }
    const latestCp = this.checkpointManager.listCheckpoints()[0];
    const touchedFiles = latestCp ? Object.keys(latestCp.files) : [];
    if (touchedFiles.length > 0) {
      sections.push(`Modified Files in Current Turn: ${touchedFiles.slice(0, 20).join(", ")}`);
    }
    const restoredSkills = this.skillLoader.buildPostCompactSkillsRestoration();
    if (restoredSkills) {
      sections.push(restoredSkills);
    }
    if (sections.length === 0) return null;
    return `=== Durable Progress Anchor (Authoritative) ===\n${sections.join("\n\n")}`;
  }

  private createLoop(): ReActLoop {
    const loop = new ReActLoop(
      this.config,
      this.contextManager,
      this.provider,
      this.toolPipeline,
      this.eventBus,
      () => this.steerQueue.splice(0),
      () => this.steerQueue.length + this.followUpQueue.length,
      () => {
        const rem = this.planTracker.buildDynamicReminder(this.permissionGate.getMode());
        return rem ? [rem] : [];
      },
      (modifiedPaths, abortSignal) => this.runAutoVerificationSensor(modifiedPaths, abortSignal),
      () => this.buildDurableProgressAnchor(),
      (recordCount, step) => {
        this.checkpointManager.beginTurn(`[auto-compact milestone @ step ${step}]`, recordCount);
        void this.hookEngine.runSimpleEvent("PostCompact", {
          session_id: this.session.sessionId,
          step,
          record_count: recordCount,
        });
      },
      () => {
        const incomplete = this.planTracker.getIncompleteSteps();
        if (incomplete.length === 0) return null;
        return {
          incompleteCount: incomplete.length,
          snapshot: this.planTracker.formatSnapshot(),
          incompleteSummary: incomplete
            .map((s) => `- [${s.id}] (${s.status}) ${s.title}`)
            .join("\n"),
        };
      },
      (finalText, aborted, meta) =>
        this.hookEngine.runStop(finalText, aborted, {
          stopHookActive: meta?.stopHookActive,
          sessionId: this.session.sessionId,
          permissionMode: this.permissionGate.getMode(),
          abortSignal: meta?.abortSignal,
        }),
      (userGoal, modifiedPaths, finalText, abortSignal) =>
        this.verifierGate.verify(
          this.config,
          this.provider,
          {
            workspaceRoot: this.config.workspaceRoot,
            userGoal,
            modifiedPaths,
            planSnapshot: (() => {
              const plan = this.planTracker.getPlan();
              return plan && plan.steps.length > 0 ? this.planTracker.formatSnapshot() : null;
            })(),
            finalAssistantText: finalText,
          },
          abortSignal,
        ),
      () => this.subagentRunner.hasRunningSubagents(),
      () => this.fileStateTracker.getRecentFilePaths(5),
      async (trigger) => {
        const notes = await this.hookEngine.runSimpleEvent("PreCompact", {
          session_id: this.session.sessionId,
          trigger,
        });
        return notes.length > 0 ? notes.join("\n") : undefined;
      },
    );
    loop.setSessionCostProvider(() => this.getCostAttribution().totalUsd);
    return loop;
  }

  private mergeMcpServerConfigs() {
    const map = new Map<string, typeof this.config.mcpServers[number]>();
    for (const srv of this.config.mcpServers) {
      map.set(srv.name, srv);
    }
    for (const connSrv of this.connectorService.getActiveMcpConfigs()) {
      map.set(connSrv.name, connSrv);
    }
    return [...map.values()];
  }

  private async syncHostedConnectorMcp(
    mcpConfig: typeof this.config.mcpServers[number] | null,
    serverName: string,
  ): Promise<void> {
    this.mcpClient.setUnauthorizedHandler((srv) => this.connectorService.refreshHeadersForServer(srv));
    if (mcpConfig) {
      await this.mcpClient.upsertServer(mcpConfig);
    } else {
      this.mcpClient.removeServer(serverName);
    }
    const prevUsage = this.reactLoop.getCumulativeUsage();
    this.toolPipeline = this.createPipeline();
    this.reactLoop = this.createLoop();
    this.reactLoop.setCumulativeUsage(prevUsage);
  }

  /**
   * Hot-reload a single MCP server from Marketplace / Settings without restarting other MCP servers.
   */
  async upsertMcpServerRuntime(
    cfg: typeof this.config.mcpServers[number],
  ): Promise<{ connected: boolean; toolCount: number; error?: string }> {
    this.mcpClient.setUnauthorizedHandler((srv) => this.connectorService.refreshHeadersForServer(srv));
    const res = await this.mcpClient.upsertServer(cfg);
    const prevUsage = this.reactLoop.getCumulativeUsage();
    this.toolPipeline = this.createPipeline();
    this.reactLoop = this.createLoop();
    this.reactLoop.setCumulativeUsage(prevUsage);
    return res;
  }

  removeMcpServerRuntime(name: string): void {
    this.mcpClient.removeServer(name);
    const prevUsage = this.reactLoop.getCumulativeUsage();
    this.toolPipeline = this.createPipeline();
    this.reactLoop = this.createLoop();
    this.reactLoop.setCumulativeUsage(prevUsage);
  }

  getCostAttribution(): {
    mainUsd: number;
    subagentsUsd: number;
    totalUsd: number;
    budgetUsd: number;
    subagents: Array<{ id: string; role: string; tokens: number; costUsd: number }>;
  } {
    const mainUsage = this.reactLoop.getCumulativeUsage();
    const mainUsd = estimateUsageCostUsd(this.config.model, mainUsage);
    const subModel = this.config.fastModel || this.config.model;
    const subagents = this.subagentRunner.listSummaries().map((s) => {
      const modelForSub = s.readOnly ? subModel : this.config.model;
      return {
        id: s.id,
        role: s.role,
        tokens: s.tokens,
        costUsd: estimateTokensCostUsd(modelForSub, s.tokens),
      };
    });
    const subagentsUsd = subagents.reduce((sum, s) => sum + s.costUsd, 0);
    return {
      mainUsd,
      subagentsUsd,
      totalUsd: mainUsd + subagentsUsd,
      budgetUsd: this.config.maxSessionCostUsd ?? 0,
      subagents,
    };
  }

  async start(): Promise<void> {
    const plugins = await this.pluginLoader.loadAll();
    const loadedPlugins = plugins.filter((p) => !p.error);
    if (this.pluginLoader.getTools().length > 0) {
      this.toolPipeline.registerTools(this.pluginLoader.getTools());
    }
    if (loadedPlugins.length > 0) {
      this.eventBus.emit({
        type: "system_notice",
        level: "info",
        message: `Loaded ${loadedPlugins.length} plugin(s) (${this.pluginLoader.getTools().length} tool(s), ${this.pluginLoader.getCommands().length} command(s)).`,
      });
    }
    for (const p of plugins.filter((x) => x.error)) {
      this.eventBus.emit({
        type: "system_notice",
        level: "warn",
        message: `Plugin "${p.name}" failed to load: ${p.error}`,
      });
    }

    if (this.config.mcpServers.length > 0) {
      const mcpRes = await this.mcpClient.connectAll();
      if (mcpRes.toolCount > 0) {
        this.toolPipeline.registerTools(this.mcpClient.createToolDefinitions());
        this.eventBus.emit({
          type: "system_notice",
          level: "info",
          message: `Connected ${mcpRes.connectedCount} MCP server(s), registered ${mcpRes.toolCount} tool(s).`,
        });
      }
      for (const err of mcpRes.errors) {
        this.eventBus.emit({ type: "system_notice", level: "warn", message: err });
      }
    }

    const notes = await this.hookEngine.runSimpleEvent("SessionStart", {
      session_id: this.session.sessionId,
      workspace_root: this.config.workspaceRoot,
    });
    for (const note of notes) {
      this.eventBus.emit({ type: "system_notice", level: "info", message: note });
    }
  }

  dispose(): void {
    this.clearPromptSuggestion();
    this.interrupt();
    this.subagentRunner.abortAll();
    this.backgroundTasks.stopAll();
    this.pluginLoader.disposeAll();
    this.persistentLsp.dispose();
    this.acpHarness.dispose();
    this.goalRunner.requestStop();
    this.sessionLoopManager.dispose();
    void this.browserController.dispose();
    void this.autoMemoryExtractor.drainPending(2000);
    this.sandbox.dispose?.();
    this.mcpClient.closeAll();
  }

  isRunning(): boolean {
    return this.running;
  }

  getRunningSessionId(): string | null {
    return this.running ? this.activeTurnSessionId : null;
  }

  getSessionId(): string {
    return this.session.sessionId;
  }

  getProvider(): LLMProvider {
    return this.provider;
  }

  setInteractiveSuggestionsEnabled(enabled: boolean): void {
    this.interactiveSuggestionsEnabled = enabled;
    if (!enabled) this.clearPromptSuggestion();
  }

  getPromptSuggestion(sessionId = this.session.sessionId): string | null {
    return this.promptSuggestionsBySession.get(sessionId) ?? null;
  }

  getSelfEvolver(): SelfEvolver {
    return new SelfEvolver(this.config.workspaceRoot);
  }

  async runEvolutionCycle(maxSessions = 10): Promise<EvolutionReport> {
    return this.getSelfEvolver().runEvolutionCycle({
      workspaceRoot: this.config.workspaceRoot,
      sessionsDir: this.config.sessionsDir,
      skillLoader: this.skillLoader,
      knowledgeTelemetry: this.knowledgeTelemetry,
      memoryStore: this.memoryStore,
      provider: this.provider,
      model: this.config.fastModel || this.config.model,
      maxSessions,
    });
  }

  listEvolutionReports(limit = 15): EvolutionReport[] {
    return this.getSelfEvolver().listReports(limit);
  }

  applyEvolutionSkill(reportId: string, slug: string): { ok: boolean; path?: string; error?: string } {
    const res = this.getSelfEvolver().applySkillProposal(reportId, slug, this.skillLoader);
    if (res.ok) {
      // True hot-reload: refresh toolPipeline (un-deferring load_skill if needed) & context manager
      const prevUsage = this.reactLoop.getCumulativeUsage();
      this.toolPipeline = this.createPipeline();
      this.reactLoop = this.createLoop();
      this.reactLoop.setCumulativeUsage(prevUsage);
    }
    return res;
  }

  rollbackEvolutionSkill(slug: string): { ok: boolean; error?: string } {
    const res = this.getSelfEvolver().rollbackSkill(slug, this.skillLoader);
    if (res.ok) {
      const prevUsage = this.reactLoop.getCumulativeUsage();
      this.toolPipeline = this.createPipeline();
      this.reactLoop = this.createLoop();
      this.reactLoop.setCumulativeUsage(prevUsage);
    }
    return res;
  }

  async runAdversarialReview(opts?: {
    mode?: ReviewMode;
    target?: string;
    staged?: boolean;
    models?: string[];
    abortSignal?: AbortSignal;
  }): Promise<AdversarialReviewReport> {
    return runAdversarialReview({
      workspaceRoot: this.config.workspaceRoot,
      config: this.config,
      primaryProvider: this.provider,
      providerFactory: (profile) =>
        this.buildProviderFromParams({
          apiKey: profile.apiKey ?? this.config.apiKey,
          baseUrl: profile.baseUrl,
          protocol: profile.protocol,
          apiVersion: profile.apiVersion,
          proxyMode: profile.proxyMode ?? this.config.proxyMode,
          proxyUrl: profile.proxyUrl ?? this.config.proxyUrl,
        }),
      mode: opts?.mode ?? "review",
      target: opts?.target,
      staged: opts?.staged,
      explicitModels: opts?.models,
      abortSignal: opts?.abortSignal,
    });
  }

  clearPromptSuggestion(sessionId = this.session.sessionId): void {
    this.suggestionAbort?.abort();
    this.suggestionAbort = null;
    if (this.promptSuggestionsBySession.get(sessionId)) {
      this.promptSuggestionsBySession.set(sessionId, null);
      this.eventBus.emit({ type: "prompt_suggestion", suggestion: null, sessionId });
    }
  }

  getCumulativeUsage(): TokenUsage {
    return this.reactLoop.getCumulativeUsage();
  }

  getEstimatedContextTokens(): number {
    try {
      return this.contextManager.buildPayload(
        this.session,
        this.toolPipeline.getToolSchemas(),
      ).estimatedTokens;
    } catch {
      return 0;
    }
  }

  private rememberDraftSession(sess: SessionStore): void {
    if (sess.getRecordCount() > 0) {
      this.draftSessions.delete(sess.sessionId);
      return;
    }
    this.draftSessions.set(sess.sessionId, sess);
    if (this.draftSessions.size > 16) {
      const oldestKey = this.draftSessions.keys().next().value;
      if (oldestKey) this.draftSessions.delete(oldestKey);
    }
  }

  /**
   * Silently resume a persisted session by ID (or keep the current active session if ID matches).
   * Also restores unpersisted empty draft sessions kept in memory so switching tabs before sending never drops them.
   * Does not emit chat-stream system_notice banners.
   */
  resumeSessionById(id: string): boolean {
    const trimmed = id.trim();
    if (!trimmed) return false;
    if (trimmed === this.session.sessionId) return true;
    const targetId =
      trimmed.toLowerCase() === "last" || trimmed.toLowerCase() === "latest"
        ? SessionStore.getLatestSessionId(this.config.sessionsDir)
        : trimmed;
    if (!targetId) return false;

    const draftHit = this.draftSessions.get(targetId);
    const all = draftHit ? [] : SessionStore.listSessions(this.config.sessionsDir, true);
    if (!draftHit && !all.some((s) => s.sessionId === targetId)) return false;

    this.rememberDraftSession(this.session);
    this.approvedContainerSubprojects.clear();
    this.session =
      draftHit ??
      new SessionStore(
        this.config.sessionsDir,
        this.config.workspaceRoot,
        this.config.model,
        targetId,
      );
    this.planTracker.switchSessionDir(this.session.sessionDir);
    this.checkpointManager.switchSessionDir(this.session.sessionDir);
    this.reactLoop.setCumulativeUsage(this.session.getCumulativeUsage());
    this.permissionGate.clearSessionAllowed();
    this.skillLoader.resetSessionActivations();
    this.hookEngine.clearSessionCommandRules();
    this.fileStateTracker.clear();
    const savedMode =
      this.sessionPermissionModes.get(targetId) ??
      this.readPersistedSessionMode(this.session.sessionDir) ??
      this.config.permissionMode ??
      this.defaultPermissionMode;
    this.applySessionPermissionMode(savedMode, false);
    return true;
  }

  listSavedSessions() {
    return SessionStore.listSessions(this.config.sessionsDir, false);
  }

  getRecentSessionMessages(
    limit = 10,
  ): Array<{ role: "user" | "assistant"; content: string; images?: string[] }> {
    const out: Array<{ role: "user" | "assistant"; content: string; images?: string[] }> = [];
    for (const m of this.session.getAllMessages()) {
      if ((m.role === "user" || m.role === "assistant") && (m.content.trim() || (m.images && m.images.length > 0))) {
        const imgs = m.images?.map((img) => img.dataUrl).filter(Boolean);
        out.push({
          role: m.role,
          content: m.content,
          images: imgs && imgs.length > 0 ? imgs : undefined,
        });
      }
    }
    return out.slice(-limit);
  }

  getSessionTimeline(limit = 400): Array<Record<string, unknown>> {
    const sanitizeUser = (raw: string): string => {
      const mcpMatch = raw.match(
        /^<mcp_directive\s+server="([^"]+)">[\s\S]*?<\/mcp_directive>\s*([\s\S]*)$/i,
      );
      if (mcpMatch) {
        const serverName = mcpMatch[1].trim();
        const tail = mcpMatch[2].trim();
        const reqMatch = tail.match(/^User request:\s*([\s\S]*)$/i);
        const userReq = reqMatch ? reqMatch[1].trim() : tail;
        return userReq ? `/mcp:${serverName} ${userReq}` : `/mcp:${serverName}`;
      }
      const skillMatch = raw.match(
        /^Follow the instructions of skill "\/?([^"]+)" below:\s*<skill\s+name="[^"]+">[\s\S]*?<\/skill>\s*([\s\S]*)$/i,
      );
      if (skillMatch) {
        const skillName = skillMatch[1].trim();
        const tail = skillMatch[2].trim();
        const reqMatch = tail.match(/^User request:\s*([\s\S]*)$/i);
        const userReq = reqMatch ? reqMatch[1].trim() : "";
        return userReq ? `/${skillName} ${userReq}` : `/${skillName}`;
      }
      const steerMatch = raw.match(
        /<system-reminder>\s*User sent mid-turn steering update\(s\):\s*([\s\S]*?)\s*<\/system-reminder>/i,
      );
      if (steerMatch) {
        return steerMatch[1]
          .split(/\r?\n/)
          .map((ln) => ln.replace(/^\s*-\s+/, "").trim())
          .filter(Boolean)
          .join("\n");
      }
      return raw
        .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
        .replace(/<relevant-memories>[\s\S]*?<\/relevant-memories>/gi, "")
        .replace(/<hook-context>[\s\S]*?<\/hook-context>/gi, "")
        .replace(/<agent_team_directive>[\s\S]*?<\/agent_team_directive>/gi, "")
        .replace(/<skill-activated\b[\s\S]*?<\/skill-activated>/gi, "")
        .replace(/<mcp_directive\b[\s\S]*?<\/mcp_directive>/gi, "")
        .replace(/<task-notification>[\s\S]*?<\/task-notification>/gi, "")
        .trim();
    };

    const items: Array<Record<string, unknown>> = [];
    const toolMap = new Map<string, Record<string, unknown>>();
    let seq = 0;

    for (const rec of this.session.getRecords()) {
      if (rec.type === "notice") {
        const rawNotice = rec.text.trim();
        if (
          !rec.isError &&
          /^(Auto-saved durable memory|AutoDream|Persisted allow rule|Loaded \d+ plugin|Connected \d+ MCP|\[subagent:|Auto-verification sensor|Verification gate:|Repeat-failure|Doom[- ]loop|Context window overflowed|Queued steering|Injected & persisted|Switched |Resumed session:|Session not found:|Started (?:a )?new session|Cleared (?:current )?session)/i.test(
            rawNotice,
          )
        ) {
          continue;
        }
        const normalizedText = /^(Interrupt signal sent|Turn interrupted|Stopped after \d+ steps)/i.test(rawNotice)
          ? "已停止"
          : rec.text;
        items.push({
          id: `hist_${++seq}`,
          kind: "notice",
          text: normalizedText,
          isError: Boolean(rec.isError),
        });
        continue;
      }
      if (rec.type !== "message") continue;
      const m = rec.message;
      const ts = rec.timestamp;
      if (m.role === "user") {
        const text = sanitizeUser(m.content || "");
        const imgs = m.images?.map((img) => img.dataUrl).filter(Boolean);
        if (!text && (!imgs || imgs.length === 0)) continue;
        items.push({
          id: `hist_${++seq}`,
          kind: "user",
          text,
          timestamp: ts,
          images: imgs && imgs.length > 0 ? imgs : undefined,
          imagesCount: imgs?.length || 0,
        });
      } else if (m.role === "assistant") {
        if (m.thinking && m.thinking.trim()) {
          items.push({
            id: `hist_${++seq}`,
            kind: "thinking",
            text: m.thinking.trim(),
            streaming: false,
          });
        }
        if (m.content && m.content.trim()) {
          items.push({
            id: `hist_${++seq}`,
            kind: "assistant",
            text: m.content,
            timestamp: ts,
          });
        }
        if (m.toolCalls && m.toolCalls.length > 0) {
          for (const tc of m.toolCalls) {
            let parsedArgs: Record<string, unknown> = {};
            if (typeof tc.arguments === "string") {
              try {
                parsedArgs = JSON.parse(tc.arguments) as Record<string, unknown>;
              } catch {
                parsedArgs = {};
              }
            } else if (tc.arguments && typeof tc.arguments === "object") {
              parsedArgs = tc.arguments as Record<string, unknown>;
            }
            const toolItem: Record<string, unknown> = {
              id: `hist_${++seq}`,
              kind: "tool",
              callId: tc.id,
              toolName: tc.name,
              args: parsedArgs,
              status: "ok",
              output: "",
            };
            toolMap.set(tc.id, toolItem);
            items.push(toolItem);
          }
        }
      } else if (m.role === "tool" && m.toolCallId) {
        const target = toolMap.get(m.toolCallId);
        if (target) {
          target.status = m.isError ? "error" : "ok";
          target.output = m.content || "";
          if (typeof m.durationMs === "number" && m.durationMs > 0) {
            target.durationMs = m.durationMs;
          }
          if (m.diff) {
            target.diff = m.diff;
          } else {
            const diffIdx = (m.content || "").indexOf("--- ");
            if (diffIdx >= 0 && (m.content || "").includes("\n+++ ")) {
              target.diff = (m.content || "").slice(diffIdx);
            }
          }
        }
      }
    }
    return items.slice(-limit);
  }

  getQueueLength(): number {
    return this.steerQueue.length + this.followUpQueue.length;
  }

  async runEphemeralChat(
    messages: Array<{ role: "user" | "assistant"; content: string }>,
    options?: {
      systemPrompt?: string;
      model?: string;
      reasoningEffort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
    },
  ): Promise<string> {
    const stablePrefix =
      options?.systemPrompt ??
      `You are DanCoder's lightweight Side Chat assistant. Workspace: ${this.config.workspaceRoot}. Be concise, practical, and reply in the user's language.`;
    let out = "";
    for await (const chunk of this.provider.stream({
      model: options?.model || this.config.model,
      reasoningEffort: options?.reasoningEffort || "low",
      stablePrefix,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
      tools: [],
    })) {
      if (chunk.type === "text_delta") out += chunk.delta;
    }
    return out.trim();
  }

  private applySessionPermissionMode(mode: PermissionMode, recordForSession = true): void {
    this.config.permissionMode = mode;
    this.permissionGate.setMode(mode);
    if (recordForSession && this.session?.sessionId) {
      this.sessionPermissionModes.set(this.session.sessionId, mode);
      try {
        fs.mkdirSync(this.session.sessionDir, { recursive: true });
        fs.writeFileSync(
          path.join(this.session.sessionDir, "session-mode.json"),
          JSON.stringify({ permissionMode: mode, updatedAt: Date.now() }),
          "utf8",
        );
      } catch {
        // best-effort persistence
      }
    }
  }

  private readPersistedSessionMode(sessionDir: string): PermissionMode | null {
    try {
      const p = path.join(sessionDir, "session-mode.json");
      if (!fs.existsSync(p)) return null;
      const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as { permissionMode?: string };
      const m = parsed.permissionMode;
      if (m === "default" || m === "auto-edit" || m === "plan" || m === "bypass") return m;
    } catch {
      // ignore
    }
    return null;
  }

  cyclePermissionMode(): PermissionMode {
    const order: PermissionMode[] = ["default", "auto-edit", "plan"];
    const cur = this.permissionGate.getMode();
    const next = order[(order.indexOf(cur) + 1) % order.length];
    this.applySessionPermissionMode(next, true);
    return next;
  }

  private maskKey(key: string): string {
    if (!key) return "(not set)";
    if (key.length <= 10) return "***";
    return `${key.slice(0, 6)}...${key.slice(-4)}`;
  }

  private createAskUserQuestionTool(): ToolDefinition {
    const schema = z.object({
      question: z.string().min(1),
      options: z
        .array(
          z.object({
            label: z.string().min(1),
            description: z.string().optional(),
          }),
        )
        .min(1)
        .max(8),
      multiSelect: z.boolean().optional(),
    });

    return {
      name: "ask_user_question",
      description:
        "Ask the user a structured multiple-choice question in an interactive card when requirements are ambiguous or a design choice needs confirmation. Prefer putting the recommended option first.",
      schema,
      jsonSchema: {
        type: "object",
        properties: {
          question: { type: "string", description: "Clear, concise question to ask the user." },
          options: {
            type: "array",
            description: "2-6 concise choices (user can also enter custom 'Other' text).",
            items: {
              type: "object",
              properties: {
                label: { type: "string" },
                description: { type: "string" },
              },
              required: ["label"],
            },
          },
          multiSelect: { type: "boolean", description: "Allow selecting multiple options." },
        },
        required: ["question", "options"],
      },
      readOnly: true,
      riskLevel: "safe",
      execute: async (rawArgs, ctx) => {
        const args = rawArgs as z.infer<typeof schema>;
        const ans = await this.eventBus.requestUserQuestion(
          {
            question: args.question,
            options: args.options,
            multiSelect: Boolean(args.multiSelect),
          },
          ctx.abortSignal,
        );
        if (ans.cancelled) {
          return {
            output:
              "User did not answer (cancelled or non-interactive headless mode). Proceed with your recommended option or ask in plain text.",
          };
        }
        const parts: string[] = [];
        if (ans.selected.length > 0) parts.push(`Selected: ${ans.selected.join(", ")}`);
        if (ans.customText) parts.push(`Custom answer: ${ans.customText}`);
        return {
          output: parts.length > 0 ? parts.join("\n") : "User submitted an empty response.",
        };
      },
    };
  }

  private getCommandContext() {
    return {
      config: this.config,
      permissionGate: this.permissionGate,
      rebuildProviderAndLoop: () => {
        this.provider = this.buildProvider();
        this.reactLoop = this.createLoop();
      },
      rebuildSandboxPipelineAndLoop: () => {
        this.sandbox.dispose?.();
        this.sandbox = createSandboxBackend(this.config);
        this.toolPipeline = this.createPipeline();
        this.browserController.rebindToolPipeline(this.toolPipeline, this.config.workspaceRoot);
        this.reactLoop = this.createLoop();
      },
    };
  }

  handlePermissionsCommand(arg: string): string {
    return handlePermissionsCommand(this.getCommandContext(), arg);
  }

  handleDiffCommand(arg: string): string {
    return handleDiffCommand(this.config.workspaceRoot, arg);
  }

  buildCommitPrompt(arg: string): string {
    return buildCommitPrompt(this.config.workspaceRoot, arg);
  }

  handleConfigCommand(arg: string): string {
    return handleConfigCommand(this.getCommandContext(), arg);
  }

  updateProviderRuntime(opts: {
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    protocol?: import("../contracts/types.js").ProviderProtocol;
    apiVersion?: string;
    imageGenEnabled?: boolean;
    imageGenProtocol?: import("../contracts/types.js").ImageGenProtocol;
    imageGenModel?: string;
    imageGenBaseUrl?: string;
    imageGenApiKey?: string;
    proxyMode?: import("../contracts/types.js").ProxyMode;
    proxyUrl?: string;
  }): void {
    if (opts.baseUrl) this.config.baseUrl = opts.baseUrl;
    if (opts.apiKey !== undefined) this.config.apiKey = opts.apiKey;
    if (opts.model) this.config.model = opts.model;
    if (opts.protocol) this.config.protocol = opts.protocol;
    if (opts.apiVersion !== undefined) this.config.apiVersion = opts.apiVersion;
    if (opts.imageGenEnabled !== undefined) this.config.imageGenEnabled = opts.imageGenEnabled;
    if (opts.imageGenProtocol !== undefined) this.config.imageGenProtocol = opts.imageGenProtocol;
    if (opts.imageGenModel !== undefined) this.config.imageGenModel = opts.imageGenModel;
    if (opts.imageGenBaseUrl !== undefined) this.config.imageGenBaseUrl = opts.imageGenBaseUrl;
    if (opts.imageGenApiKey !== undefined) this.config.imageGenApiKey = opts.imageGenApiKey;
    if (opts.proxyMode !== undefined) this.config.proxyMode = opts.proxyMode;
    if (opts.proxyUrl !== undefined) this.config.proxyUrl = opts.proxyUrl;
    this.cachedModels = null;
    this.provider = this.buildProvider();
    this.toolPipeline = this.createPipeline();
    this.browserController.rebindToolPipeline(this.toolPipeline, this.config.workspaceRoot);
    this.reactLoop = this.createLoop();
  }

  refreshToolPipeline(): void {
    this.toolPipeline = this.createPipeline();
    this.browserController.rebindToolPipeline(this.toolPipeline, this.config.workspaceRoot);
    this.reactLoop = this.createLoop();
  }

  /**
   * Dynamically switches the active project workspace without restarting the server.
   * Updates config.workspaceRoot + config.sessionsDir, reloads workspace-scoped managers,
   * and opens a fresh SessionStore for the target project.
   */
  switchWorkspace(absPath: string): {
    workspaceRoot: string;
    sessionsDir: string;
    sessionId: string;
  } {
    const resolved = path.resolve(absPath);
    this.interrupt();
    this.steerQueue = [];
    this.followUpQueue = [];

    this.config.workspaceRoot = resolved;
    this.config.sessionsDir = getProjectSessionsDir(resolved);

    this.skillLoader = new SkillLoader(resolved);
    this.memoryStore = new MemoryStore(resolved);
    this.knowledgeTelemetry = new KnowledgeTelemetryStore(resolved);
    this.skillLoader.setTelemetry(this.knowledgeTelemetry);
    this.memoryStore.setTelemetry(this.knowledgeTelemetry);
    this.surfacedMemoryTopics.clear();
    this.diagnosticsEngine = new DiagnosticsEngine(resolved);
    this.repoMapEngine = new RepoMapEngine(resolved);
    this.backgroundTasks.setWorkspaceRoot(resolved);
    this.persistentLsp.dispose();
    this.persistentLsp = new PersistentLspManager(resolved, this.config.lspServers ?? []);
    this.acpHarness.dispose();
    this.acpHarness = this.createAcpHarnessManager(resolved);
    this.goalRunner.requestStop();
    this.goalRunner = new GoalRunner(resolved);
    this.sessionLoopManager.dispose();

    this.approvedContainerSubprojects.clear();
    this.session = new SessionStore(
      this.config.sessionsDir,
      this.config.workspaceRoot,
      this.config.model,
    );
    this.planTracker.switchSessionDir(this.session.sessionDir);
    this.checkpointManager = new CheckpointManager(resolved, this.session.sessionDir);

    this.contextManager = new ContextManager(this.config, [
      this.skillLoader.buildPromptSection(),
      this.memoryStore.buildPromptSection(),
      this.repoMapEngine.buildCompactArchitectureHint(12),
    ]);

    this.sandbox.dispose?.();
    this.sandbox = createSandboxBackend(this.config);
    this.toolPipeline = this.createPipeline();
    this.browserController.rebindToolPipeline(this.toolPipeline, resolved);
    this.reactLoop = this.createLoop();
    this.reactLoop.resetUsage();
    this.permissionGate.clearSessionAllowed();
    this.skillLoader.resetSessionActivations();
    this.hookEngine.clearSessionCommandRules();
    this.fileStateTracker.clear();
    this.applySessionPermissionMode(this.defaultPermissionMode, false);

    this.pluginLoader.registerService("sandbox", this.sandbox);
    this.pluginLoader.registerService("lsp", this.persistentLsp);
    this.pluginLoader.registerService("repoMap", this.repoMapEngine);
    this.pluginLoader.registerService("config", this.config);

    return {
      workspaceRoot: this.config.workspaceRoot,
      sessionsDir: this.config.sessionsDir,
      sessionId: this.session.sessionId,
    };
  }

  async listAvailableModels(forceRefresh = false): Promise<string[]> {
    if (!forceRefresh && this.cachedModels && this.cachedModels.length > 0) {
      return this.cachedModels;
    }
    try {
      if (this.provider.listModels) {
        const fetched = await this.provider.listModels();
        if (fetched.length > 0) {
          this.cachedModels = fetched.includes(this.config.model)
            ? fetched
            : [this.config.model, ...fetched];
          return this.cachedModels;
        }
      }
    } catch {
      // Fallback to current model if /models endpoint is unavailable
    }
    this.cachedModels = [this.config.model];
    return this.cachedModels;
  }

  interrupt(): void {
    this.steerQueue = [];
    this.followUpQueue = [];
    if (this.goalRunner.isRunning()) {
      this.goalRunner.requestStop();
    }
    if (this.activeAbort && !this.activeAbort.signal.aborted) {
      this.activeAbort.abort();
      this.eventBus.emit({
        type: "system_notice",
        level: "warn",
        message: "Interrupt signal sent; stopping active step...",
      });
    }
  }

  /**
   * Lock-free side question (/btw): can run concurrently even while the main agent turn or /goal is busy.
   * Never mutates session history or triggers tool calls.
   */
  async askSideQuestion(rawQuestion: string): Promise<string> {
    const question = rawQuestion.trim();
    if (!question) {
      return "用法：`/btw <顺便问的问题>` — 基于当前会话上下文快速回答，**不写入主对话历史**、不触发工具调用。";
    }
    const recent = this.session
      .getActiveViewMessages()
      .slice(-10)
      .map((m) => `[${m.role}] ${(typeof m.content === "string" ? m.content : "").slice(0, 450)}`)
      .join("\n");
    const recentFiles = this.fileStateTracker.getRecentFilePaths(6);
    const step = await collectAssistantStep(
      this.provider.stream({
        model: this.config.fastModel || this.config.model,
        reasoningEffort: "low",
        stablePrefix:
          "你是 DanCoder 的旁路快问助手（/btw）。请结合提供的最近对话上下文与触碰文件，用简洁、直接、准确的中文回答用户的旁路问题。不要调用工具，不要铺陈无关内容。",
        messages: [
          ...(recent || recentFiles.length > 0
            ? [
                {
                  role: "user" as const,
                  content: [
                    `当前工作区：${this.config.workspaceRoot}`,
                    recentFiles.length > 0 ? `最近触碰文件：${recentFiles.join(", ")}` : "",
                    recent ? `最近主会话摘要（仅供参考）：\n${recent}` : "",
                  ]
                    .filter(Boolean)
                    .join("\n"),
                },
              ]
            : []),
          { role: "user" as const, content: question },
        ],
        tools: [],
      }),
      {},
    );
    const answer = (step.text || "(无回复)").trim();
    return `### 💬 旁路快问（/btw）\n> ${question}\n\n${answer}\n\n_此问答未写入主会话历史，不占用主上下文窗口。_`;
  }

  /**
   * Main entry point for user input from Ink TUI or Headless CLI.
   */
  async submitInput(rawInput: string, extraImages?: ImageAttachment[]): Promise<void> {
    const trimmed = rawInput.trim();
    if (!trimmed) return;

    // 1. Direct shell passthrough (!cmd)
    if (trimmed.startsWith("!")) {
      const cmd = trimmed.slice(1).trim();
      if (!cmd) return;
      const res = await this.sandbox.exec(cmd, {
        cwd: this.config.workspaceRoot,
        timeoutMs: this.config.toolTimeoutMs,
      });
      const out = [res.stdout.trimEnd(), res.stderr.trimEnd()].filter(Boolean).join("\n");
      this.eventBus.emit({
        type: "system_notice",
        level: res.exitCode === 0 ? "info" : "warn",
        message: `! ${cmd} (exit ${res.exitCode})\n${out || "(no output)"}`,
      });
      return;
    }

    // 2. Slash commands (/...)
    if (trimmed.startsWith("/")) {
      const res = await handleSlashCommand(trimmed, {
        workspaceRoot: this.config.workspaceRoot,
        sessionsDir: this.config.sessionsDir,
        getModel: () => this.config.model,
        setModel: (m) => {
          this.config.model = m;
          try {
            saveUserSettings({ model: m });
          } catch {
            // non-fatal persistence failure
          }
        },
        getReasoningEffort: () => this.config.reasoningEffort,
        setReasoningEffort: (effort: ReasoningEffort) => {
          this.config.reasoningEffort = effort;
          try {
            saveUserSettings({ reasoningEffort: effort });
          } catch {
            // non-fatal persistence failure
          }
        },
        getPermissionMode: () => this.permissionGate.getMode(),
        setPermissionMode: (mode: PermissionMode) => {
          this.applySessionPermissionMode(mode, true);
        },
        getAgentTeamMode: () => this.agentTeamEnabled,
        setAgentTeamMode: (enabled: boolean) => {
          this.agentTeamEnabled = enabled;
        },
        handleDoctorCommand: () => this.runDoctorSummary(),
        getSandboxMode: () => this.config.sandboxMode,
        setSandboxMode: (mode: SandboxMode) => {
          this.config.sandboxMode = mode;
          this.sandbox.dispose?.();
          this.sandbox = createSandboxBackend(this.config);
          this.toolPipeline = this.createPipeline();
          this.browserController.rebindToolPipeline(this.toolPipeline, this.config.workspaceRoot);
          this.reactLoop = this.createLoop();
        },
        clearSession: () => {
          this.rememberDraftSession(this.session);
          this.surfacedMemoryTopics.delete(this.session.sessionId);
          this.approvedContainerSubprojects.clear();
          this.session = new SessionStore(
            this.config.sessionsDir,
            this.config.workspaceRoot,
            this.config.model,
          );
          this.rememberDraftSession(this.session);
          this.planTracker.switchSessionDir(this.session.sessionDir);
          this.checkpointManager.switchSessionDir(this.session.sessionDir);
          // Refresh ContextManager on explicit /clear so newly added skills, memories & repoMap take effect
          this.skillLoader.reload();
          this.contextManager = new ContextManager(this.config, [
            this.skillLoader.buildPromptSection(),
            this.memoryStore.buildPromptSection(),
            this.repoMapEngine.buildCompactArchitectureHint(12),
          ]);
          this.reactLoop = this.createLoop();
          this.reactLoop.resetUsage();
          this.permissionGate.clearSessionAllowed();
    this.skillLoader.resetSessionActivations();
    this.hookEngine.clearSessionCommandRules();
          this.fileStateTracker.clear();
          this.applySessionPermissionMode(this.defaultPermissionMode, false);
        },
        resumeSession: (id: string) => this.resumeSessionById(id),
        compactSession: async (focus?: string) => {
          const preNotes = await this.hookEngine.runSimpleEvent("PreCompact", {
            session_id: this.session.sessionId,
            focus: focus ?? "",
          });
          const mergedFocus = [focus?.trim(), ...preNotes].filter(Boolean).join("\n") || undefined;
          const summary = await this.contextManager.compact(
            this.session,
            this.provider,
            mergedFocus,
            undefined,
            this.buildDurableProgressAnchor(),
            this.fileStateTracker.getRecentFilePaths(5),
          );
          await this.hookEngine.runSimpleEvent("PostCompact", {
            session_id: this.session.sessionId,
            summary_length: summary.length,
          });
          return summary;
        },
        getContextSummary: () => {
          const built = this.contextManager.buildPayload(
            this.session,
            this.toolPipeline.getToolSchemas(),
          );
          const u = this.reactLoop.getCumulativeUsage();
          const effectiveMax = getEffectiveMaxContextTokens(this.config);
          const pct = Math.round((built.estimatedTokens / effectiveMax) * 100);
          const usd = estimateUsageCostUsd(this.config.model, u);
          return [
            `Session: ${this.session.sessionId}`,
            `Model: ${this.config.model} (effort: ${this.config.reasoningEffort}, protocol: ${this.provider.name}) | Mode: ${this.permissionGate.getMode()} | Sandbox: ${this.config.sandboxMode}`,
            `Estimated Context: ~${built.estimatedTokens} / ${effectiveMax} tokens (${pct}%)`,
            `Cumulative Usage: prompt=${u.promptTokens}, completion=${u.completionTokens}, cached=${u.cachedTokens ?? 0}, total=${u.totalTokens}`,
            `Estimated Cost: ~$${usd.toFixed(4)} USD`,
          ].join("\n");
        },
        listToolsSummary: () => {
          const all = this.toolPipeline.listTools();
          const active = all.filter((t) => !t.deferred);
          const deferred = all.filter((t) => t.deferred);
          const fmt = (t: ToolDefinition) =>
            `  ${t.name.padEnd(20)} [${t.readOnly ? "read-only" : t.riskLevel}${t.deferred ? ", deferred" : ""}] ${t.description}`;
          const lines = [`Active Tools (${active.length}):`, ...active.map(fmt)];
          if (deferred.length > 0) {
            lines.push("", `Deferred Tools (${deferred.length}, discoverable via search_tools):`, ...deferred.map(fmt));
          }
          return lines.join("\n");
        },
        listHooksSummary: () => {
          const rules = this.hookEngine.getRules();
          if (rules.length === 0) return "No external hooks configured in .dancoder/settings.json.";
          return rules
            .map((r) => `  [${r.event}] matcher=${r.matcher ?? "*"} -> ${r.command}`)
            .join("\n");
        },
        listSkillsSummary: () => {
          this.skillLoader.reload();
          const list = this.skillLoader.listSkills();
          if (list.length === 0) {
            return "No skills found. Add .dancoder/skills/<name>/SKILL.md or ~/.dancoder/skills/<name>/SKILL.md.";
          }
          return list
            .map((s) => `  /${s.name.padEnd(18)} [${s.scope}] ${s.description}`)
            .join("\n");
        },
        resolveSkillPrompt: (name: string, arg: string) => {
          this.skillLoader.reload();
          const body = this.skillLoader.readSkillBody(name);
          if (!body) return null;
          return [
            `Follow the instructions of skill "/${name}" below:`,
            `<skill name="${name}">\n${body}\n</skill>`,
            arg ? `User request: ${arg}` : "Apply this skill to the current workspace.",
          ].join("\n\n");
        },
        resolveMcpPrompt: (serverName: string, arg: string) => {
          const prefix = `mcp__${serverName}__`;
          const matchedTools = this.mcpClient
            .createToolDefinitions()
            .filter((t) => t.name.startsWith(prefix))
            .map((t) => t.name);
          const hasConfigured = (this.config.mcpServers ?? []).some((s) => s.name === serverName);
          if (matchedTools.length === 0 && !hasConfigured) return null;
          const toolsHint =
            matchedTools.length > 0
              ? `Available tools on MCP server "${serverName}": ${matchedTools.join(", ")}. Use tool_search if needed to activate deferred schemas, then invoke these tools to complete the user request.`
              : `MCP server "${serverName}" is configured. Inspect available MCP tools via tool_search for "${serverName}" and use them to complete the user request.`;
          return [
            `<mcp_directive server="${serverName}">\n${toolsHint}\n</mcp_directive>`,
            arg ? `User request: ${arg}` : `Use MCP server "${serverName}" to inspect available capabilities or assist with the current workspace.`,
          ].join("\n\n");
        },
        handleMemoryCommand: (arg: string) => {
          const parts = arg.trim().split(/\s+/);
          if (parts[0] === "add" && parts.length >= 3) {
            const topic = parts[1];
            const note = parts.slice(2).join(" ");
            this.memoryStore.writeTopic(topic, note.slice(0, 120), note, true);
            return `Saved memory under topic "${topic}" and updated MEMORY.md.`;
          }
          const idx = this.memoryStore.readIndex();
          return idx
            ? `${idx}\n\n(Use /memory add <topic> <note> to add a memory, or /dream to consolidate memories)`
            : "No persistent memories yet. Use /memory add <topic> <note> or ask the agent to remember something.";
        },
        handleDreamCommand: async () => {
          const res = await this.autoDream.maybeDream({
            memoryStore: this.memoryStore,
            sessionsDir: this.config.sessionsDir,
            currentSessionId: this.session.sessionId,
            provider: this.provider,
            model: this.config.model,
            fastModel: this.config.fastModel,
            force: true,
          });
          if (!res.ran) {
            return `AutoDream skipped (${res.reason}).`;
          }
          const parts = [
            `AutoDream consolidated memories (reviewed ${res.sessionsReviewed} session(s)).`,
            res.upsertedTopics.length > 0 ? `  Updated topics: ${res.upsertedTopics.join(", ")}` : "",
            res.removedTopics.length > 0 ? `  Pruned topics : ${res.removedTopics.join(", ")}` : "",
            res.notes ? `  Notes         : ${res.notes}` : "",
          ].filter(Boolean);
          return parts.join("\n");
        },
        handleEvolveCommand: async (arg: string) => {
          const parts = arg.trim().split(/\s+/).filter(Boolean);
          const sub = (parts[0] ?? "").toLowerCase();
          if (sub === "list") {
            const list = this.listEvolutionReports(10);
            if (list.length === 0) return "暂无进化分析记录。运行 `/evolve` 开始分析近期会话轨迹。";
            return [
              "### 历史自我进化报告",
              ...list.map(
                (r) =>
                  `- \`${r.id}\` · ${r.audit.scannedSessions} 会话 / ${r.audit.failureClusters.length} 失败模式 / ${r.skillProposals.length} Skill 提案 — ${r.summary}`,
              ),
            ].join("\n");
          }
          if (sub === "apply" && parts[1] && parts[2]) {
            const res = this.applyEvolutionSkill(parts[1], parts[2]);
            return res.ok
              ? `已采纳并热加载 Skill \`${parts[2]}\`：\`${res.path}\`。如需撤销可运行 \`/evolve rollback ${parts[2]}\`。`
              : `采纳失败：${res.error}`;
          }
          if (sub === "rollback" && parts[1]) {
            const res = this.rollbackEvolutionSkill(parts[1]);
            return res.ok ? `已回滚 Skill \`${parts[1]}\` 并重新加载。` : `回滚失败：${res.error}`;
          }
          const report = await this.runEvolutionCycle(10);
          return formatEvolutionReportMarkdown(report);
        },
        handleReviewCommand: async (mode: "review" | "ultrareview", arg: string) => {
          const parsed = parseReviewCommandArgs(arg, mode);
          const report = await this.runAdversarialReview({
            mode: parsed.mode,
            target: parsed.target,
            staged: parsed.staged,
            models: parsed.models,
          });
          return formatAdversarialReviewMarkdown(report);
        },
        handleAcpCommand: async (arg: string) => {
          const trimmed = arg.trim();
          if (!trimmed || trimmed === "list") {
            return this.acpHarness.formatStatusSummary();
          }
          if (trimmed === "workflows") {
            const list = this.acpHarness.listWorkflows();
            return [
              "### 可用 ACP 多节点工作流（DAG）",
              ...list.map(
                (w) =>
                  `- **${w.id}**（${w.name}） · ${w.nodes.map((n) => `${n.name}[${n.agent}]`).join(" → ")}${w.description ? `\n  - ${w.description}` : ""}`,
              ),
              "",
              "运行模板：`/wf <id> <任务目标>`（或 `/acp workflow <id> <任务目标>`）",
            ].join("\n");
          }
          if (trimmed.startsWith("workflow ")) {
            const rest = trimmed.slice("workflow ".length).trim();
            const spaceIdx = rest.indexOf(" ");
            const wfId = spaceIdx > 0 ? rest.slice(0, spaceIdx).trim() : rest;
            let goal = spaceIdx > 0 ? rest.slice(spaceIdx + 1).trim() : "";
            const wf = this.acpHarness.listWorkflows().find((w) => w.id === wfId);
            if (!wf || !goal) {
              return "用法：`/wf <workflowId> <任务目标>`（可用 `/wf` 查看模板 ID）";
            }
            // Extract structured Chatflow session variables `[会话变量: k=v; ...]` (prefix or suffix) into inputs
            const parsedInputs: Record<string, string> = {};
            const varBlock = /\[会话变量:\s*([^\]]+)\]/.exec(goal);
            if (varBlock) {
              goal = `${goal.slice(0, varBlock.index)} ${goal.slice(varBlock.index + varBlock[0].length)}`.trim();
              const rawPairs = varBlock[1].includes(";") || varBlock[1].includes("；")
                ? varBlock[1].split(/[;；]/)
                : varBlock[1].split(/[,，](?=\s*[a-zA-Z0-9_-]+\s*=)/);
              for (const pair of rawPairs) {
                const eq = pair.indexOf("=");
                if (eq > 0) {
                  const k = pair.slice(0, eq).trim();
                  const v = pair.slice(eq + 1).trim();
                  if (k) parsedInputs[k] = v;
                }
              }
            }
            const recentTurns = this.getRecentSessionMessages(6)
              .map((m) => {
                const label = m.role === "user" ? "用户" : "助手";
                const text = String(m.content || "").replace(/<!--\s*DANCODER_WF_REPORT:[\s\S]*?-->/g, "").trim();
                return text ? `${label}: ${text.length > 350 ? `${text.slice(0, 350)}...` : text}` : "";
              })
              .filter(Boolean)
              .join("\n");
            const report = await this.acpHarness.runPipeline({
              workflowId: wf.id,
              workflowName: wf.name,
              goal,
              inputs: Object.keys(parsedInputs).length > 0 ? parsedInputs : undefined,
              chatSummary: recentTurns || undefined,
              nodes: wf.nodes,
              abortSignal: this.activeAbort?.signal,
            });
            return this.acpHarness.formatPipelineReportMarkdown(report);
          }
          if (trimmed.startsWith("pipe ")) {
            const parsed = parsePipeShorthand(trimmed.slice("pipe ".length));
            if (!parsed) {
              return "用法：`/acp pipe gemini -> claude-code -> codex :: <任务目标>`";
            }
            const nodes: AcpWorkflowNode[] = parsed.agents.map((ag, idx) => ({
              id: `step_${idx + 1}`,
              name: `阶段 ${idx + 1}`,
              agent: ag,
              dependsOn: idx > 0 ? [`step_${idx}`] : [],
              promptTemplate:
                idx === 0
                  ? `请完成以下目标的第 1 阶段工作：\n\n{{goal}}`
                  : `请基于上游阶段的产出继续推进目标：\n\n[原始目标]\n{{goal}}\n\n[上游产出]\n{{prev_output}}`,
            }));
            const report = await this.acpHarness.runPipeline({
              workflowName: parsed.agents.join(" → "),
              goal: parsed.goal,
              nodes,
            });
            return this.acpHarness.formatPipelineReportMarkdown(report);
          }
          if (trimmed.startsWith("run ")) {
            const rest = trimmed.slice("run ".length).trim();
            const spaceIdx = rest.indexOf(" ");
            if (spaceIdx <= 0) {
              return "用法：`/acp run <agentId> [--model <模型>] [--provider <供应商>] <任务提示>`";
            }
            const agentId = rest.slice(0, spaceIdx).trim();
            let prompt = rest.slice(spaceIdx + 1).trim();
            let explicitModel: string | undefined;
            let explicitProvider: string | undefined;
            while (prompt.startsWith("--")) {
              const mModel = /^--model\s+(\S+)\s+([\s\S]+)$/.exec(prompt);
              if (mModel) {
                explicitModel = mModel[1].trim();
                prompt = mModel[2].trim();
                continue;
              }
              const mProv = /^--provider\s+(\S+)\s+([\s\S]+)$/.exec(prompt);
              if (mProv) {
                explicitProvider = mProv[1].trim();
                prompt = mProv[2].trim();
                continue;
              }
              break;
            }
            if (!prompt) {
              return "用法：`/acp run <agentId> [--model <模型>] [--provider <供应商>] <任务提示>`";
            }
            const runOpts = {
              provider: explicitProvider,
              model: explicitModel,
              abortSignal: this.activeAbort?.signal,
            };
            let res;
            let usedByokModel = explicitModel || "";
            try {
              res = await this.acpHarness.runAgent(agentId, prompt, runOpts);
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : String(err);
              const canAutoByok =
                !explicitModel &&
                !explicitProvider &&
                agentId !== "dancoder" &&
                agentId !== "antigravity" &&
                Boolean(this.config.apiKey && this.config.baseUrl && this.config.model) &&
                /authentication required|not logged in|please run \/login|unauthorized|\b401\b|exited \(code=1\)/i.test(
                  errMsg,
                );
              if (!canAutoByok) throw err;
              usedByokModel = this.config.model;
              res = await this.acpHarness.runAgent(agentId, prompt, {
                model: this.config.model,
                abortSignal: this.activeAbort?.signal,
              });
            }
            const modelTag = usedByokModel ? ` · BYOK:${usedByokModel}` : "";
            return `[ACP:${agentId}${modelTag} · ${res.stopReason} · ${(res.durationMs / 1000).toFixed(1)}s]\n\n${res.text || "(无文本输出)"}`;
          }
          return this.acpHarness.formatStatusSummary();
        },
        handleGoalCommand: async (arg: string) => {
          const parsed = parseGoalCommandArgs(arg);
          if (parsed.subcommand === "help") {
            return this.goalRunner.formatStatusMarkdown(null);
          }
          if (parsed.subcommand === "status") {
            const activeId = this.goalRunner.getActiveGoalId();
            const rec = activeId ? this.goalRunner.loadRecord(activeId) : this.goalRunner.getLatestRecord();
            return this.goalRunner.formatStatusMarkdown(rec);
          }
          if (parsed.subcommand === "list") {
            const list = this.goalRunner.listRecords(12);
            if (list.length === 0) return this.goalRunner.formatStatusMarkdown(null);
            const icons: Record<string, string> = {
              running: "🟢",
              paused: "🟡",
              completed: "✅",
              failed: "❌",
              stopped: "⏹️",
            };
            return [
              "### 🎯 历史 Goal 长任务列表",
              ...list.map(
                (r) =>
                  `- ${icons[r.status] ?? "•"} **${r.id}**（${r.iteration}/${r.maxIterations} 轮 · $${r.totalCostUsd.toFixed(4)}）· ${r.goal.slice(0, 80)}`,
              ),
              "",
              "恢复执行：`/goal resume <id>` · 查看详情：`/goal status`",
            ].join("\n");
          }
          if (parsed.subcommand === "pause") {
            const ok = this.goalRunner.requestPause();
            if (ok) {
              const snap = this.goalRunner.getActiveSnapshot();
              if (snap) this.eventBus.emit({ type: "goal_progress", ...snap });
              return "已请求优雅暂停：当前轮次与验收完成后会自动保存进度并暂停（随时可 `/goal resume` 继续）。";
            }
            return "当前没有正在运行的 `/goal` 长任务。";
          }
          if (parsed.subcommand === "stop") {
            return this.goalRunner.requestStop()
              ? "已发送立即停止信号，正在中止当前 `/goal` 长任务。"
              : "当前没有正在运行的 `/goal` 长任务。";
          }

          let targetRecord =
            parsed.subcommand === "resume"
              ? parsed.targetId
                ? this.goalRunner.loadRecord(parsed.targetId)
                : this.goalRunner.getLatestRecord()
              : null;

          if (parsed.subcommand === "resume") {
            if (!targetRecord) {
              return "未找到可恢复的历史 Goal，请先运行 `/goal <目标>` 启动一个新任务。";
            }
            if (targetRecord.status === "completed") {
              return `Goal \`${targetRecord.id}\` 已完成，无需恢复。`;
            }
            if (targetRecord.iteration >= targetRecord.maxIterations) {
              targetRecord.maxIterations += 5;
              this.goalRunner.saveRecord(targetRecord);
            }
          } else {
            if (!parsed.goalText) {
              return this.goalRunner.formatStatusMarkdown(this.goalRunner.getLatestRecord());
            }
            targetRecord = this.goalRunner.createRecord(parsed);
          }

          const finalRec = await this.goalRunner.runGoal(targetRecord, {
            workspaceRoot: this.config.workspaceRoot,
            runTurn: async (prompt, signal, iteration) => {
              const sid = this.session.sessionId;
              this.draftSessions.delete(sid);
              this.clearPromptSuggestion(sid);
              this.running = true;
              this.activeTurnSessionId = sid;
              this.activeAbort = new AbortController();
              this.checkpointManager.beginTurn(
                `[Goal #${iteration}] ${targetRecord!.goal.slice(0, 80)}`,
                this.session.getRecordCount(),
              );
              const onAbort = () => this.activeAbort?.abort();
              signal.addEventListener("abort", onAbort, { once: true });
              try {
                const res = await this.reactLoop.runTurn(this.session, prompt, this.activeAbort.signal);
                return { finalText: res.finalText, aborted: res.aborted };
              } finally {
                signal.removeEventListener("abort", onAbort);
                this.activeAbort = null;
                this.running = false;
                this.activeTurnSessionId = null;
              }
            },
            runVerifyShell: async (cmd) => {
              const res = await this.sandbox.exec(cmd, {
                cwd: this.config.workspaceRoot,
                timeoutMs: Math.max(this.config.toolTimeoutMs, 120_000),
              });
              const out = [res.stdout.trimEnd(), res.stderr.trimEnd()].filter(Boolean).join("\n");
              return { exitCode: res.exitCode, output: out || "(no output)" };
            },
            runIndependentVerifier: async (goalText, latestSummary, verifyOutput, signal) => {
              let gitStat = "";
              try {
                const gRes = await this.sandbox.exec("git status --short && git diff --stat", {
                  cwd: this.config.workspaceRoot,
                  timeoutMs: 8000,
                });
                if (gRes.exitCode === 0) {
                  gitStat = gRes.stdout.trim().slice(0, 1500);
                }
              } catch {
                // non-git workspace is fine
              }
              const step = await collectAssistantStep(
                this.provider.stream({
                  model: this.config.fastModel || this.config.model,
                  reasoningEffort: "low",
                  stablePrefix:
                    "你是严格的独立代码验收官。对照用户的原始目标、Agent 的执行摘要、改动文件与验证输出，判断是否真的已完整达成目标。只输出 JSON：{\"passed\":true|false,\"feedback\":\"若通过写简短结论；若不通过列出具体遗漏项与必须补齐的动作\"}。",
                  messages: [
                    {
                      role: "user",
                      content: [
                        `原始目标：${goalText}`,
                        `执行者声称已完成的摘要：\n${latestSummary}`,
                        gitStat ? `工作区 Git 改动概览：\n${gitStat}` : "工作区无 Git 改动概览",
                        verifyOutput ? `确定性验证命令输出：\n${verifyOutput.slice(-800)}` : "",
                      ]
                        .filter(Boolean)
                        .join("\n\n"),
                    },
                  ],
                  tools: [],
                  abortSignal: signal,
                }),
                {},
                signal,
              );
              const rawText = (step.text || "").trim();
              const jsonMatch = /\{[\s\S]*\}/.exec(rawText);
              if (jsonMatch) {
                try {
                  const obj = JSON.parse(jsonMatch[0]) as { passed?: boolean; feedback?: string };
                  return {
                    passed: obj.passed !== false,
                    feedback: String(obj.feedback ?? "").trim() || (obj.passed === false ? "独立验收未通过" : "验收通过"),
                  };
                } catch {
                  // fallback
                }
              }
              return { passed: !/\bFAIL\b|未通过|遗漏/i.test(rawText), feedback: rawText || "验收通过" };
            },
            getContextRatio: () => {
              const built = this.contextManager.buildPayload(
                this.session,
                this.toolPipeline.getToolSchemas(),
              );
              const maxTokens = getEffectiveMaxContextTokens(this.config);
              return maxTokens > 0 ? built.estimatedTokens / maxTokens : 0;
            },
            compactContext: async (focus) => {
              await this.contextManager.compact(
                this.session,
                this.provider,
                focus,
                undefined,
                this.buildDurableProgressAnchor(),
                this.fileStateTracker.getRecentFilePaths(5),
              );
            },
            getCurrentCostUsd: () => estimateUsageCostUsd(this.config.model, this.reactLoop.getCumulativeUsage()),
            onProgress: (ev) => {
              this.eventBus.emit({ type: "goal_progress", ...ev });
            },
          });

          return this.goalRunner.formatStatusMarkdown(finalRec);
        },
        handleBtwCommand: async (arg: string) => this.askSideQuestion(arg),
        handleInitCommand: async (arg: string) => {
          const ws = this.config.workspaceRoot;
          const entries = fs.existsSync(ws)
            ? fs
                .readdirSync(ws, { withFileTypes: true })
                .filter((e) => !e.name.startsWith(".") && e.name !== "node_modules" && e.name !== "dist")
                .slice(0, 35)
                .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
            : [];
          const pkgSummaries: string[] = [];
          const scanPkg = (relPkg: string) => {
            const p = path.join(ws, relPkg);
            if (!fs.existsSync(p)) return;
            try {
              const pkg = JSON.parse(fs.readFileSync(p, "utf8")) as {
                name?: string;
                scripts?: Record<string, string>;
              };
              const scripts = Object.entries(pkg.scripts ?? {})
                .slice(0, 12)
                .map(([k, v]) => `${k}="${v}"`)
                .join(", ");
              pkgSummaries.push(`${relPkg} (${pkg.name ?? "?"}): ${scripts || "no scripts"}`);
            } catch {
              // ignore
            }
          };
          scanPkg("package.json");
          for (const sub of ["web", "frontend", "client", "server", "api", "app"]) {
            scanPkg(path.join(sub, "package.json"));
          }
          const packagesDir = path.join(ws, "packages");
          if (fs.existsSync(packagesDir)) {
            for (const ent of fs.readdirSync(packagesDir, { withFileTypes: true }).slice(0, 8)) {
              if (ent.isDirectory()) scanPkg(path.join("packages", ent.name, "package.json"));
            }
          }
          const toolchains = [
            "tsconfig.json",
            "vitest.config.ts",
            "jest.config.js",
            "eslint.config.js",
            ".eslintrc.json",
            ".prettierrc",
            "pyproject.toml",
            "Cargo.toml",
            "go.mod",
            "Makefile",
          ].filter((f) => fs.existsSync(path.join(ws, f)));
          const existingDocs = ["DANCODER.md", "AGENTS.md", "CLAUDE.md"].filter((f) =>
            fs.existsSync(path.join(ws, f)),
          );
          let recentCommits = "";
          try {
            const g = await this.sandbox.exec("git log -n 5 --oneline", { cwd: ws, timeoutMs: 5000 });
            if (g.exitCode === 0) recentCommits = g.stdout.trim();
          } catch {
            // ignore non-git
          }
          const scanHint = [
            `工作区目录：${ws}`,
            `顶层结构：${entries.join(", ") || "(空目录)"}`,
            pkgSummaries.length > 0 ? `检测到的包与脚本：\n${pkgSummaries.map((s) => `  - ${s}`).join("\n")}` : "未检测到 package.json",
            toolchains.length > 0 ? `工具链配置：${toolchains.join(", ")}` : "",
            existingDocs.length > 0 ? `已有说明文件：${existingDocs.join(", ")}` : "尚无项目说明文件",
            recentCommits ? `最近提交风格：\n${recentCommits}` : "",
          ]
            .filter(Boolean)
            .join("\n");
          return {
            output: `已深度扫描工作区（含子包、工具链与提交规范），正在生成/更新 \`DANCODER.md\`...`,
            expandedPrompt: [
              "请为当前项目生成（或增量更新）一份精炼、高信息密度的 `DANCODER.md`（放在工作区根目录），供后续 Coding Agent 快速上手。",
              "必须包含：1) 项目概述与核心架构目录（含子包职责）；2) 准确的构建、运行、测试、Lint 命令；3) 关键代码规范、工具链约束、提交风格与禁止踩坑点。",
              arg ? `用户补充要求：${arg}` : "",
              `已自动扫描到的环境事实：\n${scanHint}`,
              "请先抽查核心配置文件确认事实，再写入 `DANCODER.md`。",
            ]
              .filter(Boolean)
              .join("\n\n"),
          };
        },
        handleBranchCommand: (arg: string) => {
          const parentId = this.session.sessionId;
          const forked = this.session.fork(arg.trim() || undefined);
          this.session = forked;
          this.checkpointManager.switchSessionDir(forked.sessionDir);
          return [
            `### 🌿 已创建平行会话分支`,
            `- **新分支 ID**：\`${forked.sessionId}\`${arg.trim() ? `（${arg.trim()}）` : ""}`,
            `- **来源会话**：\`${parentId}\`（原会话完整保留）`,
            "",
            `现在可放心尝试新方案；随时可用 \`/resume ${parentId}\` 切回原分支。`,
          ].join("\n");
        },
        handleUndoCommand: () => {
          const list = this.checkpointManager.listCheckpoints();
          if (list.length === 0) {
            return "当前会话还没有可撤回的变更快照（Checkpoint）。";
          }
          const latest = list[0];
          const res = this.checkpointManager.rewindTo(latest.id);
          if (!res) return "撤回失败：未能定位最近快照。";
          this.session.truncateToRecordCount(res.targetRecordCount);
          const parts = [
            `已一键撤回上一轮变更（\`${res.checkpointId}\` · "${res.promptPreview}"）。`,
            res.restoredFiles.length > 0 ? `- 恢复文件：${res.restoredFiles.join(", ")}` : "",
            res.deletedFiles.length > 0 ? `- 删除新建文件：${res.deletedFiles.join(", ")}` : "",
            res.restoredFiles.length === 0 && res.deletedFiles.length === 0
              ? "- 本轮未修改磁盘文件，仅回滚对话历史。"
              : "",
          ].filter(Boolean);
          return parts.join("\n");
        },
        handleLoopCommand: (arg: string) => {
          const parsed = parseLoopCommandArgs(arg);
          if (parsed.action === "list" || parsed.action === "help") {
            return this.sessionLoopManager.formatStatusMarkdown();
          }
          if (parsed.action === "stop") {
            const stopped = this.sessionLoopManager.stop(parsed.targetId);
            return stopped > 0
              ? `已停止 ${stopped} 个会话定时轮询任务。`
              : `未找到匹配的定时轮询任务（${parsed.targetId ?? "all"}）。`;
          }
          const job = this.sessionLoopManager.start(
            parsed.intervalMs!,
            parsed.intervalLabel!,
            parsed.command!,
            async (j) => {
              if (this.running || this.goalRunner.isRunning()) {
                return false;
              }
              this.eventBus.emit({
                type: "system_notice",
                level: "info",
                message: `🔁 定时轮询 [${j.id}] 触发：${j.command}`,
              });
              await this.submitInput(j.command);
              return true;
            },
          );
          return [
            `### 🔁 已启动会话定时轮询 · \`${job.id}\``,
            `- **间隔**：每 \`${job.intervalLabel}\``,
            `- **执行指令**：\`${job.command}\``,
            "",
            "提示：Agent 忙碌时会自动跳过本轮防冲突；随时可用 `/loop list` 查看或 `/loop stop all` 停止。",
          ].join("\n");
        },
        handleGrillCommand: (arg: string) => {
          this.permissionGate.setMode("plan");
          const topic = arg.trim() || "当前正在讨论的需求与技术方案";
          return {
            output: "已进入 `/grill` 深度追问模式（只读），正在先调研代码库再逐条拷问关键决策...",
            expandedPrompt: [
              `你现在进入 **Grill（决策树深度追问）模式**，目标主题：「${topic}」。`,
              "严格遵循以下规则：",
              "1. **先查代码再发问**：凡是能通过读代码库自己确认的现状与约束，先自行查明，不要问用户本就可以查到的事实。",
              "2. **一次只问一个核心分叉**：沿着设计决策树，逐个追问边界条件、失败兜底、数据一致性、权限/兼容性与取舍；每个问题尽量给出你的推荐方案（标注推荐理由）。",
              "3. **严禁直接写代码**：在所有关键分叉都与用户对齐之前，只做调研与提问，不修改代码文件。",
              "4. 若当前支持 `ask_user_question` 工具，优先用清晰选项呈现关键决策；全部对齐后再输出精炼的《最终决策摘要》。",
            ].join("\n"),
          };
        },
        handleHandoffCommand: async (arg: string) => {
          const msgs = this.session.getActiveViewMessages();
          if (msgs.length === 0) {
            return "当前会话为空，无需生成交接文档。";
          }
          const recentTranscript = msgs
            .slice(-24)
            .map((m) => `[${m.role}] ${(typeof m.content === "string" ? m.content : "").slice(0, 600)}`)
            .join("\n\n");
          const recentFiles = this.fileStateTracker.getRecentFilePaths(12);
          const step = await collectAssistantStep(
            this.provider.stream({
              model: this.config.fastModel || this.config.model,
              reasoningEffort: "medium",
              stablePrefix:
                "你是资深工程交接助手。请把超长开发会话压缩为一份高密度、可直接让下一位 Agent 无缝接手的 Markdown《会话交接单》。",
              messages: [
                {
                  role: "user",
                  content: [
                    `工作区：${this.config.workspaceRoot}`,
                    recentFiles.length > 0 ? `最近触碰文件：${recentFiles.join(", ")}` : "",
                    arg.trim() ? `用户指定交接重点：${arg.trim()}` : "",
                    "请输出结构化交接单，必须包含：1) 核心目标；2) 已完成与关键改动文件；3) 当前未完成/阻塞项；4) 已验证的约束与踩坑教训；5) 建议接手后的第一步。",
                    `会话记录节选：\n${recentTranscript}`,
                  ]
                    .filter(Boolean)
                    .join("\n\n"),
                },
              ],
              tools: [],
            }),
            {},
          );
          const doc = (step.text || "").trim();
          if (!doc) return "生成交接文档失败：模型返回为空。";

          const handoffsDir = path.join(this.config.workspaceRoot, ".dancoder", "handoffs");
          fs.mkdirSync(handoffsDir, { recursive: true });
          const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
          const filePath = path.join(handoffsDir, `handoff_${stamp}.md`);
          fs.writeFileSync(filePath, doc, "utf8");

          const oldSessionId = this.session.sessionId;
          const fresh = new SessionStore(
            this.config.sessionsDir,
            this.config.workspaceRoot,
            this.config.model,
          );
          fresh.appendMessage({
            role: "user",
            content: `[Handoff Context from session ${oldSessionId}]\n\n${doc}`,
          });
          this.session = fresh;
          this.checkpointManager.switchSessionDir(fresh.sessionDir);
          this.reactLoop.resetUsage();
          this.fileStateTracker.clear();

          return [
            `### 🤝 已完成会话交接并开启干净新会话`,
            `- **新会话 ID**：\`${fresh.sessionId}\`（已注入交接上下文）`,
            `- **原会话 ID**：\`${oldSessionId}\`（完整保留）`,
            `- **交接存档**：\`${path.relative(this.config.workspaceRoot, filePath).replace(/\\/g, "/")}\``,
            "",
            doc,
          ].join("\n");
        },
        handleLearnCommand: async (arg: string) => {
          let lesson = arg.trim();
          let topic = "user-feedback";
          if (!lesson) {
            const recent = this.session
              .getActiveViewMessages()
              .slice(-8)
              .map((m) => `[${m.role}] ${(typeof m.content === "string" ? m.content : "").slice(0, 500)}`)
              .join("\n");
            if (!recent) {
              return "用法：`/learn <要记住的规范或教训>`（或在纠正过 Agent 后直接输入 `/learn` 自动提炼）";
            }
            const step = await collectAssistantStep(
              this.provider.stream({
                model: this.config.fastModel || this.config.model,
                reasoningEffort: "low",
                stablePrefix:
                  "从最近对话中提炼一条用户最明确纠正或强调的长期工程规范/偏好，输出 JSON：{\"topic\":\"简短英文主题slug\",\"note\":\"简洁具体的中文规则\"}，不要输出多余内容。",
                messages: [{ role: "user", content: recent }],
                tools: [],
              }),
              {},
            );
            const rawText = (step.text || "").trim();
            const jsonMatch = /\{[\s\S]*\}/.exec(rawText);
            if (jsonMatch) {
              try {
                const parsed = JSON.parse(jsonMatch[0]) as { topic?: string; note?: string };
                if (parsed.topic) topic = String(parsed.topic).trim().slice(0, 40) || topic;
                if (parsed.note) lesson = String(parsed.note).trim();
              } catch {
                lesson = rawText;
              }
            } else {
              lesson = rawText;
            }
          }
          if (!lesson) {
            return "未能提炼出有效规则，请显式传入内容：`/learn <规则内容>`";
          }
          this.memoryStore.writeTopic(topic, lesson.slice(0, 120), lesson, true);
          return [
            "### 🧠 已沉淀为持久记忆规则（/learn）",
            `- **主题**：\`${topic}\``,
            `- **内容**：${lesson}`,
            "",
            "后续新会话将自动加载此规则；可用 `/memory` 查看或管理全部记忆。",
          ].join("\n");
        },
        handleInsightsCommand: (arg: string) => {
          const days = Number(arg.trim()) || 7;
          const report = computeUsageInsights(this.config.sessionsDir, days);
          return formatInsightsMarkdown(report);
        },
        listMcpSummary: () => this.mcpClient.getStatusSummary(),
        handlePluginsCommand: async (arg: string) => {
          const parts = arg.trim().split(/\s+/).filter(Boolean);
          const sub = (parts[0] ?? "").toLowerCase();
          if (!sub || sub === "list") return this.pluginLoader.getStatusSummary();
          if (sub === "reload") return this.pluginLoader.reloadPlugin(parts[1]);
          if (sub === "disable") return this.pluginLoader.disablePlugin(parts[1] ?? "");
          if (sub === "enable") return this.pluginLoader.enablePlugin(parts[1] ?? "");
          if (sub === "scaffold") {
            if (!parts[1]) return "Usage: /plugins scaffold <name> [description]";
            return this.pluginLoader.scaffoldPlugin(parts[1], parts.slice(2).join(" ") || undefined);
          }
          return "Usage: /plugins [list | reload [name] | enable <name> | disable <name> | scaffold <name> [desc]]";
        },
        handleAgentsCommand: () => {
          const roles = listAllAgentRoles(this.config.workspaceRoot);
          const lines = roles.map((r) => {
            const status = r.enabled === false ? "disabled" : "active";
            const modelTag = r.model === "inherit" ? "inherit" : r.model;
            const guard = r.readOnly
              ? "read-only"
              : r.disallowedTools && r.disallowedTools.length > 0
                ? `no ${r.disallowedTools.join("/")}`
                : "read-write";
            return `- ${r.name} [${r.source}, ${status}] model=${modelTag} effort=${r.reasoningEffort} (${guard})\n  ${r.description}`;
          });
          return `Configured Agent Roles (${roles.length}):\n${lines.join("\n")}`;
        },
        handleSubagentsCommand: (arg: string) => this.subagentRunner.getSummary(arg),
        handleTasksCommand: (arg: string) => this.backgroundTasks.getSummary(arg),
        handleRepoMapCommand: (arg: string) => this.repoMapEngine.buildRepoMap(arg || undefined),
        handleLspCommand: () => this.persistentLsp.getStatusSummary(),
        handleConfigCommand: (arg: string) => this.handleConfigCommand(arg),
        handlePermissionsCommand: (arg: string) => this.handlePermissionsCommand(arg),
        handleDiffCommand: (arg: string) => this.handleDiffCommand(arg),
        buildCommitPrompt: (arg: string) => this.buildCommitPrompt(arg),
        executePluginCommand: (name: string, arg: string) =>
          this.pluginLoader.executeCommand(name, arg),
        getPlanSummary: () => {
          const p = this.planTracker.getPlan();
          return p ? this.planTracker.renderMarkdown(p) : null;
        },
        handleRewindCommand: (arg: string) => {
          const id = arg.trim();
          const list = this.checkpointManager.listCheckpoints();
          if (!id || id === "list") {
            if (list.length === 0) return "No checkpoints recorded in this session yet.";
            const lines = list.map((cp) => {
              const fileCount = Object.keys(cp.files).length;
              return `  ${cp.id}  [Turn ${cp.turnIndex}, ${fileCount} file(s)]  ${cp.promptPreview}`;
            });
            return `Available Checkpoints (use /rewind <id>):\n${lines.join("\n")}`;
          }
          const res = this.checkpointManager.rewindTo(id);
          if (!res) return `Checkpoint "${id}" not found. Run /rewind to list available checkpoints.`;
          this.session.truncateToRecordCount(res.targetRecordCount);
          const parts = [
            `Rewound to before Turn "${res.promptPreview}" (${res.checkpointId}).`,
            res.restoredFiles.length > 0 ? `  Restored files: ${res.restoredFiles.join(", ")}` : "",
            res.deletedFiles.length > 0 ? `  Deleted newly created files: ${res.deletedFiles.join(", ")}` : "",
            res.restoredFiles.length === 0 && res.deletedFiles.length === 0
              ? "  (Conversation history rewound; no files were modified in those turns.)"
              : "",
          ].filter(Boolean);
          return parts.join("\n");
        },
        handleProviderCommand: (arg: string) => {
          const parts = arg.trim().split(/\s+/).filter(Boolean);
          const sub = (parts[0] ?? "").toLowerCase();

          if (!sub || sub === "list") {
            const profiles = this.config.providers
              .map((p) => `  ${p.name.padEnd(12)} ${p.baseUrl}${p.defaultModel ? ` (${p.defaultModel})` : ""}`)
              .join("\n");
            return [
              `Active Provider:`,
              `  baseUrl : ${this.config.baseUrl}`,
              `  apiKey  : ${this.maskKey(this.config.apiKey)}`,
              `  model   : ${this.config.model}`,
              ``,
              `Available Profiles (/provider use <name>):`,
              profiles,
              ``,
              `Usage:`,
              `  /provider use <name>`,
              `  /provider set <baseUrl> [apiKey] [model]`,
              `  /provider save <name>`,
            ].join("\n");
          }

          if (sub === "use" && parts[1]) {
            const name = parts[1].toLowerCase();
            const found = this.config.providers.find((p) => p.name.toLowerCase() === name);
            if (!found) {
              return `Provider profile "${parts[1]}" not found. Run /provider to see available profiles.`;
            }
            this.updateProviderRuntime({
              baseUrl: found.baseUrl,
              apiKey: found.apiKey ?? this.config.apiKey,
              model: found.defaultModel ?? this.config.model,
              protocol: found.protocol ?? "openai",
            });
            return `Switched provider to "${found.name}" (${this.config.baseUrl}, model=${this.config.model}). Run /model to pick models from this provider.`;
          }

          if (sub === "set" && parts[1]) {
            const [, baseUrl, apiKey, model] = parts;
            this.updateProviderRuntime({
              baseUrl,
              apiKey: apiKey ?? this.config.apiKey,
              model: model ?? this.config.model,
            });
            return `Updated active provider:\n  baseUrl : ${this.config.baseUrl}\n  apiKey  : ${this.maskKey(this.config.apiKey)}\n  model   : ${this.config.model}`;
          }

          if (sub === "save" && parts[1]) {
            const name = parts[1];
            const profile = {
              name,
              baseUrl: this.config.baseUrl,
              apiKey: this.config.apiKey || undefined,
              defaultModel: this.config.model,
            };
            const savedTo = saveUserProviderProfile(profile);
            const idx = this.config.providers.findIndex(
              (p) => p.name.toLowerCase() === name.toLowerCase(),
            );
            if (idx >= 0) this.config.providers[idx] = profile;
            else this.config.providers.push(profile);
            return `Saved provider profile "${name}" to ${savedTo}.`;
          }

          return `Invalid /provider syntax. Use:\n  /provider\n  /provider use <name>\n  /provider set <baseUrl> [apiKey] [model]\n  /provider save <name>`;
        },
        requestExit: () => {
          this.dispose();
          this.exitHandler?.();
        },
      });

      if (res.output) {
        this.eventBus.emit({ type: "system_notice", level: "info", message: res.output });
      }
      if (!res.expandedPrompt) return;
      // Custom command expanded into a prompt; continue to prompt execution
      await this.enqueueOrRunPrompt(res.expandedPrompt);
      return;
    }

    // 3. Normal prompt (expand @file mentions)
    await this.enqueueOrRunPrompt(trimmed, extraImages);
  }

  isAgentTeamEnabled(): boolean {
    return this.agentTeamEnabled;
  }

  setAgentTeamEnabled(enabled: boolean): void {
    this.agentTeamEnabled = enabled;
    this.toolPipeline.setCoordinatorMode(enabled);
  }

  private runDoctorSummary(): string {
    const tools = this.toolPipeline.listTools();
    const activeToolsCount = tools.filter((t) => !t.deferred).length;
    return buildDoctorSummary({
      config: this.config,
      providerName: this.provider.name,
      activeToolsCount,
      deferredToolsCount: tools.length - activeToolsCount,
      agentTeamEnabled: this.agentTeamEnabled,
    });
  }

  private buildPreflightContext(promptText: string, alreadyAttached: string[]): string {
    return buildPreflightContext(this.config.workspaceRoot, promptText, alreadyAttached);
  }

  private async enqueueOrRunPrompt(rawPrompt: string, extraImages?: ImageAttachment[]): Promise<void> {
    const incompleteSteps = this.planTracker.getIncompleteSteps();
    const incompletePlanSummary =
      incompleteSteps.length > 0
        ? incompleteSteps.map((s) => `- ${s.id} [${s.status}]: ${s.title}`).join("\n")
        : null;
    const runningSubagentCount = this.subagentRunner
      .listSummaries()
      .filter((a) => a.status === "running").length;
    const intent = classifyUserInputIntent(rawPrompt, {
      incompletePlanSummary,
      runningSubagentCount,
    });

    const promptWithIntent = intent.systemNote ? `${rawPrompt}\n\n${intent.systemNote}` : rawPrompt;
    const promptWithTeam =
      this.agentTeamEnabled && !promptWithIntent.includes("<agent_team_directive>")
        ? `${promptWithIntent}\n\n<agent_team_directive>\nAgent Team Mode is ENABLED for this request:\n1. Break complex or multi-area work into independent sub-tasks and delegate them in parallel using \`delegate_subagent\` (roles: \`Explore\` for read-only discovery, \`Plan\` for architecture, \`general-purpose\` for implementation).\n2. Keep each subagent's scope focused and non-overlapping.\n3. After making code changes, dispatch a \`Verification\` subagent to independently run real builds, typechecks, tests, or smoke checks and report PASS/FAIL evidence before concluding.\n</agent_team_directive>`
        : promptWithIntent;
    const { expandedText, attachments, images } = expandFileMentions(
      promptWithTeam,
      this.config.workspaceRoot,
    );

    // Expand inline @skill:<name> and @mcp:<server> mentions
    const inlineDirectives: string[] = [];
    const skillMentionRe = /(?:^|\s)@skill:([a-zA-Z0-9._-]+)/g;
    const seenInlineSkills = new Set<string>();
    let sm: RegExpExecArray | null;
    while ((sm = skillMentionRe.exec(rawPrompt)) !== null) {
      const sName = sm[1];
      if (seenInlineSkills.has(sName)) continue;
      seenInlineSkills.add(sName);
      this.skillLoader.reload();
      const body = this.skillLoader.readSkillBody(sName);
      if (body) {
        inlineDirectives.push(`<skill-activated name="${sName}">\n${body}\n</skill-activated>`);
      }
    }

    const mcpMentionRe = /(?:^|\s)@mcp:([a-zA-Z0-9._-]+)/g;
    const seenInlineMcp = new Set<string>();
    let mm: RegExpExecArray | null;
    while ((mm = mcpMentionRe.exec(rawPrompt)) !== null) {
      const srv = mm[1];
      if (seenInlineMcp.has(srv)) continue;
      seenInlineMcp.add(srv);
      const prefix = `mcp__${srv}__`;
      const tools = this.mcpClient
        .createToolDefinitions()
        .filter((t) => t.name.startsWith(prefix))
        .map((t) => t.name);
      const hint =
        tools.length > 0
          ? `Available tools on MCP server "${srv}": ${tools.join(", ")}. Use tool_search if needed and invoke these tools to satisfy the user request.`
          : `MCP server "${srv}" is referenced. Use tool_search for "${srv}" and invoke its tools to satisfy the user request.`;
      inlineDirectives.push(`<mcp_directive server="${srv}">\n${hint}\n</mcp_directive>`);
    }

    const preflight = !this.running
      ? this.buildPreflightContext(
          rawPrompt,
          attachments.map((a) => a.path),
        )
      : "";
    const directiveSuffix = inlineDirectives.length > 0 ? `\n\n${inlineDirectives.join("\n\n")}` : "";
    const finalExpandedText = `${expandedText}${directiveSuffix}${preflight}`;
    const mergedImages = [...images, ...(extraImages ?? [])];

    const envelope: InputEnvelope = {
      id: `in_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
      kind: this.running ? "steer" : "prompt",
      content: finalExpandedText,
      attachments,
      images: mergedImages.length > 0 ? mergedImages : undefined,
      sessionId: this.session.sessionId,
      timestamp: Date.now(),
    };

      // Full-duplex: if already running, enqueue as mid-turn steer note (bound to sessionId)
      if (this.running) {
        this.steerQueue.push({
          text: envelope.content,
          images: envelope.images && envelope.images.length > 0 ? envelope.images : undefined,
          sessionId: envelope.sessionId,
        });
      this.eventBus.emit({
        type: "system_notice",
        level: "info",
        message: `Queued steering message (${this.steerQueue.length} pending for next step).`,
      });
      return;
    }

    await this.executeEnvelope(envelope);
  }

  private scheduleBackgroundWakeup(): void {
    if (this.running) return;
    if (this.subagentRunner.hasRunningSubagents()) return;
    if (this.bgWakeupTimer) {
      clearTimeout(this.bgWakeupTimer);
    }
    this.bgWakeupTimer = setTimeout(() => {
      this.bgWakeupTimer = null;
      if (this.running || this.subagentRunner.hasRunningSubagents()) return;
      const notifications: string[] = [];
      const remaining: Array<{ text: string; images?: ImageAttachment[] }> = [];
      for (const item of this.steerQueue) {
        if (item.text.includes("<task-notification>")) {
          notifications.push(item.text);
        } else {
          remaining.push(item);
        }
      }
      if (notifications.length === 0) return;
      this.steerQueue = remaining;
      const envelope: InputEnvelope = {
        id: `bg_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
        kind: "steer",
        content: notifications.join("\n\n"),
        attachments: [],
        sessionId: this.session.sessionId,
        timestamp: Date.now(),
      };
      void this.executeEnvelope(envelope).catch(() => {});
    }, 250);
  }

  private scheduleAutoSessionTitle(sessionId: string, sessionsDir: string, provider: LLMProvider): void {
    if (SessionStore.hasManualTitle(sessionsDir, sessionId)) return;
    const msgs = this.session.sessionId === sessionId ? this.session.getActiveViewMessages() : [];
    if (msgs.length === 0) return;

    // Throttle: always generate on first user turn (or when no title yet); afterwards refresh every 4 user turns
    const userTurnCount = msgs.filter((m) => m.role === "user").length;
    const currentTitle = SessionStore.readAutoTitle(sessionsDir, sessionId) || undefined;
    if (currentTitle && userTurnCount > 1 && userTurnCount % 4 !== 0) {
      return;
    }

    this.titleGenAbortBySession.get(sessionId)?.abort();
    const ac = new AbortController();
    this.titleGenAbortBySession.set(sessionId, ac);
    const seq = (this.titleGenSeqBySession.get(sessionId) ?? 0) + 1;
    this.titleGenSeqBySession.set(sessionId, seq);

    const titleModel = this.config.fastModel || this.config.model;
    void generateSessionTitle({
      provider,
      model: titleModel,
      messages: msgs,
      currentTitle,
      abortSignal: ac.signal,
    }).then((title) => {
      if (this.titleGenSeqBySession.get(sessionId) !== seq) return;
      if (SessionStore.hasManualTitle(sessionsDir, sessionId)) return;
      if (!title || title === currentTitle) return;
      if (SessionStore.setAutoTitle(sessionsDir, sessionId, title)) {
        this.eventBus.emit({ type: "session_title_updated", sessionId, title });
      }
    });
  }

  private async executeEnvelope(envelope: InputEnvelope): Promise<void> {
    this.draftSessions.delete(envelope.sessionId);
    this.clearPromptSuggestion(envelope.sessionId);
    this.running = true;
    this.activeTurnSessionId = envelope.sessionId;
    this.activeAbort = new AbortController();
    this.checkpointManager.beginTurn(envelope.content, this.session.getRecordCount());
    let turnAborted = false;

    try {
      const hookNotes = await this.hookEngine.runSimpleEvent(
        "UserPromptSubmit",
        {
          prompt: envelope.content,
          session_id: this.session.sessionId,
        },
        this.activeAbort.signal,
      );
      const sidForRecall = this.session.sessionId;
      let surfaced = this.surfacedMemoryTopics.get(sidForRecall);
      if (!surfaced) {
        surfaced = new Set<string>();
        this.surfacedMemoryTopics.set(sidForRecall, surfaced);
      }
      const relevantMemories = this.memoryStore.buildRelevantMemoriesBlock(envelope.content, surfaced, 3);
      const promptParts = [envelope.content];
      if (relevantMemories) {
        promptParts.push(relevantMemories);
      }
      if (hookNotes.length > 0) {
        promptParts.push(`<hook-context>\n${hookNotes.join("\n")}\n</hook-context>`);
      }
      const finalPrompt = promptParts.join("\n\n");

      const turnResult = await this.reactLoop.runTurn(
        this.session,
        finalPrompt,
        this.activeAbort.signal,
        envelope.images,
      );
      if (turnResult.aborted || this.activeAbort.signal.aborted) {
        turnAborted = true;
      }

      // Fire-and-forget post-turn auto-memory extraction on normal completed main turns
      if (!turnResult.aborted && this.permissionGate.getMode() !== "plan") {
        const snapshotMessages = this.session.getActiveViewMessages();
        const sid = this.session.sessionId;
        const memStore = this.memoryStore;
        const prov = this.provider;
        const cfgSnap = { model: this.config.model, fastModel: this.config.fastModel };
        // Serialize AutoMemoryExtractor -> AutoDream to prevent concurrent writes clobbering MEMORY.md
        void this.autoMemoryExtractor
          .extractIfEligible({
            sessionId: sid,
            messages: snapshotMessages,
            memoryStore: memStore,
            provider: prov,
            config: cfgSnap,
            onSaved: (savedTopics) => {
              const surfacedSet = this.surfacedMemoryTopics.get(sid);
              if (surfacedSet) {
                for (const t of savedTopics) surfacedSet.delete(t.toLowerCase());
              }
              this.eventBus.emit({
                type: "system_notice",
                level: "info",
                message: `Auto-saved durable memory (${savedTopics.join(", ")})`,
              });
            },
          })
          .catch(() => {})
          .finally(() => {
            void this.autoDream.maybeDream({
              memoryStore: memStore,
              sessionsDir: this.config.sessionsDir,
              currentSessionId: sid,
              provider: prov,
              model: this.config.model,
              fastModel: this.config.fastModel,
              onCompleted: (dreamRes) => {
                if (dreamRes.upsertedTopics.length > 0 || dreamRes.removedTopics.length > 0) {
                  this.eventBus.emit({
                    type: "system_notice",
                    level: "info",
                    message: `AutoDream improved durable memory (updated: ${dreamRes.upsertedTopics.join(", ") || "none"}; pruned: ${dreamRes.removedTopics.join(", ") || "none"})`,
                  });
                }
              },
            });
          });

        // Fire-and-forget dynamic session title generation / topic refresh in interactive UIs (respects manual rename)
        if (this.interactiveSuggestionsEnabled && turnResult.finalText.trim().length > 0) {
          this.scheduleAutoSessionTitle(sid, this.config.sessionsDir, prov);
        }

        // Fire-and-forget cache-friendly next-input suggestion for interactive UIs
        if (this.interactiveSuggestionsEnabled && turnResult.finalText.trim().length > 0) {
          this.suggestionAbort?.abort();
          const sugAbort = new AbortController();
          this.suggestionAbort = sugAbort;
          try {
            const tools = this.toolPipeline.getToolSchemas();
            const built = this.contextManager.buildPayload(this.session, tools);
            const uncachedTokens = Math.max(
              0,
              (turnResult.usage.promptTokens ?? 0) - (turnResult.usage.cachedTokens ?? 0),
            );
            void generatePromptSuggestion({
              provider: prov,
              basePayload: built.payload,
              abortSignal: sugAbort.signal,
              lastTurnUncachedTokens: uncachedTokens,
            }).then((suggestion) => {
              if (sugAbort.signal.aborted || this.running) return;
              this.promptSuggestionsBySession.set(sid, suggestion);
              if (suggestion) {
                this.eventBus.emit({ type: "prompt_suggestion", suggestion, sessionId: sid });
              }
            });
          } catch {
            // non-fatal side suggestion
          }
        }
      }
    } catch (err) {
      this.eventBus.emit({
        type: "error",
        message: (err as Error).message,
        recoverable: true,
      });
    } finally {
      const finishedSid = this.activeTurnSessionId ?? this.session.sessionId;
      this.running = false;
      this.activeTurnSessionId = null;
      this.activeAbort = null;

      // On abort / budget fuse, drop queued user steers for this session so they don't bypass the stop
      if (turnAborted) {
        this.steerQueue = this.steerQueue.filter((item) => item.text.includes("<task-notification>"));
        this.followUpQueue = [];
      }

      if (this.steerQueue.some((item) => item.text.includes("<task-notification>"))) {
        this.scheduleBackgroundWakeup();
      }

      // Consume any remaining steer/follow-up messages that belong to the active session
      if (!turnAborted && this.steerQueue.length > 0 && this.session.sessionId === finishedSid) {
        const matching: typeof this.steerQueue = [];
        const remaining: typeof this.steerQueue = [];
        for (const item of this.steerQueue) {
          if (!item.sessionId || item.sessionId === this.session.sessionId) matching.push(item);
          else remaining.push(item);
        }
        this.steerQueue = remaining;
        if (matching.length > 0) {
          const nextText = matching.map((i) => i.text).filter(Boolean).join("\n\n");
          const nextImages = matching.flatMap((i) => i.images ?? []).slice(0, 4);
          const nextEnv: InputEnvelope = {
            id: `in_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
            kind: "prompt",
            content: nextText || "Describe the attached image(s).",
            attachments: [],
            images: nextImages.length > 0 ? nextImages : undefined,
            sessionId: this.session.sessionId,
            timestamp: Date.now(),
          };
          await this.executeEnvelope(nextEnv);
        }
      } else if (!turnAborted && this.followUpQueue.length > 0 && this.session.sessionId === finishedSid) {
        const next = this.followUpQueue.shift()!;
        await this.executeEnvelope(next);
      }
    }
  }

  /**
   * In-place retry / regenerate without appending a duplicate user message.
   * - mode="continue": strips trailing error/stop notices and resumes directly from the
   *   last persisted user/tool message (preserving KV-cache prefix).
   * - mode="regenerate": also pops a trailing final assistant text reply before re-running.
   */
  async retryLastTurn(mode: "continue" | "regenerate" = "continue"): Promise<{ ok: boolean; error?: string }> {
    if (this.running) {
      return { ok: false, error: "当前仍有任务在运行中，请等待完成或先停止后再重试。" };
    }
    const records = this.session.getRecords();
    let newCount = records.length;

    // Strip trailing notice records (e.g. previous 0-token error / stopped notices)
    while (newCount > 1 && records[newCount - 1]?.type === "notice") {
      newCount -= 1;
    }

    // For regenerate mode, also strip the last final assistant text message (no toolCalls)
    if (mode === "regenerate" && newCount > 1) {
      const tail = records[newCount - 1];
      if (
        tail?.type === "message" &&
        tail.message.role === "assistant" &&
        (!tail.message.toolCalls || tail.message.toolCalls.length === 0)
      ) {
        newCount -= 1;
      }
    }

    if (newCount < records.length) {
      this.session.truncateToRecordCount(newCount);
    }

    const activeMessages = this.session.getActiveViewMessages();
    if (activeMessages.length === 0) {
      return { ok: false, error: "当前会话没有可重试的消息。" };
    }

    this.suggestionAbort?.abort();
    this.promptSuggestionsBySession.delete(this.session.sessionId);

    this.running = true;
    this.activeTurnSessionId = this.session.sessionId;
    this.activeAbort = new AbortController();

    try {
      const turnResult = await this.reactLoop.runTurn(
        this.session,
        "",
        this.activeAbort.signal,
        undefined,
        { skipAppendUserMessage: true },
      );

      if (!turnResult.aborted && this.permissionGate.getMode() !== "plan") {
        if (this.interactiveSuggestionsEnabled && turnResult.finalText.trim().length > 0) {
          this.suggestionAbort?.abort();
          const sugAbort = new AbortController();
          this.suggestionAbort = sugAbort;
          const sid = this.session.sessionId;
          try {
            const tools = this.toolPipeline.getToolSchemas();
            const built = this.contextManager.buildPayload(this.session, tools);
            const uncachedTokens = Math.max(
              0,
              (turnResult.usage.promptTokens ?? 0) - (turnResult.usage.cachedTokens ?? 0),
            );
            void generatePromptSuggestion({
              provider: this.provider,
              basePayload: built.payload,
              abortSignal: sugAbort.signal,
              lastTurnUncachedTokens: uncachedTokens,
            }).then((suggestion) => {
              if (sugAbort.signal.aborted || this.running) return;
              this.promptSuggestionsBySession.set(sid, suggestion);
              if (suggestion) {
                this.eventBus.emit({ type: "prompt_suggestion", suggestion, sessionId: sid });
              }
            });
          } catch {
            // non-fatal side suggestion
          }
        }
      }
      return { ok: true };
    } catch (err) {
      const message = (err as Error).message || String(err);
      this.eventBus.emit({
        type: "error",
        message,
        recoverable: true,
      });
      return { ok: false, error: message };
    } finally {
      this.running = false;
      this.activeTurnSessionId = null;
      this.activeAbort = null;
      if (this.steerQueue.some((item) => item.text.includes("<task-notification>"))) {
        this.scheduleBackgroundWakeup();
      }
      if (this.steerQueue.length > 0) {
        const drained = this.steerQueue.splice(0);
        const nextText = drained.map((i) => i.text).filter(Boolean).join("\n\n");
        const nextImages = drained.flatMap((i) => i.images ?? []);
        const nextEnv: InputEnvelope = {
          id: `in_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
          kind: "prompt",
          content: nextText || "Describe the attached image(s).",
          attachments: [],
          images: nextImages.length > 0 ? nextImages : undefined,
          sessionId: this.session.sessionId,
          timestamp: Date.now(),
        };
        await this.executeEnvelope(nextEnv);
      } else if (this.followUpQueue.length > 0) {
        const next = this.followUpQueue.shift()!;
        await this.executeEnvelope(next);
      }
    }
  }
}
