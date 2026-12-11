import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import type {
  AgentEvent,
  ApprovalDecision,
  ContinueDecision,
  ImageAttachment,
  PlanApprovalDecision,
  UserQuestionAnswer,
} from "../contracts/types.js";
import type { AgentController } from "../input/agentController.js";
import { estimateUsageCostUsd } from "../core/costEstimator.js";
import { getEffectiveMaxContextTokens } from "../core/contextManager.js";
import { detectModelFamily } from "../core/promptAdapter.js";
import {
  getProjectSessionsDir,
  removeProjectAllowRule,
  removeProjectDenyRule,
  saveProjectAllowRule,
  saveProjectDenyRule,
} from "../input/configLoader.js";
import { resolveSafePath } from "../tools/sandbox.js";
import { SessionStore } from "../core/sessionStore.js";
import { renderDesktopHtml } from "./desktopHtml.js";
import { PtyManager } from "./ptyManager.js";
import { SchedulerEngine } from "./schedulerEngine.js";
import { MobileGateway, isProxiedRequest } from "./mobileGateway.js";
import { ImBotManager } from "./imBotManager.js";
import { WorkspaceRegistry } from "./workspaceRegistry.js";
import { readJsonBody, sendJson, validateImageAttachments, PayloadTooLargeError, type RouteContext } from "./routes/routeContext.js";
import { handleMarketplaceRoutes } from "./routes/marketplaceRoutes.js";
import { handleGitAndWorkspaceRoutes } from "./routes/gitAndWorkspaceRoutes.js";
import { handleStudioExtrasRoutes } from "./routes/studioExtrasRoutes.js";
import { handlePetRoutes } from "./routes/petRoutes.js";

const IGNORED_TREE_DIRS = new Set(["node_modules", ".git", "dist", ".arch", ".dancoder", "build", ".next"]);

