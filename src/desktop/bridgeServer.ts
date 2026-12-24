import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { WebSocketServer } from "ws";
import type { AgentEvent } from "../contracts/types.js";
import { SessionStore } from "../core/sessionStore.js";
import type { AgentController } from "../input/agentController.js";
import { attachBridgeTerminalWebSocket, handleBridgeCoreApiRoutes } from "./bridgeCoreRoutes.js";
import {
  BRIDGE_AUTH_COOKIE,
  getMimeType,
  getStaticUiDir,
  isAuthorizedBridgeRequest,
  isValidLoopbackHostHeader,
  isValidLoopbackOriginHeader,
  openUrlSafely,
  resolveStaticUiAsset,
} from "./bridgeSecurity.js";
import {
  buildBridgeStateSnapshot,
  clearBridgePendingPrompts,
  createBridgePendingPrompts,
} from "./bridgeStateBuilder.js";
import { renderDesktopHtml } from "./desktopHtml.js";
import { ImBotManager } from "./imBotManager.js";
import { isProxiedRequest, MobileGateway } from "./mobileGateway.js";
import { PtyManager } from "./ptyManager.js";
import { handleAcpWorkflowRoutes } from "./routes/acpWorkflowRoutes.js";
import { handleAuthAndRuntimeRoutes } from "./routes/authAndRuntimeRoutes.js";
import { handleFileAndPreviewRoutes } from "./routes/fileAndPreviewRoutes.js";
import { handleGitAndWorkspaceRoutes } from "./routes/gitAndWorkspaceRoutes.js";
import { handleMarketplaceRoutes } from "./routes/marketplaceRoutes.js";
import { handleObservabilityRoutes } from "./routes/observabilityRoutes.js";
import { handleOpsAndMobileRoutes } from "./routes/opsAndMobileRoutes.js";
import { handlePetRoutes } from "./routes/petRoutes.js";
import { PayloadTooLargeError, sendJson, type RouteContext } from "./routes/routeContext.js";
import { handleSessionAndSettingsRoutes } from "./routes/sessionAndSettingsRoutes.js";
import { handleSpatialWorkspaceRoutes } from "./routes/spatialWorkspaceRoutes.js";
import { SseRoutes } from "./routes/sseRoutes.js";
import { handleStudioExtrasRoutes } from "./routes/studioExtrasRoutes.js";
import { handleTeamRoutes } from "./routes/teamRoutes.js";
import { handleWorkflowWorktreeRoutes } from "./routes/workflowWorktreeRoutes.js";
import { SchedulerEngine } from "./schedulerEngine.js";
import { WorkspaceRegistry } from "./workspaceRegistry.js";

export interface DesktopBridgeHandle {
  url: string;
  port: number;
  authToken: string;
  close(): Promise<void>;
}

/**
 * Node: desktop_app_bridge
 * Local 127.0.0.1 HTTP + SSE + PTY WebSocket Bridge wrapping AgentController.
 */
