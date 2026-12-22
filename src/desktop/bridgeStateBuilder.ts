import type {
  ApprovalDecision,
  ContinueDecision,
  PlanApprovalDecision,
  UserQuestionAnswer,
} from "../contracts/types.js";
import type { AgentController } from "../input/agentController.js";
import { getEffectiveMaxContextTokens } from "../core/contextManager.js";
import { detectModelFamily } from "../core/promptAdapter.js";
import { sanitizeDisplayMessage } from "./bridgeSecurity.js";
import type { ImBotManager } from "./imBotManager.js";
import { compactTimeline } from "./routes/timelineOutput.js";
import { readSessionEngineTag, readWorkspaceGitInfo } from "./routes/workspaceGitHelper.js";

export interface BridgePendingPrompts {
  approvals: Map<string, { resolve: (d: ApprovalDecision) => void; request: Record<string, unknown>; sessionId: string }>;
  questions: Map<string, { resolve: (a: UserQuestionAnswer) => void; request: Record<string, unknown>; sessionId: string }>;
  planApprovals: Map<string, { resolve: (d: PlanApprovalDecision) => void; plan: Record<string, unknown>; sessionId: string }>;
  continues: Map<string, { resolve: (d: ContinueDecision) => void; reason: string; step: number; sessionId: string }>;
}

export function createBridgePendingPrompts(): BridgePendingPrompts {
  return {
    approvals: new Map(),
    questions: new Map(),
    planApprovals: new Map(),
    continues: new Map(),
  };
}

export function clearBridgePendingPrompts(
  pending: BridgePendingPrompts,
  imBotManager: ImBotManager | null,
  sessionId?: string,
): void {
  for (const [callId, entry] of [...pending.approvals.entries()]) {
    if (sessionId && entry.sessionId !== sessionId) continue;
    pending.approvals.delete(callId);
    imBotManager?.clearRelayedApproval(callId);
    try { entry.resolve({ callId, decision: "deny", reason: "Session interrupted or ended." }); } catch { /* ignore */ }
  }
  for (const [id, entry] of [...pending.questions.entries()]) {
    if (sessionId && entry.sessionId !== sessionId) continue;
    pending.questions.delete(id);
    try { entry.resolve({ selected: [], cancelled: true }); } catch { /* ignore */ }
  }
  for (const [id, entry] of [...pending.planApprovals.entries()]) {
    if (sessionId && entry.sessionId !== sessionId) continue;
    pending.planApprovals.delete(id);
    try { entry.resolve({ decision: "keep_planning", feedback: "Session interrupted or ended." }); } catch { /* ignore */ }
  }
  for (const [id, entry] of [...pending.continues.entries()]) {
    if (sessionId && entry.sessionId !== sessionId) continue;
    pending.continues.delete(id);
    try { entry.resolve({ continueRunning: false, extraSteps: 0 }); } catch { /* ignore */ }
  }
}