function getStaticUiDir(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../desktop-ui"), // dist/desktop/bridgeServer.js -> dist/desktop-ui
    path.resolve(here, "../../dist/desktop-ui"), // src/desktop/bridgeServer.ts -> dist/desktop-ui
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "index.html"))) return dir;
  }
  return null;
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".html") return "text/html; charset=utf-8";
  if (ext === ".js" || ext === ".mjs") return "application/javascript; charset=utf-8";
  if (ext === ".css") return "text/css; charset=utf-8";
  if (ext === ".svg") return "image/svg+xml";
  if (ext === ".png") return "image/png";
  if (ext === ".gif") return "image/gif";
  if (ext === ".webp") return "image/webp";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".json") return "application/json; charset=utf-8";
  return "application/octet-stream";
}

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

  const sseClients = new Set<http.ServerResponse>();
  const streamEpoch = crypto.randomBytes(8).toString("hex");
  const MAX_RING_FRAMES = 2000;
  const MAX_RING_BYTES = 2 * 1024 * 1024;
  let eventSeq = 0;
  let eventRingBytes = 0;
  const eventRing: Array<{ seq: number; line: string; bytes: number }> = [];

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

  const sseHeartbeatTimer = setInterval(() => {
    for (const res of sseClients) {
      try {
        res.write(`: heartbeat ${Date.now()}\n\n`);
      } catch {
        sseClients.delete(res);
      }
    }
  }, 20_000);
  sseHeartbeatTimer.unref?.();

  controller.setInteractiveSuggestionsEnabled(true);
  const sessionContextTokens = new Map<string, number>();

  const broadcast = (payload: Record<string, unknown>) => {
    const targetSid = controller.getRunningSessionId() ?? controller.getSessionId();
    eventSeq += 1;
    const seq = eventSeq;
    const enriched = payload.sessionId
      ? { ...payload, _seq: seq, _epoch: streamEpoch }
      : { ...payload, sessionId: targetSid, _seq: seq, _epoch: streamEpoch };
    const line = `id: ${seq}\ndata: ${JSON.stringify(enriched)}\n\n`;
    const bytes = Buffer.byteLength(line, "utf8");
    eventRing.push({ seq, line, bytes });
    eventRingBytes += bytes;
    while (eventRing.length > 1 && (eventRing.length > MAX_RING_FRAMES || eventRingBytes > MAX_RING_BYTES)) {
      const evicted = eventRing.shift()!;
      eventRingBytes -= evicted.bytes;
    }
    for (const res of sseClients) {
      try {
        res.write(line);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  const sanitizeDisplayMessage = (raw: string): string => {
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
      .replace(/<subagent-hook-context>[\s\S]*?<\/subagent-hook-context>/gi, "")
      .replace(/<agent_team_directive>[\s\S]*?<\/agent_team_directive>/gi, "")
      .replace(/<skill-activated\b[\s\S]*?<\/skill-activated>/gi, "")
      .replace(/<mcp_directive\b[\s\S]*?<\/mcp_directive>/gi, "")
      .replace(/<task-notification>[\s\S]*?<\/task-notification>/gi, "")
      .trim();
  };

  let cachedGitBranch = { root: "", branch: "", at: 0 };

  const buildStateSnapshot = () => {
    const usage = controller.getCumulativeUsage();
    const cached = usage.cachedTokens ?? 0;
    const cacheHitRate =
      usage.promptTokens > 0 ? Math.round((cached / usage.promptTokens) * 100) : 0;
    const costAttribution = controller.getCostAttribution();
    const estimatedCostUsd = costAttribution.totalUsd;
    const recentMessages = controller
      .getRecentSessionMessages(20)
      .map((m) => ({ ...m, content: sanitizeDisplayMessage(m.content) }))
      .filter((m) => m.content.length > 0 || (m.images && m.images.length > 0));
    let gitBranch = "";
    const nowMs = Date.now();
    if (cachedGitBranch.root === controller.config.workspaceRoot && nowMs - cachedGitBranch.at < 5000) {
      gitBranch = cachedGitBranch.branch;
    } else {
      try {
        gitBranch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
          cwd: controller.config.workspaceRoot,
          encoding: "utf8",
          timeout: 800,
          stdio: ["ignore", "pipe", "ignore"],
        }).trim();
      } catch {
        gitBranch = "";
      }
      cachedGitBranch = { root: controller.config.workspaceRoot, branch: gitBranch, at: nowMs };
    }
    const currentContextTokens =
      recentMessages.length === 0 && usage.totalTokens === 0
        ? 0
        : (sessionContextTokens.get(controller.getSessionId()) ??
          controller.getEstimatedContextTokens());

    // Compute realistic breakdown of the current context window
    const mcpGroups = new Map<string, number>();
    try {
      for (const td of controller.mcpClient.createToolDefinitions()) {
        const m = td.name.match(/^mcp__([^_]+)__/);
        const srv = m ? m[1] : "MCP";
        const est = Math.ceil((td.name.length + (td.description?.length ?? 0) + JSON.stringify(td.jsonSchema ?? {}).length) / 3.5);
        mcpGroups.set(srv, (mcpGroups.get(srv) ?? 0) + est);
      }
    } catch {
      // ignore
    }
    const mcpToolsBreakdown = [...mcpGroups.entries()].map(([name, tokens]) => ({ name, tokens }));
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
      sessions: controller.listSavedSessions(),
      recentMessages,
      timeline: controller.getSessionTimeline(400),
      plugins: controller.pluginLoader.getLoadedPlugins(),
      skills: (() => {
        try {
          controller.skillLoader.reload();
          return controller.skillLoader.listSkills().map((s) => ({
            name: s.name,
            description: s.description,
            scope: s.scope,
          }));
        } catch {
          return [];
        }
      })(),
      mcpServers: (() => {
        const byServer = new Map<string, string[]>();
        for (const srv of controller.config.mcpServers ?? []) {
          if (srv.name) byServer.set(srv.name, []);
        }
        try {
          for (const td of controller.mcpClient.createToolDefinitions()) {
            const m = td.name.match(/^mcp__([^_]+)__(.+)$/);
            const srv = m ? m[1] : "mcp";
            const list = byServer.get(srv) ?? [];
            list.push(td.name);
            byServer.set(srv, list);
          }
        } catch {
          // ignore
        }
        return [...byServer.entries()].map(([name, tools]) => ({
          name,
          toolCount: tools.length,
          tools,
        }));
      })(),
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

  await controller.start();

  const html = renderDesktopHtml();
  const staticUiDir = getStaticUiDir();

  // Multi-instance native ConPTY / PTY terminal manager with graceful pipe fallback
  const ptyManager = new PtyManager({ cwd: controller.config.workspaceRoot });

  // Multi-workspace registry (shared by Electron, --app, and --web modes)
  const workspaceRegistry = new WorkspaceRegistry({ filePath: options.workspacesFilePath });
  workspaceRegistry.add(controller.config.workspaceRoot, { touch: false });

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

  const server = http.createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const parsedUrl = new URL(req.url ?? "/", `http://${host}`);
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
        const relAsset = pathname.replace(/^\/+/, "");
        const absAsset = path.resolve(staticUiDir, relAsset);
        if (absAsset.startsWith(staticUiDir) && fs.existsSync(absAsset) && fs.statSync(absAsset).isFile()) {
          res.writeHead(200, { "Content-Type": getMimeType(absAsset) });
          res.end(fs.readFileSync(absAsset));
          return;
        }
      }

      if (method === "GET" && pathname === "/api/files") {
        const relDir = parsedUrl.searchParams.get("dir") ?? "";
        const targetDir = relDir
          ? resolveSafePath(controller.config.workspaceRoot, relDir)
          : controller.config.workspaceRoot;
        const entries = fs
          .readdirSync(targetDir, { withFileTypes: true })
          .filter((e) => !IGNORED_TREE_DIRS.has(e.name))
          .sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1))
          .slice(0, 200)
          .map((e) => {
            const full = path.join(targetDir, e.name);
            const rel = path.relative(controller.config.workspaceRoot, full).replace(/\\/g, "/");
            return { name: e.name, path: rel, isDir: e.isDirectory() };
          });
        sendJson(res, 200, { dir: relDir, entries });
        return;
      }

      if (method === "GET" && pathname === "/api/search-files") {
        const q = (parsedUrl.searchParams.get("q") ?? "").toLowerCase();
        const matches: Array<{ path: string; isDir: boolean }> = [];
        const walk = (dir: string) => {
          if (matches.length >= 30) return;
          let ents: fs.Dirent[];
          try {
            ents = fs.readdirSync(dir, { withFileTypes: true });
          } catch {
            return;
          }
          for (const e of ents) {
            if (matches.length >= 30) break;
            if (e.isDirectory() && IGNORED_TREE_DIRS.has(e.name)) continue;
            const full = path.join(dir, e.name);
            const rel = path.relative(controller.config.workspaceRoot, full).replace(/\\/g, "/");
            const display = e.isDirectory() ? `${rel}/` : rel;
            if (!q || display.toLowerCase().includes(q)) {
              matches.push({ path: display, isDir: e.isDirectory() });
            }
            if (e.isDirectory()) walk(full);
          }
        };
        walk(controller.config.workspaceRoot);
        sendJson(res, 200, { items: matches });
        return;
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
        sessionContextTokens,
        buildStateSnapshot,
      };
      if (await handleMarketplaceRoutes(routeCtx)) return;
      if (await handleGitAndWorkspaceRoutes(routeCtx)) return;
      if (await handleStudioExtrasRoutes(routeCtx)) return;
      if (await handlePetRoutes(routeCtx)) return;


      if (method === "GET" && pathname === "/api/file") {
        const relPath = parsedUrl.searchParams.get("path") ?? "";
        if (!relPath) {
          sendJson(res, 400, { error: "path required" });
          return;
        }
        const abs = resolveSafePath(controller.config.workspaceRoot, relPath);
        const content = fs.readFileSync(abs, "utf8").slice(0, 40_000);
        sendJson(res, 200, { path: relPath, content });
        return;
      }

      if (method === "GET" && pathname === "/api/git-changes") {
        try {
          execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
            cwd: controller.config.workspaceRoot,
            encoding: "utf8",
            timeout: 2000,
          });
          const out = execFileSync("git", ["status", "-s"], {
            cwd: controller.config.workspaceRoot,
            encoding: "utf8",
            timeout: 4000,
          });
          const files = out
            .split(/\r?\n/)
            .filter(Boolean)
            .map((ln) => ({
              status: ln.slice(0, 2).trim() || "M",
              path: ln.slice(3).trim(),
            }));
          sendJson(res, 200, { isGitRepo: true, files });
        } catch {
          sendJson(res, 200, { isGitRepo: false, files: [] });
        }
        return;
      }

      if (method === "GET" && (pathname.startsWith("/api/preview") || pathname.startsWith("/workspace-preview"))) {
        try {
          const prefix = pathname.startsWith("/api/preview") ? "/api/preview" : "/workspace-preview";
          let rel = decodeURIComponent(pathname.slice(prefix.length)).replace(/^\/+/, "");
          if (!rel) rel = "index.html";
          let abs = resolveSafePath(controller.config.workspaceRoot, rel);
          if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
            abs = path.join(abs, "index.html");
          }
          if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            res.end(`Preview file not found: ${rel}`);
            return;
          }
          const ext = path.extname(abs).toLowerCase();
          const mimeMap: Record<string, string> = {
            ".html": "text/html; charset=utf-8",
            ".htm": "text/html; charset=utf-8",
            ".js": "application/javascript; charset=utf-8",
            ".mjs": "application/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".json": "application/json; charset=utf-8",
            ".svg": "image/svg+xml",
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".gif": "image/gif",
            ".webp": "image/webp",
            ".avif": "image/avif",
            ".bmp": "image/bmp",
            ".ico": "image/x-icon",
            ".txt": "text/plain; charset=utf-8",
          };
          res.writeHead(200, {
            "Content-Type": mimeMap[ext] ?? "application/octet-stream",
            "Cache-Control": "no-store",
          });
          fs.createReadStream(abs).pipe(res);
        } catch (err) {
          res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
          res.end((err as Error).message);
        }
        return;
      }

      if (method === "GET" && pathname === "/api/git-diff") {
        const relPath = parsedUrl.searchParams.get("path") ?? "";
        let diff = "";
        let synthetic = false;
        try {
          const args = relPath ? ["diff", "--", relPath] : ["diff"];
          diff = execFileSync("git", args, {
            cwd: controller.config.workspaceRoot,
            encoding: "utf8",
            timeout: 4000,
            maxBuffer: 1024 * 1024,
          });
          if (!diff.trim() && relPath) {
            diff = execFileSync("git", ["diff", "--cached", "--", relPath], {
              cwd: controller.config.workspaceRoot,
              encoding: "utf8",
              timeout: 4000,
              maxBuffer: 1024 * 1024,
            });
          }
        } catch {
          diff = "";
        }
        // Fallback for untracked files or non-git workspaces: synthesize unified diff from current file content
        if (!diff.trim() && relPath) {
          try {
            const abs = resolveSafePath(controller.config.workspaceRoot, relPath);
            if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
              const raw = fs.readFileSync(abs, "utf8").slice(0, 80_000);
              const lines = raw.split(/\r?\n/);
              const normalizedRel = relPath.replace(/\\/g, "/");
              diff = [
                `--- /dev/null`,
                `+++ b/${normalizedRel}`,
                `@@ -0,0 +1,${lines.length} @@`,
                ...lines.map((l) => `+${l}`),
              ].join("\n");
              synthetic = true;
            }
          } catch {
            // ignore
          }
        }
        sendJson(res, 200, { path: relPath, diff, synthetic });
        return;
      }

      if (method === "GET" && pathname === "/api/term/stream") {
        const termId = parsedUrl.searchParams.get("id") || "bottom";
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write(`: connected\n\n`);
        const attached = ptyManager.attach(termId, {
          onData: (chunk) => {
            try {
              res.write(`data: ${JSON.stringify({ type: "data", chunk })}\n\n`);
            } catch {
              attached.unsubscribe();
            }
          },
        });
        for (const chunk of attached.scrollback) {
          res.write(`data: ${JSON.stringify({ type: "data", chunk })}\n\n`);
        }
        req.on("close", () => attached.unsubscribe());
        return;
      }

      if (method === "POST" && pathname === "/api/term/input") {
        const body = await readJsonBody(req);
        const termId = String(body.id ?? "bottom");
        const data = String(body.data ?? "");
        if (data) {
          ptyManager.write(termId, data);
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/term/interrupt") {
        const body = await readJsonBody(req).catch(() => ({}));
        const termId = String((body as Record<string, unknown>).id ?? "bottom");
        ptyManager.interrupt(termId);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/term/reset") {
        const body = await readJsonBody(req).catch(() => ({}));
        const termId = String((body as Record<string, unknown>).id ?? "bottom");
        ptyManager.reset(termId);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/term/dispose") {
        const body = await readJsonBody(req).catch(() => ({}));
        const termId = String((body as Record<string, unknown>).id ?? "").trim();
        if (termId) {
          ptyManager.dispose(termId);
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      // Scheduled tasks & notification center endpoints
      if (method === "GET" && pathname === "/api/schedules") {
        sendJson(res, 200, {
          tasks: schedulerEngine.listTasks(),
          notifications: schedulerEngine.listNotifications(),
        });
        return;
      }

      if (method === "POST" && pathname === "/api/schedules") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        const prompt = String(body.prompt ?? "").trim();
        const scheduleType = body.scheduleType === "cron" ? "cron" : "interval";
        const intervalMinutes =
          typeof body.intervalMinutes === "number" ? body.intervalMinutes : Number(body.intervalMinutes);
        const cronExpr = typeof body.cronExpr === "string" ? body.cronExpr : undefined;
        const enabled = body.enabled !== undefined ? Boolean(body.enabled) : true;
        if (!prompt) {
          sendJson(res, 400, { error: "prompt is required" });
          return;
        }
        const task = schedulerEngine.createTask({
          name: name || "定时任务",
          description: typeof body.description === "string" ? body.description : undefined,
          prompt,
          model: typeof body.model === "string" ? body.model : undefined,
          timezone: typeof body.timezone === "string" ? body.timezone : undefined,
          notifyOnComplete: body.notifyOnComplete !== undefined ? Boolean(body.notifyOnComplete) : true,
          scheduleType,
          intervalMinutes: Number.isFinite(intervalMinutes) ? intervalMinutes : undefined,
          cronExpr,
          enabled,
        });
        sendJson(res, 200, { ok: true, task });
        return;
      }

      const scheduleRunMatch = pathname.match(/^\/api\/schedules\/([^/]+)\/run$/);
      if (method === "POST" && scheduleRunMatch) {
        const taskId = decodeURIComponent(scheduleRunMatch[1]);
        const result = await schedulerEngine.runNow(taskId);
        if (!result) {
          sendJson(res, 404, { error: "Scheduled task not found" });
          return;
        }
        sendJson(res, 200, { ok: true, task: result.task, notification: result.notification });
        return;
      }

      const scheduleItemMatch = pathname.match(/^\/api\/schedules\/([^/]+)$/);
      if (scheduleItemMatch) {
        const taskId = decodeURIComponent(scheduleItemMatch[1]);
        if (method === "PATCH") {
          const body = await readJsonBody(req);
          const patch: Record<string, unknown> = {};
          if (typeof body.name === "string") patch.name = body.name;
          if (typeof body.prompt === "string") patch.prompt = body.prompt;
          if (body.scheduleType === "interval" || body.scheduleType === "cron") {
            patch.scheduleType = body.scheduleType;
          }
          if (body.intervalMinutes !== undefined) patch.intervalMinutes = Number(body.intervalMinutes);
          if (typeof body.cronExpr === "string") patch.cronExpr = body.cronExpr;
          if (body.enabled !== undefined) patch.enabled = Boolean(body.enabled);
          const task = schedulerEngine.updateTask(taskId, patch);
          if (!task) {
            sendJson(res, 404, { error: "Scheduled task not found" });
            return;
          }
          sendJson(res, 200, { ok: true, task });
          return;
        }
        if (method === "DELETE") {
          const ok = schedulerEngine.deleteTask(taskId);
          if (!ok) {
            sendJson(res, 404, { error: "Scheduled task not found" });
            return;
          }
          sendJson(res, 200, { ok: true });
          return;
        }
      }

      if (method === "POST" && pathname === "/api/notifications/read-all") {
        schedulerEngine.markAllRead();
        sendJson(res, 200, { ok: true });
        return;
      }

      // Mobile Remote Gateway endpoints
      if (method === "GET" && pathname === "/api/mobile/status") {
        sendJson(res, 200, await mobileGateway.getStatus());
        return;
      }

      if (method === "POST" && pathname === "/api/mobile/start") {
        sendJson(res, 200, await mobileGateway.start());
        return;
      }

      if (method === "POST" && pathname === "/api/mobile/stop") {
        sendJson(res, 200, await mobileGateway.stop());
        return;
      }

      if (method === "POST" && pathname === "/api/mobile/cloudflared/install") {
        sendJson(res, 200, await mobileGateway.installCloudflared());
        return;
      }

      if (method === "POST" && pathname === "/api/mobile/tunnel/start") {
        sendJson(res, 200, await mobileGateway.startTunnel());
        return;
      }

      if (method === "POST" && pathname === "/api/mobile/tunnel/stop") {
        sendJson(res, 200, await mobileGateway.stopTunnel());
        return;
      }

      if (method === "POST" && pathname === "/api/mobile/ssh-relay/config") {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        try {
          sendJson(res, 200, await mobileGateway.saveSshRelayConfig(body));
        } catch (err) {
          sendJson(res, 400, { error: (err as Error).message });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/mobile/ssh-relay/start") {
        const body = (await readJsonBody(req).catch(() => ({}))) as Record<string, unknown>;
        try {
          sendJson(res, 200, await mobileGateway.startSshRelayTunnel(body));
        } catch (err) {
          sendJson(res, 400, { error: (err as Error).message });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/mobile/rotate-token") {
        sendJson(res, 200, await mobileGateway.rotateToken());
        return;
      }

      // Opt-in Playwright Browser Automation endpoints
      if (method === "GET" && pathname === "/api/browser/status") {
        sendJson(res, 200, controller.browserController.getStatus());
        return;
      }

      if (method === "POST" && (pathname === "/api/browser/config" || pathname === "/api/browser/toggle")) {
        const body = await readJsonBody(req);
        const status = await controller.browserController.updateConfig({
          enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
          headless: typeof body.headless === "boolean" ? body.headless : undefined,
          channel: body.channel === "msedge" || body.channel === "chrome" ? body.channel : undefined,
          cdpUrl: typeof body.cdpUrl === "string" ? body.cdpUrl : undefined,
        });
        sendJson(res, 200, status);
        return;
      }

      if (method === "GET" && pathname === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write(`: connected\n\n`);

        const afterParam =
          parsedUrl.searchParams.get("after") ??
          (typeof req.headers["last-event-id"] === "string" ? req.headers["last-event-id"] : null);
        const epochParam = parsedUrl.searchParams.get("epoch");
        const parsedAfter = afterParam !== null && /^\d+$/.test(afterParam) ? Number(afterParam) : null;
        const epochMatches = !epochParam || epochParam === streamEpoch;
        const canResume =
          parsedAfter !== null &&
          epochMatches &&
          parsedAfter <= eventSeq &&
          (parsedAfter === eventSeq || (eventRing.length > 0 && parsedAfter >= eventRing[0]!.seq - 1));

        if (canResume) {
          const missed = eventRing.filter((f) => f.seq > parsedAfter!);
          // Keep stream_resumed._seq at parsedAfter so client lastSeq only advances as each missed frame actually arrives
          res.write(
            `id: ${parsedAfter}\ndata: ${JSON.stringify({
              type: "stream_resumed",
              _epoch: streamEpoch,
              _seq: parsedAfter,
              replayed: missed.length,
            })}\n\n`,
          );
          for (const frame of missed) {
            res.write(frame.line);
          }
        } else {
          res.write(
            `id: ${eventSeq}\ndata: ${JSON.stringify({
              type: "sync_state",
              _epoch: streamEpoch,
              _seq: eventSeq,
              state: buildStateSnapshot(),
            })}\n\n`,
          );
        }
        sseClients.add(res);
        req.on("close", () => sseClients.delete(res));
        return;
      }

      if (method === "GET" && pathname === "/api/state") {
        sendJson(res, 200, buildStateSnapshot());
        return;
      }

      if (pathname === "/api/permissions") {
        const buildPermissionsPayload = () => {
          const rules = controller.permissionGate.getStaticRules();
          return {
            mode: controller.permissionGate.getMode(),
            allow: rules.allow,
            deny: rules.deny,
            sessionAllow: controller.permissionGate.getSessionAllowed(),
            shadowed: controller.permissionGate.detectShadowedRules(),
            denialStats: controller.permissionGate.getDenialStats(),
            modelFamily: detectModelFamily(controller.config.model),
            coordinatorMode: controller.isAgentTeamEnabled(),
          };
        };

        if (method === "GET") {
          sendJson(res, 200, buildPermissionsPayload());
          return;
        }
        if (method === "POST") {
          const body = await readJsonBody(req);
          const kind = String(body.kind ?? "").trim();
          const rule = String(body.rule ?? "").trim();
          if (!rule || (kind !== "allow" && kind !== "deny")) {
            sendJson(res, 400, { error: "kind ('allow' | 'deny') and non-empty rule are required" });
            return;
          }
          if (kind === "allow") {
            controller.permissionGate.addAllowRule(rule);
            saveProjectAllowRule(controller.config.workspaceRoot, rule);
          } else {
            controller.permissionGate.addDenyRule(rule);
            saveProjectDenyRule(controller.config.workspaceRoot, rule);
          }
          const nextState = buildStateSnapshot();
          broadcast({ type: "state_snapshot", state: nextState });
          sendJson(res, 200, { ok: true, permissions: buildPermissionsPayload(), state: nextState });
          return;
        }
        if (method === "DELETE") {
          const body = await readJsonBody(req);
          const kind = String(body.kind ?? "").trim();
          const rule = String(body.rule ?? "").trim();
          if (kind === "sessionAllow" && !rule) {
            controller.permissionGate.clearSessionAllowed();
          } else if (kind === "sessionAllow") {
            controller.permissionGate.removeSessionAllowed(rule);
          } else if (kind === "allow" && rule) {
            controller.permissionGate.removeAllowRule(rule);
            removeProjectAllowRule(controller.config.workspaceRoot, rule);
          } else if (kind === "deny" && rule) {
            controller.permissionGate.removeDenyRule(rule);
            removeProjectDenyRule(controller.config.workspaceRoot, rule);
          } else {
            sendJson(res, 400, { error: "Invalid permission rule delete request" });
            return;
          }
          const nextState = buildStateSnapshot();
          broadcast({ type: "state_snapshot", state: nextState });
          sendJson(res, 200, { ok: true, permissions: buildPermissionsPayload(), state: nextState });
          return;
        }
      }

      if (method === "POST" && pathname === "/api/provider/key") {
        const body = await readJsonBody(req).catch(() => ({}));
        const targetName = String((body as Record<string, unknown>).name ?? "").trim().toLowerCase();
        const targetUrl = String((body as Record<string, unknown>).baseUrl ?? "")
          .trim()
          .replace(/\/+$/, "")
          .toLowerCase();
        const matched = (controller.config.providers ?? []).find(
          (p) =>
            (targetName && p.name.toLowerCase() === targetName) ||
            (targetUrl && p.baseUrl.replace(/\/+$/, "").toLowerCase() === targetUrl),
        );
        const activeUrl = (controller.config.baseUrl ?? "").replace(/\/+$/, "").toLowerCase();
        const resolvedKey =
          matched?.apiKey?.trim() ||
          (targetUrl && targetUrl === activeUrl ? controller.config.apiKey?.trim() : "") ||
          (!targetName && !targetUrl ? controller.config.apiKey?.trim() : "") ||
          "";
        sendJson(res, 200, { apiKey: resolvedKey });
        return;
      }

      if (method === "GET" && pathname === "/api/models") {
        const includeRemote = parsedUrl.searchParams.get("remote") === "1";
        if (includeRemote) {
          const models = await controller.listAvailableModels(false);
          sendJson(res, 200, { models });
          return;
        }
        const configured: string[] = [];
        const pushUnique = (m?: string | null) => {
          const v = typeof m === "string" ? m.trim() : "";
          if (v && !configured.includes(v)) configured.push(v);
        };
        pushUnique(controller.config.model);
        // Only include provider defaultModels from user-configured providers (skip unconfigured
        // built-in presets like openai/anthropic/deepseek/openrouter/ollama).
        const presetNames = new Set(["openai", "anthropic", "deepseek", "openrouter", "ollama"]);
        for (const p of controller.config.providers ?? []) {
          const hasRealKey =
            typeof p.apiKey === "string" &&
            p.apiKey.trim().length > 0 &&
            !(p.name === "ollama" && p.apiKey.trim() === "ollama");
          if (presetNames.has(p.name) && !hasRealKey) continue;
          pushUnique(p.defaultModel);
        }
        pushUnique(controller.config.fastModel);
        pushUnique(controller.config.fallbackModel);
        sendJson(res, 200, { models: configured });
        return;
      }


      if (method === "POST" && pathname === "/api/sessions/resume") {
        const body = await readJsonBody(req);
        const sessionId = String(body.sessionId ?? "").trim();
        const workspacePath = String(body.workspacePath ?? "").trim();
        if (!sessionId) {
          sendJson(res, 400, { error: "sessionId is required" });
          return;
        }
        if (workspacePath) {
          const absTarget = path.resolve(workspacePath);
          const absCurrent = path.resolve(controller.config.workspaceRoot);
          if (absTarget.toLowerCase() !== absCurrent.toLowerCase() && fs.existsSync(absTarget)) {
            controller.switchWorkspace(absTarget);
            ptyManager.setCwd(absTarget);
            sessionContextTokens.delete(controller.getSessionId());
            workspaceRegistry.add(absTarget, { touch: false });
          }
        }
        let ok = controller.resumeSessionById(sessionId);
        if (!ok && !workspacePath) {
          // Fallback: locate the session across other registered workspaces automatically
          for (const ws of workspaceRegistry.list()) {
            const sessionsDir = getProjectSessionsDir(ws.path);
            const found = SessionStore.listSessions(sessionsDir, true).some((s) => s.sessionId === sessionId);
            if (found) {
              controller.switchWorkspace(ws.path);
              ptyManager.setCwd(ws.path);
              sessionContextTokens.delete(controller.getSessionId());
              ok = controller.resumeSessionById(sessionId);
              break;
            }
          }
        }
        if (!ok) {
          sendJson(res, 404, { ok: false, error: "Session not found", state: buildStateSnapshot() });
          return;
        }
        sendJson(res, 200, { ok: true, state: buildStateSnapshot() });
        return;
      }

      const resolveSessionLocation = (
        sessionId: string,
      ): { sessionsDir: string; workspaceRoot: string } | null => {
        const curDir = controller.config.sessionsDir;
        if (SessionStore.listSessions(curDir, true).some((s) => s.sessionId === sessionId)) {
          return { sessionsDir: curDir, workspaceRoot: controller.config.workspaceRoot };
        }
        for (const ws of workspaceRegistry.list()) {
          const dir = getProjectSessionsDir(ws.path);
          if (SessionStore.listSessions(dir, true).some((s) => s.sessionId === sessionId)) {
            return { sessionsDir: dir, workspaceRoot: ws.path };
          }
        }
        return null;
      };

      if (method === "POST" && pathname === "/api/sessions/rename") {
        const body = await readJsonBody(req);
        const sessionId = String(body.sessionId ?? "").trim();
        const title = String(body.title ?? "").trim();
        if (!sessionId || !title) {
          sendJson(res, 400, { error: "sessionId and title are required" });
          return;
        }
        const loc = resolveSessionLocation(sessionId);
        const ok = loc ? SessionStore.renameSession(loc.sessionsDir, sessionId, title) : false;
        if (!ok) {
          sendJson(res, 404, { error: "Session not found" });
          return;
        }
        sendJson(res, 200, { ok: true, state: buildStateSnapshot() });
        return;
      }

      if (method === "DELETE" && pathname === "/api/sessions") {
        const body = await readJsonBody(req);
        const sessionId = String(body.sessionId ?? "").trim();
        if (!sessionId) {
          sendJson(res, 400, { error: "sessionId is required" });
          return;
        }
        const loc = resolveSessionLocation(sessionId);
        const ok = loc ? SessionStore.deleteSession(loc.sessionsDir, sessionId) : false;
        if (!ok) {
          sendJson(res, 404, { error: "Session not found" });
          return;
        }
        sendJson(res, 200, { ok: true, state: buildStateSnapshot() });
        return;
      }

      if (method === "GET" && pathname.startsWith("/api/sessions/") && pathname.endsWith("/export")) {
        const sessionId = decodeURIComponent(
          pathname.slice("/api/sessions/".length, -"/export".length),
        ).trim();
        if (!sessionId) {
          sendJson(res, 400, { error: "sessionId is required" });
          return;
        }
        const loc = resolveSessionLocation(sessionId) ?? {
          sessionsDir: controller.config.sessionsDir,
          workspaceRoot: controller.config.workspaceRoot,
        };
        const store = new SessionStore(
          loc.sessionsDir,
          loc.workspaceRoot,
          controller.config.model,
          sessionId,
        );
        if (!store.isPersisted()) {
          sendJson(res, 404, { error: "Session not found" });
          return;
        }
        const titlePath = path.join(loc.sessionsDir, sessionId, "title.txt");
        const autoTitlePath = path.join(loc.sessionsDir, sessionId, "auto-title.txt");
        let title = sessionId;
        try {
          if (fs.existsSync(titlePath)) {
            const custom = fs.readFileSync(titlePath, "utf8").trim();
            if (custom) title = custom;
          } else if (fs.existsSync(autoTitlePath)) {
            const auto = fs.readFileSync(autoTitlePath, "utf8").trim();
            if (auto) title = auto;
          }
        } catch {
          // ignore
        }
        const msgs = store.getActiveViewMessages();
        const lines: string[] = [
          `# ${title}`,
          "",
          `- **Session ID**: \`${sessionId}\``,
          `- **Workspace**: \`${controller.config.workspaceRoot}\``,
          `- **Exported**: ${new Date().toISOString()}`,
          "",
          "---",
          "",
        ];
        for (const m of msgs) {
          if (m.role === "user") {
            lines.push("## 用户", "", m.content || "", "");
          } else if (m.role === "assistant") {
            lines.push("## DanCoder", "");
            if (m.thinking) {
              lines.push("<details><summary>思考过程</summary>", "", m.thinking, "", "</details>", "");
            }
            if (m.content) {
              lines.push(m.content, "");
            }
            if (m.toolCalls && m.toolCalls.length > 0) {
              for (const tc of m.toolCalls) {
                lines.push(`> **工具调用**: \`${tc.name}\``, "");
              }
            }
          }
        }
        const markdown = lines.join("\n");
        sendJson(res, 200, { ok: true, sessionId, title, markdown });
        return;
      }

      if (pathname.startsWith("/api/subagents/")) {
        const rest = pathname.slice("/api/subagents/".length);
        const slashIdx = rest.indexOf("/");
        const subId = decodeURIComponent(slashIdx === -1 ? rest : rest.slice(0, slashIdx)).trim();
        const subAction = slashIdx === -1 ? "" : rest.slice(slashIdx + 1);

        if (method === "GET" && !subAction) {
          const detail = controller.subagentRunner.getDetail(subId);
          if (!detail) {
            sendJson(res, 404, { error: `Subagent "${subId}" not found` });
            return;
          }
          sendJson(res, 200, { detail });
          return;
        }

        if (method === "GET" && subAction === "worktree-diff") {
          const wtDiff = controller.subagentRunner.getWorktreeDiff(subId);
          sendJson(res, 200, { worktree: wtDiff });
          return;
        }

        if (method === "POST" && subAction === "worktree-merge") {
          const body = await readJsonBody(req);
          const cleanup = body.cleanup !== false;
          const result = controller.subagentRunner.mergeWorktree(subId, { cleanup });
          sendJson(res, result.ok ? 200 : 400, { ...result, state: buildStateSnapshot() });
          return;
        }

        if (method === "POST" && subAction === "worktree-discard") {
          const result = controller.subagentRunner.discardWorktree(subId);
          sendJson(res, result.ok ? 200 : 400, { ...result, state: buildStateSnapshot() });
          return;
        }

        if (method === "POST" && subAction === "followup") {
          const body = await readJsonBody(req);
          const message = String(body.message ?? "").trim();
          if (!message) {
            sendJson(res, 400, { ok: false, error: "追问内容不能为空" });
            return;
          }
          const result = await controller.subagentRunner.sendFollowUp(subId, message, { background: true });
          sendJson(res, result.ok ? 200 : 400, {
            ok: result.ok,
            message: result.output,
            error: result.ok ? undefined : result.output,
            state: buildStateSnapshot(),
          });
          return;
        }
      }

      if (method === "POST" && pathname === "/api/tasks/clear-done") {
        const removed = controller.backgroundTasks.clearCompleted();
        sendJson(res, 200, { ok: true, removed, state: buildStateSnapshot() });
        return;
      }

      if (method === "GET" && pathname === "/api/evolve/history") {
        sendJson(res, 200, { reports: controller.listEvolutionReports(15) });
        return;
      }

      if (method === "GET" && pathname === "/api/telemetry/knowledge") {
        const knownSkills = controller.skillLoader.listSkills().map((s) => s.name);
        const knownMemories = controller.memoryStore.listTopics();
        const telemetry = controller.knowledgeTelemetry.summarize(knownSkills, knownMemories);
        sendJson(res, 200, { telemetry });
        return;
      }

      if (method === "GET" && pathname === "/api/acp/workspace-hints") {
        const root = controller.config.workspaceRoot;
        const scripts: Array<{ label: string; command: string }> = [];
        try {
          const pkgPath = path.join(root, "package.json");
          if (fs.existsSync(pkgPath)) {
            const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> };
            for (const key of Object.keys(pkg.scripts ?? {})) {
              scripts.push({
                label: `npm run ${key}`,
                command: key === "test" ? "npm test" : `npm run ${key}`,
              });
            }
          }
        } catch {
          // ignore unreadable package.json
        }
        scripts.push(
          { label: "git status", command: "git status --short" },
          { label: "git diff --stat", command: "git diff --stat" },
        );

        const dirs: string[] = [""];
        const skip = new Set(["node_modules", ".git", "dist", "release", ".dancoder", ".next", "coverage"]);
        try {
          for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
            if (!ent.isDirectory() || skip.has(ent.name) || ent.name.startsWith(".")) continue;
            dirs.push(ent.name);
            const subRoot = path.join(root, ent.name);
            try {
              for (const sub of fs.readdirSync(subRoot, { withFileTypes: true })) {
                if (!sub.isDirectory() || skip.has(sub.name) || sub.name.startsWith(".")) continue;
                dirs.push(`${ent.name}/${sub.name}`);
                if (dirs.length >= 40) break;
              }
            } catch {
              // ignore
            }
            if (dirs.length >= 40) break;
          }
        } catch {
          // ignore
        }

        sendJson(res, 200, { workspaceRoot: root, scripts: scripts.slice(0, 20), dirs });
        return;
      }

      if (method === "GET" && pathname === "/api/acp/runs") {
        sendJson(res, 200, { runs: controller.acpHarness.listRunHistory(25) });
        return;
      }

      if (method === "GET" && pathname === "/api/acp/agents") {
        const models: Array<{ providerId: string; providerName: string; model: string }> = [];
        for (const p of controller.config.providers ?? []) {
          const m = (p.defaultModel || "").trim();
          if (p.name && m) {
            models.push({ providerId: p.name, providerName: p.name, model: m });
          }
        }
        sendJson(res, 200, {
          agents: controller.acpHarness.listAgents(),
          models,
          tools: controller.listAvailableToolsForWorkflow(),
          defaultModel: controller.config.model,
        });
        return;
      }

      if (method === "GET" && pathname === "/api/acp/workflows") {
        sendJson(res, 200, { workflows: controller.acpHarness.listWorkflows() });
        return;
      }

      if (method === "POST" && pathname === "/api/acp/workflows/generate") {
        try {
          const body = await readJsonBody(req);
          const description = String(body.description ?? "").trim();
          const result = await controller.acpHarness.generateWorkflowFromDescription(
            description,
            controller.getProvider(),
            controller.config.model,
          );
          sendJson(res, result.ok ? 200 : 400, result);
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJson(res, 413, { ok: false, error: "单个上传文件过大，超出请求体上限" });
            return;
          }
          sendJson(res, 500, { ok: false, error: (err as Error).message });
        }
        return;
      }

      if (method === "DELETE" && pathname.startsWith("/api/acp/workflows/")) {
        const wfId = decodeURIComponent(pathname.slice("/api/acp/workflows/".length));
        const result = controller.acpHarness.deleteWorkflow(wfId);
        sendJson(res, result.ok ? 200 : 400, {
          ...result,
          workflows: controller.acpHarness.listWorkflows(),
        });
        return;
      }

      if (method === "POST" && pathname === "/api/acp/workflows") {
        const body = await readJsonBody(req);
        const saved = controller.acpHarness.saveWorkflow(body as any);
        sendJson(res, saved.ok ? 200 : 400, {
          ...saved,
          workflows: controller.acpHarness.listWorkflows(),
        });
        return;
      }

      if (method === "POST" && pathname === "/api/acp/run") {
        try {
          const body = await readJsonBody(req);
          const agent = String(body.agent ?? "").trim();
          const prompt = String(body.prompt ?? "").trim();
          if (!agent || !prompt) {
            sendJson(res, 400, { ok: false, error: "agent and prompt are required" });
            return;
          }
          const result = await controller.acpHarness.runAgent(agent, prompt, {
            reuseSession: Boolean(body.reuseSession),
          });
          sendJson(res, 200, { ok: true, result });
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJson(res, 413, { ok: false, error: "单个上传文件过大，超出请求体上限" });
            return;
          }
          sendJson(res, 500, { ok: false, error: (err as Error).message });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/acp/pipeline/approve") {
        const body = await readJsonBody(req);
        const runId = String(body.runId ?? "").trim();
        const nodeId = String(body.nodeId ?? "").trim();
        const approved = Boolean(body.approved);
        const note = typeof body.note === "string" ? body.note.trim() : undefined;
        if (!runId || !nodeId) {
          sendJson(res, 400, { ok: false, error: "runId and nodeId are required" });
          return;
        }
        const ok = controller.acpHarness.resolveApproval(runId, nodeId, approved, note);
        sendJson(res, ok ? 200 : 404, { ok, error: ok ? undefined : "No pending approval for this node" });
        return;
      }

      if (method === "POST" && pathname === "/api/acp/pipeline/cancel") {
        const body = await readJsonBody(req).catch(() => ({}));
        const runId = typeof (body as Record<string, unknown>).runId === "string"
          ? String((body as Record<string, unknown>).runId).trim()
          : undefined;
        const cancelled = controller.acpHarness.cancelActiveRuns(runId || undefined);
        sendJson(res, 200, { ok: true, cancelled });
        return;
      }

      if (method === "POST" && pathname === "/api/acp/node/test") {
        try {
          const body = await readJsonBody(req);
          const node = body.node as any;
          const goal = String(body.goal ?? "").trim() || "单步试跑测试目标";
          const inputs = body.inputs && typeof body.inputs === "object" ? (body.inputs as Record<string, string>) : undefined;
          const mockUpstream = typeof body.mockUpstream === "string" ? body.mockUpstream : undefined;
          if (!node || !node.id) {
            sendJson(res, 400, { ok: false, error: "node with id is required" });
            return;
          }
          const result = await controller.acpHarness.testNode({ node, goal, inputs, mockUpstream });
          sendJson(res, 200, { ok: result.status === "done", result });
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJson(res, 413, { ok: false, error: "单个上传文件过大，超出请求体上限" });
            return;
          }
          sendJson(res, 500, { ok: false, error: (err as Error).message });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/acp/upload") {
        try {
          const body = await readJsonBody(req);
          const rawName = String(body.name ?? "").trim();
          const dataBase64 = String(body.dataBase64 ?? "").trim();
          const mimeType = typeof body.mimeType === "string" ? body.mimeType : "application/octet-stream";
          if (!rawName || !dataBase64) {
            sendJson(res, 400, { ok: false, error: "name and dataBase64 are required" });
            return;
          }
          const cleanB64 = dataBase64.includes(",") ? dataBase64.slice(dataBase64.indexOf(",") + 1) : dataBase64;
          const buf = Buffer.from(cleanB64, "base64");
          if (buf.length > 15 * 1024 * 1024) {
            sendJson(res, 413, { ok: false, error: "单个上传文件不能超过 15 MB" });
            return;
          }
          const baseName = path.basename(rawName).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim() || "upload.bin";
          const uploadDir = path.join(controller.config.workspaceRoot, ".dancoder", "uploads");
          fs.mkdirSync(uploadDir, { recursive: true });
          const stampedName = `${Date.now()}_${baseName}`;
          const absPath = path.join(uploadDir, stampedName);
          fs.writeFileSync(absPath, buf);
          const relPath = path.relative(controller.config.workspaceRoot, absPath).replace(/\\/g, "/");
          sendJson(res, 200, { ok: true, path: relPath, absPath, name: baseName, size: buf.length, mimeType });
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJson(res, 413, { ok: false, error: "单个上传文件过大，超出请求体上限" });
            return;
          }
          sendJson(res, 500, { ok: false, error: (err as Error).message });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/acp/pipeline/stream") {
        const body = await readJsonBody(req);
        const goal = String(body.goal ?? "").trim();
        const inputs = body.inputs && typeof body.inputs === "object" ? (body.inputs as Record<string, string>) : undefined;
        const pinnedOutputs =
          body.pinnedOutputs && typeof body.pinnedOutputs === "object"
            ? (body.pinnedOutputs as Record<string, string>)
            : undefined;
        const pinnedStructuredOutputs =
          body.pinnedStructuredOutputs && typeof body.pinnedStructuredOutputs === "object"
            ? (body.pinnedStructuredOutputs as Record<string, Record<string, unknown>>)
            : undefined;
        const chatSummary = typeof body.chatSummary === "string" ? body.chatSummary : undefined;
        const files = Array.isArray(body.files)
          ? (body.files as unknown[]).map((f) => String(f || "").trim()).filter(Boolean)
          : undefined;
        const workflowId = typeof body.workflowId === "string" ? body.workflowId.trim() : "";
        let nodes = Array.isArray(body.nodes) ? body.nodes : null;
        let workflowName = typeof body.workflowName === "string" ? body.workflowName : workflowId || "custom-pipeline";
        if (!nodes && workflowId) {
          const wf = controller.acpHarness.listWorkflows().find((w) => w.id === workflowId);
          if (wf) {
            nodes = wf.nodes;
            workflowName = wf.name;
          }
        }
        if (!goal || !nodes || nodes.length === 0) {
          sendJson(res, 400, { ok: false, error: "goal and nodes (or valid workflowId) are required" });
          return;
        }
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        const ac = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) ac.abort();
        });
        const writeEvent = (payload: unknown) => {
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify(payload)}\n\n`);
          }
        };
        try {
          await controller.acpHarness.runPipeline({
            workflowId: workflowId || undefined,
            workflowName,
            goal,
            inputs,
            pinnedOutputs,
            pinnedStructuredOutputs,
            files,
            chatSummary,
            nodes,
            abortSignal: ac.signal,
            onProgress: (ev) => writeEvent(ev),
          });
        } catch (err) {
          writeEvent({ type: "pipeline_error", error: (err as Error).message });
        } finally {
          if (!res.writableEnded) res.end();
        }
        return;
      }

      if (method === "POST" && pathname === "/api/acp/pipeline") {
        try {
          const body = await readJsonBody(req);
          const goal = String(body.goal ?? "").trim();
          const workflowId = typeof body.workflowId === "string" ? body.workflowId.trim() : "";
          let nodes = Array.isArray(body.nodes) ? body.nodes : null;
          let workflowName = typeof body.workflowName === "string" ? body.workflowName : workflowId || "custom-pipeline";
          if (!nodes && workflowId) {
            const wf = controller.acpHarness.listWorkflows().find((w) => w.id === workflowId);
            if (!wf) {
              sendJson(res, 404, { ok: false, error: `Workflow "${workflowId}" not found` });
              return;
            }
            nodes = wf.nodes;
            workflowName = wf.name;
          }
          if (!goal || !nodes || nodes.length === 0) {
            sendJson(res, 400, { ok: false, error: "goal and nodes (or valid workflowId) are required" });
            return;
          }
          const report = await controller.acpHarness.runPipeline({ workflowName, goal, nodes });
          sendJson(res, 200, { ok: report.ok, report });
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJson(res, 413, { ok: false, error: "单个上传文件过大，超出请求体上限" });
            return;
          }
          sendJson(res, 500, { ok: false, error: (err as Error).message });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/review") {
        try {
          const body = await readJsonBody(req);
          const mode = body.mode === "ultrareview" ? "ultrareview" : "review";
          const target = typeof body.target === "string" && body.target.trim() ? body.target.trim() : undefined;
          const staged = Boolean(body.staged);
          const models = Array.isArray(body.models)
            ? body.models.map((m: unknown) => String(m ?? "").trim()).filter(Boolean)
            : undefined;
          const report = await controller.runAdversarialReview({ mode, target, staged, models });
          sendJson(res, 200, { ok: true, report });
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJson(res, 413, { ok: false, error: "单个上传文件过大，超出请求体上限" });
            return;
          }
          sendJson(res, 500, { ok: false, error: (err as Error).message });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/evolve/run") {
        try {
          const report = await controller.runEvolutionCycle(10);
          sendJson(res, 200, { ok: true, report, reports: controller.listEvolutionReports(15) });
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJson(res, 413, { ok: false, error: "单个上传文件过大，超出请求体上限" });
            return;
          }
          sendJson(res, 500, { ok: false, error: (err as Error).message });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/evolve/apply") {
        const body = await readJsonBody(req);
        const reportId = String(body.reportId ?? "").trim();
        const slug = String(body.slug ?? "").trim();
        const result = controller.applyEvolutionSkill(reportId, slug);
        sendJson(res, result.ok ? 200 : 400, {
          ...result,
          reports: controller.listEvolutionReports(15),
          state: buildStateSnapshot(),
        });
        return;
      }

      if (method === "POST" && pathname === "/api/evolve/rollback") {
        const body = await readJsonBody(req);
        const slug = String(body.slug ?? "").trim();
        const result = controller.rollbackEvolutionSkill(slug);
        sendJson(res, result.ok ? 200 : 400, {
          ...result,
          reports: controller.listEvolutionReports(15),
          state: buildStateSnapshot(),
        });
        return;
      }

      if (method === "GET" && pathname.startsWith("/api/background-tasks/") && pathname.endsWith("/output")) {
        const taskId = decodeURIComponent(
          pathname.slice("/api/background-tasks/".length, -"/output".length),
        ).trim();
        const tailParam = Number(parsedUrl.searchParams.get("tail") ?? "80");
        const detail = controller.backgroundTasks.getTaskOutput(
          taskId,
          Number.isFinite(tailParam) ? tailParam : 80,
        );
        if (!detail) {
          sendJson(res, 404, { error: `Background task "${taskId}" not found` });
          return;
        }
        sendJson(res, 200, { ok: true, task: detail });
        return;
      }

      if (method === "POST" && pathname.startsWith("/api/background-tasks/") && pathname.endsWith("/stop")) {
        const taskId = decodeURIComponent(
          pathname.slice("/api/background-tasks/".length, -"/stop".length),
        ).trim();
        const stopped = controller.backgroundTasks.stopTask(taskId);
        if (!stopped) {
          sendJson(res, 404, { error: `Background task "${taskId}" not found` });
          return;
        }
        sendJson(res, 200, { ok: true, state: buildStateSnapshot() });
        return;
      }

      if (method === "POST" && pathname === "/api/open-explorer") {
        const body = await readJsonBody(req).catch(() => ({}));
        const requested = typeof (body as Record<string, unknown>).path === "string"
          ? String((body as Record<string, unknown>).path).trim()
          : "";
        const target = requested && fs.existsSync(requested) ? path.resolve(requested) : controller.config.workspaceRoot;
        try {
          const isFile = fs.existsSync(target) && fs.statSync(target).isFile();
          if (process.platform === "win32") {
            spawn("explorer.exe", isFile ? [`/select,${target}`] : [target], {
              detached: true,
              stdio: "ignore",
            }).unref();
          } else if (process.platform === "darwin") {
            spawn("open", isFile ? ["-R", target] : [target], { detached: true, stdio: "ignore" }).unref();
          } else {
            spawn("xdg-open", [isFile ? path.dirname(target) : target], {
              detached: true,
              stdio: "ignore",
            }).unref();
          }
          sendJson(res, 200, { ok: true });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/file/save") {
        const body = await readJsonBody(req);
        const rel = String(body.path ?? "").trim();
        const content = typeof body.content === "string" ? body.content : null;
        if (!rel || content === null) {
          sendJson(res, 400, { error: "path and content are required" });
          return;
        }
        const root = path.resolve(controller.config.workspaceRoot);
        const abs = path.resolve(root, rel);
        if (abs !== root && !abs.startsWith(root + path.sep)) {
          sendJson(res, 403, { error: "Path escapes workspace root" });
          return;
        }
        try {
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, content, "utf8");
          sendJson(res, 200, { ok: true, path: rel, bytes: Buffer.byteLength(content, "utf8") });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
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
        // Fire-and-forget so HTTP returns immediately while events stream over SSE
        void controller
          .submitInput(text, images)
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
        if (controller.isRunning()) {
          sendJson(res, 409, { error: "当前仍有任务在运行中，请等待完成或先停止后再重试。" });
          return;
        }
        workspaceRegistry.touch(controller.config.workspaceRoot);
        void controller
          .retryLastTurn(mode)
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
    const parsedUrl = new URL(req.url ?? "/", `http://${host}`);
    if (parsedUrl.pathname !== "/api/term/ws") {
      socket.destroy();
      return;
    }
    const termId = parsedUrl.searchParams.get("id") || "bottom";
    const cols = Number(parsedUrl.searchParams.get("cols")) || 80;
    const rows = Number(parsedUrl.searchParams.get("rows")) || 24;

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
    server.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE" && desiredPort !== 0) {
        server.listen(0, host, () => resolve());
      } else {
        reject(err);
      }
    });
    server.listen(desiredPort, host, () => resolve());
  });

  const addr = server.address() as { port: number };
  boundPort = addr.port;
  const url = `http://${host}:${addr.port}`;
  mobileGateway.autoStartIfConfigured();

  return {
    url,
    port: addr.port,
    close: async () => {
      unsubscribe();
      imBotManager.dispose();
      await mobileGateway.stop();
      schedulerEngine.stop();
      ptyManager.disposeAll();
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      clearInterval(sseHeartbeatTimer);
      wss.close();
      for (const res of sseClients) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Opens the local Desktop Bridge URL in a chromeless Edge/Chrome `--app` desktop window
 * (or the default browser when `appWindow` is false).
 */
export function launchDesktopWindow(url: string, appWindow = true): void {
  if (process.platform === "win32") {
    if (appWindow) {
      const candidates = [
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      ];
      const browser = candidates.find((p) => fs.existsSync(p));
      if (browser) {
        const child = spawn(browser, [`--app=${url}`, "--window-size=1420,900"], {
          detached: true,
          stdio: "ignore",
          windowsHide: false,
        });
        child.unref();
        return;
      }
    }
    const child = spawn("cmd", ["/c", "start", "", url], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
  } else if (process.platform === "darwin") {
    const child = spawn("open", [url], { detached: true, stdio: "ignore" });
    child.unref();
  } else {
    const child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
    child.unref();
  }
}
