import fs from "node:fs";
import path from "node:path";
import type { DanCoderConfig, PermissionMode, SandboxBackend } from "../contracts/types.js";
import { ContextManager } from "../core/contextManager.js";
import { estimateTokensCostUsd, estimateUsageCostUsd } from "../core/costEstimator.js";
import type { ReActLoop } from "../core/reactLoop.js";
import { SessionStore } from "../core/sessionStore.js";
import type { FileStateTracker } from "../tools/fileStateTracker.js";
import { HookEngine } from "../tools/hookEngine.js";
import type { PermissionGate } from "../tools/permissionGate.js";
import { createSandboxBackend } from "../tools/sandbox.js";
import type { ToolPipeline } from "../tools/toolPipeline.js";
import type { AcpHarnessManager } from "../extensions/acpHarnessManager.js";
import type { BackgroundTaskManager } from "../extensions/backgroundTaskManager.js";
import { CheckpointManager } from "../extensions/checkpointManager.js";
import { GoalRunner } from "../extensions/goalRunner.js";
import { KnowledgeTelemetryStore } from "../extensions/knowledgeTelemetry.js";
import { DiagnosticsEngine } from "../extensions/lspDiagnostics.js";
import { MemoryStore } from "../extensions/memoryStore.js";
import { PersistentLspManager } from "../extensions/persistentLsp.js";
import type { PlanTracker } from "../extensions/planTracker.js";
import type { PluginLoader } from "../extensions/pluginLoader.js";
import { RepoMapEngine } from "../extensions/repoMap.js";
import type { SessionLoopManager } from "../extensions/sessionLoopManager.js";
import { SkillLoader } from "../extensions/skillLoader.js";
import type { SubagentRunner } from "../extensions/subagentRunner.js";
import { readPersistedSessionEngine, type AcpChatEngineRequest } from "./acpChatTurn.js";
import { getProjectSessionsDir, loadConfig } from "./configLoader.js";
import { clearWorkspaceLayoutCache } from "./controllerHelpers.js";

export function rememberDraftSessionInMap(draftSessions: Map<string, SessionStore>, sess: SessionStore): void {
  if (sess.isPersisted()) {
    draftSessions.delete(sess.sessionId);
    return;
  }
  draftSessions.set(sess.sessionId, sess);
  if (draftSessions.size > 16) {
    const oldestKey = draftSessions.keys().next().value;
    if (oldestKey) draftSessions.delete(oldestKey);
  }
}

export function readPersistedSessionMode(sessionDir: string): PermissionMode | null {
  try {
    const p = path.join(sessionDir, "session-mode.json");
    if (!fs.existsSync(p)) return null;
    const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as { permissionMode?: string };
    const m = parsed.permissionMode;
    if (m === "default" || m === "auto-edit" || m === "plan" || m === "dontAsk" || m === "bypass") return m;
  } catch {
    // ignore
  }
  return null;
}

export function persistSessionPermissionMode(sessionDir: string, mode: PermissionMode): void {
  try {
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(sessionDir, "session-mode.json"), JSON.stringify({ permissionMode: mode, updatedAt: Date.now() }), "utf8");
  } catch {
    // best-effort persistence
  }
}

export function computeControllerCostAttribution(
  config: DanCoderConfig,
  reactLoop: ReActLoop,
  subagentRunner: SubagentRunner,
): {
  mainUsd: number;
  subagentsUsd: number;
  totalUsd: number;
  budgetUsd: number;
  subagents: Array<{ id: string; role: string; tokens: number; costUsd: number }>;
} {
  const mainUsage = reactLoop.getCumulativeUsage();
  const costOpts = { pricingOverrides: config.modelPricingOverrides, baseUrl: config.baseUrl };
  const mainUsd = estimateUsageCostUsd(config.model, mainUsage, costOpts);
  const subModel = config.fastModel || config.model;
  const subagents = subagentRunner.listSummaries().map((s) => ({
    id: s.id,
    role: s.role,
    tokens: s.tokens,
    costUsd: estimateTokensCostUsd(s.readOnly ? subModel : config.model, s.tokens, costOpts),
  }));
  const subagentsUsd = subagents.reduce((sum, s) => sum + s.costUsd, 0);
  return { mainUsd, subagentsUsd, totalUsd: mainUsd + subagentsUsd, budgetUsd: config.maxSessionCostUsd ?? 0, subagents };
}

