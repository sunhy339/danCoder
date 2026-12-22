import type {
  DanCoderConfig,
  ImageAttachment,
  LLMProvider,
  PermissionMode,
  ProviderProfile,
  ProviderProtocol,
  SandboxBackend,
  SandboxMode,
} from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import type { ContextManager } from "../core/contextManager.js";
import type { ReActLoop } from "../core/reactLoop.js";
import type { SessionStore } from "../core/sessionStore.js";
import type { FileStateTracker } from "../tools/fileStateTracker.js";
import type { HookEngine } from "../tools/hookEngine.js";
import type { PermissionGate } from "../tools/permissionGate.js";
import { createSandboxBackend } from "../tools/sandbox.js";
import type { ToolPipeline } from "../tools/toolPipeline.js";
import type { AcpHarnessManager } from "../extensions/acpHarnessManager.js";
import type { AdversarialReviewReport, ReviewMode } from "../extensions/adversarialReview.js";
import type { AutoDreamConsolidator } from "../extensions/autoDream.js";
import type { AutoMemoryExtractor } from "../extensions/autoMemoryExtractor.js";
import type { BackgroundTaskManager } from "../extensions/backgroundTaskManager.js";
import type { CheckpointManager } from "../extensions/checkpointManager.js";
import type { ConnectorService } from "../extensions/connectorService.js";
import type { GoalRunner } from "../extensions/goalRunner.js";
import type { HeadlessBrowserSession } from "../extensions/headlessBrowserSession.js";
import type { KnowledgeTelemetryStore } from "../extensions/knowledgeTelemetry.js";
import type { DiagnosticsEngine } from "../extensions/lspDiagnostics.js";
import type { McpClientManager } from "../extensions/mcpClient.js";
import type { MemoryStore } from "../extensions/memoryStore.js";
import type { PersistentLspManager } from "../extensions/persistentLsp.js";
import type { PlanTracker } from "../extensions/planTracker.js";
import type { PluginLoader } from "../extensions/pluginLoader.js";
import type { RepoMapEngine } from "../extensions/repoMap.js";
import type { EvolutionReport } from "../extensions/selfEvolver.js";
import type { SessionLoopManager } from "../extensions/sessionLoopManager.js";
import type { SkillLoader } from "../extensions/skillLoader.js";
import type { SubagentRunner } from "../extensions/subagentRunner.js";
import type { VerifierGate } from "../extensions/verifierGate.js";
import type { AcpChatEngineRequest } from "./acpChatTurn.js";
import { buildPreflightContext, formatDoctorReport, type DoctorReport } from "./harnessSensors.js";
import {
  buildControllerDurableAnchor,
  createControllerPluginLoader,
  registerControllerBuiltInHooks,
  type ControllerSetupHost,
} from "./controllerRuntimeSetup.js";
import type { ControllerSlashRouterHost } from "./controllerSlashRouter.js";
import {
  drainMatchingControllerSteers,
  enqueueOrRunControllerPrompt,
  type ControllerTurnRuntimeHost,
  type ControllerTurnRuntimeState,
} from "./controllerTurnRuntime.js";
import { clearControllerSession, type ControllerWorkspaceSwitchHost } from "./controllerSessionOps.js";

