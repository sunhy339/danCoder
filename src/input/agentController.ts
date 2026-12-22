import type {
  DanCoderConfig,
  ImageAttachment,
  ImageGenProtocol,
  LLMProvider,
  PermissionMode,
  ProviderProfile,
  ProviderProtocol,
  ProxyMode,
  ReasoningEffort,
  SandboxBackend,
  TokenUsage,
} from "../contracts/types.js";
import { AgentEventBus } from "../core/eventBus.js";
import { ContextManager } from "../core/contextManager.js";
import { ReActLoop } from "../core/reactLoop.js";
import { SessionStore } from "../core/sessionStore.js";
import { FileStateTracker } from "../tools/fileStateTracker.js";
import { HookEngine } from "../tools/hookEngine.js";
import { PermissionGate } from "../tools/permissionGate.js";
import { createSandboxBackend } from "../tools/sandbox.js";
import { ToolPipeline } from "../tools/toolPipeline.js";
import { BrowserController } from "../tools/browserController.js";
import { HeadlessBrowserSession } from "../extensions/headlessBrowserSession.js";
import { SkillLoader } from "../extensions/skillLoader.js";
import { MemoryStore } from "../extensions/memoryStore.js";
import { KnowledgeTelemetryStore } from "../extensions/knowledgeTelemetry.js";
import { ConnectorService } from "../extensions/connectorService.js";
import { AutoMemoryExtractor } from "../extensions/autoMemoryExtractor.js";
import { AutoDreamConsolidator } from "../extensions/autoDream.js";
import { AcpHarnessManager } from "../extensions/acpHarnessManager.js";
import { GoalRunner } from "../extensions/goalRunner.js";
import { SessionLoopManager } from "../extensions/sessionLoopManager.js";
import { runAdversarialReview, type AdversarialReviewReport, type ReviewMode } from "../extensions/adversarialReview.js";
import { SelfEvolver, type EvolutionReport } from "../extensions/selfEvolver.js";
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
import { createAcpHarnessManagerForController } from "./acpHarnessFactory.js";
import { executeAcpChatTurn, readPersistedSessionEngine, type AcpChatEngineRequest } from "./acpChatTurn.js";
import { buildSessionTimeline } from "./sessionTimelineBuilder.js";
import { saveProjectAllowRule } from "./configLoader.js";
import { buildProviderFromParams } from "./controllerHelpers.js";
import { buildDoctorReport, buildDoctorReportAsync, type DoctorReport } from "./harnessSensors.js";
import { buildCommitPrompt, handleConfigCommand, handleDiffCommand, handlePermissionsCommand } from "./controllerCommands.js";
import { createControllerAdapters } from "./controllerAdapters.js";
import {
  createControllerPluginLoader,
  createControllerReActLoop,
  createControllerToolPipeline,
  registerControllerBuiltInHooks,
  startControllerRuntime,
} from "./controllerRuntimeSetup.js";
import { askControllerSideQuestion, dispatchControllerSlashCommand, runControllerEphemeralChat } from "./controllerSlashRouter.js";
import {
  enqueueOrRunControllerPrompt,
  retryControllerLastTurn,
  scheduleControllerAutoSessionTitle,
  scheduleControllerBackgroundWakeup,
  type ControllerTurnRuntimeState,
} from "./controllerTurnRuntime.js";
import {
  computeControllerCostAttribution,
  listControllerAvailableToolsForWorkflow,
  persistSessionPermissionMode,
  resumeControllerSessionById,
  switchControllerWorkspace,
} from "./controllerSessionOps.js";

/**
 * Facade for entry_input (Full-Duplex Input Router, Queue & Agent Controller).
 * Delegates runtime setup, slash routing, turn/steer execution, and session/workspace
 * lifecycle operations to cohesive deep modules.
 */
