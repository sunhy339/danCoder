import crypto from "node:crypto";
import { listForDisplay } from '../core/sessionListing.js';
import { SessionStore } from "../core/sessionStore.js";
import fs from "node:fs";
import http from "node:http";
import { SseRoutes } from "./routes/sseRoutes.js";
import path from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import type {
  AgentEvent,
  ApprovalDecision,
  ContinueDecision,
  PlanApprovalDecision,
  UserQuestionAnswer,
} from "../contracts/types.js";
import type { AgentController } from "../input/agentController.js";
import { getEffectiveMaxContextTokens } from "../core/contextManager.js";
import { detectModelFamily } from "../core/promptAdapter.js";
import { renderDesktopHtml } from "./desktopHtml.js";
import { PtyManager } from "./ptyManager.js";
import { SchedulerEngine } from "./schedulerEngine.js";
import { MobileGateway, isProxiedRequest } from "./mobileGateway.js";
import {
  getMimeType,
  getStaticUiDir,
  isValidLoopbackHostHeader,
  isValidLoopbackOriginHeader,
  openUrlSafely,
  resolveStaticUiAsset,
  sanitizeDisplayMessage,
} from "./bridgeSecurity.js";
import { ImBotManager } from "./imBotManager.js";
import { WorkspaceRegistry } from "./workspaceRegistry.js";
import { readJsonBody, sendJson, validateImageAttachments, PayloadTooLargeError, type RouteContext } from "./routes/routeContext.js";
import { readSessionEngineTag, readWorkspaceGitInfo } from "./routes/workspaceGitHelper.js";
import { handleMarketplaceRoutes } from "./routes/marketplaceRoutes.js";
import { handleGitAndWorkspaceRoutes } from "./routes/gitAndWorkspaceRoutes.js";
import { handleStudioExtrasRoutes } from "./routes/studioExtrasRoutes.js";
import { handlePetRoutes } from "./routes/petRoutes.js";
import { handleAcpWorkflowRoutes } from "./routes/acpWorkflowRoutes.js";
import { compactTimeline } from './routes/timelineOutput.js';
import { handleSessionAndSettingsRoutes } from "./routes/sessionAndSettingsRoutes.js";
import { handleFileAndPreviewRoutes } from "./routes/fileAndPreviewRoutes.js";
import { handleOpsAndMobileRoutes } from "./routes/opsAndMobileRoutes.js";
import { handleAuthAndRuntimeRoutes } from "./routes/authAndRuntimeRoutes.js";
import { handleWorkflowWorktreeRoutes } from "./routes/workflowWorktreeRoutes.js";
import { handleSpatialWorkspaceRoutes } from "./routes/spatialWorkspaceRoutes.js";
import { handleObservabilityRoutes } from "./routes/observabilityRoutes.js";
import { handleTeamRoutes } from "./routes/teamRoutes.js";

export interface DesktopBridgeHandle {
  url: string;
  port: number;
  close(): Promise<void>;
}


/**
 * Node: desktop_app_bridge
 * Zero-dependency local 127.0.0.1 HTTP + SSE Bridge wrapping AgentController
 * for the Codex-style Desktop UI (and future Electron wrapper).
 */
