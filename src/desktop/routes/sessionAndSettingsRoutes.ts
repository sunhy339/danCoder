import fs from "node:fs";
import path from "node:path";
import { detectModelFamily } from "../../core/promptAdapter.js";
import { SessionStore } from "../../core/sessionStore.js";
import { isWorkspaceTrusted, trustWorkspace, untrustWorkspace } from "../../core/workspaceTrust.js";
import {
  getProjectSessionsDir,
  removeProjectAllowRule,
  removeProjectDenyRule,
  saveProjectAllowRule,
  saveProjectDenyRule,
} from "../../input/configLoader.js";
import { safeDecodeURIComponent } from "../bridgeSecurity.js";
import { compactTimeline, sendToolOutput } from './timelineOutput.js';
import { readJsonBody, sendJson, type RouteContext } from "./routeContext.js";

const SESSION_ID_RE = /^[a-zA-Z0-9._-]+$/;
function isValidSessionId(id: string): boolean {
  return Boolean(id) && !id.includes("..") && SESSION_ID_RE.test(id);
}

const resumes = new WeakMap<RouteContext['controller'], AbortController>();

/**
 * Handles permissions, provider key/model listing, sessions lifecycle & export,
 * subagent worktree/followup, background task cleanup, and telemetry/evolve history routes.
 */
