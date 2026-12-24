import type {
  DanCoderConfig,
  ImageAttachment,
  LLMProvider,
  PermissionMode,
  ProviderProtocol,
  ReasoningEffort,
  SandboxBackend,
  SandboxMode,
  TokenUsage,
  ToolDefinition,
} from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import { getEffectiveMaxContextTokens, type ContextManager } from "../core/contextManager.js";
import { estimateUsageCostUsd } from "../core/costEstimator.js";
import { collectAssistantStep } from "../core/llmProvider.js";
import type { ReActLoop } from "../core/reactLoop.js";
import type { SessionStore } from "../core/sessionStore.js";
import { isWorkspaceTrusted, trustWorkspace, untrustWorkspace } from "../core/workspaceTrust.js";
import type { FileStateTracker } from "../tools/fileStateTracker.js";
import { HookEngine } from "../tools/hookEngine.js";
import type { PermissionGate } from "../tools/permissionGate.js";
import type { ToolPipeline } from "../tools/toolPipeline.js";
import type { AcpHarnessManager } from "../extensions/acpHarnessManager.js";
import {
  formatAdversarialReviewMarkdown,
  parseReviewCommandArgs,
  type AdversarialReviewReport,
  type ReviewMode,
} from "../extensions/adversarialReview.js";
import type { AutoDreamConsolidator } from "../extensions/autoDream.js";
import type { BackgroundTaskManager } from "../extensions/backgroundTaskManager.js";
import type { CheckpointManager } from "../extensions/checkpointManager.js";
import type { GoalRunner } from "../extensions/goalRunner.js";
import type { McpClientManager } from "../extensions/mcpClient.js";
import type { MemoryStore } from "../extensions/memoryStore.js";
import type { PersistentLspManager } from "../extensions/persistentLsp.js";
import type { PlanTracker } from "../extensions/planTracker.js";
import type { PluginLoader } from "../extensions/pluginLoader.js";
import type { RepoMapEngine } from "../extensions/repoMap.js";
import { formatEvolutionReportMarkdown, type EvolutionReport } from "../extensions/selfEvolver.js";
import type { SessionLoopManager } from "../extensions/sessionLoopManager.js";
import type { SkillLoader } from "../extensions/skillLoader.js";
import type { SubagentRunner } from "../extensions/subagentRunner.js";
import { handleEngineSlashCommand, type AcpChatEngineRequest } from "./acpChatTurn.js";
import { executeAcpSlashCommand, executeGoalSlashCommand, executeInitSlashCommand } from "./commands/index.js";
import { loadConfig, saveUserSettings } from "./configLoader.js";
import { buildControllerSlashHandlers } from "./controllerSlashHandlers.js";
import { handleSlashCommand } from "./slashCommands.js";

