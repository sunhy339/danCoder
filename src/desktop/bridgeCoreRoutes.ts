import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { WebSocket, type WebSocketServer } from "ws";
import type { ApprovalDecision, PlanApprovalDecision } from "../contracts/types.js";
import { listForDisplay } from "../core/sessionListing.js";
import type { AgentController } from "../input/agentController.js";
import { classifyUserInputIntent } from "../input/inputIntent.js";
import { isAuthorizedBridgeRequest, isValidLoopbackHostHeader, isValidLoopbackOriginHeader } from "./bridgeSecurity.js";
import type { BridgePendingPrompts } from "./bridgeStateBuilder.js";
import type { ImBotManager } from "./imBotManager.js";
import { isProxiedRequest } from "./mobileGateway.js";
import type { PtyManager } from "./ptyManager.js";
import { readJsonBody, sendJson, validateImageAttachments } from "./routes/routeContext.js";
import type { SseRoutes } from "./routes/sseRoutes.js";
import type { WorkspaceRegistry } from "./workspaceRegistry.js";

const CHAT_DEDUP_TTL_MS = 5 * 60 * 1000;

export interface BridgeCoreRoutesContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  method: string;
  pathname: string;
  parsedUrl: URL;
  controller: AgentController;
  workspaceRegistry: WorkspaceRegistry;
  imBotManager: ImBotManager;
  sse: SseRoutes;
  pending: BridgePendingPrompts;
  recentChatMessageIds: Map<string, number>;
  buildStateSnapshot: (sessions?: ReturnType<AgentController["listSavedSessions"]>, snapOpts?: { light?: boolean }) => Record<string, unknown>;
  broadcast: (payload: Record<string, unknown>) => void;
  clearPendingPrompts: (sessionId?: string) => void;
}