export async function startDesktopBridgeServer(
  controller: AgentController,
  options: { port?: number; host?: string; workspacesFilePath?: string; authToken?: string; requireAuth?: boolean } = {},
): Promise<DesktopBridgeHandle> {
  const host = options.host ?? "127.0.0.1";
  const desiredPort = options.port ?? 3847;
  const authToken = options.authToken?.trim() || crypto.randomBytes(24).toString("base64url");
  const previewToken = crypto.createHmac("sha256", authToken).update("workspace-preview-v1").digest("base64url").slice(0, 24);
  const requireAuth = options.requireAuth ?? !Boolean(process.env.VITEST);
  const sse = new SseRoutes();
  const recentChatMessageIds = new Map<string, number>();
  const pending = createBridgePendingPrompts();
  let imBotManagerRef: ImBotManager | null = null;

  const clearPendingPrompts = (sessionId?: string) => {
    clearBridgePendingPrompts(pending, imBotManagerRef, sessionId);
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
  ) => buildBridgeStateSnapshot(controller, sessionContextTokens, pending, sessions, snapOpts);

  const unsubscribe = controller.eventBus.subscribe((ev: AgentEvent) => {
    if (ev.type === "status_update") {
      const runningSid = controller.getRunningSessionId() ?? controller.getSessionId();
      if (ev.contextTokens > 0) sessionContextTokens.set(runningSid, ev.contextTokens);
      broadcast(ev as unknown as Record<string, unknown>);
      return;
    }
    if (ev.type === "turn_end") {
      clearPendingPrompts(controller.getRunningSessionId() ?? controller.getSessionId());
    }
    if (ev.type === "ask_approval") {
      const sid = controller.getRunningSessionId() ?? controller.getSessionId();
      pending.approvals.set(ev.request.callId, {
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
      pending.questions.set(id, {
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
      pending.planApprovals.set(id, {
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
      pending.continues.set(id, { resolve: ev.resolve, reason: ev.reason, step: ev.step, sessionId: sid });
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

  let boundPort = desiredPort;
  const controllerStartPromise = controller
    .start()
    .then(() => {
      if (boundPort > 0) broadcast({ type: "state_snapshot", state: buildStateSnapshot(undefined, { light: true }) });
    })
    .catch(() => {});

  const html = renderDesktopHtml();
  const staticUiDir = getStaticUiDir(import.meta.url);
  const ptyManager = new PtyManager({ cwd: controller.config.workspaceRoot });
  const workspaceRegistry = new WorkspaceRegistry({ filePath: options.workspacesFilePath });

  // IM defaults to General Mode (not bound to any local project until user picks one via /ws)
  let imBoundProjectPath: string | null = null;
  const imBotManager = new ImBotManager({
    getStatusText: () => {
      const onlineTools = controller.listOnlineGeneralTools();
      const mcpCount = onlineTools.filter((n) => n.startsWith("mcp__")).length;
      const capBase = mcpCount > 0
        ? `多轮对话 · 看图分析 · 生图/出图 · 生成文件 · 联网检索 · 在线 MCP (${mcpCount} 个工具)`
        : "多轮对话 · 看图分析 · 生图/出图 · 生成文件 · 联网检索";
      if (!imBoundProjectPath) {
        return `运行模式: 通用模式（未绑定本地项目）\n可用能力: ${capBase}\n当前模型: ${controller.config.model}\n状态: ${controller.isRunning() ? "任务执行中" : "空闲就绪"}\n提示: 直接发消息或图片即可对话与联网检索；需要操作本机项目请先发 /ws 选择项目。`;
      }
      const projectName = path.basename(imBoundProjectPath) || "workspace";
      return `运行模式: 项目模式 · ${projectName}\n可用能力: 项目完整工具链 (/agent) · ${capBase}\n当前模型: ${controller.config.model}\n状态: ${controller.isRunning() ? "任务执行中" : "空闲就绪"}\n提示: 发送 /ws 0 可退回通用模式，发送 /agent <任务> 在「${projectName}」中执行操作。`;
    },
    listWorkspaces: () => {
      const list = workspaceRegistry.list();
      const boundNorm = imBoundProjectPath ? path.resolve(imBoundProjectPath).toLowerCase() : null;
      return [
        { id: "0", name: "通用模式（不绑项目）", active: !boundNorm },
        ...list.map((w, idx) => ({
          id: String(idx + 1),
          name: w.name,
          active: boundNorm !== null && path.resolve(w.path).toLowerCase() === boundNorm,
        })),
      ];
    },
    listWorkspacesText: () => {
      const list = workspaceRegistry.list();
      const boundNorm = imBoundProjectPath ? path.resolve(imBoundProjectPath).toLowerCase() : null;
      const lines = [
        `0. 通用模式（不绑项目）${!boundNorm ? " (当前)" : ""}`,
        ...list.map((w, idx) => {
          const isCurrent = boundNorm !== null && path.resolve(w.path).toLowerCase() === boundNorm;
          return `${idx + 1}. ${w.name}${isCurrent ? " (当前)" : ""}`;
        }),
      ];
      return `可用模式与项目列表：\n${lines.join("\n")}\n\n发送 /ws 0 切回通用模式，或 /ws <序号或项目名> 绑定项目。`;
    },
    switchWorkspace: async (target: string) => {
      const q = target.trim();
      if (/^(?:0|off|none|general|通用|退出|解绑)$/i.test(q)) {
        imBoundProjectPath = null;
        return "已切回「通用模式」（未绑定本地项目），直接发消息即可多轮对话、看图分析与联网/MCP 检索。";
      }
      if (controller.isRunning()) {
        return "当前有任务正在运行，请先发送 /stop 中断后再切换项目。";
      }
      const list = workspaceRegistry.list();
      let matched = /^\d+$/.test(q) ? list[Number(q) - 1] : undefined;
      if (!matched) {
        const lower = q.toLowerCase();
        matched =
          list.find((w) => w.name.toLowerCase() === lower) ??
          list.find((w) => w.name.toLowerCase().includes(lower));
      }
      if (!matched) {
        return `未找到匹配的项目「${q}」，请先发送 /ws 查看列表（/ws 0 切回通用模式）。`;
      }
      imBoundProjectPath = matched.path;
      clearPendingPrompts();
      await SessionStore.flushAll();
      controller.switchWorkspace(matched.path);
      ptyManager.setCwd(matched.path);
      sessionContextTokens.delete(controller.getSessionId());
      workspaceRegistry.add(matched.path, { touch: false });
      broadcast({ type: "state_snapshot", state: buildStateSnapshot(), forceHydrate: true });
      return `已绑定项目「${matched.name}」，现在可以用 /agent <任务> 在该项目中执行操作（发送 /ws 0 可随时退回通用模式）。`;
    },
    interruptCurrent: () => controller.interrupt(),
    startNewSession: async () => {
      await controller.submitInput("/clear");
      broadcast({ type: "state_snapshot", state: buildStateSnapshot(), forceHydrate: true });
      return controller.getSessionId();
    },
    runPromptAndGetReply: (prompt, opts) => {
      const history = (opts?.history ?? []).map((m) => ({ role: m.role, content: m.content }));
      const messages = [...history, { role: "user" as const, content: prompt, images: opts?.images }];
      return controller.runOnlineAssistantChat(messages, {
        onProgress: opts?.onProgress,
        onTextDelta: opts?.onTextDelta,
        onAttachment: opts?.onAttachment,
        systemPrompt: [
          "You are DanCoder, a general-purpose AI assistant responding via IM (Feishu / Telegram).",
          "You can assist with everyday Q&A, writing, brainstorming, research, product/project planning, image analysis, web search, online MCP tools, generating real images, generating downloadable files, and software/engineering questions.",
          "IMPORTANT: You are currently in General Online Mode with access ONLY to safe online & isolated artifact tools (`web_search`, `web_fetch`, `generate_image`, `render_visual_image`, `create_file`, and connected online MCP tools). You have NO access to local user projects or shell commands.",
          "- IMAGE GENERATION: When the user asks you to generate/draw/create an image, avatar, poster, chart, diagram, card, or illustration, NEVER refuse or only output a text prompt. Call `generate_image` first (for AI photography/illustrations) or `render_visual_image` (for crisp SVG/HTML posters, avatars, charts, icons, diagrams). If `generate_image` reports AI image generation is not enabled in settings yet, IMMEDIATELY fall back to `render_visual_image` with richly crafted layered SVG/HTML art so the user still receives a real high-res PNG image directly in chat, and briefly note they can enable AI image generation in DanCoder「设置 → 模型与运行时 → 编辑模型供应商」for diffusion/photorealistic models.",
          "- FILE GENERATION: When the user asks for a file (e.g., Markdown report, CSV, JSON, HTML page, SVG, code snippet as file, document), call `create_file` so the real file is uploaded and sent directly as a chat attachment.",
          "- Use web_search / web_fetch / connected MCP tools whenever fresh external information or documentation is helpful.",
          "- Never claim you can read/edit the user's local project files or run local commands in this mode; if they want to work on a local project, tell them to pick a project with `/ws` and run `/agent <任务>`.",
          "- Never mention or expose raw local filesystem paths.",
          "- Be concise, clear, and well-structured.",
        ].join("\n"),
      });
    },
    runAgentSessionPrompt: async (prompt, opts) => {
      if (!imBoundProjectPath) {
        return "当前处于「通用模式」（未绑定本地项目），暂不操作本机文件。\n请先发送 /ws 查看项目列表并点击绑定目标项目，再发送 /agent <任务>。";
      }
      if (controller.isRunning()) {
        return "当前有另一个任务正在执行中，请等待完成或先发送 /stop 中断后再发起新任务。";
      }
      const boundNorm = path.resolve(imBoundProjectPath).toLowerCase();
      const curNorm = path.resolve(controller.config.workspaceRoot).toLowerCase();
      if (boundNorm !== curNorm) {
        clearPendingPrompts();
        await SessionStore.flushAll();
        controller.switchWorkspace(imBoundProjectPath);
        ptyManager.setCwd(imBoundProjectPath);
        sessionContextTokens.delete(controller.getSessionId());
        broadcast({ type: "state_snapshot", state: buildStateSnapshot(), forceHydrate: true });
      }
      let finalReply = "";
      let turnAborted = false;
      const wantsFileDelivery = /(发给我|发到飞书|发回飞书|传给我|生成.*(?:图|文件|报告|文档|表格|csv|pdf|md|html)|导出)/i.test(prompt);
      const writtenCandidates = new Map<string, "image" | "file">();
      const unsub = controller.eventBus.subscribe((ev) => {
        if (ev.type === "tool_start") {
          opts?.onProgress?.(`正在执行工具：${ev.toolName}`);
          const rawPath =
            typeof ev.args?.output_path === "string"
              ? ev.args.output_path
              : typeof ev.args?.path === "string"
                ? ev.args.path
                : "";
          if (rawPath && (ev.toolName === "generate_image" || ev.toolName === "write_file")) {
            const abs = path.isAbsolute(rawPath) ? rawPath : path.resolve(controller.config.workspaceRoot, rawPath);
            const ext = path.extname(abs).toLowerCase();
            if ([".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(ext)) {
              writtenCandidates.set(abs, "image");
            } else if (wantsFileDelivery && [".pdf", ".md", ".csv", ".xlsx", ".docx", ".pptx", ".html", ".svg", ".txt", ".json", ".zip"].includes(ext)) {
              writtenCandidates.set(abs, "file");
            }
          }
        } else if (ev.type === "thinking_delta") {
          opts?.onProgress?.("正在深度思考与规划...");
        } else if (ev.type === "turn_end") {
          if (ev.aborted) turnAborted = true;
          if (typeof ev.finalText === "string" && ev.finalText.trim()) {
            finalReply = ev.finalText.trim();
          }
        }
      });
      try {
        broadcast({ type: "state_snapshot", state: buildStateSnapshot(), forceHydrate: true });
        await controller.submitInput(prompt, opts?.images);
        if (opts?.onAttachment && writtenCandidates.size > 0) {
          let emitted = 0;
          for (const [absPath, kind] of writtenCandidates) {
            if (emitted >= 3) break;
            if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
              opts.onAttachment({ kind, filePath: absPath, fileName: path.basename(absPath) });
              emitted += 1;
            }
          }
        }
        if (turnAborted) {
          return finalReply
            ? `${finalReply}\n\n⚠️ （任务中途被中断，以上为中止前输出）`
            : "⚠️ 任务已被中断（例如通过 /stop 或桌面端停止），尚未生成最终报告。";
        }
        return finalReply || "任务已执行完成（无文本输出）。";
      } finally {
        unsub();
        broadcast({ type: "state_snapshot", state: buildStateSnapshot(), forceHydrate: true });
      }
    },
    resolvePendingApproval: (callId: string, decision: "allow" | "deny") => {
      const entry = pending.approvals.get(callId);
      if (!entry) return false;
      pending.approvals.delete(callId);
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

  const schedulerEngine = new SchedulerEngine({
    runPrompt: async (prompt, task) => {
      const trimmed = prompt.trim();
      if (trimmed.startsWith("/wf ")) {
        if (controller.isRunning()) {
          return "当前主会话有任务正在执行，本次定时工作流已跳过，请稍后手动触发。";
        }
        let finalReply = "";
        const unsub = controller.eventBus.subscribe((ev) => {
          if (ev.type === "turn_end" && typeof ev.finalText === "string" && ev.finalText.trim()) {
            finalReply = ev.finalText.trim();
          }
        });
        try {
          await controller.submitInput(trimmed);
          return finalReply || "定时工作流执行完成。";
        } finally {
          unsub();
        }
      }
      const wsLabel = task?.workspaceRoot ? path.basename(task.workspaceRoot) : "";
      const systemPrompt = wsLabel
        ? `You are DanCoder running a scheduled task for project "${wsLabel}". Produce a concise, structured result.`
        : "You are DanCoder running a general-purpose scheduled task. Produce a concise, structured result.";
      return controller.runEphemeralChat([{ role: "user", content: prompt }], {
        model: task?.model,
        systemPrompt,
      });
    },
    onNotification: (notification) => {
      broadcast({ type: "notification", notification });
      void imBotManager.broadcastTaskNotification(notification.title, notification.body).catch(() => {});
    },
  });
  schedulerEngine.start();

  const mobileGateway = new MobileGateway({ getLocalPort: () => boundPort, localHost: host, bridgeAuthToken: authToken });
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
    if (upperMethod !== "GET" && upperMethod !== "HEAD" && upperMethod !== "OPTIONS" && !isValidLoopbackOriginHeader(req.headers.origin)) {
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
      if ((pathname.startsWith("/api/") || pathname.startsWith("/workspace-preview/")) && isProxiedRequest(req.headers)) {
        sendJson(res, 403, { error: "Direct reverse-proxy access to local bridge API is blocked. Use MobileGateway with token auth." });
        return;
      }

      if (requireAuth && pathname.startsWith("/api/") && !isAuthorizedBridgeRequest(req, parsedUrl, authToken)) {
        sendJson(res, 401, { error: "Unauthorized: missing or invalid DanCoder Bridge session token." });
        return;
      }

      if (method === "GET" && (pathname === "/" || pathname === "/index.html")) {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Set-Cookie": `${BRIDGE_AUTH_COOKIE}=${encodeURIComponent(authToken)}; HttpOnly; SameSite=Strict; Path=/`,
        });
        res.end(staticUiDir ? fs.readFileSync(path.join(staticUiDir, "index.html"), "utf8") : html);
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
        req, res, method, pathname, parsedUrl, controller, workspaceRegistry, ptyManager, imBotManager,
        schedulerEngine, mobileGateway, sessionContextTokens, buildStateSnapshot, broadcast, clearPendingPrompts, trackSseResponse,
        previewToken,
      };
      if (await handleFileAndPreviewRoutes(routeCtx) || await handleMarketplaceRoutes(routeCtx)) return;
      if (await handleGitAndWorkspaceRoutes(routeCtx) || await handleStudioExtrasRoutes(routeCtx)) return;
      if (await handlePetRoutes(routeCtx) || await handleAcpWorkflowRoutes(routeCtx)) return;
      if (await handleSessionAndSettingsRoutes(routeCtx) || await handleAuthAndRuntimeRoutes(routeCtx)) return;
      if (await handleWorkflowWorktreeRoutes(routeCtx)) return;
      if (await handleSpatialWorkspaceRoutes(routeCtx) || await handleObservabilityRoutes(routeCtx) || await handleTeamRoutes(routeCtx)) return;
      if (await handleOpsAndMobileRoutes(routeCtx)) return;

      if (
        await handleBridgeCoreApiRoutes({
          req, res, method, pathname, parsedUrl, controller, workspaceRegistry, imBotManager, sse,
          pending, recentChatMessageIds, buildStateSnapshot, broadcast, clearPendingPrompts,
        })
      ) {
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) sendJson(res, 413, { error: err.message });
      else sendJson(res, 500, { error: (err as Error).message });
    }
  });

  const wss = new WebSocketServer({ noServer: true });
  attachBridgeTerminalWebSocket(server, wss, host, controller, ptyManager, requireAuth ? authToken : undefined);

  await new Promise<void>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE" && desiredPort !== 0) {
        const onFallbackErr = (e2: Error) => reject(e2);
        server.once("error", onFallbackErr);
        server.listen(0, host, () => { server.off("error", onFallbackErr); resolve(); });
      } else {
        reject(err);
      }
    };
    server.once("error", onError);
    server.listen(desiredPort, host, () => { server.off("error", onError); resolve(); });
  });

  const addr = server.address() as { port: number };
  boundPort = addr.port;
  const url = `http://${host}:${addr.port}`;
  await Promise.race([controllerStartPromise, new Promise<void>((r) => setTimeout(r, 150))]);
  mobileGateway.autoStartIfConfigured();

  return {
    url,
    port: addr.port,
    authToken,
    close: async () => {
      unsubscribe();
      clearPendingPrompts();
      imBotManager.dispose();
      await mobileGateway.stop();
      schedulerEngine.stop();
      ptyManager.disposeAll();
      for (const client of wss.clients) { try { client.terminate(); } catch { /* ignore */ } }
      for (const extraRes of extraSseResponses) { try { extraRes.end(); } catch { /* ignore */ } }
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

export function launchDesktopWindow(url: string, appWindow = true): void {
  openUrlSafely(url, { appWindow });
}