export class AgentController {
  readonly eventBus: AgentEventBus;
  hookEngine: HookEngine;
  readonly permissionGate: PermissionGate;
  skillLoader: SkillLoader;
  memoryStore: MemoryStore;
  knowledgeTelemetry: KnowledgeTelemetryStore;
  connectorService: ConnectorService;
  mcpClient: McpClientManager;
  readonly planTracker: PlanTracker;
  checkpointManager: CheckpointManager;
  subagentRunner: SubagentRunner;
  pluginLoader: PluginLoader;
  diagnosticsEngine: DiagnosticsEngine;
  readonly backgroundTasks: BackgroundTaskManager;
  repoMapEngine: RepoMapEngine;
  persistentLsp: PersistentLspManager;
  acpHarness: AcpHarnessManager;
  goalRunner: GoalRunner;
  readonly sessionLoopManager = new SessionLoopManager();
  readonly browserController: BrowserController;
  private readonly headlessBrowser = new HeadlessBrowserSession();
  readonly fileStateTracker = new FileStateTracker();
  private readonly autoMemoryExtractor = new AutoMemoryExtractor();
  private readonly autoDream = new AutoDreamConsolidator();
  private readonly approvedContainerSubprojects = new Set<string>();
  private readonly verifierGate = new VerifierGate();
  contextManager: ContextManager;
  private sandbox: SandboxBackend;
  private toolPipeline: ToolPipeline;
  private provider: LLMProvider;
  private reactLoop: ReActLoop;
  private session: SessionStore;

  private agentTeamEnabled = false;
  private activeAcpEngine: AcpChatEngineRequest | null = null;
  private cachedModels: string[] | null = null;
  private exitHandler?: () => void;
  private readonly defaultPermissionMode: PermissionMode;
  private readonly skipExternalMcp: boolean;
  private sessionPermissionModes = new Map<string, PermissionMode>();
  private readonly turnState: ControllerTurnRuntimeState = {
    running: false,
    activeTurnSessionId: null,
    activeAbort: null,
    steerQueue: [],
    followUpQueue: [],
    bgWakeupTimer: null,
    suggestionAbort: null,
    interactiveSuggestionsEnabled: false,
    promptSuggestionsBySession: new Map(),
    titleGenAbortBySession: new Map(),
    titleGenSeqBySession: new Map(),
    surfacedMemoryTopics: new Map(),
    draftSessions: new Map(),
  };
  private readonly adapters: ReturnType<typeof createControllerAdapters>;