export async function handleBridgeCoreApiRoutes(ctx: BridgeCoreRoutesContext): Promise<boolean> {
  const { req, res, method, pathname, parsedUrl, controller, workspaceRegistry, imBotManager, sse, pending, recentChatMessageIds, buildStateSnapshot, broadcast, clearPendingPrompts } = ctx;

  if (method === "GET" && pathname === "/api/events") {
    sse.connect(req, res, parsedUrl.searchParams, buildStateSnapshot);
    return true;
  }

  if (method === "GET" && pathname === "/api/state") {
    const light = parsedUrl.searchParams.get("light") === "1";
    const root = controller.config.sessionsDir;
    const rows = await listForDisplay(root);
    sendJson(res, 200, buildStateSnapshot(root === controller.config.sessionsDir ? rows : undefined, { light }));
    return true;
  }

  if (method === "POST" && pathname === "/api/side-chat") {
    const body = await readJsonBody(req);
    const rawMsgs = Array.isArray(body.messages) ? body.messages : [];
    const messages = rawMsgs
      .filter((m): m is { role: "user" | "assistant"; content: string } => Boolean(m) && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
      .slice(-16);
    if (messages.length === 0) {
      sendJson(res, 400, { error: "messages is required" });
      return true;
    }
    const mode = typeof body.mode === "string" ? body.mode : "chat";
    const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : undefined;
    const effortRaw = typeof body.reasoningEffort === "string" ? body.reasoningEffort : undefined;
    const reasoningEffort =
      effortRaw === "none" || effortRaw === "low" || effortRaw === "medium" || effortRaw === "high" || effortRaw === "xhigh" || effortRaw === "max"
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
    return true;
  }

  if (method === "POST" && pathname === "/api/chat") {
    const body = await readJsonBody(req);
    const rawText = String(body.text ?? "").trim();
    const agentTeam = Boolean(body.agentTeam);
    const images = validateImageAttachments(body.images);
    const clientMessageId = typeof body.clientMessageId === "string" && body.clientMessageId.trim() ? body.clientMessageId.trim().slice(0, 128) : null;
    if (!rawText) {
      sendJson(res, 400, { error: "text is required" });
      return true;
    }
    workspaceRegistry.touch(controller.config.workspaceRoot);
    if (clientMessageId) {
      const now = Date.now();
      for (const [k, ts] of recentChatMessageIds) {
        if (now - ts > CHAT_DEDUP_TTL_MS) recentChatMessageIds.delete(k);
      }
      if (recentChatMessageIds.has(clientMessageId)) {
        sendJson(res, 200, { ok: true, deduplicated: true });
        return true;
      }
      recentChatMessageIds.set(clientMessageId, now);
      if (recentChatMessageIds.size > 256) {
        const oldestKey = recentChatMessageIds.keys().next().value;
        if (oldestKey) recentChatMessageIds.delete(oldestKey);
      }
    }
    const skipTeamDirective = rawText.startsWith("/") || classifyUserInputIntent(rawText).kind === "pure_question";
    const text =
      agentTeam && !skipTeamDirective
        ? `${rawText}\n\n<agent_team_directive>\nAgent Team Mode is ENABLED (Team Lead workflow — fan out for reads/large subsystems, stay direct for compact tools):\n1. For genuinely large multi-subsystem work or broad parallel research, define minimal shared interface contracts first (or pass \`depends_on\`), then delegate non-overlapping slices via \`delegate_subagent\` (\`use_worktree: true\` for parallel edits). For compact single-package tools (<= 5 files) or quick glue edits, implement directly yourself to avoid 15x coordination overhead unless the user explicitly asks to delegate.\n2. After spawning \`background: true\` subagents, end your turn so they run asynchronously and auto-wake you via \`<task-notification>\` — do NOT immediately block on \`check_subagent(wait=true)\`.\n3. As Team Lead, you retain direct access to \`edit_file\`, \`write_file\`, and \`run_shell\` — handle worktree merges, glue edits, tests, and real one-command entry-point verification directly yourself.\n4. Dispatch a \`Verification\` or \`Code-Reviewer\` subagent only when substantial multi-module changes genuinely warrant an independent fresh-context audit.\n</agent_team_directive>`
        : rawText;
    const reqAcpEngine =
      body.acpEngine && typeof body.acpEngine === "object" && typeof (body.acpEngine as Record<string, unknown>).agentId === "string"
        ? (body.acpEngine as { agentId: string; model?: string; effort?: string })
        : null;
    const persistedAcpId = !reqAcpEngine && !rawText.startsWith("/") ? controller.getPersistedSessionEngine() : null;
    const acpEngine = reqAcpEngine ?? (persistedAcpId ? { agentId: persistedAcpId } : null);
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
    return true;
  }

  if (method === "POST" && pathname === "/api/btw") {
    const body = await readJsonBody(req);
    const question = String(body.question ?? body.text ?? "").trim();
    if (!question) {
      sendJson(res, 400, { error: "question is required" });
      return true;
    }
    const output = await controller.askSideQuestion(question);
    sendJson(res, 200, { ok: true, output });
    return true;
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
      return true;
    }
    workspaceRegistry.touch(controller.config.workspaceRoot);
    void controller
      .retryLastTurn(mode, retryAcpEngine)
      .then((result) => {
        if (!result.ok && result.error) broadcast({ type: "error", message: result.error, sessionId: controller.getSessionId() });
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
    return true;
  }

  if (method === "POST" && pathname === "/api/interrupt") {
    clearPendingPrompts();
    controller.interrupt();
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (method === "POST" && pathname === "/api/approval") {
    const body = await readJsonBody(req);
    const callId = String(body.callId ?? "");
    const entry = pending.approvals.get(callId);
    if (!entry) {
      sendJson(res, 404, { error: "Approval request not found" });
      return true;
    }
    pending.approvals.delete(callId);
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
    return true;
  }

  if (method === "POST" && pathname === "/api/question") {
    const body = await readJsonBody(req);
    const id = String(body.id ?? "");
    const entry = pending.questions.get(id);
    if (!entry) {
      sendJson(res, 404, { error: "Question request not found" });
      return true;
    }
    pending.questions.delete(id);
    const rawAnswers = Array.isArray(body.answers)
      ? body.answers
          .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === "object"))
          .map((a) => ({
            question: String(a.question ?? ""),
            selected: Array.isArray(a.selected) ? a.selected.map(String) : [],
            customText: typeof a.customText === "string" && a.customText.trim() ? a.customText.trim() : undefined,
          }))
      : undefined;
    entry.resolve({
      selected: Array.isArray(body.selected) ? body.selected.map(String) : [],
      customText: typeof body.customText === "string" ? body.customText : undefined,
      cancelled: Boolean(body.cancelled),
      answers: rawAnswers && rawAnswers.length > 0 ? rawAnswers : undefined,
    });
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (method === "POST" && pathname === "/api/plan-approval") {
    const body = await readJsonBody(req);
    const id = String(body.id ?? "");
    const entry = pending.planApprovals.get(id);
    if (!entry) {
      sendJson(res, 404, { error: "Plan approval request not found" });
      return true;
    }
    pending.planApprovals.delete(id);
    entry.resolve({
      decision: (body.decision as PlanApprovalDecision["decision"]) ?? "keep_planning",
      feedback: typeof body.feedback === "string" ? body.feedback : undefined,
    });
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (method === "POST" && pathname === "/api/continue") {
    const body = await readJsonBody(req);
    const id = String(body.id ?? "");
    const entry = pending.continues.get(id);
    if (!entry) {
      sendJson(res, 404, { error: "Continue request not found" });
      return true;
    }
    pending.continues.delete(id);
    entry.resolve({
      continueRunning: Boolean(body.continueRunning),
      extraSteps: typeof body.extraSteps === "number" ? body.extraSteps : 20,
    });
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (method === "POST" && pathname === "/api/action") {
    const body = await readJsonBody(req);
    const command = String(body.command ?? "").trim();
    if (!command) {
      sendJson(res, 400, { error: "command is required" });
      return true;
    }
    const isLongGoalStartOrResume =
      /^\/goal\s+/i.test(command) && !/^\/goal\s+(status|pause|stop|cancel|list|ls|help|-h|--help)\b/i.test(command);
    if (isLongGoalStartOrResume) {
      void controller.submitInput(command).catch((err) => {
        broadcast({ type: "error", message: (err as Error).message || String(err) });
      });
      sendJson(res, 200, { ok: true, output: "", state: buildStateSnapshot() });
      return true;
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
    return true;
  }

  return false;
}

export function attachBridgeTerminalWebSocket(
  server: http.Server,
  wss: WebSocketServer,
  host: string,
  controller: AgentController,
  ptyManager: PtyManager,
  requiredAuthToken?: string,
): void {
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
    if (requiredAuthToken && !isAuthorizedBridgeRequest(req, parsedUrl, requiredAuthToken, { allowQueryToken: true })) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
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
          try { ws.send(JSON.stringify(payload)); } catch { /* ignore broken socket */ }
        }
      };

      let attached: ReturnType<typeof ptyManager.attach> | null = null;
      try {
        attached = ptyManager.attach(
          termId,
          { onData: (data) => sendFrame({ type: "data", data }), onExit: (code) => sendFrame({ type: "exit", code }) },
          cols,
          rows,
          safeCwd,
        );
      } catch (err) {
        sendFrame({ type: "data", data: `\r\n\x1b[31m[终端启动失败: ${(err as Error).message}]\x1b[0m\r\n` });
        ws.close();
        return;
      }

      sendFrame({ type: "hello", mode: attached.mode });
      for (const chunk of attached.scrollback) sendFrame({ type: "data", data: chunk });

      ws.on("message", (raw) => {
        try {
          const msg = JSON.parse(raw.toString("utf8")) as { type?: string; data?: string; cols?: number; rows?: number };
          if (msg.type === "input" && typeof msg.data === "string") ptyManager.write(termId, msg.data);
          else if (msg.type === "resize" && typeof msg.cols === "number" && typeof msg.rows === "number") ptyManager.resize(termId, msg.cols, msg.rows);
          else if (msg.type === "reset") sendFrame({ type: "hello", mode: ptyManager.reset(termId, cols, rows) });
        } catch { /* ignore malformed client frame */ }
      });

      ws.on("close", () => { attached?.unsubscribe(); });
    });
  });
}