export async function startDesktopBridgeServer(
  controller: AgentController,
  options: { port?: number; host?: string; workspacesFilePath?: string } = {},
): Promise<DesktopBridgeHandle> {
  const host = options.host ?? "127.0.0.1";
  const desiredPort = options.port ?? 3847;

  const sse = new SseRoutes();

  const recentChatMessageIds = new Map<string, number>();
  const CHAT_DEDUP_TTL_MS = 5 * 60 * 1000;

  const pendingApprovals = new Map<
    string,
    { resolve: (d: ApprovalDecision) => void; request: Record<string, unknown>; sessionId: string }
  >();
  const pendingQuestions = new Map<
    string,
    { resolve: (a: UserQuestionAnswer) => void; request: Record<string, unknown>; sessionId: string }
  >();
  const pendingPlanApprovals = new Map<
    string,
    { resolve: (d: PlanApprovalDecision) => void; plan: Record<string, unknown>; sessionId: string }
  >();
  const pendingContinues = new Map<
    string,
    { resolve: (d: ContinueDecision) => void; reason: string; step: number; sessionId: string }
  >();

  let imBotManagerRef: ImBotManager | null = null;

  const clearPendingPrompts = (sessionId?: string) => {
    for (const [callId, entry] of [...pendingApprovals.entries()]) {
      if (sessionId && entry.sessionId !== sessionId) continue;
      pendingApprovals.delete(callId);
      imBotManagerRef?.clearRelayedApproval(callId);
      try {
        entry.resolve({ callId, decision: "deny", reason: "Session interrupted or ended." });
      } catch {
        // ignore
      }
    }
    for (const [id, entry] of [...pendingQuestions.entries()]) {
      if (sessionId && entry.sessionId !== sessionId) continue;
      pendingQuestions.delete(id);
      try {
        entry.resolve({ selected: [], cancelled: true });
      } catch {
        // ignore
      }
    }
    for (const [id, entry] of [...pendingPlanApprovals.entries()]) {
      if (sessionId && entry.sessionId !== sessionId) continue;
      pendingPlanApprovals.delete(id);
      try {
        entry.resolve({ decision: "keep_planning", feedback: "Session interrupted or ended." });
      } catch {
        // ignore
      }
    }
    for (const [id, entry] of [...pendingContinues.entries()]) {
      if (sessionId && entry.sessionId !== sessionId) continue;
      pendingContinues.delete(id);
      try {
        entry.resolve({ continueRunning: false, extraSteps: 0 });
      } catch {
        // ignore
      }
    }
  };

  const sseHeartbeatTimer = setInterval(() => sse.heartbeat(), 20_000);
  sseHeartbeatTimer.unref?.();

  controller.setInteractiveSuggestionsEnabled(true);
  const sessionContextTokens = new Map<string, number>();

  const broadcast = (payload: Record<string, unknown>) => {
    sse.broadcast(payload, controller.getRunningSessionId() ?? controller.getSessionId());
  };

  const buildStateSnapshot = (
    sessions = controller.listSavedSessions(),
    snapOpts?: { light?: boolean },
  ) => {
    const light = Boolean(snapOpts?.light);
    const usage = controller.getCumulativeUsage();
    const cached = usage.cachedTokens ?? 0;
    const cacheHitRate =
      usage.promptTokens > 0 ? Math.round((cached / usage.promptTokens) * 100) : 0;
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
        : (sessionContextTokens.get(controller.getSessionId()) ??
          controller.getEstimatedContextTokens());

    // Compute realistic breakdown of the current context window in a single MCP pass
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
            return {
              messages,
              systemAndTools: sysTools,
              skillsAndMemory: skillsMem,
              mcpTools: mcpToolsBreakdown,
            };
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
          return controller.skillLoader.listSkills().map((s) => ({
            name: s.name,
            description: s.description,
            scope: s.scope,
          }));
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
      pendingApprovals: [...pendingApprovals.values()].map((p) => ({
        sessionId: p.sessionId,
        request: p.request,
      })),
      pendingQuestions: [...pendingQuestions.entries()].map(([id, p]) => ({
        id,
        sessionId: p.sessionId,
        request: p.request,
      })),
      pendingPlanApprovals: [...pendingPlanApprovals.entries()].map(([id, p]) => ({
        id,
        sessionId: p.sessionId,
        plan: p.plan,
      })),
      pendingContinues: [...pendingContinues.entries()].map(([id, c]) => ({
        id,
        sessionId: c.sessionId,
        reason: c.reason,
        step: c.step,
      })),
      runtimeCapabilities: (() => {
        const allSkills = controller.skillLoader.listSkills();
        const skillByName = new Map(allSkills.map((s) => [s.name.toLowerCase(), s]));
        const conditionalSet = new Set(controller.skillLoader.getActivatedConditionalSkillNames());
        const invokedList = controller.skillLoader.getInvokedSkillNames();
        const seen = new Set<string>();
        const activeSkills: Array<{
          name: string;
          scope: string;
          activation: "conditional" | "invoked";
          paths?: string[];
        }> = [];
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
  };

  const unsubscribe = controller.eventBus.subscribe((ev: AgentEvent) => {
    if (ev.type === "status_update") {
      const runningSid = controller.getRunningSessionId() ?? controller.getSessionId();
      if (ev.contextTokens > 0) {
        sessionContextTokens.set(runningSid, ev.contextTokens);
      }
      broadcast(ev as unknown as Record<string, unknown>);
      return;
    }
    if (ev.type === "turn_end") {
      clearPendingPrompts(controller.getRunningSessionId() ?? controller.getSessionId());
    }
    if (ev.type === "ask_approval") {
      const sid = controller.getRunningSessionId() ?? controller.getSessionId();
      pendingApprovals.set(ev.request.callId, {
        resolve: ev.resolve,
        request: ev.request as unknown as Record<string, unknown>,
        sessionId: sid,
      });
      imBotManagerRef?.relayApprovalRequest(ev.request);
      broadcast({ type: "ask_approval", request: ev.request, sessionId: sid });
      return;
    }
    if (ev.type === "ask_user_question") {
      const id = `q_${crypto.randomBytes(4).toString("hex")}`;
      const sid = controller.getRunningSessionId() ?? controller.getSessionId();
      pendingQuestions.set(id, {
        resolve: ev.resolve,
        request: ev.request as unknown as Record<string, unknown>,
        sessionId: sid,
      });
      broadcast({ type: "ask_user_question", id, request: ev.request, sessionId: sid });
      return;
    }
    if (ev.type === "ask_plan_approval") {
      const id = `p_${crypto.randomBytes(4).toString("hex")}`;
      const sid = controller.getRunningSessionId() ?? controller.getSessionId();
      pendingPlanApprovals.set(id, {
        resolve: ev.resolve,
        plan: ev.plan as unknown as Record<string, unknown>,
        sessionId: sid,
      });
      broadcast({ type: "ask_plan_approval", id, plan: ev.plan, sessionId: sid });
      return;
    }
    if (ev.type === "session_title_updated") {
      broadcast({ type: "state_sync", state: buildStateSnapshot() });
      return;
    }

    if (ev.type === "ask_continue") {
      const id = `c_${crypto.randomBytes(4).toString("hex")}`;
      const sid = controller.getRunningSessionId() ?? controller.getSessionId();
      pendingContinues.set(id, {
        resolve: ev.resolve,
        reason: ev.reason,
        step: ev.step,
        sessionId: sid,
      });
      broadcast({ type: "ask_continue", id, reason: ev.reason, step: ev.step, sessionId: sid });
      return;
    }
    broadcast(ev as unknown as Record<string, unknown>);
    if (
      (ev.type === "tool_end" &&
        /^(delegate_subagent|spawn_subagent|check_subagent|send_subagent_message|start_background_task|stop_background_task)$/i.test(
          ev.toolName,
        )) ||
      (ev.type === "system_notice" && ev.message.includes("[subagent:"))
    ) {
      broadcast({ type: "state_snapshot", state: buildStateSnapshot() });
    }
  });

  // Kick off plugin/MCP/SessionStart warm-up in parallel so slow external MCP servers never block window startup
  const controllerStartPromise = controller
    .start()
    .then(() => {
      if (boundPort > 0) broadcast({ type: "state_snapshot", state: buildStateSnapshot(undefined, { light: true }) });
    })
    .catch(() => {});

  const html = renderDesktopHtml();
  const staticUiDir = getStaticUiDir(import.meta.url);

  // Multi-instance native ConPTY / PTY terminal manager with graceful pipe fallback
  const ptyManager = new PtyManager({ cwd: controller.config.workspaceRoot });

  // Multi-workspace registry (shared by Electron, --app, and --web modes)
  const workspaceRegistry = new WorkspaceRegistry({ filePath: options.workspacesFilePath });
  // The launch directory is not a recent project until explicitly opened or used for chat.

  // Multi-channel IM Bot & Webhook notification manager
  const imBotManager = new ImBotManager({
    getStatusText: () =>
      `DanCoder 运行状态\n工作区: ${controller.config.workspaceRoot}\n当前模型: ${controller.config.model}\n会话 ID: ${controller.getSessionId()}\n状态: ${controller.isRunning() ? "任务执行中" : "空闲就绪"}`,
    interruptCurrent: () => controller.interrupt(),
    startNewSession: async () => {
      await controller.submitInput("/clear");
      broadcast({ type: "state_snapshot", state: buildStateSnapshot(), forceHydrate: true });
      return controller.getSessionId();
    },
    runPromptAndGetReply: async (prompt: string) => {
      return controller.runEphemeralChat([{ role: "user", content: prompt }], {
        systemPrompt: `You are DanCoder responding via IM remote control. Current workspace: ${controller.config.workspaceRoot}. Be concise, clear, and helpful.`,
      });
    },
    runAgentSessionPrompt: async (prompt: string) => {
      let finalReply = "";
      const unsub = controller.eventBus.subscribe((ev) => {
        if (ev.type === "turn_end" && typeof ev.finalText === "string" && ev.finalText.trim()) {
          finalReply = ev.finalText.trim();
        }
      });
      try {
        await controller.submitInput(prompt);
        return finalReply || "任务已执行完成（无文本输出）。";
      } finally {
        unsub();
      }
    },
    resolvePendingApproval: (callId: string, decision: "allow" | "deny") => {
      const entry = pendingApprovals.get(callId);
      if (!entry) return false;
      pendingApprovals.delete(callId);
      entry.resolve({
        callId,
        decision,
        decisionSource: "im_relay",
        reason: decision === "deny" ? "Denied via IM permission relay" : undefined,
      });
      broadcast({ type: "state_snapshot", state: buildStateSnapshot() });
      return true;
    },
  });
  imBotManagerRef = imBotManager;

  // Zero-dependency scheduled tasks & notification engine
  const schedulerEngine = new SchedulerEngine({
    runPrompt: (prompt, task) =>
      controller.runEphemeralChat([{ role: "user", content: prompt }], { model: task?.model }),
    onNotification: (notification) => {
      broadcast({ type: "notification", notification });
      void imBotManager.broadcastTaskNotification(notification.title, notification.body).catch(() => {});
    },
  });
  schedulerEngine.start();

  // Mobile Remote Gateway (LAN reverse proxy + optional Cloudflare Quick Tunnel)
  let boundPort = desiredPort;
  const mobileGateway = new MobileGateway({
    getLocalPort: () => boundPort,
    localHost: host,
  });

  const extraSseResponses = new Set<http.ServerResponse>();
  const trackSseResponse = (res: http.ServerResponse) => {
    extraSseResponses.add(res);
    const cleanup = () => { extraSseResponses.delete(res); };
    res.once("close", cleanup);
    res.once("finish", cleanup);
  };

  const server = http.createServer(async (req, res) => {
    const method = req.method ?? "GET";
    if (!isValidLoopbackHostHeader(req.headers.host)) {
      sendJson(res, 403, { error: "Forbidden host header" });
      return;
    }
    const upperMethod = method.toUpperCase();
    if (
      upperMethod !== "GET" &&
      upperMethod !== "HEAD" &&
      upperMethod !== "OPTIONS" &&
      !isValidLoopbackOriginHeader(req.headers.origin)
    ) {
      sendJson(res, 403, { error: "Forbidden cross-origin request" });
      return;
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url ?? "/", `http://${host}`);
    } catch {
      sendJson(res, 400, { error: "Invalid request URL" });
      return;
    }
    const pathname = parsedUrl.pathname;

    try {
      if (pathname.startsWith("/api/") && isProxiedRequest(req.headers)) {
        sendJson(res, 403, {
          error: "Direct reverse-proxy access to local bridge API is blocked. Use MobileGateway with token auth.",
        });
        return;
      }

      if (method === "GET" && (pathname === "/" || pathname === "/index.html")) {
        if (staticUiDir) {
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
          });
          res.end(fs.readFileSync(path.join(staticUiDir, "index.html"), "utf8"));
          return;
        }
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(html);
        return;
      }

      if (method === "GET" && staticUiDir && !pathname.startsWith("/api/")) {
        const absAsset = resolveStaticUiAsset(staticUiDir, pathname);
        if (absAsset) {
          try {
            const st = await fs.promises.stat(absAsset);
            if (st.isFile()) {
              const buf = await fs.promises.readFile(absAsset);
              const cacheControl = pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache";
              res.writeHead(200, { "Content-Type": getMimeType(absAsset), "Content-Length": buf.length, "Cache-Control": cacheControl });
              res.end(buf);
              return;
            }
          } catch {
            // fall through to 404
          }
        }
      }

      const routeCtx: RouteContext = {
        req,
        res,
        method,
        pathname,
        parsedUrl,
        controller,
        workspaceRegistry,
        ptyManager,
        imBotManager,
        schedulerEngine,
        mobileGateway,
        sessionContextTokens,
        buildStateSnapshot,
        broadcast,
        clearPendingPrompts,
        trackSseResponse,
      };
      if (await handleFileAndPreviewRoutes(routeCtx) || await handleMarketplaceRoutes(routeCtx)) return;
      if (await handleGitAndWorkspaceRoutes(routeCtx) || await handleStudioExtrasRoutes(routeCtx)) return;
      if (await handlePetRoutes(routeCtx) || await handleAcpWorkflowRoutes(routeCtx)) return;
      if (await handleSessionAndSettingsRoutes(routeCtx)) return;
      if (await handleAuthAndRuntimeRoutes(routeCtx)) return;
      if (await handleWorkflowWorktreeRoutes(routeCtx)) return;
      if (await handleSpatialWorkspaceRoutes(routeCtx) || await handleObservabilityRoutes(routeCtx) || await handleTeamRoutes(routeCtx)) return;
      if (await handleOpsAndMobileRoutes(routeCtx)) return;

      if (method === "GET" && pathname === "/api/events") {
        sse.connect(req, res, parsedUrl.searchParams, buildStateSnapshot);
        return;
      }

      if (method === "GET" && pathname === "/api/state") {
        const light = parsedUrl.searchParams.get("light") === "1";
        const root = controller.config.sessionsDir;
        const rows = await listForDisplay(root);
        sendJson(res, 200, buildStateSnapshot(root === controller.config.sessionsDir ? rows : undefined, { light }));
        return;
      }

      if (method === "POST" && pathname === "/api/side-chat") {
        const body = await readJsonBody(req);
        const rawMsgs = Array.isArray(body.messages) ? body.messages : [];
        const messages = rawMsgs
          .filter(
            (m): m is { role: "user" | "assistant"; content: string } =>
              Boolean(m) && (m.role === "user" || m.role === "assistant") && typeof m.content === "string",
          )
          .slice(-16);
        if (messages.length === 0) {
          sendJson(res, 400, { error: "messages is required" });
          return;
        }
        const mode = typeof body.mode === "string" ? body.mode : "chat";
        const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : undefined;
        const effortRaw = typeof body.reasoningEffort === "string" ? body.reasoningEffort : undefined;
        const reasoningEffort =
          effortRaw === "none" ||
          effortRaw === "low" ||
          effortRaw === "medium" ||
          effortRaw === "high" ||
          effortRaw === "xhigh" ||
          effortRaw === "max"
            ? effortRaw
            : undefined;
        const systemPrompt =
          mode === "polish"
            ? "You are a prompt refinement assistant for a coding agent. Rewrite the user's rough draft into a clear, concise, actionable engineering prompt in the same language. Output ONLY the improved prompt without explanations or quotes."
            : undefined;
        try {
          const reply = await controller.runEphemeralChat(messages, { systemPrompt, model, reasoningEffort });
          sendJson(res, 200, { reply });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/chat") {
        const body = await readJsonBody(req);
        const rawText = String(body.text ?? "").trim();
        const agentTeam = Boolean(body.agentTeam);
        const images = validateImageAttachments(body.images);
        const clientMessageId =
          typeof body.clientMessageId === "string" && body.clientMessageId.trim()
            ? body.clientMessageId.trim().slice(0, 128)
            : null;
        if (!rawText) {
          sendJson(res, 400, { error: "text is required" });
          return;
        }
        // Promote active workspace in recency list only when user actually invokes a turn
        workspaceRegistry.touch(controller.config.workspaceRoot);
        if (clientMessageId) {
          const now = Date.now();
          for (const [k, ts] of recentChatMessageIds) {
            if (now - ts > CHAT_DEDUP_TTL_MS) recentChatMessageIds.delete(k);
          }
          if (recentChatMessageIds.has(clientMessageId)) {
            sendJson(res, 200, { ok: true, deduplicated: true });
            return;
          }
          recentChatMessageIds.set(clientMessageId, now);
          if (recentChatMessageIds.size > 256) {
            const oldestKey = recentChatMessageIds.keys().next().value;
            if (oldestKey) recentChatMessageIds.delete(oldestKey);
          }
        }
        const text =
          agentTeam && !rawText.startsWith("/")
            ? `${rawText}\n\n<agent_team_directive>\nAgent Team Mode is ENABLED for this request:\n1. Break complex or multi-area work into independent sub-tasks and delegate them in parallel using \`delegate_subagent\` (roles: \`Explore\` for read-only discovery, \`Plan\` for architecture, \`general-purpose\` for implementation).\n2. Keep each subagent's scope focused and non-overlapping.\n3. After making code changes, dispatch a \`Verification\` subagent to independently run real builds, typechecks, tests, or smoke checks and report PASS/FAIL evidence before concluding.\n</agent_team_directive>`
            : rawText;
        const reqAcpEngine = body.acpEngine && typeof body.acpEngine === "object" && typeof (body.acpEngine as Record<string, unknown>).agentId === "string" ? (body.acpEngine as { agentId: string; model?: string; effort?: string }) : null;
        const persistedAcpId = !reqAcpEngine && !rawText.startsWith("/") ? controller.getPersistedSessionEngine() : null;
        const acpEngine = reqAcpEngine ?? (persistedAcpId ? { agentId: persistedAcpId } : null);
        // Fire-and-forget so HTTP returns immediately while events stream over SSE
        void (acpEngine && !rawText.startsWith("/") ? controller.submitAcpTurn(rawText, acpEngine, images) : controller.submitInput(text, images))
          .catch((err) => {
            broadcast({ type: "error", message: (err as Error).message || String(err) });
          })
          .finally(() => {
            if (/^\/(branch|fork|handoff|undo|rewind|loop)\b/i.test(rawText)) {
              broadcast({
                type: "state_snapshot",
                state: buildStateSnapshot(),
                forceHydrate: /^\/(branch|fork|handoff|undo|rewind)\b/i.test(rawText),
              });
            }
            if (!controller.isRunning()) {
              broadcast({
                type: "agent_status",
                state: "idle",
                step: 0,
                sessionId: controller.getSessionId(),
                runningSessionId: controller.getRunningSessionId(),
              });
            }
          });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/btw") {
        const body = await readJsonBody(req);
        const question = String(body.question ?? body.text ?? "").trim();
        if (!question) {
          sendJson(res, 400, { error: "question is required" });
          return;
        }
        const output = await controller.askSideQuestion(question);
        sendJson(res, 200, { ok: true, output });
        return;
      }

      if (method === "POST" && pathname === "/api/retry") {
        const body = await readJsonBody(req);
        const mode = body.mode === "regenerate" ? "regenerate" : "continue";
        const retryAcpEngine =
          body.acpEngine && typeof body.acpEngine === "object" && typeof (body.acpEngine as Record<string, unknown>).agentId === "string"
            ? (body.acpEngine as { agentId: string; model?: string; effort?: string })
            : null;
        if (controller.isRunning()) {
          sendJson(res, 409, { error: "当前仍有任务在运行中，请等待完成或先停止后再重试。" });
          return;
        }
        workspaceRegistry.touch(controller.config.workspaceRoot);
        void controller
          .retryLastTurn(mode, retryAcpEngine)
          .then((result) => {
            if (!result.ok && result.error) {
              broadcast({ type: "error", message: result.error, sessionId: controller.getSessionId() });
            }
          })
          .catch((err) => {
            broadcast({ type: "error", message: (err as Error).message || String(err), sessionId: controller.getSessionId() });
          })
          .finally(() => {
            if (!controller.isRunning()) {
              broadcast({
                type: "agent_status",
                state: "idle",
                step: 0,
                sessionId: controller.getSessionId(),
                runningSessionId: controller.getRunningSessionId(),
              });
            }
          });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/interrupt") {
        clearPendingPrompts();
        controller.interrupt();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/approval") {
        const body = await readJsonBody(req);
        const callId = String(body.callId ?? "");
        const entry = pendingApprovals.get(callId);
        if (!entry) {
          sendJson(res, 404, { error: "Approval request not found" });
          return;
        }
        pendingApprovals.delete(callId);
        imBotManager.clearRelayedApproval(callId);
        entry.resolve({
          callId,
          decision: (body.decision as ApprovalDecision["decision"]) ?? "deny",
          decisionSource: "user",
          reason: typeof body.reason === "string" ? body.reason : undefined,
          feedback: typeof body.feedback === "string" ? body.feedback : undefined,
        });
        broadcast({ type: "state_snapshot", state: buildStateSnapshot() });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/question") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? "");
        const entry = pendingQuestions.get(id);
        if (!entry) {
          sendJson(res, 404, { error: "Question request not found" });
          return;
        }
        pendingQuestions.delete(id);
        entry.resolve({
          selected: Array.isArray(body.selected) ? body.selected.map(String) : [],
          customText: typeof body.customText === "string" ? body.customText : undefined,
          cancelled: Boolean(body.cancelled),
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/plan-approval") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? "");
        const entry = pendingPlanApprovals.get(id);
        if (!entry) {
          sendJson(res, 404, { error: "Plan approval request not found" });
          return;
        }
        pendingPlanApprovals.delete(id);
        entry.resolve({
          decision: (body.decision as PlanApprovalDecision["decision"]) ?? "keep_planning",
          feedback: typeof body.feedback === "string" ? body.feedback : undefined,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/continue") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? "");
        const entry = pendingContinues.get(id);
        if (!entry) {
          sendJson(res, 404, { error: "Continue request not found" });
          return;
        }
        pendingContinues.delete(id);
        entry.resolve({
          continueRunning: Boolean(body.continueRunning),
          extraSteps: typeof body.extraSteps === "number" ? body.extraSteps : 20,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/action") {
        const body = await readJsonBody(req);
        const command = String(body.command ?? "").trim();
        if (!command) {
          sendJson(res, 400, { error: "command is required" });
          return;
        }
        const isLongGoalStartOrResume =
          /^\/goal\s+/i.test(command) &&
          !/^\/goal\s+(status|pause|stop|cancel|list|ls|help|-h|--help)\b/i.test(command);
        if (isLongGoalStartOrResume) {
          void controller.submitInput(command).catch((err) => {
            broadcast({ type: "error", message: (err as Error).message || String(err) });
          });
          sendJson(res, 200, { ok: true, output: "", state: buildStateSnapshot() });
          return;
        }
        const captured: string[] = [];
        const unsubTemp = controller.eventBus.subscribe((ev) => {
          if (ev.type === "system_notice") captured.push(ev.message);
        });
        try {
          await controller.submitInput(command);
        } finally {
          unsubTemp();
        }
        const snap = buildStateSnapshot();
        if (/^\/(branch|fork|handoff|undo|rewind|loop)\b/i.test(command)) {
          broadcast({
            type: "state_snapshot",
            state: snap,
            forceHydrate: /^\/(branch|fork|handoff|undo|rewind)\b/i.test(command),
          });
        }
        sendJson(res, 200, { ok: true, output: captured.join("\n"), state: snap });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: err.message });
      } else {
        sendJson(res, 500, { error: (err as Error).message });
      }
    }
  });

  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    if (
      isProxiedRequest(req.headers) ||
      !isValidLoopbackHostHeader(req.headers.host) ||
      !isValidLoopbackOriginHeader(req.headers.origin)
    ) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url ?? "/", `http://${host}`);
    } catch {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    if (parsedUrl.pathname !== "/api/term/ws") {
      socket.destroy();
      return;
    }
    const termId = parsedUrl.searchParams.get("id") || "bottom";
    const cols = Number(parsedUrl.searchParams.get("cols")) || 80;
    const rows = Number(parsedUrl.searchParams.get("rows")) || 24;
    const rawCwd = parsedUrl.searchParams.get("cwd")?.trim() || "";
    const wsRoot = path.resolve(controller.config.workspaceRoot);
    const resolvedCwd = rawCwd ? path.resolve(wsRoot, rawCwd) : "";
    const safeCwd =
      resolvedCwd && (resolvedCwd === wsRoot || resolvedCwd.startsWith(wsRoot + path.sep)) && fs.existsSync(resolvedCwd)
        ? resolvedCwd
        : undefined;

    wss.handleUpgrade(req, socket, head, (ws) => {
      const sendFrame = (payload: Record<string, unknown>) => {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify(payload));
          } catch {
            // ignore broken socket
          }
        }
      };

      let attached: ReturnType<typeof ptyManager.attach> | null = null;
      try {
        attached = ptyManager.attach(
          termId,
          {
            onData: (data) => sendFrame({ type: "data", data }),
            onExit: (code) => sendFrame({ type: "exit", code }),
          },
          cols,
          rows,
          safeCwd,
        );
      } catch (err) {
        sendFrame({
          type: "data",
          data: `\r\n\x1b[31m[终端启动失败: ${(err as Error).message}]\x1b[0m\r\n`,
        });
        ws.close();
        return;
      }

      sendFrame({ type: "hello", mode: attached.mode });
      for (const chunk of attached.scrollback) {
        sendFrame({ type: "data", data: chunk });
      }

      ws.on("message", (raw) => {
        try {
          const msg = JSON.parse(raw.toString("utf8")) as {
            type?: string;
            data?: string;
            cols?: number;
            rows?: number;
          };
          if (msg.type === "input" && typeof msg.data === "string") {
            ptyManager.write(termId, msg.data);
          } else if (msg.type === "resize" && typeof msg.cols === "number" && typeof msg.rows === "number") {
            ptyManager.resize(termId, msg.cols, msg.rows);
          } else if (msg.type === "reset") {
            const nextMode = ptyManager.reset(termId, cols, rows);
            sendFrame({ type: "hello", mode: nextMode });
          }
        } catch {
          // ignore malformed client frame
        }
      });

      ws.on("close", () => {
        attached?.unsubscribe();
      });
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE" && desiredPort !== 0) {
        const onFallbackErr = (e2: Error) => reject(e2);
        server.once("error", onFallbackErr);
        server.listen(0, host, () => {
          server.off("error", onFallbackErr);
          resolve();
        });
      } else {
        reject(err);
      }
    };
    server.once("error", onError);
    server.listen(desiredPort, host, () => {
      server.off("error", onError);
      resolve();
    });
  });

  const addr = server.address() as { port: number };
  boundPort = addr.port;
  const url = `http://${host}:${addr.port}`;
  // Wait briefly (<=150ms) so fast local plugins/hooks finish before first paint, without blocking on slow MCP servers
  await Promise.race([controllerStartPromise, new Promise<void>((r) => setTimeout(r, 150))]);
  mobileGateway.autoStartIfConfigured();

  return {
    url,
    port: addr.port,
    close: async () => {
      unsubscribe();
      clearPendingPrompts();
      imBotManager.dispose();
      await mobileGateway.stop();
      schedulerEngine.stop();
      ptyManager.disposeAll();
      for (const client of wss.clients) {
        try { client.terminate(); } catch { /* ignore */ }
      }
      for (const extraRes of extraSseResponses) {
        try { extraRes.end(); } catch { /* ignore */ }
      }
      extraSseResponses.clear();
      clearInterval(sseHeartbeatTimer);
      wss.close();
      sse.close();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await SessionStore.flushAll();
    },
  };
}

/**
 * Opens the local Desktop Bridge URL in a chromeless Edge/Chrome `--app` desktop window
 * (or the default browser when `appWindow` is false).
 */
export function launchDesktopWindow(url: string, appWindow = true): void {
  openUrlSafely(url, { appWindow });
}