  constructor(
    public readonly config: DanCoderConfig,
    options?: { provider?: LLMProvider; resumeSessionId?: string; onExit?: () => void; skipExternalMcp?: boolean },
  ) {
    this.exitHandler = options?.onExit;
    this.skipExternalMcp = Boolean(options?.skipExternalMcp);
    this.defaultPermissionMode = config.permissionMode;
    this.eventBus = new AgentEventBus();
    this.hookEngine = new HookEngine(config.workspaceRoot, config.hooks);
    this.permissionGate = new PermissionGate(config.permissionMode, this.eventBus, config.permissions, (rule: string) => {
      const savedPath = saveProjectAllowRule(this.config.workspaceRoot, rule);
      this.eventBus.emit({ type: "system_notice", level: "info", message: `Persisted allow rule "${rule}" to ${savedPath}.` });
    });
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
    this.session = new SessionStore(config.sessionsDir, config.workspaceRoot, config.model, options?.resumeSessionId);
    this.planTracker = new PlanTracker(
      this.session.sessionDir,
      this.eventBus,
      () => this.permissionGate.getMode(),
      (mode: PermissionMode) => this.applySessionPermissionMode(mode, true),
    );
    this.checkpointManager = new CheckpointManager(config.workspaceRoot, this.session.sessionDir);
    this.diagnosticsEngine = new DiagnosticsEngine(config.workspaceRoot);
    this.backgroundTasks = new BackgroundTaskManager(config.workspaceRoot);
    this.persistentLsp = new PersistentLspManager(config.workspaceRoot, config.lspServers ?? []);
    this.acpHarness = this.createAcpHarnessManager(config.workspaceRoot);
    this.goalRunner = new GoalRunner(config.workspaceRoot);
    this.provider = options?.provider ?? this.buildProvider();
    this.subagentRunner = this.createSubagentRunner();

    const ctrl = this;
    this.adapters = createControllerAdapters({
      config: this.config,
      eventBus: this.eventBus,
      permissionGate: this.permissionGate,
      planTracker: this.planTracker,
      backgroundTasks: this.backgroundTasks,
      sessionLoopManager: this.sessionLoopManager,
      fileStateTracker: this.fileStateTracker,
      headlessBrowser: this.headlessBrowser,
      autoMemoryExtractor: this.autoMemoryExtractor,
      autoDream: this.autoDream,
      verifierGate: this.verifierGate,
      approvedContainerSubprojects: this.approvedContainerSubprojects,
      sessionPermissionModes: this.sessionPermissionModes,
      defaultPermissionMode: this.defaultPermissionMode,
      skipExternalMcp: this.skipExternalMcp,
      turnState: this.turnState,
      get hookEngine() { return ctrl.hookEngine; }, set hookEngine(v) { ctrl.hookEngine = v; },
      get skillLoader() { return ctrl.skillLoader; }, set skillLoader(v) { ctrl.skillLoader = v; },
      get memoryStore() { return ctrl.memoryStore; }, set memoryStore(v) { ctrl.memoryStore = v; },
      get knowledgeTelemetry() { return ctrl.knowledgeTelemetry; }, set knowledgeTelemetry(v) { ctrl.knowledgeTelemetry = v; },
      get connectorService() { return ctrl.connectorService; }, set connectorService(v) { ctrl.connectorService = v; },
      get mcpClient() { return ctrl.mcpClient; }, set mcpClient(v) { ctrl.mcpClient = v; },
      get checkpointManager() { return ctrl.checkpointManager; }, set checkpointManager(v) { ctrl.checkpointManager = v; },
      get subagentRunner() { return ctrl.subagentRunner; }, set subagentRunner(v) { ctrl.subagentRunner = v; },
      get pluginLoader() { return ctrl.pluginLoader; }, set pluginLoader(v) { ctrl.pluginLoader = v; },
      get diagnosticsEngine() { return ctrl.diagnosticsEngine; }, set diagnosticsEngine(v) { ctrl.diagnosticsEngine = v; },
      get repoMapEngine() { return ctrl.repoMapEngine; }, set repoMapEngine(v) { ctrl.repoMapEngine = v; },
      get persistentLsp() { return ctrl.persistentLsp; }, set persistentLsp(v) { ctrl.persistentLsp = v; },
      get acpHarness() { return ctrl.acpHarness; }, set acpHarness(v) { ctrl.acpHarness = v; },
      get goalRunner() { return ctrl.goalRunner; }, set goalRunner(v) { ctrl.goalRunner = v; },
      get contextManager() { return ctrl.contextManager; }, set contextManager(v) { ctrl.contextManager = v; },
      getSandbox: () => this.sandbox, setSandbox: (s) => { this.sandbox = s; },
      getToolPipeline: () => this.toolPipeline,
      getProvider: () => this.provider,
      getReActLoop: () => this.reactLoop,
      getSession: () => this.session, setSession: (s) => { this.session = s; },
      isAgentTeamEnabled: () => this.agentTeamEnabled, setAgentTeamEnabled: (e) => this.setAgentTeamEnabled(e),
      getActiveAcpEngine: () => this.activeAcpEngine, setActiveAcpEngine: (e) => { this.activeAcpEngine = e; },
      buildProviderFromProfile: (p) => this.buildProviderFromProfile(p),
      createAcpHarnessManager: (r) => this.createAcpHarnessManager(r),
      createSubagentRunner: () => this.createSubagentRunner(),
      rebuildLoop: (o) => this.rebuildLoop(o),
      rebuildPipelineAndLoop: (o) => this.rebuildPipelineAndLoop(o),
      applySessionPermissionMode: (m, r) => this.applySessionPermissionMode(m, r),
      interrupt: () => this.interrupt(),
      clearPromptSuggestion: (sid) => this.clearPromptSuggestion(sid),
      getQueueLength: () => this.getQueueLength(),
      getCostAttributionTotalUsd: () => this.getCostAttribution().totalUsd,
      listSavedSessions: () => this.listSavedSessions(),
      getRecentSessionMessages: (l) => this.getRecentSessionMessages(l),
      getDoctorReport: () => this.getDoctorReport(),
      listEvolutionReports: (l) => this.listEvolutionReports(l),
      applyEvolutionSkill: (id, slug) => this.applyEvolutionSkill(id, slug),
      rollbackEvolutionSkill: (slug) => this.rollbackEvolutionSkill(slug),
      runEvolutionCycle: (m) => this.runEvolutionCycle(m),
      runAdversarialReview: (o) => this.runAdversarialReview(o),
      handleConfigCommand: (a) => this.handleConfigCommand(a),
      handlePermissionsCommand: (a) => this.handlePermissionsCommand(a),
      handleDiffCommand: (a) => this.handleDiffCommand(a),
      buildCommitPrompt: (a) => this.buildCommitPrompt(a),
      submitInput: (raw) => this.submitInput(raw),
      submitAcpTurn: (t, e, imgs, o) => this.submitAcpTurn(t, e, imgs, o),
      resumeSessionById: (id) => this.resumeSessionById(id),
      updateProviderRuntime: (o) => this.updateProviderRuntime(o),
      requestExit: () => { this.dispose(); this.exitHandler?.(); },
    });

    this.backgroundTasks.setOnUnexpectedExit((r) => {
      this.turnState.steerQueue.push({
        text: `<task-notification><task-id>${r.id}</task-id><status>crashed</status><exit-code>${r.exitCode}</exit-code><summary>${r.label}: ${r.logs.slice(-6).join(" | ").slice(0, 400)}</summary></task-notification>`,
      });
      scheduleControllerBackgroundWakeup(this.adapters.turnHost);
    });
    this.pluginLoader = createControllerPluginLoader(this.adapters.setupHost, config.workspaceRoot);
    registerControllerBuiltInHooks(this.adapters.setupHost);
    this.toolPipeline = createControllerToolPipeline(this.adapters.setupHost);
    this.browserController = new BrowserController(this.toolPipeline, this.config.workspaceRoot);
    this.reactLoop = createControllerReActLoop(this.adapters.setupHost, this.toolPipeline);
    this.reactLoop.setCumulativeUsage(this.session.getCumulativeUsage());
  }