export interface ControllerSlashRouterHost {
  config: DanCoderConfig;
  eventBus: AgentEventBus;
  permissionGate: PermissionGate;
  planTracker: PlanTracker;
  backgroundTasks: BackgroundTaskManager;
  sessionLoopManager: SessionLoopManager;
  fileStateTracker: FileStateTracker;
  autoDream: AutoDreamConsolidator;
  getHookEngine: () => HookEngine;
  setHookEngine: (next: HookEngine) => void;
  getSkillLoader: () => SkillLoader;
  getMemoryStore: () => MemoryStore;
  getMcpClient: () => McpClientManager;
  getCheckpointManager: () => CheckpointManager;
  getSubagentRunner: () => SubagentRunner;
  setSubagentRunner: (next: SubagentRunner) => void;
  getPluginLoader: () => PluginLoader;
  setPluginLoader: (next: PluginLoader) => void;
  getRepoMapEngine: () => RepoMapEngine;
  getPersistentLsp: () => PersistentLspManager;
  getAcpHarness: () => AcpHarnessManager;
  getGoalRunner: () => GoalRunner;
  getContextManager: () => ContextManager;
  getSandbox: () => SandboxBackend;
  setSandboxMode: (mode: SandboxMode) => void;
  getToolPipeline: () => ToolPipeline;
  getProvider: () => LLMProvider;
  getReActLoop: () => ReActLoop;
  getSession: () => SessionStore;
  setSession: (next: SessionStore) => void;
  isRunning: () => boolean;
  getActiveAbort: () => AbortController | null;
  getActiveAcpEngine: () => AcpChatEngineRequest | null;
  setActiveAcpEngine: (next: AcpChatEngineRequest | null) => void;
  isAgentTeamEnabled: () => boolean;
  setAgentTeamEnabled: (enabled: boolean) => void;
  applySessionPermissionMode: (mode: PermissionMode, recordForSession?: boolean) => void;
  clearSession: () => void;
  resumeSessionById: (id: string) => boolean;
  buildDurableProgressAnchor: () => string | null;
  runDoctorSummary: () => string;
  listEvolutionReports: (limit?: number) => EvolutionReport[];
  applyEvolutionSkill: (reportId: string, slug: string) => { ok: boolean; path?: string; error?: string };
  rollbackEvolutionSkill: (slug: string) => { ok: boolean; error?: string };
  runEvolutionCycle: (maxSessions?: number) => Promise<EvolutionReport>;
  runAdversarialReview: (opts?: { mode?: ReviewMode; target?: string; staged?: boolean; models?: string[]; abortSignal?: AbortSignal }) => Promise<AdversarialReviewReport>;
  getRecentSessionMessages: (limit?: number) => Array<{ role: "user" | "assistant"; content: string; images?: string[] }>;
  runGoalTurn: (prompt: string, signal: AbortSignal, iteration: number, goalPreview: string) => Promise<{ finalText: string; aborted: boolean }>;
  handleConfigCommand: (arg: string) => string;
  handlePermissionsCommand: (arg: string) => string;
  handleDiffCommand: (arg: string) => string;
  buildCommitPrompt: (arg: string) => string;
  registerBuiltInHooks: () => void;
  createPluginLoader: (root: string) => PluginLoader;
  createSubagentRunner: () => SubagentRunner;
  rebuildPipelineAndLoop: () => void;
  submitInput: (raw: string) => Promise<void>;
  enqueueOrRunPrompt: (prompt: string) => Promise<void>;
  maskKey: (k: string) => string;
  updateProviderRuntime: (opts: { baseUrl?: string; apiKey?: string; model?: string; protocol?: ProviderProtocol }) => void;
  requestExit: () => void;
}

export async function runControllerEphemeralChat(
  config: DanCoderConfig,
  provider: LLMProvider,
  messages: Array<{ role: "user" | "assistant"; content: string; images?: ImageAttachment[] }>,
  options?: {
    systemPrompt?: string;
    model?: string;
    reasoningEffort?: ReasoningEffort;
    onTextDelta?: (accumulated: string) => void;
  },
): Promise<string> {
  const stablePrefix =
    options?.systemPrompt ??
    `You are DanCoder's lightweight Side Chat assistant. Workspace: ${config.workspaceRoot}. Be concise, practical, and reply in the user's language.`;
  let out = "";
  for await (const chunk of provider.stream({
    model: options?.model || config.model,
    reasoningEffort: options?.reasoningEffort || "low",
    stablePrefix,
    messages: messages.map((m) => ({
      role: m.role,
      content: m.content,
      ...(m.images && m.images.length > 0 ? { images: m.images } : {}),
    })),
    tools: [],
  })) {
    if (chunk.type === "text_delta") {
      out += chunk.delta;
      options?.onTextDelta?.(out);
    }
  }
  return out.trim();
}