export function listControllerAvailableToolsForWorkflow(toolPipeline: ToolPipeline) {
  return toolPipeline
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

export interface ControllerWorkspaceSwitchHost {
  config: DanCoderConfig;
  permissionGate: PermissionGate;
  planTracker: PlanTracker;
  backgroundTasks: BackgroundTaskManager;
  sessionLoopManager: SessionLoopManager;
  fileStateTracker: FileStateTracker;
  defaultPermissionMode: PermissionMode;
  surfacedMemoryTopics: Map<string, Set<string>>;
  approvedContainerSubprojects: Set<string>;
  sessionPermissionModes: Map<string, PermissionMode>;
  draftSessions: Map<string, SessionStore>;
  isRunning: () => boolean;
  interrupt: () => void;
  clearQueues: () => void;
  getSession: () => SessionStore;
  setSession: (next: SessionStore) => void;
  getHookEngine: () => HookEngine;
  setHookEngine: (next: HookEngine) => void;
  getSkillLoader: () => SkillLoader;
  setSkillLoader: (next: SkillLoader) => void;
  getMemoryStore: () => MemoryStore;
  setMemoryStore: (next: MemoryStore) => void;
  setKnowledgeTelemetry: (next: KnowledgeTelemetryStore) => void;
  setDiagnosticsEngine: (next: DiagnosticsEngine) => void;
  getRepoMapEngine: () => RepoMapEngine;
  setRepoMapEngine: (next: RepoMapEngine) => void;
  getPersistentLsp: () => PersistentLspManager;
  setPersistentLsp: (next: PersistentLspManager) => void;
  getAcpHarness: () => AcpHarnessManager;
  setAcpHarness: (next: AcpHarnessManager) => void;
  getGoalRunner: () => GoalRunner;
  setGoalRunner: (next: GoalRunner) => void;
  getCheckpointManager: () => CheckpointManager;
  setCheckpointManager: (next: CheckpointManager) => void;
  setContextManager: (next: ContextManager) => void;
  getSandbox: () => SandboxBackend;
  setSandbox: (next: SandboxBackend) => void;
  getPluginLoader: () => PluginLoader;
  setPluginLoader: (next: PluginLoader) => void;
  getSubagentRunner: () => SubagentRunner;
  setSubagentRunner: (next: SubagentRunner) => void;
  getReActLoop: () => ReActLoop;
  setActiveAcpEngine: (next: AcpChatEngineRequest | null) => void;
  registerBuiltInHooks: () => void;
  createAcpHarnessManager: (root: string) => AcpHarnessManager;
  createPluginLoader: (root: string) => PluginLoader;
  createSubagentRunner: () => SubagentRunner;
  rebuildLoop: (opts?: { resetUsage?: boolean }) => void;
  rebuildPipelineAndLoop: (opts?: { resetUsage?: boolean }) => void;
  applySessionPermissionMode: (mode: PermissionMode, recordForSession?: boolean) => void;
}

export function resumeControllerSessionById(
  host: ControllerWorkspaceSwitchHost,
  id: string,
  loaded?: SessionStore,
): boolean {
  const trimmed = id.trim();
  if (!trimmed) return false;
  if (trimmed === host.getSession().sessionId) return true;
  const targetId =
    trimmed.toLowerCase() === "last" || trimmed.toLowerCase() === "latest"
      ? SessionStore.getLatestSessionId(host.config.sessionsDir)
      : trimmed;
  if (!targetId) return false;

  const draftHit = host.draftSessions.get(targetId);
  if (!draftHit && !SessionStore.hasSession(host.config.sessionsDir, targetId)) return false;

  if (host.isRunning()) host.interrupt();
  rememberDraftSessionInMap(host.draftSessions, host.getSession());
  host.approvedContainerSubprojects.clear();
  const nextSession =
    draftHit ??
    (loaded?.sessionId === targetId && loaded.jsonlPath === path.join(host.config.sessionsDir, targetId, "session.jsonl")
      ? loaded
      : new SessionStore(host.config.sessionsDir, host.config.workspaceRoot, host.config.model, targetId));
  host.setSession(nextSession);
  host.planTracker.switchSessionDir(nextSession.sessionDir);
  host.getCheckpointManager().switchSessionDir(nextSession.sessionDir);
  host.getReActLoop().setCumulativeUsage(nextSession.getCumulativeUsage());
  host.permissionGate.clearSessionAllowed();
  host.getSkillLoader().resetSessionActivations();
  host.getHookEngine().clearSessionCommandRules();
  host.fileStateTracker.clear();
  if (nextSession.isPersisted()) {
    const eng = readPersistedSessionEngine(nextSession.sessionDir);
    host.setActiveAcpEngine(eng ? { agentId: eng } : null);
  }
  const savedMode =
    host.sessionPermissionModes.get(targetId) ??
    readPersistedSessionMode(nextSession.sessionDir) ??
    host.config.permissionMode ??
    host.defaultPermissionMode;
  host.applySessionPermissionMode(savedMode, false);
  return true;
}

export function clearControllerSession(host: ControllerWorkspaceSwitchHost): void {
  if (host.isRunning()) host.interrupt();
  const prev = host.getSession();
  rememberDraftSessionInMap(host.draftSessions, prev);
  host.surfacedMemoryTopics.delete(prev.sessionId);
  host.approvedContainerSubprojects.clear();

  const next = new SessionStore(host.config.sessionsDir, host.config.workspaceRoot, host.config.model);
  host.setSession(next);
  rememberDraftSessionInMap(host.draftSessions, next);
  host.planTracker.switchSessionDir(next.sessionDir);
  host.getCheckpointManager().switchSessionDir(next.sessionDir);
  host.getSkillLoader().reload();
  host.setContextManager(
    new ContextManager(host.config, [
      host.getSkillLoader().buildPromptSection(),
      host.getMemoryStore().buildPromptSection(),
      host.getRepoMapEngine().buildCompactArchitectureHint(12),
    ]),
  );
  host.rebuildLoop({ resetUsage: true });
  host.permissionGate.clearSessionAllowed();
  host.getSkillLoader().resetSessionActivations();
  host.getHookEngine().clearSessionCommandRules();
  host.fileStateTracker.clear();
  host.applySessionPermissionMode(host.defaultPermissionMode, false);
}

export function switchControllerWorkspace(
  host: ControllerWorkspaceSwitchHost,
  absPath: string,
): { workspaceRoot: string; sessionsDir: string; sessionId: string } {
  const resolved = path.resolve(absPath);
  clearWorkspaceLayoutCache(host.config.workspaceRoot);
  clearWorkspaceLayoutCache(resolved);
  host.interrupt();
  host.getSubagentRunner().abortAll();
  host.getSubagentRunner().teamHub.clear();
  host.getPluginLoader().disposeAll();
  host.clearQueues();

  host.config.workspaceRoot = resolved;
  host.config.sessionsDir = getProjectSessionsDir(resolved);
  const freshCfg = loadConfig({ workspaceRoot: resolved, sessionsDir: host.config.sessionsDir });
  host.config.hooks = freshCfg.hooks;
  host.config.permissions = freshCfg.permissions;
  host.permissionGate.replaceStaticRules(freshCfg.permissions);
  (host.config as { untrustedWorkspaceBlocked?: string[] }).untrustedWorkspaceBlocked = freshCfg.untrustedWorkspaceBlocked;

  host.setHookEngine(new HookEngine(resolved, host.config.hooks));
  host.registerBuiltInHooks();

  const skillLoader = new SkillLoader(resolved);
  const memoryStore = new MemoryStore(resolved);
  const telemetry = new KnowledgeTelemetryStore(resolved);
  skillLoader.setTelemetry(telemetry);
  memoryStore.setTelemetry(telemetry);
  host.setSkillLoader(skillLoader);
  host.setMemoryStore(memoryStore);
  host.setKnowledgeTelemetry(telemetry);
  host.surfacedMemoryTopics.clear();
  host.setDiagnosticsEngine(new DiagnosticsEngine(resolved));
  const repoMap = new RepoMapEngine(resolved);
  host.setRepoMapEngine(repoMap);
  host.backgroundTasks.setWorkspaceRoot(resolved);
  host.getPersistentLsp().dispose();
  host.setPersistentLsp(new PersistentLspManager(resolved, host.config.lspServers ?? []));
  host.getAcpHarness().dispose();
  host.setAcpHarness(host.createAcpHarnessManager(resolved));
  host.getGoalRunner().requestStop();
  host.setGoalRunner(new GoalRunner(resolved));
  host.sessionLoopManager.dispose();

  host.approvedContainerSubprojects.clear();
  const nextSession = new SessionStore(host.config.sessionsDir, host.config.workspaceRoot, host.config.model);
  host.setSession(nextSession);
  host.planTracker.switchSessionDir(nextSession.sessionDir);
  host.setCheckpointManager(new CheckpointManager(resolved, nextSession.sessionDir));
  host.setContextManager(
    new ContextManager(host.config, [
      skillLoader.buildPromptSection(),
      memoryStore.buildPromptSection(),
      repoMap.buildCompactArchitectureHint(12),
    ]),
  );

  host.getSandbox().dispose?.();
  host.setSandbox(createSandboxBackend(host.config));
  host.setPluginLoader(host.createPluginLoader(resolved));
  host.setSubagentRunner(host.createSubagentRunner());
  host.rebuildPipelineAndLoop({ resetUsage: true });
  host.permissionGate.clearSessionAllowed();
  skillLoader.resetSessionActivations();
  host.getHookEngine().clearSessionCommandRules();
  host.fileStateTracker.clear();
  host.applySessionPermissionMode(host.defaultPermissionMode, false);

  return { workspaceRoot: host.config.workspaceRoot, sessionsDir: host.config.sessionsDir, sessionId: nextSession.sessionId };
}
