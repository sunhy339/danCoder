import type {
  DanCoderConfig,
  ImageAttachment,
  LLMProvider,
  PermissionMode,
  ProviderProfile,
  SandboxBackend,
  ToolDefinition,
} from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import type { ContextManager } from "../core/contextManager.js";
import { ReActLoop } from "../core/reactLoop.js";
import type { SessionStore } from "../core/sessionStore.js";
import { isWorkspaceTrusted } from "../core/workspaceTrust.js";
import { createBuiltinTools } from "../tools/builtinTools.js";
import { createComputerUseTools, loadComputerUseConfig } from "../tools/computerUseTool.js";
import type { FileStateTracker } from "../tools/fileStateTracker.js";
import type { HookEngine } from "../tools/hookEngine.js";
import { createImageGenTool } from "../tools/imageGenTool.js";
import type { PermissionGate } from "../tools/permissionGate.js";
import { resolveSafePath } from "../tools/sandbox.js";
import { ToolPipeline } from "../tools/toolPipeline.js";
import { createWebTools } from "../tools/webTools.js";
import { createWindowCaptureTools } from "../tools/windowCaptureTool.js";
import type { AcpHarnessManager } from "../extensions/acpHarnessManager.js";
import { createAdversarialReviewTool, type AdversarialReviewReport, type ReviewMode } from "../extensions/adversarialReview.js";
import type { BackgroundTaskManager } from "../extensions/backgroundTaskManager.js";
import type { CheckpointManager } from "../extensions/checkpointManager.js";
import type { ConnectorService } from "../extensions/connectorService.js";
import type { DiagnosticsEngine } from "../extensions/lspDiagnostics.js";
import type { HeadlessBrowserSession } from "../extensions/headlessBrowserSession.js";
import type { McpClientManager } from "../extensions/mcpClient.js";
import type { MemoryStore } from "../extensions/memoryStore.js";
import type { PersistentLspManager } from "../extensions/persistentLsp.js";
import type { PlanTracker } from "../extensions/planTracker.js";
import { PluginLoader } from "../extensions/pluginLoader.js";
import type { RepoMapEngine } from "../extensions/repoMap.js";
import type { SkillLoader } from "../extensions/skillLoader.js";
import { buildSubagentRecoveryReminder } from "../extensions/subagentRecoveryPrompt.js";
import type { SubagentRunner } from "../extensions/subagentRunner.js";
import type { VerifierGate } from "../extensions/verifierGate.js";
import {
  checkUnmentionedSubprojectWriteCached,
  collectUntrustedProjectPluginNames,
  createAskUserQuestionTool,
  createSessionReferenceTools,
} from "./controllerHelpers.js";
import { runAutoVerificationSensor } from "./harnessSensors.js";

export interface ControllerSetupHost {
  config: DanCoderConfig;
  eventBus: AgentEventBus;
  permissionGate: PermissionGate;
  planTracker: PlanTracker;
  backgroundTasks: BackgroundTaskManager;
  fileStateTracker: FileStateTracker;
  headlessBrowser: HeadlessBrowserSession;
  verifierGate: VerifierGate;
  approvedContainerSubprojects: Set<string>;
  getHookEngine: () => HookEngine;
  getSkillLoader: () => SkillLoader;
  getMemoryStore: () => MemoryStore;
  getConnectorService: () => ConnectorService;
  getMcpClient: () => McpClientManager;
  getCheckpointManager: () => CheckpointManager;
  getSubagentRunner: () => SubagentRunner;
  getPluginLoader: () => PluginLoader;
  getDiagnosticsEngine: () => DiagnosticsEngine;
  getRepoMapEngine: () => RepoMapEngine;
  getPersistentLsp: () => PersistentLspManager;
  getAcpHarness: () => AcpHarnessManager;
  getContextManager: () => ContextManager;
  getSandbox: () => SandboxBackend;
  getToolPipeline: () => ToolPipeline | undefined;
  getProvider: () => LLMProvider;
  getSession: () => SessionStore;
  isAgentTeamEnabled: () => boolean;
  skipExternalMcp: boolean;
  buildProviderFromProfile: (p: ProviderProfile) => LLMProvider;
  runAdversarialReview: (opts?: { mode?: ReviewMode; target?: string; staged?: boolean; models?: string[]; abortSignal?: AbortSignal }) => Promise<AdversarialReviewReport>;
  listSavedSessions: () => ReturnType<typeof SessionStore.listSessions>;
  drainMatchingSteers: () => Array<{ text: string; images?: ImageAttachment[]; sessionId?: string }>;
  getQueueLength: () => number;
  getCostAttributionTotalUsd: () => number;
}