export async function askControllerSideQuestion(
  host: Pick<ControllerSlashRouterHost, "config" | "getSession" | "fileStateTracker" | "getProvider">,
  rawQuestion: string,
): Promise<string> {
  const question = rawQuestion.trim();
  if (!question) {
    return "用法：`/btw <顺便问的问题>` — 基于当前会话上下文快速回答，**不写入主对话历史**、不触发工具调用。";
  }
  const recent = host
    .getSession()
    .getActiveViewMessages()
    .slice(-10)
    .map((m) => `[${m.role}] ${(typeof m.content === "string" ? m.content : "").slice(0, 450)}`)
    .join("\n");
  const recentFiles = host.fileStateTracker.getRecentFilePaths(6);
  const step = await collectAssistantStep(
    host.getProvider().stream({
      model: host.config.fastModel || host.config.model,
      reasoningEffort: "low",
      stablePrefix:
        "你是 DanCoder 的旁路快问助手（/btw）。请结合提供的最近对话上下文与触碰文件，用简洁、直接、准确的中文回答用户的旁路问题。不要调用工具，不要铺陈无关内容。",
      messages: [
        ...(recent || recentFiles.length > 0
          ? [
              {
                role: "user" as const,
                content: [
                  `当前工作区：${host.config.workspaceRoot}`,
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

export async function handleTrustWorkspaceCommand(host: ControllerSlashRouterHost, arg: string): Promise<string> {
  const sub = arg.trim().toLowerCase();
  const root = host.config.workspaceRoot;
  if (sub === "status") {
    return `Workspace trust status for ${root}: ${isWorkspaceTrusted(root) ? "TRUSTED" : "UNTRUSTED"}.`;
  }
  const shouldUntrust = sub === "off" || sub === "untrust" || sub === "revoke" || sub === "remove";
  const shouldTrust = !sub || sub === "on" || sub === "yes" || sub === "trust" || sub === "add";
  if (!shouldTrust && !shouldUntrust) return "Usage: /trust [status | on | off]";
  if (shouldUntrust) untrustWorkspace(root);
  else trustWorkspace(root);

  const freshCfg = loadConfig({ workspaceRoot: root, sessionsDir: host.config.sessionsDir });
  host.config.hooks = freshCfg.hooks;
  host.config.mcpServers = freshCfg.mcpServers;
  host.config.permissions = freshCfg.permissions;
  host.permissionGate.replaceStaticRules(freshCfg.permissions);
  (host.config as { untrustedWorkspaceBlocked?: string[] }).untrustedWorkspaceBlocked = freshCfg.untrustedWorkspaceBlocked;

  host.setHookEngine(new HookEngine(root, host.config.hooks));
  host.registerBuiltInHooks();
  host.getPluginLoader().disposeAll();
  const nextLoader = host.createPluginLoader(root);
  host.setPluginLoader(nextLoader);
  const plugins = await nextLoader.loadAll(true);
  const loadedCount = plugins.filter((p) => !p.error).length;
  if (!host.getSubagentRunner().hasRunningSubagents()) {
    host.getSubagentRunner().teamHub.clear();
    host.setSubagentRunner(host.createSubagentRunner());
  }
  host.rebuildPipelineAndLoop();
  const trustedNow = isWorkspaceTrusted(root);
  return trustedNow
    ? `Trusted workspace: ${root}. Reloaded hooks (${host.config.hooks.length}) and plugins (${loadedCount} loaded).`
    : `Revoked workspace trust: ${root}. Cleared project hooks/plugins (${loadedCount} user plugin(s) active).`;
}

export async function dispatchControllerSlashCommand(
  host: ControllerSlashRouterHost,
  trimmed: string,
): Promise<void> {
  if (/^\/engine(?:\s|$)/i.test(trimmed)) {
    const r = handleEngineSlashCommand(trimmed, host.getActiveAcpEngine());
    host.setActiveAcpEngine(r.nextEngine);
    host.eventBus.emit({ type: "system_notice", level: "info", message: r.message });
    return;
  }
  if (/^\/(clear|resume|branch|fork|undo|rewind|handoff|exit|quit|new)(?:\s|$)/i.test(trimmed)) {
    await host.getSession().flush();
  }

  const res = await handleSlashCommand(trimmed, {
    workspaceRoot: host.config.workspaceRoot,
    sessionsDir: host.config.sessionsDir,
    getModel: () => host.config.model,
    setModel: (m) => {
      host.config.model = m;
      try { saveUserSettings({ model: m }); } catch { /* non-fatal */ }
    },
    getReasoningEffort: () => host.config.reasoningEffort,
    setReasoningEffort: (effort: ReasoningEffort) => {
      host.config.reasoningEffort = effort;
      try { saveUserSettings({ reasoningEffort: effort }); } catch { /* non-fatal */ }
    },
    getPermissionMode: () => host.permissionGate.getMode(),
    setPermissionMode: (mode: PermissionMode) => host.applySessionPermissionMode(mode, true),
    getAgentTeamMode: () => host.isAgentTeamEnabled(),
    setAgentTeamMode: (enabled: boolean) => host.setAgentTeamEnabled(enabled),
    handleDoctorCommand: () => host.runDoctorSummary(),
    getSandboxMode: () => host.config.sandboxMode,
    setSandboxMode: (mode: SandboxMode) => host.setSandboxMode(mode),
    clearSession: () => host.clearSession(),
    resumeSession: (id: string) => host.resumeSessionById(id),
    compactSession: async (focus?: string) => {
      const session = host.getSession();
      const ctxMgr = host.getContextManager();
      const schemas = host.getToolPipeline().getToolSchemas();
      const maxCtx = ctxMgr.getEffectiveMaxContextTokens();
      const beforeTokens = ctxMgr.buildPayload(session, schemas).estimatedTokens;
      const usage = host.getReActLoop().getCumulativeUsage();
      host.eventBus.emit({
        type: "status_update",
        state: "compacting",
        step: 0,
        queueLength: 0,
        usage,
        contextTokens: beforeTokens,
        maxContextTokens: maxCtx,
      });
      const preNotes = await host.getHookEngine().runSimpleEvent("PreCompact", {
        session_id: session.sessionId,
        focus: focus ?? "",
      });
      const mergedFocus = [focus?.trim(), ...preNotes].filter(Boolean).join("\n") || undefined;
      let summary = "";
      try {
        summary = await ctxMgr.compact(
          session,
          host.getProvider(),
          mergedFocus,
          undefined,
          host.buildDurableProgressAnchor(),
          host.fileStateTracker.getRecentFilePaths(5),
        );
      } finally {
        const afterTokens = ctxMgr.buildPayload(session, schemas).estimatedTokens;
        host.eventBus.emit({
          type: "status_update",
          state: "idle",
          step: 0,
          queueLength: 0,
          usage: host.getReActLoop().getCumulativeUsage(),
          contextTokens: afterTokens,
          maxContextTokens: maxCtx,
        });
      }
      await host.getHookEngine().runSimpleEvent("PostCompact", {
        session_id: session.sessionId,
        summary_length: summary.length,
      });
      const afterTokens = ctxMgr.buildPayload(session, schemas).estimatedTokens;
      const savedPct = beforeTokens > 0 ? Math.max(0, Math.round(((beforeTokens - afterTokens) / beforeTokens) * 100)) : 0;
      const userVisibleSummary = summary
        .replace(/\n*=== Durable Progress Anchor[\s\S]*$/i, "")
        .replace(/\n*<post-compact-files>[\s\S]*?<\/post-compact-files>/gi, "")
        .replace(/\n*Full pre-compaction transcript on disk[\s\S]*$/i, "")
        .trim();
      const header =
        beforeTokens > 0
          ? `上下文压缩完成：${beforeTokens.toLocaleString()} → ${afterTokens.toLocaleString()} tokens（释放约 ${savedPct}% 窗口）`
          : "上下文压缩完成";
      return userVisibleSummary ? `${header}\n${userVisibleSummary}` : header;
    },
    getContextSummary: () => {
      const built = host.getContextManager().buildPayload(host.getSession(), host.getToolPipeline().getToolSchemas());
      const u: TokenUsage = host.getReActLoop().getCumulativeUsage();
      const effectiveMax = getEffectiveMaxContextTokens(host.config);
      const pct = Math.round((built.estimatedTokens / effectiveMax) * 100);
      const usd = estimateUsageCostUsd(host.config.model, u);
      return [
        `Session: ${host.getSession().sessionId}`,
        `Model: ${host.config.model} (effort: ${host.config.reasoningEffort}, protocol: ${host.getProvider().name}) | Mode: ${host.permissionGate.getMode()} | Sandbox: ${host.config.sandboxMode}`,
        `Estimated Context: ~${built.estimatedTokens} / ${effectiveMax} tokens (${pct}%)`,
        `Cumulative Usage: prompt=${u.promptTokens}, completion=${u.completionTokens}, cached=${u.cachedTokens ?? 0}, total=${u.totalTokens}`,
        `Estimated Cost: ~$${usd.toFixed(4)} USD`,
      ].join("\n");
    },
    listToolsSummary: () => {
      const all = host.getToolPipeline().listTools();
      const active = all.filter((t) => !t.deferred);
      const deferred = all.filter((t) => t.deferred);
      const fmt = (t: ToolDefinition) =>
        `  ${t.name.padEnd(20)} [${t.readOnly ? "read-only" : t.riskLevel}${t.deferred ? ", deferred" : ""}] ${t.description}`;
      const lines = [`Active Tools (${active.length}):`, ...active.map(fmt)];
      if (deferred.length > 0) lines.push("", `Deferred Tools (${deferred.length}, discoverable via search_tools):`, ...deferred.map(fmt));
      return lines.join("\n");
    },
    listHooksSummary: () => {
      const rules = host.getHookEngine().getRules();
      if (rules.length === 0) return "No external hooks configured in .dancoder/settings.json.";
      return rules.map((r) => `  [${r.event}] matcher=${r.matcher ?? "*"} -> ${r.command}`).join("\n");
    },
    listSkillsSummary: () => {
      const sl = host.getSkillLoader();
      sl.reload();
      const list = sl.listSkills();
      if (list.length === 0) return "No skills found. Add .dancoder/skills/<name>/SKILL.md or ~/.dancoder/skills/<name>/SKILL.md.";
      return list.map((s) => `  /${s.name.padEnd(18)} [${s.scope}] ${s.description}`).join("\n");
    },
    resolveSkillPrompt: (name: string, arg: string) => {
      const sl = host.getSkillLoader();
      sl.reload();
      const body = sl.readSkillBody(name);
      if (!body) return null;
      sl.recordSkillLoadedInContext(name);
      return [
        `Follow the instructions of skill "/${name}" below:`,
        `<skill name="${name}">\n${body}\n\n[Note: Full instructions for skill "${name}" are already loaded inline above. Do NOT call load_skill("${name}") again.]\n</skill>`,
        arg ? `User request: ${arg}` : "Apply this skill to the current workspace.",
      ].join("\n\n");
    },
    resolveMcpPrompt: (serverName: string, arg: string) => {
      const prefix = `mcp__${serverName}__`;
      const matchedTools = host.getMcpClient().createToolDefinitions().filter((t) => t.name.startsWith(prefix)).map((t) => t.name);
      const hasConfigured = (host.config.mcpServers ?? []).some((s) => s.name === serverName);
      if (matchedTools.length === 0 && !hasConfigured) return null;
      const toolsHint =
        matchedTools.length > 0
          ? `Available tools on MCP server "${serverName}": ${matchedTools.join(", ")}. Use tool_search to inspect deferred schemas, then invoke them via call_deferred_tool to complete the user request.`
          : `MCP server "${serverName}" is configured. Inspect available MCP tools via tool_search for "${serverName}" and invoke them via call_deferred_tool to complete the user request.`;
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
        host.getMemoryStore().writeTopic(topic, note.slice(0, 120), note, true);
        return `Saved memory under topic "${topic}" and updated MEMORY.md.`;
      }
      const idx = host.getMemoryStore().readIndex();
      return idx
        ? `${idx}\n\n(Use /memory add <topic> <note> to add a memory, or /dream to consolidate memories)`
        : "No persistent memories yet. Use /memory add <topic> <note> or ask the agent to remember something.";
    },
    handleDreamCommand: async () => {
      const dreamRes = await host.autoDream.maybeDream({
        memoryStore: host.getMemoryStore(),
        sessionsDir: host.config.sessionsDir,
        currentSessionId: host.getSession().sessionId,
        provider: host.getProvider(),
        model: host.config.model,
        fastModel: host.config.fastModel,
        force: true,
      });
      if (!dreamRes.ran) return `AutoDream skipped (${dreamRes.reason}).`;
      return [
        `AutoDream consolidated memories (reviewed ${dreamRes.sessionsReviewed} session(s)).`,
        dreamRes.upsertedTopics.length > 0 ? `  Updated topics: ${dreamRes.upsertedTopics.join(", ")}` : "",
        dreamRes.removedTopics.length > 0 ? `  Pruned topics : ${dreamRes.removedTopics.join(", ")}` : "",
        dreamRes.notes ? `  Notes         : ${dreamRes.notes}` : "",
      ].filter(Boolean).join("\n");
    },
    handleEvolveCommand: async (arg: string) => {
      const parts = arg.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] ?? "").toLowerCase();
      if (sub === "list") {
        const list = host.listEvolutionReports(10);
        if (list.length === 0) return "暂无进化分析记录。运行 `/evolve` 开始分析近期会话轨迹。";
        return [
          "### 历史自我进化报告",
          ...list.map((r) => `- \`${r.id}\` · ${r.audit.scannedSessions} 会话 / ${r.audit.failureClusters.length} 失败模式 / ${r.skillProposals.length} Skill 提案 — ${r.summary}`),
        ].join("\n");
      }
      if (sub === "apply" && parts[1] && parts[2]) {
        const applyRes = host.applyEvolutionSkill(parts[1], parts[2]);
        return applyRes.ok ? `已采纳并热加载 Skill \`${parts[2]}\`：\`${applyRes.path}\`。如需撤销可运行 \`/evolve rollback ${parts[2]}\`。` : `采纳失败：${applyRes.error}`;
      }
      if (sub === "rollback" && parts[1]) {
        const rbRes = host.rollbackEvolutionSkill(parts[1]);
        return rbRes.ok ? `已回滚 Skill \`${parts[1]}\` 并重新加载。` : `回滚失败：${rbRes.error}`;
      }
      return formatEvolutionReportMarkdown(await host.runEvolutionCycle(10));
    },
    handleReviewCommand: async (mode: "review" | "ultrareview", arg: string) => {
      const parsed = parseReviewCommandArgs(arg, mode);
      return formatAdversarialReviewMarkdown(
        await host.runAdversarialReview({ mode: parsed.mode, target: parsed.target, staged: parsed.staged, models: parsed.models }),
      );
    },
    handleAcpCommand: (arg: string) =>
      executeAcpSlashCommand(
        {
          acpHarness: host.getAcpHarness(),
          config: host.config,
          getRecentSessionMessages: (limit) => host.getRecentSessionMessages(limit),
          getActiveAbortSignal: () => host.getActiveAbort()?.signal,
        },
        arg,
      ),
    handleGoalCommand: (arg: string) =>
      executeGoalSlashCommand(
        {
          config: host.config,
          goalRunner: host.getGoalRunner(),
          eventBus: host.eventBus,
          sandbox: host.getSandbox(),
          provider: host.getProvider(),
          contextManager: host.getContextManager(),
          session: host.getSession(),
          toolPipeline: host.getToolPipeline(),
          fileStateTracker: host.fileStateTracker,
          runGoalTurn: host.runGoalTurn,
          buildDurableProgressAnchor: host.buildDurableProgressAnchor,
          getCumulativeUsage: () => host.getReActLoop().getCumulativeUsage(),
        },
        arg,
      ),
    handleBtwCommand: (arg: string) => askControllerSideQuestion(host, arg),
    handleInitCommand: (arg: string) => executeInitSlashCommand(host.config.workspaceRoot, host.getSandbox(), arg),
    ...buildControllerSlashHandlers({
      config: host.config,
      eventBus: host.eventBus,
      planTracker: host.planTracker,
      checkpointManager: host.getCheckpointManager(),
      sessionLoopManager: host.sessionLoopManager,
      goalRunner: host.getGoalRunner(),
      memoryStore: host.getMemoryStore(),
      pluginLoader: host.getPluginLoader(),
      fileStateTracker: host.fileStateTracker,
      getSession: host.getSession,
      setSession: host.setSession,
      getProvider: host.getProvider,
      isRunning: host.isRunning,
      resetLoopUsage: () => host.getReActLoop().resetUsage(),
      applySessionPermissionMode: (mode) => host.applySessionPermissionMode(mode),
      submitInput: host.submitInput,
      maskKey: host.maskKey,
      updateProviderRuntime: host.updateProviderRuntime,
    }),
    listMcpSummary: () => host.getMcpClient().getStatusSummary(),
    handleSubagentsCommand: (arg: string) => host.getSubagentRunner().getSummary(arg),
    handleTasksCommand: (arg: string) => host.backgroundTasks.getSummary(arg),
    handleRepoMapCommand: (arg: string) => host.getRepoMapEngine().buildRepoMap(arg || undefined),
    handleLspCommand: () => host.getPersistentLsp().getStatusSummary(),
    handleConfigCommand: host.handleConfigCommand,
    handlePermissionsCommand: host.handlePermissionsCommand,
    handleTrustCommand: (arg: string) => handleTrustWorkspaceCommand(host, arg),
    handleDiffCommand: host.handleDiffCommand,
    buildCommitPrompt: host.buildCommitPrompt,
    executePluginCommand: (name: string, arg: string) => host.getPluginLoader().executeCommand(name, arg),
    getPlanSummary: () => {
      const p = host.planTracker.getPlan();
      return p ? host.planTracker.renderMarkdown(p) : null;
    },
    requestExit: host.requestExit,
  });

  if (res.output) host.eventBus.emit({ type: "system_notice", level: "info", message: res.output });
  if (res.expandedPrompt) await host.enqueueOrRunPrompt(res.expandedPrompt);
}