export interface ControllerInternalBridge {
  config: DanCoderConfig;
  eventBus: AgentEventBus;
  permissionGate: PermissionGate;
  planTracker: PlanTracker;
  backgroundTasks: BackgroundTaskManager;
  sessionLoopManager: SessionLoopManager;
  fileStateTracker: FileStateTracker;
  headlessBrowser: HeadlessBrowserSession;
  autoMemoryExtractor: AutoMemoryExtractor;
  autoDream: AutoDreamConsolidator;
  verifierGate: VerifierGate;
  approvedContainerSubprojects: Set<string>;
  sessionPermissionModes: Map<string, PermissionMode>;
  defaultPermissionMode: PermissionMode;
  skipExternalMcp: boolean;
  turnState: ControllerTurnRuntimeState;
  hookEngine: HookEngine;
  skillLoader: SkillLoader;
  memoryStore: MemoryStore;
  knowledgeTelemetry: KnowledgeTelemetryStore;
  connectorService: ConnectorService;
  mcpClient: McpClientManager;
  checkpointManager: CheckpointManager;
  subagentRunner: SubagentRunner;
  pluginLoader: PluginLoader;
  diagnosticsEngine: DiagnosticsEngine;
  repoMapEngine: RepoMapEngine;
  persistentLsp: PersistentLspManager;
  acpHarness: AcpHarnessManager;
  goalRunner: GoalRunner;
  contextManager: ContextManager;
  getSandbox: () => SandboxBackend;
  setSandbox: (s: SandboxBackend) => void;
  getToolPipeline: () => ToolPipeline;
  getProvider: () => LLMProvider;
  getReActLoop: () => ReActLoop;
  getSession: () => SessionStore;
  setSession: (s: SessionStore) => void;
  isAgentTeamEnabled: () => boolean;
  setAgentTeamEnabled: (enabled: boolean) => void;
  getActiveAcpEngine: () => AcpChatEngineRequest | null;
  setActiveAcpEngine: (e: AcpChatEngineRequest | null) => void;
  buildProviderFromProfile: (p: ProviderProfile) => LLMProvider;
  createAcpHarnessManager: (root: string) => AcpHarnessManager;
  createSubagentRunner: () => SubagentRunner;
  rebuildLoop: (opts?: { resetUsage?: boolean }) => void;
  rebuildPipelineAndLoop: (opts?: { resetUsage?: boolean }) => void;
  applySessionPermissionMode: (mode: PermissionMode, recordForSession?: boolean) => void;
  interrupt: () => void;
  clearPromptSuggestion: (sid?: string) => void;
  getQueueLength: () => number;
  getCostAttributionTotalUsd: () => number;
  listSavedSessions: () => ReturnType<typeof SessionStore.listSessions>;
  getRecentSessionMessages: (limit?: number) => Array<{ role: "user" | "assistant"; content: string; images?: string[] }>;
  getDoctorReport: () => DoctorReport;
  listEvolutionReports: (limit?: number) => EvolutionReport[];
  applyEvolutionSkill: (reportId: string, slug: string) => { ok: boolean; path?: string; error?: string };
  rollbackEvolutionSkill: (slug: string) => { ok: boolean; error?: string };
  runEvolutionCycle: (maxSessions?: number) => Promise<EvolutionReport>;
  runAdversarialReview: (opts?: { mode?: ReviewMode; target?: string; staged?: boolean; models?: string[]; abortSignal?: AbortSignal }) => Promise<AdversarialReviewReport>;
  handleConfigCommand: (arg: string) => string;
  handlePermissionsCommand: (arg: string) => string;
  handleDiffCommand: (arg: string) => string;
  buildCommitPrompt: (arg: string) => string;
  submitInput: (raw: string) => Promise<void>;
  submitAcpTurn: (text: string, engine: AcpChatEngineRequest, images?: ImageAttachment[], opts?: { skipAppendUserMessage?: boolean }) => Promise<void>;
  resumeSessionById: (id: string) => boolean;
  updateProviderRuntime: (opts: { baseUrl?: string; apiKey?: string; model?: string; protocol?: ProviderProtocol }) => void;
  requestExit: () => void;
}