export function buildBridgeStateSnapshot(
  controller: AgentController,
  sessionContextTokens: ReadonlyMap<string, number>,
  pending: BridgePendingPrompts,
  sessions = controller.listSavedSessions(),
  snapOpts?: { light?: boolean },
): Record<string, unknown> {
  const light = Boolean(snapOpts?.light);
  const usage = controller.getCumulativeUsage();
  const cached = usage.cachedTokens ?? 0;
  const cacheHitRate = usage.promptTokens > 0 ? Math.round((cached / usage.promptTokens) * 100) : 0;
  const costAttribution = controller.getCostAttribution();
  const estimatedCostUsd = costAttribution.totalUsd;
  const recentMessages = light
    ? undefined
    : controller
        .getRecentSessionMessages(20)
        .map((m) => ({ ...m, content: sanitizeDisplayMessage(m.content) }))
        .filter((m) => m.content.length > 0 || (m.images && m.images.length > 0));
  const { gitBranch, isWorktree } = readWorkspaceGitInfo(controller.config.workspaceRoot);
  const currentContextTokens =
    !light && recentMessages && recentMessages.length === 0 && usage.totalTokens === 0
      ? 0
      : (sessionContextTokens.get(controller.getSessionId()) ?? controller.getEstimatedContextTokens());

  const mcpGroups = new Map<string, number>();
  const mcpByServer = new Map<string, string[]>();
  for (const srv of controller.config.mcpServers ?? []) {
    if (srv.name) mcpByServer.set(srv.name, []);
  }
  try {
    for (const td of controller.mcpClient.createToolDefinitions()) {
      const m = td.name.match(/^mcp__([^_]+)__/);
      const srv = m ? m[1] : "MCP";
      const est = Math.ceil((td.name.length + (td.description?.length ?? 0) + JSON.stringify(td.jsonSchema ?? {}).length) / 3.5);
      mcpGroups.set(srv, (mcpGroups.get(srv) ?? 0) + est);
      const list = mcpByServer.get(srv) ?? [];
      list.push(td.name);
      mcpByServer.set(srv, list);
    }
  } catch {
    // ignore
  }

  const mcpToolsBreakdown = [...mcpGroups.entries()].map(([name, tokens]) => ({ name, tokens }));
  const mcpServers = [...mcpByServer.entries()].map(([name, tools]) => ({ name, toolCount: tools.length, tools }));
  const totalMcpTokens = mcpToolsBreakdown.reduce((s, x) => s + x.tokens, 0);
  const skillsMemoryRaw =
    Math.ceil((controller.skillLoader.buildPromptSection()?.length ?? 0) / 3.5) +
    Math.ceil((controller.memoryStore.buildPromptSection()?.length ?? 0) / 3.5);
  const baseSystemToolsRaw = 3200;
  const contextBreakdown =
    currentContextTokens <= 0
      ? { messages: 0, systemAndTools: 0, skillsAndMemory: 0, mcpTools: [] as Array<{ name: string; tokens: number }> }
      : (() => {
          const sysTools = Math.min(currentContextTokens, baseSystemToolsRaw);
          const rem1 = Math.max(0, currentContextTokens - sysTools);
          const skillsMem = Math.min(rem1, skillsMemoryRaw);
          const rem2 = Math.max(0, rem1 - skillsMem);
          const clampedMcpTotal = Math.min(rem2, totalMcpTokens);
          const messages = Math.max(0, rem2 - clampedMcpTotal);
          return { messages, systemAndTools: sysTools, skillsAndMemory: skillsMem, mcpTools: mcpToolsBreakdown };
        })();

  return {
    workspaceRoot: controller.config.workspaceRoot,
    gitBranch,
    isWorktree,
    sessionId: controller.getSessionId(),
    runningSessionId: controller.getRunningSessionId(),
    model: controller.config.model,
    baseUrl: controller.config.baseUrl,
    protocol: controller.config.protocol ?? "openai",
    imageGenEnabled: Boolean(controller.config.imageGenEnabled),
    imageGenProtocol: controller.config.imageGenProtocol ?? "openai-images",
    imageGenModel: controller.config.imageGenModel ?? "",
    imageGenBaseUrl: controller.config.imageGenBaseUrl ?? "",
    hasImageGenApiKey: Boolean(controller.config.imageGenApiKey),
    proxyMode: controller.config.proxyMode ?? "system",
    proxyUrl: controller.config.proxyUrl ?? "",
    providers: controller.config.providers.map((p) => ({
      name: p.name,
      protocol: p.protocol ?? "openai",
      baseUrl: p.baseUrl,
      defaultModel: p.defaultModel,
      apiVersion: p.apiVersion,
      imageGenEnabled: Boolean(p.imageGenEnabled),
      imageGenProtocol: p.imageGenProtocol ?? "openai-images",
      imageGenModel: p.imageGenModel ?? "",
      imageGenBaseUrl: p.imageGenBaseUrl ?? "",
      hasImageGenApiKey: Boolean(p.imageGenApiKey),
      proxyMode: p.proxyMode ?? "system",
      proxyUrl: p.proxyUrl ?? "",
    })),
    reasoningEffort: controller.config.reasoningEffort,
    fastModel: controller.config.fastModel ?? "",
    fallbackModel: controller.config.fallbackModel ?? "",
    autoVerify: Boolean(controller.config.autoVerify),
    streamIdleTimeoutMs: controller.config.streamIdleTimeoutMs ?? 90_000,
    maxConcurrentSubagents: controller.config.maxConcurrentSubagents ?? 4,
    maxSessionCostUsd: controller.config.maxSessionCostUsd ?? 0,
    customShellPath: controller.config.customShellPath ?? "",
    outputStyle: controller.config.outputStyle ?? "default",
    sessionRetentionDays: controller.config.sessionRetentionDays ?? 0,
    permissionMode: controller.permissionGate.getMode(),
    sandboxMode: controller.config.sandboxMode,
    sandboxSafetyStatus: controller.getSandboxSafetyStatus(),
    verifyCommands: controller.config.verifyCommands ?? [],
    additionalDirs: controller.config.additionalDirs ?? [],
    maxContextTokens: getEffectiveMaxContextTokens(controller.config),
    compactThresholdRatio: controller.config.compactThresholdRatio,
    contextTokens: currentContextTokens,
    contextBreakdown,
    usage,
    cacheHitRate,
    estimatedCostUsd,
    costAttribution,
    plan: controller.planTracker.getPlan(),
    promptSuggestion: controller.getPromptSuggestion(),
    checkpoints: controller.checkpointManager.listCheckpoints(),
    sessions: sessions.map((s) => ({ ...s, engine: s.engine ?? readSessionEngineTag(controller.config.sessionsDir, s.sessionId) })),
    ...(light ? {} : { recentMessages, timeline: compactTimeline(controller.getSessionTimeline(400), controller) }),
    plugins: controller.pluginLoader.getLoadedPlugins(),
    skills: (() => {
      try {
        if (!light) controller.skillLoader.reloadIfStale(30_000);
        return controller.skillLoader.listSkills().map((s) => ({ name: s.name, description: s.description, scope: s.scope }));
      } catch {
        return [];
      }
    })(),
    mcpServers,
    pluginsSummary: controller.pluginLoader.getStatusSummary(),
    lspSummary: controller.persistentLsp.getStatusSummary(),
    mcpSummary: controller.mcpClient.getStatusSummary(),
    tasksSummary: controller.backgroundTasks.getSummary(""),
    subagentsSummary: controller.subagentRunner.getSummary(""),
    subagents: controller.subagentRunner.listSummaries(),
    backgroundTasks: controller.backgroundTasks.listSummaries(),
    activeGoal: controller.goalRunner.getActiveSnapshot(),
    activeLoops: controller.sessionLoopManager.list(),
    pendingApprovals: [...pending.approvals.values()].map((p) => ({ sessionId: p.sessionId, request: p.request })),
    pendingQuestions: [...pending.questions.entries()].map(([id, p]) => ({ id, sessionId: p.sessionId, request: p.request })),
    pendingPlanApprovals: [...pending.planApprovals.entries()].map(([id, p]) => ({ id, sessionId: p.sessionId, plan: p.plan })),
    pendingContinues: [...pending.continues.entries()].map(([id, c]) => ({ id, sessionId: c.sessionId, reason: c.reason, step: c.step })),
    runtimeCapabilities: (() => {
      const allSkills = controller.skillLoader.listSkills();
      const skillByName = new Map(allSkills.map((s) => [s.name.toLowerCase(), s]));
      const conditionalSet = new Set(controller.skillLoader.getActivatedConditionalSkillNames());
      const invokedList = controller.skillLoader.getInvokedSkillNames();
      const seen = new Set<string>();
      const activeSkills: Array<{ name: string; scope: string; activation: "conditional" | "invoked"; paths?: string[] }> = [];
      for (const name of [...conditionalSet, ...invokedList]) {
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const meta = skillByName.get(key);
        activeSkills.push({
          name: meta?.name ?? name,
          scope: meta?.scope ?? "project",
          activation: conditionalSet.has(key) ? "conditional" : "invoked",
          paths: meta?.paths,
        });
      }
      return {
        modelFamily: detectModelFamily(controller.config.model),
        coordinatorMode: controller.isAgentTeamEnabled(),
        totalSkillsCount: allSkills.length,
        activeSkills,
        sessionHookCount: controller.hookEngine.getSessionCommandRules().length,
        shadowedRuleCount: controller.permissionGate.detectShadowedRules().length,
        denialStats: controller.permissionGate.getDenialStats(),
      };
    })(),
  };
}