  private buildProviderFromProfile(p: ProviderProfile): LLMProvider {
    return buildProviderFromParams(
      {
        apiKey: p.apiKey || (p.baseUrl.replace(/\/+$/, "").toLowerCase() === this.config.baseUrl.replace(/\/+$/, "").toLowerCase() ? this.config.apiKey : ""),
        baseUrl: p.baseUrl,
        protocol: p.protocol,
        apiVersion: p.apiVersion,
        proxyMode: p.proxyMode ?? this.config.proxyMode,
        proxyUrl: p.proxyUrl ?? this.config.proxyUrl,
      },
      this.config.streamIdleTimeoutMs,
    );
  }

  private buildProvider(): LLMProvider {
    return buildProviderFromParams(
      {
        apiKey: this.config.apiKey,
        baseUrl: this.config.baseUrl,
        protocol: this.config.protocol,
        apiVersion: this.config.apiVersion,
        proxyMode: this.config.proxyMode,
        proxyUrl: this.config.proxyUrl,
      },
      this.config.streamIdleTimeoutMs,
    );
  }

  private createSubagentRunner(): SubagentRunner {
    return new SubagentRunner({
      config: this.config,
      getProvider: () => this.provider,
      resolveProvider: (p) => this.buildProviderFromProfile(p),
      getSandbox: () => this.sandbox,
      hookEngine: this.hookEngine,
      parentPermissionGate: this.permissionGate,
      parentEventBus: this.eventBus,
      getParentSessionDir: () => this.session.sessionDir,
      getParentMessages: () => this.session.getActiveViewMessages(),
      getReadOnlyLspTools: () => this.persistentLsp.createReadOnlyTools(),
      fileStateTracker: this.fileStateTracker,
      skillLoader: this.skillLoader,
      isTeamModeEnabled: () => this.agentTeamEnabled,
      onBackgroundComplete: (notificationXml) => {
        this.turnState.steerQueue.push({ text: notificationXml });
        scheduleControllerBackgroundWakeup(this.adapters.turnHost);
      },
    });
  }

