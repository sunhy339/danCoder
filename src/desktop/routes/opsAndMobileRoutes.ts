import { safeDecodeURIComponent } from "../bridgeSecurity.js";
import { SseWriter } from "../sseWriter.js";
import { PayloadTooLargeError, readJsonBody, sendJson, type RouteContext } from "./routeContext.js";

/**
 * Handles terminal PTY, scheduled tasks & notifications, mobile remote gateway,
 * Playwright browser automation, adversarial review, self-evolution, and background tasks routes.
 */
export async function handleOpsAndMobileRoutes(ctx: RouteContext): Promise<boolean> {
  const {
    req,
    res,
    method,
    pathname,
    parsedUrl,
    controller,
    ptyManager,
    schedulerEngine,
    mobileGateway,
    buildStateSnapshot,
  } = ctx;

  // Terminal PTY endpoints
  if (method === "GET" && pathname === "/api/term/stream") {
    const termId = parsedUrl.searchParams.get("id") || "bottom";
    if (res.destroyed || res.writableEnded) return true;
    ctx.trackSseResponse?.(res);
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    let attached: ReturnType<typeof ptyManager.attach> | null = null;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      attached?.unsubscribe();
    };
    const writer = new SseWriter(res, cleanup);
    res.on("close", cleanup);
    writer.write(`: connected\n\n`);
    attached = ptyManager.attach(termId, {
      onData: (chunk) => {
        writer.write(`data: ${JSON.stringify({ type: "data", chunk })}\n\n`);
      },
    });
    for (const chunk of attached.scrollback) {
      writer.write(`data: ${JSON.stringify({ type: "data", chunk })}\n\n`);
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/term/input") {
    const body = await readJsonBody(req);
    const termId = String(body.id ?? "bottom");
    const data = String(body.data ?? "");
    if (data) {
      ptyManager.write(termId, data);
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (method === "POST" && pathname === "/api/term/interrupt") {
    const body = await readJsonBody(req).catch(() => ({}));
    const termId = String((body as Record<string, unknown>).id ?? "bottom");
    ptyManager.interrupt(termId);
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (method === "POST" && pathname === "/api/term/reset") {
    const body = await readJsonBody(req).catch(() => ({}));
    const termId = String((body as Record<string, unknown>).id ?? "bottom");
    ptyManager.reset(termId);
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (method === "POST" && pathname === "/api/term/dispose") {
    const body = await readJsonBody(req).catch(() => ({}));
    const termId = String((body as Record<string, unknown>).id ?? "").trim();
    if (termId) {
      ptyManager.dispose(termId);
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  // Scheduled tasks & notification center endpoints
  if (schedulerEngine) {
    if (method === "GET" && pathname === "/api/schedules") {
      sendJson(res, 200, {
        tasks: schedulerEngine.listTasks(),
        notifications: schedulerEngine.listNotifications(),
      });
      return true;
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
        return true;
      }
      const task = schedulerEngine.createTask({
        name: name || "定时任务",
        description: typeof body.description === "string" ? body.description : undefined,
        prompt,
        workspaceRoot: typeof body.workspaceRoot === "string" ? body.workspaceRoot : undefined,
        model: typeof body.model === "string" ? body.model : undefined,
        timezone: typeof body.timezone === "string" ? body.timezone : undefined,
        notifyOnComplete: body.notifyOnComplete !== undefined ? Boolean(body.notifyOnComplete) : true,
        scheduleType,
        intervalMinutes: Number.isFinite(intervalMinutes) ? intervalMinutes : undefined,
        cronExpr,
        enabled,
      });
      sendJson(res, 200, { ok: true, task });
      return true;
    }

    const scheduleRunMatch = pathname.match(/^\/api\/schedules\/([^/]+)\/run$/);
    if (method === "POST" && scheduleRunMatch) {
      const taskId = safeDecodeURIComponent(scheduleRunMatch[1]);
      if (taskId === null) {
        sendJson(res, 400, { error: "Invalid schedule id encoding" });
        return true;
      }
      const result = await schedulerEngine.runNow(taskId);
      if (!result) {
        sendJson(res, 404, { error: "Scheduled task not found" });
        return true;
      }
      sendJson(res, 200, { ok: true, task: result.task, notification: result.notification });
      return true;
    }

    const scheduleItemMatch = pathname.match(/^\/api\/schedules\/([^/]+)$/);
    if (scheduleItemMatch) {
      const taskId = safeDecodeURIComponent(scheduleItemMatch[1]);
      if (taskId === null) {
        sendJson(res, 400, { error: "Invalid schedule id encoding" });
        return true;
      }
      if (method === "PATCH") {
        const body = await readJsonBody(req);
        const patch: Record<string, unknown> = {};
        if (typeof body.name === "string") patch.name = body.name;
        if (typeof body.description === "string") patch.description = body.description;
        if (typeof body.prompt === "string") patch.prompt = body.prompt;
        if (typeof body.model === "string") patch.model = body.model;
        if (typeof body.timezone === "string") patch.timezone = body.timezone;
        if (body.notifyOnComplete !== undefined) patch.notifyOnComplete = Boolean(body.notifyOnComplete);
        if (body.scheduleType === "interval" || body.scheduleType === "cron") {
          patch.scheduleType = body.scheduleType;
        }
        if (body.intervalMinutes !== undefined) patch.intervalMinutes = Number(body.intervalMinutes);
        if (typeof body.cronExpr === "string") patch.cronExpr = body.cronExpr;
        if (body.enabled !== undefined) patch.enabled = Boolean(body.enabled);
        const task = schedulerEngine.updateTask(taskId, patch);
        if (!task) {
          sendJson(res, 404, { error: "Scheduled task not found" });
          return true;
        }
        sendJson(res, 200, { ok: true, task });
        return true;
      }
      if (method === "DELETE") {
        const ok = schedulerEngine.deleteTask(taskId);
        if (!ok) {
          sendJson(res, 404, { error: "Scheduled task not found" });
          return true;
        }
        sendJson(res, 200, { ok: true });
        return true;
      }
    }

    if (method === "POST" && pathname === "/api/notifications/read-all") {
      schedulerEngine.markAllRead();
      sendJson(res, 200, { ok: true });
      return true;
    }
  }

  // Mobile Remote Gateway endpoints
  if (mobileGateway) {
    if (method === "GET" && pathname === "/api/mobile/status") {
      sendJson(res, 200, await mobileGateway.getStatus());
      return true;
    }

    if (method === "POST" && pathname === "/api/mobile/start") {
      sendJson(res, 200, await mobileGateway.start());
      return true;
    }

    if (method === "POST" && pathname === "/api/mobile/stop") {
      sendJson(res, 200, await mobileGateway.stop());
      return true;
    }

    if (method === "POST" && pathname === "/api/mobile/cloudflared/install") {
      sendJson(res, 200, await mobileGateway.installCloudflared());
      return true;
    }

    if (method === "POST" && pathname === "/api/mobile/tunnel/start") {
      sendJson(res, 200, await mobileGateway.startTunnel());
      return true;
    }

    if (method === "POST" && pathname === "/api/mobile/tunnel/stop") {
      sendJson(res, 200, await mobileGateway.stopTunnel());
      return true;
    }

    if (method === "POST" && pathname === "/api/mobile/ssh-relay/config") {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      try {
        sendJson(res, 200, await mobileGateway.saveSshRelayConfig(body));
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return true;
    }

    if (method === "POST" && pathname === "/api/mobile/ssh-relay/start") {
      const body = (await readJsonBody(req).catch(() => ({}))) as Record<string, unknown>;
      try {
        sendJson(res, 200, await mobileGateway.startSshRelayTunnel(body));
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return true;
    }

    if (method === "POST" && pathname === "/api/mobile/rotate-token") {
      sendJson(res, 200, await mobileGateway.rotateToken());
      return true;
    }
  }

  // Opt-in Playwright Browser Automation endpoints
  if (method === "GET" && pathname === "/api/browser/status") {
    sendJson(res, 200, controller.browserController.getStatus());
    return true;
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
    return true;
  }

  // Adversarial Review, Self-Evolution, and Background Tasks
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
        return true;
      }
      sendJson(res, 500, { ok: false, error: (err as Error).message });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/evolve/run") {
    try {
      const report = await controller.runEvolutionCycle(10);
      sendJson(res, 200, { ok: true, report, reports: controller.listEvolutionReports(15) });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { ok: false, error: "单个上传文件过大，超出请求体上限" });
        return true;
      }
      sendJson(res, 500, { ok: false, error: (err as Error).message });
    }
    return true;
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
    return true;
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
    return true;
  }

  if (method === "GET" && pathname.startsWith("/api/background-tasks/") && pathname.endsWith("/output")) {
    const decoded = safeDecodeURIComponent(
      pathname.slice("/api/background-tasks/".length, -"/output".length),
    );
    if (decoded === null) {
      sendJson(res, 400, { error: "Invalid task id encoding" });
      return true;
    }
    const taskId = decoded.trim();
    const tailParam = Number(parsedUrl.searchParams.get("tail") ?? "80");
    const detail = controller.backgroundTasks.getTaskOutput(
      taskId,
      Number.isFinite(tailParam) ? tailParam : 80,
    );
    if (!detail) {
      sendJson(res, 404, { error: `Background task "${taskId}" not found` });
      return true;
    }
    sendJson(res, 200, { ok: true, task: detail });
    return true;
  }

  if (method === "POST" && pathname.startsWith("/api/background-tasks/") && pathname.endsWith("/stop")) {
    const decoded = safeDecodeURIComponent(
      pathname.slice("/api/background-tasks/".length, -"/stop".length),
    );
    if (decoded === null) {
      sendJson(res, 400, { error: "Invalid task id encoding" });
      return true;
    }
    const taskId = decoded.trim();
    const stopped = controller.backgroundTasks.stopTask(taskId);
    if (!stopped) {
      sendJson(res, 404, { error: `Background task "${taskId}" not found` });
      return true;
    }
    sendJson(res, 200, { ok: true, state: buildStateSnapshot() });
    return true;
  }

  return false;
}