export function createControllerPluginLoader(host: ControllerSetupHost, workspaceRoot: string): PluginLoader {
  const trusted = isWorkspaceTrusted(workspaceRoot);
  const disabledPlugins = [
    ...(host.config.disabledPlugins ?? []),
    ...(trusted ? [] : collectUntrustedProjectPluginNames(workspaceRoot)),
  ];
  const loader = new PluginLoader(workspaceRoot, host.getHookEngine(), {
    eventBus: host.eventBus,
    disabledPlugins,
    pluginConfigs: host.config.pluginConfigs,
    allowProjectPlugins: trusted,
    workspaceTrusted: trusted,
  } as ConstructorParameters<typeof PluginLoader>[2]);
  loader.registerService("eventBus", host.eventBus);
  loader.registerService("sandbox", host.getSandbox());
  loader.registerService("lsp", host.getPersistentLsp());
  loader.registerService("repoMap", host.getRepoMapEngine());
  loader.registerService("config", host.config);
  loader.setToolSyncHandlers(
    (tool) => host.getToolPipeline()?.registerTools([tool]),
    (toolName) => host.getToolPipeline()?.unregisterTool(toolName),
  );
  return loader;
}

export function registerControllerBuiltInHooks(host: ControllerSetupHost): void {
  const hookEngine = host.getHookEngine();

  hookEngine.registerPreTool(({ toolName, args }) => {
    if ((toolName === "write_file" || toolName === "edit_file" || toolName === "delete_file") && typeof args.path === "string") {
      const userMessages = host.getSession().getAllMessages().filter((m) => m.role === "user").map((m) => m.content);
      const guard = checkUnmentionedSubprojectWriteCached(
        host.config.workspaceRoot,
        args.path,
        userMessages,
        host.approvedContainerSubprojects,
      );
      if (guard.guarded) {
        if (host.permissionGate.getMode() === "bypass") {
          return {
            action: "block",
            reason: `${guard.reason} (Bypass mode blocked silent cross-project mutation; create a new subdirectory for a standalone project or ask the user via ask_user_question first.)`,
          };
        }
        return { action: "allow", permissionDecision: "ask", permissionDecisionReason: guard.reason };
      }
    }
    if ((toolName === "write_file" || toolName === "edit_file") && typeof args.path === "string") {
      try {
        const abs = resolveSafePath(host.config.workspaceRoot, args.path);
        host.getCheckpointManager().snapshotFileBeforeMutation(abs);
      } catch {
        // Path escape will be caught and rejected by the tool itself
      }
    }
    return { action: "allow" };
  });

  hookEngine.registerPostTool(async ({ toolName, args, isError }) => {
    if (isError) return;
    if ((toolName === "write_file" || toolName === "edit_file" || toolName === "delete_file") && typeof args.path === "string") {
      const guard = checkUnmentionedSubprojectWriteCached(host.config.workspaceRoot, args.path, [], host.approvedContainerSubprojects);
      if (guard.guarded && guard.subproject) host.approvedContainerSubprojects.add(guard.subproject.toLowerCase());
    }
    const extraNotes: string[] = [];

    if ((toolName === "read_file" || toolName === "write_file" || toolName === "edit_file") && typeof args.path === "string") {
      try {
        const skillLoader = host.getSkillLoader();
        const triggered = skillLoader.matchConditionalSkillsForPath(args.path);
        const workspaceTrusted = isWorkspaceTrusted(host.config.workspaceRoot);
        for (const skill of triggered) {
          if (skill.hooks && skill.hooks.length > 0 && (skill.scope === "user" || workspaceTrusted)) {
            for (const h of skill.hooks) host.getHookEngine().addSessionCommandRule(h);
          }
          const body = skillLoader.readSkillBody(skill.name);
          if (body) {
            const snippet = body.length > 8_000 ? `${body.slice(0, 8_000)}\n... [truncated; call load_skill("${skill.name}") for full text]` : body;
            extraNotes.push(`<skill-activated name="${skill.name}" matched-path="${args.path}">\n${snippet}\n</skill-activated>`);
          }
        }
      } catch {
        // Conditional skill activation must never break file tools
      }
    }

    if ((toolName === "write_file" || toolName === "edit_file") && typeof args.path === "string") {
      try {
        const lspRes = await host.getPersistentLsp().diagnoseFileWithEngine(args.path);
        if (lspRes.notes.length > 0) extraNotes.push(...lspRes.notes);
        else if (lspRes.engine === "none") {
          const notes = await host.getDiagnosticsEngine().diagnoseFile(args.path);
          if (notes.length > 0) extraNotes.push(...notes);
        }
      } catch {
        // Post-write diagnostics must never fail or crash a completed file write
      }
    }

    if (extraNotes.length > 0) return { extraNotes };
  });
}

