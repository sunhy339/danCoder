import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { spawn } from "node:child_process";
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
import { renderDesktopHtml } from "./desktopHtml.js";

export interface DesktopBridgeHandle {
  url: string;
  port: number;
  close(): Promise<void>;
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>);
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

/**
 * Node: desktop_app_bridge
 * Zero-dependency local 127.0.0.1 HTTP + SSE Bridge wrapping AgentController
 * for the Codex-style Desktop UI (and future Electron wrapper).
 */
export async function startDesktopBridgeServer(
  controller: AgentController,
  options: { port?: number; host?: string } = {},
): Promise<DesktopBridgeHandle> {
  const host = options.host ?? "127.0.0.1";
  const desiredPort = options.port ?? 3847;

  const sseClients = new Set<http.ServerResponse>();
  const pendingApprovals = new Map<string, (d: ApprovalDecision) => void>();
  const pendingQuestions = new Map<string, (a: UserQuestionAnswer) => void>();
  const pendingPlanApprovals = new Map<string, (d: PlanApprovalDecision) => void>();
  const pendingContinues = new Map<string, (d: ContinueDecision) => void>();

  let lastContextTokens = 0;

  const broadcast = (payload: Record<string, unknown>) => {
    const line = `data: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(line);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  const buildStateSnapshot = () => {
    const usage = controller.getCumulativeUsage();
    const cached = usage.cachedTokens ?? 0;
    const cacheHitRate =
      usage.promptTokens > 0 ? Math.round((cached / usage.promptTokens) * 100) : 0;
    const estimatedCostUsd = estimateUsageCostUsd(controller.config.model, usage);
    return {
      workspaceRoot: controller.config.workspaceRoot,
      sessionId: controller.getSessionId(),
      model: controller.config.model,
      baseUrl: controller.config.baseUrl,
      reasoningEffort: controller.config.reasoningEffort,
      permissionMode: controller.permissionGate.getMode(),
      sandboxMode: controller.config.sandboxMode,
      maxContextTokens: controller.config.maxContextTokens,
      compactThresholdRatio: controller.config.compactThresholdRatio,
      contextTokens: lastContextTokens,
      usage,
      cacheHitRate,
      estimatedCostUsd,
      plan: controller.planTracker.getPlan(),
      checkpoints: controller.checkpointManager.listCheckpoints(),
      sessions: controller.listSavedSessions(),
      recentMessages: controller.getRecentSessionMessages(20),
      pluginsSummary: controller.pluginLoader.getStatusSummary(),
      lspSummary: controller.persistentLsp.getStatusSummary(),
      mcpSummary: controller.mcpClient.getStatusSummary(),
      tasksSummary: controller.backgroundTasks.getSummary(""),
      subagentsSummary: controller.subagentRunner.getSummary(""),
    };
  };

  const unsubscribe = controller.eventBus.subscribe((ev: AgentEvent) => {
    if (ev.type === "status_update") {
      lastContextTokens = ev.contextTokens;
      broadcast(ev as unknown as Record<string, unknown>);
      return;
    }
    if (ev.type === "ask_approval") {
      pendingApprovals.set(ev.request.callId, ev.resolve);
      broadcast({ type: "ask_approval", request: ev.request });
      return;
    }
    if (ev.type === "ask_user_question") {
      const id = `q_${crypto.randomBytes(4).toString("hex")}`;
      pendingQuestions.set(id, ev.resolve);
      broadcast({ type: "ask_user_question", id, request: ev.request });
      return;
    }
    if (ev.type === "ask_plan_approval") {
      const id = `p_${crypto.randomBytes(4).toString("hex")}`;
      pendingPlanApprovals.set(id, ev.resolve);
      broadcast({ type: "ask_plan_approval", id, plan: ev.plan });
      return;
    }
    if (ev.type === "ask_continue") {
      const id = `c_${crypto.randomBytes(4).toString("hex")}`;
      pendingContinues.set(id, ev.resolve);
      broadcast({ type: "ask_continue", id, reason: ev.reason, step: ev.step });
      return;
    }
    broadcast(ev as unknown as Record<string, unknown>);
  });

  await controller.start();

  const html = renderDesktopHtml();

  const server = http.createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const pathname = (req.url ?? "/").split("?")[0];

    try {
      if (method === "GET" && pathname === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      if (method === "GET" && pathname === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write(`: connected\n\n`);
        sseClients.add(res);
        req.on("close", () => sseClients.delete(res));
        return;
      }

      if (method === "GET" && pathname === "/api/state") {
        sendJson(res, 200, buildStateSnapshot());
        return;
      }

      if (method === "GET" && pathname === "/api/models") {
        const models = await controller.listAvailableModels(false);
        sendJson(res, 200, { models });
        return;
      }

      if (method === "POST" && pathname === "/api/chat") {
        const body = await readJsonBody(req);
        const text = String(body.text ?? "").trim();
        const images = Array.isArray(body.images) ? (body.images as ImageAttachment[]) : undefined;
        if (!text) {
          sendJson(res, 400, { error: "text is required" });
          return;
        }
        // Fire-and-forget so HTTP returns immediately while events stream over SSE
        void controller.submitInput(text, images);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/interrupt") {
        controller.interrupt();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/approval") {
        const body = await readJsonBody(req);
        const callId = String(body.callId ?? "");
        const resolver = pendingApprovals.get(callId);
        if (!resolver) {
          sendJson(res, 404, { error: "Approval request not found" });
          return;
        }
        pendingApprovals.delete(callId);
        resolver({
          callId,
          decision: (body.decision as ApprovalDecision["decision"]) ?? "deny",
          reason: typeof body.reason === "string" ? body.reason : undefined,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/question") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? "");
        const resolver = pendingQuestions.get(id);
        if (!resolver) {
          sendJson(res, 404, { error: "Question request not found" });
          return;
        }
        pendingQuestions.delete(id);
        resolver({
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
        const resolver = pendingPlanApprovals.get(id);
        if (!resolver) {
          sendJson(res, 404, { error: "Plan approval request not found" });
          return;
        }
        pendingPlanApprovals.delete(id);
        resolver({
          decision: (body.decision as PlanApprovalDecision["decision"]) ?? "keep_planning",
          feedback: typeof body.feedback === "string" ? body.feedback : undefined,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/continue") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? "");
        const resolver = pendingContinues.get(id);
        if (!resolver) {
          sendJson(res, 404, { error: "Continue request not found" });
          return;
        }
        pendingContinues.delete(id);
        resolver({
          continueRunning: Boolean(body.continueRunning),
          extraSteps: typeof body.extraSteps === "number" ? body.extraSteps : 10,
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
        const captured: string[] = [];
        const unsubTemp = controller.eventBus.subscribe((ev) => {
          if (ev.type === "system_notice") captured.push(ev.message);
        });
        try {
          await controller.submitInput(command);
        } finally {
          unsubTemp();
        }
        sendJson(res, 200, { ok: true, output: captured.join("\n"), state: buildStateSnapshot() });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 500, { error: (err as Error).message });
    }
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
  const url = `http://${host}:${addr.port}`;

  return {
    url,
    port: addr.port,
    close: async () => {
      unsubscribe();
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