export function createControllerAdapters(b: ControllerInternalBridge) {
  const setupHost: ControllerSetupHost = {
    config: b.config,
    eventBus: b.eventBus,
    permissionGate: b.permissionGate,
    planTracker: b.planTracker,
    backgroundTasks: b.backgroundTasks,
    fileStateTracker: b.fileStateTracker,
    headlessBrowser: b.headlessBrowser,
    verifierGate: b.verifierGate,
    approvedContainerSubprojects: b.approvedContainerSubprojects,
    getHookEngine: () => b.hookEngine,
    getSkillLoader: () => b.skillLoader,
    getMemoryStore: () => b.memoryStore,
    getConnectorService: () => b.connectorService,
    getMcpClient: () => b.mcpClient,
    getCheckpointManager: () => b.checkpointManager,
    getSubagentRunner: () => b.subagentRunner,
    getPluginLoader: () => b.pluginLoader,
    getDiagnosticsEngine: () => b.diagnosticsEngine,
    getRepoMapEngine: () => b.repoMapEngine,
    getPersistentLsp: () => b.persistentLsp,
    getAcpHarness: () => b.acpHarness,
    getContextManager: () => b.contextManager,
    getSandbox: b.getSandbox,
    getToolPipeline: () => b.getToolPipeline(),
    getProvider: b.getProvider,
    getSession: b.getSession,
    isAgentTeamEnabled: b.isAgentTeamEnabled,
    skipExternalMcp: b.skipExternalMcp,
    buildProviderFromProfile: b.buildProviderFromProfile,
    runAdversarialReview: b.runAdversarialReview,
    listSavedSessions: b.listSavedSessions,
    drainMatchingSteers: () => drainMatchingControllerSteers(b.turnState, b.getSession().sessionId, b.turnState.activeTurnSessionId),
    getQueueLength: b.getQueueLength,
    getCostAttributionTotalUsd: b.getCostAttributionTotalUsd,
  };

  const turnHost: ControllerTurnRuntimeHost = {
    config: b.config,
    eventBus: b.eventBus,
    permissionGate: b.permissionGate,
    planTracker: b.planTracker,
    autoMemoryExtractor: b.autoMemoryExtractor,
    autoDream: b.autoDream,
    state: b.turnState,
    getHookEngine: () => b.hookEngine,
    getSkillLoader: () => b.skillLoader,
    getMemoryStore: () => b.memoryStore,
    getMcpClient: () => b.mcpClient,
    getCheckpointManager: () => b.checkpointManager,
    getSubagentRunner: () => b.subagentRunner,
    getContextManager: () => b.contextManager,
    getToolPipeline: b.getToolPipeline,
    getProvider: b.getProvider,
    getReActLoop: b.getReActLoop,
    getSession: b.getSession,
    isAgentTeamEnabled: b.isAgentTeamEnabled,
    getActiveAcpEngine: b.getActiveAcpEngine,
    buildPreflightContext: (promptText, alreadyAttached) =>
      buildPreflightContext(b.config.workspaceRoot, promptText, alreadyAttached, b.fileStateTracker),
    clearPromptSuggestion: b.clearPromptSuggestion,
    submitAcpTurn: b.submitAcpTurn,
  };

  const sessionOpsHost: ControllerWorkspaceSwitchHost = {
    config: b.config,
    permissionGate: b.permissionGate,
    planTracker: b.planTracker,
    backgroundTasks: b.backgroundTasks,
    sessionLoopManager: b.sessionLoopManager,
    fileStateTracker: b.fileStateTracker,
    defaultPermissionMode: b.defaultPermissionMode,
    surfacedMemoryTopics: b.turnState.surfacedMemoryTopics,
    approvedContainerSubprojects: b.approvedContainerSubprojects,
    sessionPermissionModes: b.sessionPermissionModes,
    draftSessions: b.turnState.draftSessions,
    isRunning: () => b.turnState.running,
    interrupt: b.interrupt,
    clearQueues: () => { b.turnState.steerQueue = []; b.turnState.followUpQueue = []; },
    getSession: b.getSession,
    setSession: b.setSession,
    getHookEngine: () => b.hookEngine,
    setHookEngine: (next) => { b.hookEngine = next; },
    getSkillLoader: () => b.skillLoader,
    setSkillLoader: (next) => { b.skillLoader = next; },
    getMemoryStore: () => b.memoryStore,
    setMemoryStore: (next) => { b.memoryStore = next; },
    setKnowledgeTelemetry: (next) => { b.knowledgeTelemetry = next; },
    setDiagnosticsEngine: (next) => { b.diagnosticsEngine = next; },
    getRepoMapEngine: () => b.repoMapEngine,
    setRepoMapEngine: (next) => { b.repoMapEngine = next; },
    getPersistentLsp: () => b.persistentLsp,
    setPersistentLsp: (next) => { b.persistentLsp = next; },
    getAcpHarness: () => b.acpHarness,
    setAcpHarness: (next) => { b.acpHarness = next; },
    getGoalRunner: () => b.goalRunner,
    setGoalRunner: (next) => { b.goalRunner = next; },
    getCheckpointManager: () => b.checkpointManager,
    setCheckpointManager: (next) => { b.checkpointManager = next; },
    setContextManager: (next) => { b.contextManager = next; },
    getSandbox: b.getSandbox,
    setSandbox: b.setSandbox,
    getPluginLoader: () => b.pluginLoader,
    setPluginLoader: (next) => { b.pluginLoader = next; },
    getSubagentRunner: () => b.subagentRunner,
    setSubagentRunner: (next) => { b.subagentRunner = next; },
    getReActLoop: b.getReActLoop,
    setActiveAcpEngine: b.setActiveAcpEngine,
    registerBuiltInHooks: () => registerControllerBuiltInHooks(setupHost),
    createAcpHarnessManager: b.createAcpHarnessManager,
    createPluginLoader: (root) => createControllerPluginLoader(setupHost, root),
    createSubagentRunner: b.createSubagentRunner,
    rebuildLoop: b.rebuildLoop,
    rebuildPipelineAndLoop: b.rebuildPipelineAndLoop,
    applySessionPermissionMode: b.applySessionPermissionMode,
  };

  const slashHost: ControllerSlashRouterHost = {
    config: b.config,
    eventBus: b.eventBus,
    permissionGate: b.permissionGate,
    planTracker: b.planTracker,
    backgroundTasks: b.backgroundTasks,
    sessionLoopManager: b.sessionLoopManager,
    fileStateTracker: b.fileStateTracker,
    autoDream: b.autoDream,
    getHookEngine: () => b.hookEngine,
    setHookEngine: (next) => { b.hookEngine = next; },
    getSkillLoader: () => b.skillLoader,
    getMemoryStore: () => b.memoryStore,
    getMcpClient: () => b.mcpClient,
    getCheckpointManager: () => b.checkpointManager,
    getSubagentRunner: () => b.subagentRunner,
    setSubagentRunner: (next) => { b.subagentRunner = next; },
    getPluginLoader: () => b.pluginLoader,
    setPluginLoader: (next) => { b.pluginLoader = next; },
    getRepoMapEngine: () => b.repoMapEngine,
    getPersistentLsp: () => b.persistentLsp,
    getAcpHarness: () => b.acpHarness,
    getGoalRunner: () => b.goalRunner,
    getContextManager: () => b.contextManager,
    getSandbox: b.getSandbox,
    setSandboxMode: (mode: SandboxMode) => {
      b.config.sandboxMode = mode;
      b.getSandbox().dispose?.();
      b.setSandbox(createSandboxBackend(b.config));
      b.rebuildPipelineAndLoop();
    },
    getToolPipeline: b.getToolPipeline,
    getProvider: b.getProvider,
    getReActLoop: b.getReActLoop,
    getSession: b.getSession,
    setSession: b.setSession,
    isRunning: () => b.turnState.running,
    getActiveAbort: () => b.turnState.activeAbort,
    getActiveAcpEngine: b.getActiveAcpEngine,
    setActiveAcpEngine: b.setActiveAcpEngine,
    isAgentTeamEnabled: b.isAgentTeamEnabled,
    setAgentTeamEnabled: b.setAgentTeamEnabled,
    applySessionPermissionMode: b.applySessionPermissionMode,
    clearSession: () => clearControllerSession(sessionOpsHost),
    resumeSessionById: b.resumeSessionById,
    buildDurableProgressAnchor: () => buildControllerDurableAnchor(setupHost),
    runDoctorSummary: () => formatDoctorReport(b.getDoctorReport()),
    listEvolutionReports: b.listEvolutionReports,
    applyEvolutionSkill: b.applyEvolutionSkill,
    rollbackEvolutionSkill: b.rollbackEvolutionSkill,
    runEvolutionCycle: b.runEvolutionCycle,
    runAdversarialReview: b.runAdversarialReview,
    getRecentSessionMessages: b.getRecentSessionMessages,
    runGoalTurn: async (prompt, signal, iteration, goalPreview) => {
      const sid = b.getSession().sessionId;
      b.turnState.draftSessions.delete(sid);
      b.clearPromptSuggestion(sid);
      b.turnState.running = true;
      b.turnState.activeTurnSessionId = sid;
      b.turnState.activeAbort = new AbortController();
      b.checkpointManager.beginTurn(`[Goal #${iteration}] ${goalPreview}`, b.getSession().getRecordCount());
      const onAbort = () => b.turnState.activeAbort?.abort();
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        const res = await b.getReActLoop().runTurn(b.getSession(), prompt, b.turnState.activeAbort.signal);
        return { finalText: res.finalText, aborted: res.aborted };
      } finally {
        signal.removeEventListener("abort", onAbort);
        b.turnState.activeAbort = null;
        b.turnState.running = false;
        b.turnState.activeTurnSessionId = null;
      }
    },
    handleConfigCommand: b.handleConfigCommand,
    handlePermissionsCommand: b.handlePermissionsCommand,
    handleDiffCommand: b.handleDiffCommand,
    buildCommitPrompt: b.buildCommitPrompt,
    registerBuiltInHooks: () => registerControllerBuiltInHooks(setupHost),
    createPluginLoader: (root) => createControllerPluginLoader(setupHost, root),
    createSubagentRunner: b.createSubagentRunner,
    rebuildPipelineAndLoop: b.rebuildPipelineAndLoop,
    submitInput: b.submitInput,
    enqueueOrRunPrompt: (prompt) => enqueueOrRunControllerPrompt(turnHost, prompt),
    maskKey: (k) => (k ? (k.length <= 10 ? "***" : `${k.slice(0, 6)}...${k.slice(-4)}`) : "(not set)"),
    updateProviderRuntime: b.updateProviderRuntime,
    requestExit: b.requestExit,
  };

  return { setupHost, turnHost, sessionOpsHost, slashHost };
}