export function createControllerToolPipeline(host: ControllerSetupHost): ToolPipeline {
  const imageGenTool = createImageGenTool(() => host.config);
  if (!host.config.imageGenEnabled) imageGenTool.deferred = true;

  const lspTools = host.getPersistentLsp().createTools().map((t) => ({ ...t, deferred: true }));
  const managePluginsTool = { ...host.getPluginLoader().createManageTool(), deferred: true };
  const webTools = createWebTools(host.config.webSearch);
  const repoMapTools = host.getRepoMapEngine().createTools().map((t) => (t.name === "codebase_search" ? t : { ...t, deferred: true }));
  const memoryTools = host.getMemoryStore().createTools().map((t) => (t.name === "memory_write" ? t : { ...t, deferred: true }));
  const bgTaskTools = host.backgroundTasks.createTools();
  const enterPlanTool = { ...host.planTracker.createEnterPlanTool(), deferred: true };
  const exitPlanTool = { ...host.planTracker.createExitPlanTool(), deferred: host.permissionGate.getMode() !== "plan" };
  const skillLoader = host.getSkillLoader();
  const skillTool = skillLoader.createTool((meta) => {
    if (meta.hooks && meta.hooks.length > 0 && (meta.scope === "user" || isWorkspaceTrusted(host.config.workspaceRoot))) {
      for (const h of meta.hooks) host.getHookEngine().addSessionCommandRule(h);
    }
  });
  if (skillLoader.listSkills().length === 0) skillTool.deferred = true;

  const tools: ToolDefinition<any>[] = [
    ...createBuiltinTools({ fileStateTracker: host.fileStateTracker }),
    ...webTools,
    imageGenTool,
    ...createWindowCaptureTools(),
    ...(loadComputerUseConfig().enabled ? createComputerUseTools() : []),
    ...repoMapTools,
    ...lspTools,
    skillTool,
    ...memoryTools,
    host.planTracker.createTool(),
    ...host.planTracker.createTaskTools(),
    enterPlanTool,
    exitPlanTool,
    ...host.getSubagentRunner().createTools(),
    ...host.verifierGate.createTools({
      config: host.config,
      getProvider: () => host.getProvider(),
      resolveProvider: (p) => host.buildProviderFromProfile(p),
      getRecentMessages: () => host.getSession().getActiveViewMessages(),
      getPlanSnapshot: () => {
        const plan = host.planTracker.getPlan();
        return plan && plan.steps.length > 0 ? host.planTracker.formatSnapshot() : null;
      },
    }),
    createAdversarialReviewTool((args) => host.runAdversarialReview(args)),
    ...host.getAcpHarness().createTools(),
    ...host.headlessBrowser.createTools({ deferred: true }),
    ...bgTaskTools,
    createAskUserQuestionTool(host.eventBus),
    ...createSessionReferenceTools({
      listSavedSessions: () => host.listSavedSessions(),
      getSessionsDir: () => host.config.sessionsDir,
    }),
    managePluginsTool,
    ...host.getPluginLoader().getTools(),
    ...host.getMcpClient().createToolDefinitions(),
  ];

  const pipeline = new ToolPipeline(
    host.config,
    tools,
    host.getHookEngine(),
    host.permissionGate,
    host.getSandbox(),
    host.eventBus,
    () => host.getSession().outputsDir,
    () => host.getSession().sessionId,
  );
  return pipeline;
}