  private createAcpHarnessManager(workspaceRoot: string): AcpHarnessManager {
    return createAcpHarnessManagerForController(workspaceRoot, {
      getConfig: () => this.config,
      getProvider: () => this.provider,
      getSessionId: () => this.session.sessionId,
      getToolPipeline: () => this.toolPipeline,
      getSandbox: () => this.sandbox,
      getEventBus: () => this.eventBus,
      getPermissionGate: () => this.permissionGate,
      getHookEngine: () => this.hookEngine,
      buildProviderFromParams: (params) => buildProviderFromParams(params, this.config.streamIdleTimeoutMs),
      runAdversarialReview: (opts) => this.runAdversarialReview(opts),
    });
  }

  private rebuildLoop(options?: { resetUsage?: boolean }): void {
    type BudgetCarrier = { getApprovedBudgetUsd?: () => number; setApprovedBudgetUsd?: (usd: number) => void; approvedBudgetUsd?: number };
    const prevLoop = this.reactLoop;
    const prevBudget = prevLoop as unknown as BudgetCarrier | undefined;
    const prevUsage = !options?.resetUsage && prevLoop ? prevLoop.getCumulativeUsage() : null;
    const prevApproved = !options?.resetUsage && prevBudget ? (prevBudget.getApprovedBudgetUsd?.() ?? (typeof prevBudget.approvedBudgetUsd === "number" ? prevBudget.approvedBudgetUsd : 0)) : 0;
    const nextLoop = createControllerReActLoop(this.adapters.setupHost, this.toolPipeline);
    const nextBudget = nextLoop as unknown as BudgetCarrier;
    this.reactLoop = nextLoop;
    if (options?.resetUsage) nextLoop.resetUsage();
    else {
      if (prevUsage) nextLoop.setCumulativeUsage(prevUsage);
      if (prevApproved > 0) {
        if (nextBudget.setApprovedBudgetUsd) nextBudget.setApprovedBudgetUsd(prevApproved);
        else nextBudget.approvedBudgetUsd = prevApproved;
      }
    }
  }

  private rebuildPipelineAndLoop(options?: { resetUsage?: boolean }): void {
    this.toolPipeline = createControllerToolPipeline(this.adapters.setupHost);
    this.browserController.rebindToolPipeline(this.toolPipeline, this.config.workspaceRoot);
    this.rebuildLoop(options);
  }

  private mergeMcpServerConfigs() {
    const map = new Map<string, (typeof this.config.mcpServers)[number]>();
    for (const srv of this.config.mcpServers) map.set(srv.name, srv);
    for (const connSrv of this.connectorService.getActiveMcpConfigs()) map.set(connSrv.name, connSrv);
    return [...map.values()];
  }

  private async syncHostedConnectorMcp(mcpConfig: (typeof this.config.mcpServers)[number] | null, serverName: string): Promise<void> {
    this.mcpClient.setUnauthorizedHandler((srv) => this.connectorService.refreshHeadersForServer(srv));
    if (mcpConfig) await this.mcpClient.upsertServer(mcpConfig);
    else this.mcpClient.removeServer(serverName);
    this.rebuildPipelineAndLoop();
  }

  private applySessionPermissionMode(mode: PermissionMode, recordForSession = true): void {
    this.config.permissionMode = mode;
    this.permissionGate.setMode(mode);
    if (recordForSession && this.session?.sessionId) {
      this.sessionPermissionModes.set(this.session.sessionId, mode);
      persistSessionPermissionMode(this.session.sessionDir, mode);
    }
  }

  private getCommandContext() {
    return {
      config: this.config,
      permissionGate: this.permissionGate,
      rebuildProviderAndLoop: () => { this.provider = this.buildProvider(); this.rebuildLoop(); },
      rebuildSandboxPipelineAndLoop: () => { this.sandbox.dispose?.(); this.sandbox = createSandboxBackend(this.config); this.rebuildPipelineAndLoop(); },
    };
  }