export async function handleSessionAndSettingsRoutes(ctx: RouteContext): Promise<boolean> {
  const {
    req,
    res,
    method,
    pathname,
    parsedUrl,
    controller,
    workspaceRegistry,
    ptyManager,
    sessionContextTokens,
    buildStateSnapshot,
    broadcast,
  } = ctx;

  if (method === 'GET' && pathname === '/api/sessions/tool-output') {
    sendToolOutput(ctx);
    return true;
  }
  if (method === "GET" && pathname === "/api/sessions/timeline") {
    const params = parsedUrl.searchParams;
    const sessionId = params.get("sessionId");
    const before = params.get("before");
    const limit = Number(params.get("limit") ?? 80);
    if (!sessionId || !isValidSessionId(sessionId) || !before || !/^hist_[1-9]\d*$/.test(before) ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      sendJson(res, 400, { error: "Expected valid sessionId, hist_N cursor and limit 1..100" });
      return true;
    }
    const workspaceRoot = controller.config.workspaceRoot;
    if (sessionId !== controller.getSessionId() || params.get("workspaceRoot") !== workspaceRoot) {
      sendJson(res, 409, { error: "Active session changed" });
      return true;
    }
    // Page after projection: a tool result can follow its card across a page boundary.
    const page = controller.getSessionTimeline(limit + 1, Number(before.slice(5)));
    if (page.pop()?.id !== before) {
      sendJson(res, 409, { error: "Stale timeline cursor" });
      return true;
    }
    const first = page[0]?.id;
    sendJson(res, 200, { sessionId, workspaceRoot, before, items: compactTimeline(page, controller),
      nextBefore: first && first !== 'hist_1' ? first : null });
    return true;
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
      return true;
    }
    if (method === "POST") {
      const body = await readJsonBody(req);
      const kind = String(body.kind ?? "").trim();
      const rule = String(body.rule ?? "").trim();
      if (!rule || (kind !== "allow" && kind !== "deny")) {
        sendJson(res, 400, { error: "kind ('allow' | 'deny') and non-empty rule are required" });
        return true;
      }
      if (kind === "allow") {
        controller.permissionGate.addAllowRule(rule);
        saveProjectAllowRule(controller.config.workspaceRoot, rule);
      } else {
        controller.permissionGate.addDenyRule(rule);
        saveProjectDenyRule(controller.config.workspaceRoot, rule);
      }
      const nextState = buildStateSnapshot();
      broadcast?.({ type: "state_snapshot", state: nextState });
      sendJson(res, 200, { ok: true, permissions: buildPermissionsPayload(), state: nextState });
      return true;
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
        return true;
      }
      const nextState = buildStateSnapshot();
      broadcast?.({ type: "state_snapshot", state: nextState });
      sendJson(res, 200, { ok: true, permissions: buildPermissionsPayload(), state: nextState });
      return true;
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
    return true;
  }

  if (method === "GET" && pathname === "/api/models") {
    const includeRemote = parsedUrl.searchParams.get("remote") === "1";
    if (includeRemote) {
      const models = await controller.listAvailableModels(false);
      sendJson(res, 200, { models });
      return true;
    }
    const configured: string[] = [];
    const pushUnique = (m?: string | null) => {
      const v = typeof m === "string" ? m.trim() : "";
      if (v && !configured.includes(v)) configured.push(v);
    };
    pushUnique(controller.config.model);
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
    return true;
  }

  const resolveSessionLocation = (
    sessionId: string,
  ): { sessionsDir: string; workspaceRoot: string } | null => {
    const curDir = controller.config.sessionsDir;
    if (SessionStore.hasSession(curDir, sessionId)) {
      return { sessionsDir: curDir, workspaceRoot: controller.config.workspaceRoot };
    }
    for (const ws of workspaceRegistry.list()) {
      const dir = getProjectSessionsDir(ws.path);
      if (SessionStore.hasSession(dir, sessionId)) {
        return { sessionsDir: dir, workspaceRoot: ws.path };
      }
    }
    return null;
  };

  if (method === "POST" && pathname === "/api/sessions/resume") {
    const body = await readJsonBody(req);
    const sessionId = String(body.sessionId ?? "").trim();
    const workspacePath = String(body.workspacePath ?? "").trim();
    if (!isValidSessionId(sessionId)) {
      sendJson(res, 400, { error: "Valid sessionId is required" });
      return true;
    }
    if (controller.isRunning() && sessionId !== controller.getSessionId() && body.force !== true) {
      sendJson(res, 409, {
        ok: false,
        error: "当前会话有任务正在执行中（含飞书/远程任务），为避免中断已暂停切换；请先停止当前任务后再切换会话。",
      });
      return true;
    }
    await SessionStore.flushAll();
    if (workspacePath) {
      const absTarget = path.resolve(workspacePath);
      const absCurrent = path.resolve(controller.config.workspaceRoot);
      const sameWorkspace = process.platform === "win32"
        ? absTarget.toLowerCase() === absCurrent.toLowerCase()
        : absTarget === absCurrent;
      if (!sameWorkspace && fs.existsSync(absTarget)) {
        controller.switchWorkspace(absTarget);
        ptyManager.setCwd(absTarget);
        sessionContextTokens.delete(controller.getSessionId());
        workspaceRegistry.add(absTarget, { touch: false });
      }
    }
    resumes.get(controller)?.abort();
    const request = new AbortController();
    resumes.set(controller, request);
    const previous = controller.getSessionId();
    const { sessionsDir, workspaceRoot, model } = controller.config;
    const loaded = previous !== sessionId && !/^(last|latest)$/i.test(sessionId)
      ? await SessionStore.prepareLarge(sessionsDir, workspaceRoot, model, sessionId, request.signal) : undefined;
    if (res.destroyed) return true;
    if (request.signal.aborted || previous !== controller.getSessionId() || sessionsDir !== controller.config.sessionsDir) {
      sendJson(res, 409, { error: 'Session changed during resume' });
      return true;
    }
    let ok = controller.resumeSessionById(sessionId, loaded);
    if (!ok && !workspacePath) {
      for (const ws of workspaceRegistry.list()) {
        const sessionsDir = getProjectSessionsDir(ws.path);
        const found = SessionStore.hasSession(sessionsDir, sessionId);
        if (found) {
          await SessionStore.flushAll();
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
      return true;
    }
    sendJson(res, 200, { ok: true, state: buildStateSnapshot() });
    return true;
  }

  if (method === "POST" && pathname === "/api/sessions/rename") {
    const body = await readJsonBody(req);
    const sessionId = String(body.sessionId ?? "").trim();
    const title = String(body.title ?? "").trim();
    if (!isValidSessionId(sessionId) || !title) {
      sendJson(res, 400, { error: "Valid sessionId and title are required" });
      return true;
    }
    const loc = resolveSessionLocation(sessionId);
    const ok = loc ? SessionStore.renameSession(loc.sessionsDir, sessionId, title) : false;
    if (!ok) {
      sendJson(res, 404, { error: "Session not found" });
      return true;
    }
    sendJson(res, 200, { ok: true, state: buildStateSnapshot() });
    return true;
  }

  if (method === "DELETE" && pathname === "/api/sessions") {
    const body = await readJsonBody(req);
    const sessionId = String(body.sessionId ?? "").trim();
    if (!isValidSessionId(sessionId)) {
      sendJson(res, 400, { error: "Valid sessionId is required" });
      return true;
    }
    if (sessionId === controller.getRunningSessionId()) {
      sendJson(res, 409, { error: "Cannot delete a session while it is currently running" });
      return true;
    }
    await SessionStore.flushAll();
    const wasActive = sessionId === controller.getSessionId();
    const loc = resolveSessionLocation(sessionId);
    const ok = loc ? await SessionStore.deleteSessionAsync(loc.sessionsDir, sessionId) : false;
    if (!ok) {
      sendJson(res, 404, { error: "Session not found" });
      return true;
    }
    if (wasActive) {
      sessionContextTokens.delete(sessionId);
      await controller.submitInput("/clear");
    }
    const nextState = buildStateSnapshot();
    if (wasActive) {
      broadcast?.({ type: "state_snapshot", state: nextState, forceHydrate: true });
    }
    sendJson(res, 200, { ok: true, state: nextState });
    return true;
  }

  if (method === "GET" && pathname.startsWith("/api/sessions/") && pathname.endsWith("/export")) {
    const decodedId = safeDecodeURIComponent(
      pathname.slice("/api/sessions/".length, -"/export".length),
    );
    const sessionId = decodedId ? decodedId.trim() : "";
    if (!isValidSessionId(sessionId)) {
      sendJson(res, 400, { error: "Valid sessionId is required" });
      return true;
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
      return true;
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
    return true;
  }

  if (pathname.startsWith("/api/subagents/")) {
    const rest = pathname.slice("/api/subagents/".length);
    const slashIdx = rest.indexOf("/");
    const decodedSubId = safeDecodeURIComponent(slashIdx === -1 ? rest : rest.slice(0, slashIdx));
    if (decodedSubId === null) {
      sendJson(res, 400, { error: "Invalid subagent id encoding" });
      return true;
    }
    const subId = decodedSubId.trim();
    const subAction = slashIdx === -1 ? "" : rest.slice(slashIdx + 1);

    if (method === "GET" && !subAction) {
      const detail = controller.subagentRunner.getDetail(subId);
      if (!detail) {
        sendJson(res, 404, { error: `Subagent "${subId}" not found` });
        return true;
      }
      sendJson(res, 200, { detail });
      return true;
    }

    if (method === "GET" && subAction === "worktree-diff") {
      const wtDiff = controller.subagentRunner.getWorktreeDiff(subId);
      sendJson(res, 200, { worktree: wtDiff });
      return true;
    }

    if (method === "POST" && subAction === "worktree-merge") {
      const body = await readJsonBody(req);
      const cleanup = body.cleanup !== false;
      const result = controller.subagentRunner.mergeWorktree(subId, { cleanup });
      sendJson(res, result.ok ? 200 : 400, { ...result, state: buildStateSnapshot() });
      return true;
    }

    if (method === "POST" && subAction === "worktree-discard") {
      const result = controller.subagentRunner.discardWorktree(subId);
      sendJson(res, result.ok ? 200 : 400, { ...result, state: buildStateSnapshot() });
      return true;
    }

    if (method === "POST" && subAction === "followup") {
      const body = await readJsonBody(req);
      const message = String(body.message ?? "").trim();
      if (!message) {
        sendJson(res, 400, { ok: false, error: "追问内容不能为空" });
        return true;
      }
      const result = await controller.subagentRunner.sendFollowUp(subId, message, { background: true });
      sendJson(res, result.ok ? 200 : 400, {
        ok: result.ok,
        message: result.output,
        error: result.ok ? undefined : result.output,
        state: buildStateSnapshot(),
      });
      return true;
    }
  }

  if (method === "POST" && pathname === "/api/tasks/clear-done") {
    const removed = controller.backgroundTasks.clearCompleted();
    sendJson(res, 200, { ok: true, removed, state: buildStateSnapshot() });
    return true;
  }

  if (method === "GET" && pathname === "/api/evolve/history") {
    sendJson(res, 200, { reports: controller.listEvolutionReports(15) });
    return true;
  }

  if (method === "GET" && pathname === "/api/telemetry/knowledge") {
    const knownSkills = controller.skillLoader.listSkills().map((s) => s.name);
    const knownMemories = controller.memoryStore.listTopics();
    const telemetry = controller.knowledgeTelemetry.summarize(knownSkills, knownMemories);
    sendJson(res, 200, { telemetry });
    return true;
  }

  if (method === "GET" && pathname === "/api/workspace/trust") {
    const rawPath = (parsedUrl.searchParams.get("path") ?? "").trim();
    const target = rawPath ? path.resolve(rawPath) : path.resolve(controller.config.workspaceRoot);
    sendJson(res, 200, { ok: true, workspaceRoot: target, trusted: isWorkspaceTrusted(target) });
    return true;
  }

  if (method === "POST" && pathname === "/api/workspace/trust") {
    const body = await readJsonBody(req);
    const rawPath = typeof body.path === "string" ? body.path.trim() : "";
    const target = rawPath ? path.resolve(rawPath) : path.resolve(controller.config.workspaceRoot);
    const trusted = body.trusted !== false;
    if (trusted) trustWorkspace(target);
    else untrustWorkspace(target);
    const nowTrusted = isWorkspaceTrusted(target);
    broadcast?.({ type: "workspace_trust_update", workspaceRoot: target, trusted: nowTrusted });
    sendJson(res, 200, { ok: true, workspaceRoot: target, trusted: nowTrusted });
    return true;
  }

  return false;
}