export function buildControllerDurableAnchor(host: Pick<ControllerSetupHost, "planTracker" | "getCheckpointManager" | "getSkillLoader" | "getSubagentRunner">): string | null {
  const sections: string[] = [];
  const plan = host.planTracker.getPlan();
  if (plan && plan.steps.length > 0) {
    const done = plan.steps.filter((s) => s.status === "done").length;
    const lines = plan.steps.map((s, i) => {
      const mark = s.status === "done" ? "[x]" : s.status === "in_progress" ? "[>]" : s.status === "failed" ? "[!]" : "[ ]";
      return `  ${mark} ${i + 1}. ${s.title}`;
    });
    sections.push(`Active Plan (${done}/${plan.steps.length} done) — Goal: ${plan.goal}\n${lines.join("\n")}`);
  }
  const latestCp = host.getCheckpointManager().listCheckpoints()[0];
  const touchedFiles = latestCp ? Object.keys(latestCp.files) : [];
  if (touchedFiles.length > 0) sections.push(`Modified Files in Current Turn: ${touchedFiles.slice(0, 20).join(", ")}`);
  const subRunner = host.getSubagentRunner?.();
  if (subRunner) {
    const subRecovery = buildSubagentRecoveryReminder(subRunner.listSummaries(), (id) => subRunner.canRevivePersisted(id));
    if (subRecovery) sections.push(subRecovery);
  }
  const restoredSkills = host.getSkillLoader().buildPostCompactSkillsRestoration();
  if (restoredSkills) sections.push(restoredSkills);
  return sections.length === 0 ? null : `=== Durable Progress Anchor (Authoritative) ===\n${sections.join("\n\n")}`;
}

export function createControllerReActLoop(host: ControllerSetupHost, toolPipeline: ToolPipeline): ReActLoop {
  const loop = new ReActLoop(
    host.config,
    host.getContextManager(),
    host.getProvider(),
    toolPipeline,
    host.eventBus,
    () => host.drainMatchingSteers(),
    () => host.getQueueLength(),
    () => {
      const reminders: string[] = [];
      const rem = host.planTracker.buildDynamicReminder(host.permissionGate.getMode());
      if (rem) reminders.push(rem);
      const subRunner = host.getSubagentRunner();
      const subRem = buildSubagentRecoveryReminder(
        subRunner.listSummaries(),
        (id) => subRunner.canRevivePersisted(id),
      );
      if (subRem) reminders.push(subRem);
      return reminders;
    },
    (modifiedPaths, abortSignal) =>
      runAutoVerificationSensor(
        {
          workspaceRoot: host.config.workspaceRoot,
          permissionMode: host.permissionGate.getMode(),
          sandbox: host.getSandbox(),
          verifyCommands: host.config.verifyCommands,
        },
        modifiedPaths,
        abortSignal,
      ),
    () => buildControllerDurableAnchor(host),
    (recordCount, step) => {
      host.getCheckpointManager().beginTurn(`[auto-compact milestone @ step ${step}]`, recordCount);
      void host.getHookEngine().runSimpleEvent("PostCompact", {
        session_id: host.getSession().sessionId,
        step,
        record_count: recordCount,
      });
    },
    () => {
      const incomplete = host.planTracker.getIncompleteSteps();
      if (incomplete.length === 0) return null;
      return {
        incompleteCount: incomplete.length,
        snapshot: host.planTracker.formatSnapshot(),
        incompleteSummary: incomplete.map((s) => `- [${s.id}] (${s.status}) ${s.title}`).join("\n"),
      };
    },
    (finalText, aborted, meta) =>
      host.getHookEngine().runStop(finalText, aborted, {
        stopHookActive: meta?.stopHookActive,
        sessionId: host.getSession().sessionId,
        permissionMode: host.permissionGate.getMode() as PermissionMode,
        abortSignal: meta?.abortSignal,
      }),
    (userGoal, modifiedPaths, finalText, abortSignal, turnEvidence) =>
      host.verifierGate.verify(
        host.config,
        host.getProvider(),
        {
          workspaceRoot: host.config.workspaceRoot,
          userGoal,
          modifiedPaths,
          planSnapshot: (() => {
            const plan = host.planTracker.getPlan();
            return plan && plan.steps.length > 0 ? host.planTracker.formatSnapshot() : null;
          })(),
          finalAssistantText: finalText,
          recentMessages: host.getSession().getActiveViewMessages(),
          turnEvidence,
        },
        abortSignal,
        (p) => host.buildProviderFromProfile(p),
      ),
    () => host.getSubagentRunner().hasRunningSubagents(),
    () => host.fileStateTracker.getRecentFilePaths(5),
    async (trigger) => {
      const notes = await host.getHookEngine().runSimpleEvent("PreCompact", {
        session_id: host.getSession().sessionId,
        trigger,
      });
      return notes.length > 0 ? notes.join("\n") : undefined;
    },
  );
  loop.setSessionCostProvider(() => host.getCostAttributionTotalUsd());
  return loop;
}