  listAvailableToolsForWorkflow() { return listControllerAvailableToolsForWorkflow(this.toolPipeline); }
  async upsertMcpServerRuntime(cfg: (typeof this.config.mcpServers)[number]) {
    this.mcpClient.setUnauthorizedHandler((srv) => this.connectorService.refreshHeadersForServer(srv));
    const res = await this.mcpClient.upsertServer(cfg);
    this.rebuildPipelineAndLoop();
    return res;
  }
  removeMcpServerRuntime(name: string): void { this.mcpClient.removeServer(name); this.rebuildPipelineAndLoop(); }
  getCostAttribution() { return computeControllerCostAttribution(this.config, this.reactLoop, this.subagentRunner); }
  start(): Promise<void> { return startControllerRuntime(this.adapters.setupHost, () => this.mergeMcpServerConfigs()); }

  dispose(): void {
    if (this.turnState.bgWakeupTimer) { clearTimeout(this.turnState.bgWakeupTimer); this.turnState.bgWakeupTimer = null; }
    for (const ac of this.turnState.titleGenAbortBySession.values()) ac.abort();
    this.turnState.titleGenAbortBySession.clear();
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
    void this.headlessBrowser.dispose();
    void this.autoMemoryExtractor.drainPending(2000);
    this.sandbox.dispose?.();
    this.mcpClient.closeAll();
    (this.connectorService as { dispose?: () => void }).dispose?.();
  }

  isRunning(): boolean { return this.turnState.running; }
  getRunningSessionId(): string | null { return this.turnState.running ? this.turnState.activeTurnSessionId : null; }
  getSessionId(): string { return this.session.sessionId; }
  getProvider(): LLMProvider { return this.provider; }
  setInteractiveSuggestionsEnabled(enabled: boolean): void { this.turnState.interactiveSuggestionsEnabled = enabled; if (!enabled) this.clearPromptSuggestion(); }
  getPromptSuggestion(sessionId = this.session.sessionId): string | null { return this.turnState.promptSuggestionsBySession.get(sessionId) ?? null; }
  getSelfEvolver(): SelfEvolver { return new SelfEvolver(this.config.workspaceRoot); }

