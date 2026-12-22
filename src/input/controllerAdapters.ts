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

/** Narrow mutable workspace-scoped service container shared across controller modules. */
export interface WorkspaceServicesContainer {
  readonly config: DanCoderConfig;
  readonly eventBus: AgentEventBus;
  readonly permissionGate: PermissionGate;
  readonly planTracker: PlanTracker;
  readonly backgroundTasks: BackgroundTaskManager;
  readonly sessionLoopManager: SessionLoopManager;
  readonly fileStateTracker: FileStateTracker;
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
}

/** Narrow private runtime state & lifecycle callbacks owned by AgentController. */
export interface ControllerRuntimeHandles {
  headlessBrowser: HeadlessBrowserSession;
  autoMemoryExtractor: AutoMemoryExtractor;
  autoDream: AutoDreamConsolidator;
  verifierGate: VerifierGate;
  approvedContainerSubprojects: Set<string>;
  sessionPermissionModes: Map<string, PermissionMode>;
  defaultPermissionMode: PermissionMode;
  skipExternalMcp: boolean;
  turnState: ControllerTurnRuntimeState;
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

export function createControllerAdapters(svc: WorkspaceServicesContainer, h: ControllerRuntimeHandles) {
  const setupHost: ControllerSetupHost = {
    config: svc.config,
    eventBus: svc.eventBus,
    permissionGate: svc.permissionGate,
    planTracker: svc.planTracker,
    backgroundTasks: svc.backgroundTasks,
    fileStateTracker: svc.fileStateTracker,
    headlessBrowser: h.headlessBrowser,
    verifierGate: h.verifierGate,
    approvedContainerSubprojects: h.approvedContainerSubprojects,
    getHookEngine: () => svc.hookEngine,
    getSkillLoader: () => svc.skillLoader,
    getMemoryStore: () => svc.memoryStore,
    getConnectorService: () => svc.connectorService,
    getMcpClient: () => svc.mcpClient,
    getCheckpointManager: () => svc.checkpointManager,
    getSubagentRunner: () => svc.subagentRunner,
    getPluginLoader: () => svc.pluginLoader,
    getDiagnosticsEngine: () => svc.diagnosticsEngine,
    getRepoMapEngine: () => svc.repoMapEngine,
    getPersistentLsp: () => svc.persistentLsp,
    getAcpHarness: () => svc.acpHarness,
    getContextManager: () => svc.contextManager,
    getSandbox: h.getSandbox,
    getToolPipeline: () => h.getToolPipeline(),
    getProvider: h.getProvider,
    getSession: h.getSession,
    isAgentTeamEnabled: h.isAgentTeamEnabled,
    skipExternalMcp: h.skipExternalMcp,
    buildProviderFromProfile: h.buildProviderFromProfile,
    runAdversarialReview: h.runAdversarialReview,
    listSavedSessions: h.listSavedSessions,
    drainMatchingSteers: () => drainMatchingControllerSteers(h.turnState, h.getSession().sessionId, h.turnState.activeTurnSessionId),
    getQueueLength: h.getQueueLength,
    getCostAttributionTotalUsd: h.getCostAttributionTotalUsd,
  };

  const turnHost: ControllerTurnRuntimeHost = {
    config: svc.config,
    eventBus: svc.eventBus,
    permissionGate: svc.permissionGate,
    planTracker: svc.planTracker,
    autoMemoryExtractor: h.autoMemoryExtractor,
    autoDream: h.autoDream,
    state: h.turnState,
    getHookEngine: () => svc.hookEngine,
    getSkillLoader: () => svc.skillLoader,
    getMemoryStore: () => svc.memoryStore,
    getMcpClient: () => svc.mcpClient,
    getCheckpointManager: () => svc.checkpointManager,
    getSubagentRunner: () => svc.subagentRunner,
    getContextManager: () => svc.contextManager,
    getToolPipeline: h.getToolPipeline,
    getProvider: h.getProvider,
    getReActLoop: h.getReActLoop,
    getSession: h.getSession,
    isAgentTeamEnabled: h.isAgentTeamEnabled,
    getActiveAcpEngine: h.getActiveAcpEngine,
    buildPreflightContext: (promptText, alreadyAttached) =>
      buildPreflightContext(svc.config.workspaceRoot, promptText, alreadyAttached, svc.fileStateTracker),
    clearPromptSuggestion: h.clearPromptSuggestion,
    submitAcpTurn: h.submitAcpTurn,
  };

  const sessionOpsHost: ControllerWorkspaceSwitchHost = {
    config: svc.config,
    permissionGate: svc.permissionGate,
    planTracker: svc.planTracker,
    backgroundTasks: svc.backgroundTasks,
    sessionLoopManager: svc.sessionLoopManager,
    fileStateTracker: svc.fileStateTracker,
    defaultPermissionMode: h.defaultPermissionMode,
    surfacedMemoryTopics: h.turnState.surfacedMemoryTopics,
    approvedContainerSubprojects: h.approvedContainerSubprojects,
    sessionPermissionModes: h.sessionPermissionModes,
    draftSessions: h.turnState.draftSessions,
    isRunning: () => h.turnState.running,
    interrupt: h.interrupt,
    clearQueues: () => { h.turnState.steerQueue = []; h.turnState.followUpQueue = []; },
    getSession: h.getSession,
    setSession: h.setSession,
    getHookEngine: () => svc.hookEngine, setHookEngine: (next) => { svc.hookEngine = next; },
    getSkillLoader: () => svc.skillLoader, setSkillLoader: (next) => { svc.skillLoader = next; },
    getMemoryStore: () => svc.memoryStore, setMemoryStore: (next) => { svc.memoryStore = next; },
    setKnowledgeTelemetry: (next) => { svc.knowledgeTelemetry = next; },
    setDiagnosticsEngine: (next) => { svc.diagnosticsEngine = next; },
    getRepoMapEngine: () => svc.repoMapEngine, setRepoMapEngine: (next) => { svc.repoMapEngine = next; },
    getPersistentLsp: () => svc.persistentLsp, setPersistentLsp: (next) => { svc.persistentLsp = next; },
    getAcpHarness: () => svc.acpHarness, setAcpHarness: (next) => { svc.acpHarness = next; },
    getGoalRunner: () => svc.goalRunner, setGoalRunner: (next) => { svc.goalRunner = next; },
    getCheckpointManager: () => svc.checkpointManager, setCheckpointManager: (next) => { svc.checkpointManager = next; },
    setContextManager: (next) => { svc.contextManager = next; },
    getSandbox: h.getSandbox, setSandbox: h.setSandbox,
    getPluginLoader: () => svc.pluginLoader, setPluginLoader: (next) => { svc.pluginLoader = next; },
    getSubagentRunner: () => svc.subagentRunner, setSubagentRunner: (next) => { svc.subagentRunner = next; },
    getReActLoop: h.getReActLoop,
    setActiveAcpEngine: h.setActiveAcpEngine,
    registerBuiltInHooks: () => registerControllerBuiltInHooks(setupHost),
    createAcpHarnessManager: h.createAcpHarnessManager,
    createPluginLoader: (root) => createControllerPluginLoader(setupHost, root),
    createSubagentRunner: h.createSubagentRunner,
    rebuildLoop: h.rebuildLoop,
    rebuildPipelineAndLoop: h.rebuildPipelineAndLoop,
    applySessionPermissionMode: h.applySessionPermissionMode,
  };

  const slashHost: ControllerSlashRouterHost = {
    config: svc.config,
    eventBus: svc.eventBus,
    permissionGate: svc.permissionGate,
    planTracker: svc.planTracker,
    backgroundTasks: svc.backgroundTasks,
    sessionLoopManager: svc.sessionLoopManager,
    fileStateTracker: svc.fileStateTracker,
    autoDream: h.autoDream,
    getHookEngine: () => svc.hookEngine, setHookEngine: (next) => { svc.hookEngine = next; },
    getSkillLoader: () => svc.skillLoader,
    getMemoryStore: () => svc.memoryStore,
    getMcpClient: () => svc.mcpClient,
    getCheckpointManager: () => svc.checkpointManager,
    getSubagentRunner: () => svc.subagentRunner, setSubagentRunner: (next) => { svc.subagentRunner = next; },
    getPluginLoader: () => svc.pluginLoader, setPluginLoader: (next) => { svc.pluginLoader = next; },
    getRepoMapEngine: () => svc.repoMapEngine,
    getPersistentLsp: () => svc.persistentLsp,
    getAcpHarness: () => svc.acpHarness,
    getGoalRunner: () => svc.goalRunner,
    getContextManager: () => svc.contextManager,
    getSandbox: h.getSandbox,
    setSandboxMode: (mode: SandboxMode) => {
      svc.config.sandboxMode = mode;
      h.getSandbox().dispose?.();
      h.setSandbox(createSandboxBackend(svc.config));
      h.rebuildPipelineAndLoop();
    },
    getToolPipeline: h.getToolPipeline,
    getProvider: h.getProvider,
    getReActLoop: h.getReActLoop,
    getSession: h.getSession,
    setSession: h.setSession,
    isRunning: () => h.turnState.running,
    getActiveAbort: () => h.turnState.activeAbort,
    getActiveAcpEngine: h.getActiveAcpEngine,
    setActiveAcpEngine: h.setActiveAcpEngine,
    isAgentTeamEnabled: h.isAgentTeamEnabled,
    setAgentTeamEnabled: h.setAgentTeamEnabled,
    applySessionPermissionMode: h.applySessionPermissionMode,
    clearSession: () => clearControllerSession(sessionOpsHost),
    resumeSessionById: h.resumeSessionById,
    buildDurableProgressAnchor: () => buildControllerDurableAnchor(setupHost),
    runDoctorSummary: () => formatDoctorReport(h.getDoctorReport()),
    listEvolutionReports: h.listEvolutionReports,
    applyEvolutionSkill: h.applyEvolutionSkill,
    rollbackEvolutionSkill: h.rollbackEvolutionSkill,
    runEvolutionCycle: h.runEvolutionCycle,
    runAdversarialReview: h.runAdversarialReview,
    getRecentSessionMessages: h.getRecentSessionMessages,
    runGoalTurn: async (prompt, signal, iteration, goalPreview) => {
      const sid = h.getSession().sessionId;
      h.turnState.draftSessions.delete(sid);
      h.clearPromptSuggestion(sid);
      h.turnState.running = true;
      h.turnState.activeTurnSessionId = sid;
      h.turnState.activeAbort = new AbortController();
      svc.checkpointManager.beginTurn(`[Goal #${iteration}] ${goalPreview}`, h.getSession().getRecordCount());
      const onAbort = () => h.turnState.activeAbort?.abort();
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        const res = await h.getReActLoop().runTurn(h.getSession(), prompt, h.turnState.activeAbort.signal);
        return { finalText: res.finalText, aborted: res.aborted };
      } finally {
        signal.removeEventListener("abort", onAbort);
        h.turnState.activeAbort = null;
        h.turnState.running = false;
        h.turnState.activeTurnSessionId = null;
      }
    },
    handleConfigCommand: h.handleConfigCommand,
    handlePermissionsCommand: h.handlePermissionsCommand,
    handleDiffCommand: h.handleDiffCommand,
    buildCommitPrompt: h.buildCommitPrompt,
    registerBuiltInHooks: () => registerControllerBuiltInHooks(setupHost),
    createPluginLoader: (root) => createControllerPluginLoader(setupHost, root),
    createSubagentRunner: h.createSubagentRunner,
    rebuildPipelineAndLoop: h.rebuildPipelineAndLoop,
    submitInput: h.submitInput,
    enqueueOrRunPrompt: (prompt) => enqueueOrRunControllerPrompt(turnHost, prompt),
    maskKey: (k) => (k ? (k.length <= 10 ? "***" : `${k.slice(0, 6)}...${k.slice(-4)}`) : "(not set)"),
    updateProviderRuntime: h.updateProviderRuntime,
    requestExit: h.requestExit,
  };

  return { setupHost, turnHost, sessionOpsHost, slashHost };
}