export async function startControllerRuntime(
  host: ControllerSetupHost,
  mergeMcpServerConfigs: () => DanCoderConfig["mcpServers"],
): Promise<void> {
  const pluginLoader = host.getPluginLoader();
  const plugins = await pluginLoader.loadAll();
  const loadedPlugins = plugins.filter((p) => !p.error);
  if (pluginLoader.getTools().length > 0) {
    host.getToolPipeline()?.registerTools(pluginLoader.getTools());
  }
  if (loadedPlugins.length > 0) {
    host.eventBus.emit({
      type: "system_notice",
      level: "info",
      message: `Loaded ${loadedPlugins.length} plugin(s) (${pluginLoader.getTools().length} tool(s), ${pluginLoader.getCommands().length} command(s)).`,
    });
  }
  for (const p of plugins.filter((x) => x.error)) {
    host.eventBus.emit({ type: "system_notice", level: "warn", message: `Plugin "${p.name}" failed to load: ${p.error}` });
  }

  const blocked = (host.config as { untrustedWorkspaceBlocked?: string[] }).untrustedWorkspaceBlocked;
  if (blocked && blocked.length > 0) {
    host.eventBus.emit({
      type: "system_notice",
      level: "warn",
      message: `Untrusted workspace: ignored ${blocked.join(", ")}. Run /trust to trust this workspace and enable project hooks, plugins, MCP & .env overrides.`,
    });
  }

  if (!host.skipExternalMcp && mergeMcpServerConfigs().length > 0) {
    const mcpClient = host.getMcpClient();
    const connectorService = host.getConnectorService();
    mcpClient.setUnauthorizedHandler((srv) => connectorService.refreshHeadersForServer(srv));
    const mcpRes = await mcpClient.connectAll();
    if (mcpRes.toolCount > 0) {
      host.getToolPipeline()?.registerTools(mcpClient.createToolDefinitions());
      host.eventBus.emit({
        type: "system_notice",
        level: "info",
        message: `Connected ${mcpRes.connectedCount} MCP server(s), registered ${mcpRes.toolCount} tool(s).`,
      });
    }
    for (const err of mcpRes.errors) {
      host.eventBus.emit({ type: "system_notice", level: "warn", message: err });
    }
  }

  const notes = await host.getHookEngine().runSimpleEvent("SessionStart", {
    session_id: host.getSession().sessionId,
    workspace_root: host.config.workspaceRoot,
  });
  for (const note of notes) {
    host.eventBus.emit({ type: "system_notice", level: "info", message: note });
  }
}