  runEvolutionCycle(maxSessions = 10): Promise<EvolutionReport> {
    return this.getSelfEvolver().runEvolutionCycle({ workspaceRoot: this.config.workspaceRoot, sessionsDir: this.config.sessionsDir, skillLoader: this.skillLoader, knowledgeTelemetry: this.knowledgeTelemetry, memoryStore: this.memoryStore, provider: this.provider, model: this.config.fastModel || this.config.model, maxSessions });
  }
  listEvolutionReports(limit = 15): EvolutionReport[] { return this.getSelfEvolver().listReports(limit); }
  applyEvolutionSkill(reportId: string, slug: string) { const res = this.getSelfEvolver().applySkillProposal(reportId, slug, this.skillLoader); if (res.ok) this.rebuildPipelineAndLoop(); return res; }
  rollbackEvolutionSkill(slug: string) { const res = this.getSelfEvolver().rollbackSkill(slug, this.skillLoader); if (res.ok) this.rebuildPipelineAndLoop(); return res; }
  runAdversarialReview(opts?: { mode?: ReviewMode; target?: string; staged?: boolean; models?: string[]; abortSignal?: AbortSignal }): Promise<AdversarialReviewReport> {
    return runAdversarialReview({ workspaceRoot: this.config.workspaceRoot, config: this.config, primaryProvider: this.provider, providerFactory: (profile) => this.buildProviderFromProfile(profile), mode: opts?.mode ?? "review", target: opts?.target, staged: opts?.staged, explicitModels: opts?.models, abortSignal: opts?.abortSignal });
  }
  clearPromptSuggestion(sessionId = this.session.sessionId): void {
    this.turnState.suggestionAbort?.abort();
    this.turnState.suggestionAbort = null;
    if (this.turnState.promptSuggestionsBySession.get(sessionId)) {
      this.turnState.promptSuggestionsBySession.set(sessionId, null);
      this.eventBus.emit({ type: "prompt_suggestion", suggestion: null, sessionId });
    }
  }
  getCumulativeUsage(): TokenUsage { return this.reactLoop.getCumulativeUsage(); }
  getEstimatedContextTokens(): number {
    try { return this.contextManager.buildPayload(this.session, this.toolPipeline.getToolSchemas()).estimatedTokens; } catch { return 0; }
  }
  resumeSessionById(id: string, loaded?: SessionStore): boolean { return resumeControllerSessionById(this.adapters.sessionOpsHost, id, loaded); }
  listSavedSessions() { return SessionStore.listSessions(this.config.sessionsDir, false); }
  getRecentSessionMessages(limit = 10): Array<{ role: "user" | "assistant"; content: string; images?: string[] }> {
    const out: Array<{ role: "user" | "assistant"; content: string; images?: string[] }> = [];
    for (const m of this.session.getAllMessages()) {
      if ((m.role === "user" || m.role === "assistant") && (m.content.trim() || (m.images && m.images.length > 0))) {
        const imgs = m.images?.map((img) => img.dataUrl).filter(Boolean);
        out.push({ role: m.role, content: m.content, images: imgs && imgs.length > 0 ? imgs : undefined });
      }
    }
    return out.slice(-limit);
  }
  getSessionTimeline(limit = 400, end?: number): Array<Record<string, unknown>> { return buildSessionTimeline(this.session.getRecords(), limit, end); }
  getQueueLength(): number { return this.turnState.steerQueue.length + this.turnState.followUpQueue.length; }
  runEphemeralChat(messages: Array<{ role: "user" | "assistant"; content: string }>, options?: { systemPrompt?: string; model?: string; reasoningEffort?: ReasoningEffort }): Promise<string> { return runControllerEphemeralChat(this.config, this.provider, messages, options); }
  cyclePermissionMode(): PermissionMode {
    const order: PermissionMode[] = ["default", "auto-edit", "plan"];
    const next = order[(order.indexOf(this.permissionGate.getMode()) + 1) % order.length];
    this.applySessionPermissionMode(next, true);
    return next;
  }
  handlePermissionsCommand(arg: string): string { return handlePermissionsCommand(this.getCommandContext(), arg); }
  handleDiffCommand(arg: string): string { return handleDiffCommand(this.config.workspaceRoot, arg); }
  buildCommitPrompt(arg: string): string { return buildCommitPrompt(this.config.workspaceRoot, arg); }
  handleConfigCommand(arg: string): string { return handleConfigCommand(this.getCommandContext(), arg); }

  updateProviderRuntime(opts: { baseUrl?: string; apiKey?: string; model?: string; protocol?: ProviderProtocol; apiVersion?: string; imageGenEnabled?: boolean; imageGenProtocol?: ImageGenProtocol; imageGenModel?: string; imageGenBaseUrl?: string; imageGenApiKey?: string; proxyMode?: ProxyMode; proxyUrl?: string }): void {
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
    this.rebuildPipelineAndLoop();
  }
  refreshToolPipeline(): void { this.rebuildPipelineAndLoop(); }
  switchWorkspace(absPath: string) { return switchControllerWorkspace(this.adapters.sessionOpsHost, absPath); }

  async listAvailableModels(forceRefresh = false): Promise<string[]> {
    if (!forceRefresh && this.cachedModels && this.cachedModels.length > 0) return this.cachedModels;
    try {
      if (this.provider.listModels) {
        const fetched = await this.provider.listModels();
        if (fetched.length > 0) {
          this.cachedModels = fetched.includes(this.config.model) ? fetched : [this.config.model, ...fetched];
          return this.cachedModels;
        }
      }
    } catch { /* fallback */ }
    this.cachedModels = [this.config.model];
    return this.cachedModels;
  }

  interrupt(): void {
    this.turnState.steerQueue = [];
    this.turnState.followUpQueue = [];
    if (this.goalRunner.isRunning()) this.goalRunner.requestStop();
    if (this.turnState.activeAbort && !this.turnState.activeAbort.signal.aborted) {
      this.turnState.activeAbort.abort();
      this.eventBus.emit({ type: "system_notice", level: "warn", message: "Interrupt signal sent; stopping active step..." });
    }
  }

  askSideQuestion(rawQuestion: string): Promise<string> { return askControllerSideQuestion(this.adapters.slashHost, rawQuestion); }

  async submitInput(rawInput: string, extraImages?: ImageAttachment[]): Promise<void> {
    const trimmed = rawInput.trim();
    if (!trimmed) return;
    if (trimmed.startsWith("!")) {
      const cmd = trimmed.slice(1).trim();
      if (!cmd) return;
      const res = await this.sandbox.exec(cmd, { cwd: this.config.workspaceRoot, timeoutMs: this.config.toolTimeoutMs });
      const out = [res.stdout.trimEnd(), res.stderr.trimEnd()].filter(Boolean).join("\n");
      this.eventBus.emit({ type: "system_notice", level: res.exitCode === 0 ? "info" : "warn", message: `! ${cmd} (exit ${res.exitCode})\n${out || "(no output)"}` });
      return;
    }
    if (trimmed.startsWith("/")) { await dispatchControllerSlashCommand(this.adapters.slashHost, trimmed); return; }
    if (this.activeAcpEngine) { await this.submitAcpTurn(trimmed, this.activeAcpEngine, extraImages); return; }
    await enqueueOrRunControllerPrompt(this.adapters.turnHost, trimmed, extraImages);
  }

  isAgentTeamEnabled(): boolean { return this.agentTeamEnabled; }
  setAgentTeamEnabled(enabled: boolean): void { this.agentTeamEnabled = enabled; this.toolPipeline.setCoordinatorMode(enabled); }

  private doctorParams() {
    const tools = this.toolPipeline.listTools();
    const activeToolsCount = tools.filter((t) => !t.deferred).length;
    return { config: this.config, providerName: this.provider.name, activeToolsCount, deferredToolsCount: tools.length - activeToolsCount, agentTeamEnabled: this.agentTeamEnabled, permissionMode: this.permissionGate.getMode(), lspServers: this.persistentLsp.getStatusReport().servers, mcpSummary: this.mcpClient.getStatusSummary() };
  }
  getDoctorReport(): DoctorReport { return buildDoctorReport(this.doctorParams()); }
  getDoctorReportAsync(): Promise<DoctorReport> { return buildDoctorReportAsync(this.doctorParams()); }
  getPersistedSessionEngine(): string | null { return readPersistedSessionEngine(this.session.sessionDir); }

  async submitAcpTurn(userText: string, engine: AcpChatEngineRequest, images?: ImageAttachment[], options?: { skipAppendUserMessage?: boolean }): Promise<void> {
    if (this.turnState.running) {
      this.eventBus.emit({ type: "system_notice", level: "warn", message: "当前已有任务在运行中，请等待完成或先点击停止。" });
      return;
    }
    await executeAcpChatTurn(
      {
        acpHarness: this.acpHarness,
        config: this.config,
        eventBus: this.eventBus,
        session: this.session,
        getCumulativeUsage: () => this.reactLoop.getCumulativeUsage(),
        getEstimatedContextTokens: () => this.getEstimatedContextTokens(),
        beginTurnLifecycle: () => {
          const sid = this.session.sessionId;
          this.turnState.draftSessions.delete(sid);
          this.clearPromptSuggestion(sid);
          this.turnState.running = true;
          this.turnState.activeTurnSessionId = sid;
          this.turnState.activeAbort = new AbortController();
          return this.turnState.activeAbort;
        },
        endTurnLifecycle: () => {
          this.turnState.activeAbort = null;
          this.turnState.running = false;
          this.turnState.activeTurnSessionId = null;
        },
        onTurnFinished: (sid) => scheduleControllerAutoSessionTitle(this.adapters.turnHost, sid, this.config.sessionsDir, this.provider),
      },
      userText,
      engine,
      images,
      options,
    );
  }

  retryLastTurn(mode: "continue" | "regenerate" = "continue", acpEngine?: AcpChatEngineRequest | null) {
    return retryControllerLastTurn(this.adapters.turnHost, mode, acpEngine);
  }
}
