import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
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
import { resolveSafePath } from "../tools/sandbox.js";
import { saveProjectSettings, saveUserProviderProfile } from "../input/configLoader.js";
import { SessionStore } from "../core/sessionStore.js";
import { renderDesktopHtml } from "./desktopHtml.js";
import { PtyManager } from "./ptyManager.js";
import { SchedulerEngine } from "./schedulerEngine.js";
import { MobileGateway } from "./mobileGateway.js";
import { WorkspaceRegistry } from "./workspaceRegistry.js";
import {
  buildLocalSkillDetail,
  fetchClawHubSkillDetail,
  fetchClawHubSkillFile,
  fetchSkillsShDetail,
  installClawHubSkillBundle,
  searchClawHubSkills,
} from "./skillMarketplace.js";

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
  if (ext === ".json") return "application/json; charset=utf-8";
  return "application/octet-stream";
}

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
  options: { port?: number; host?: string; workspacesFilePath?: string } = {},
): Promise<DesktopBridgeHandle> {
  const host = options.host ?? "127.0.0.1";
  const desiredPort = options.port ?? 3847;

  const sseClients = new Set<http.ServerResponse>();
  const pendingApprovals = new Map<string, (d: ApprovalDecision) => void>();
  const pendingQuestions = new Map<string, (a: UserQuestionAnswer) => void>();
  const pendingPlanApprovals = new Map<string, (d: PlanApprovalDecision) => void>();
  const pendingContinues = new Map<string, (d: ContinueDecision) => void>();

  const sessionContextTokens = new Map<string, number>();

  const broadcast = (payload: Record<string, unknown>) => {
    const enriched = payload.sessionId ? payload : { ...payload, sessionId: controller.getSessionId() };
    const line = `data: ${JSON.stringify(enriched)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(line);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  const sanitizeDisplayMessage = (raw: string): string => {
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
    return raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "").trim();
  };

  const buildStateSnapshot = () => {
    const usage = controller.getCumulativeUsage();
    const cached = usage.cachedTokens ?? 0;
    const cacheHitRate =
      usage.promptTokens > 0 ? Math.round((cached / usage.promptTokens) * 100) : 0;
    const estimatedCostUsd = estimateUsageCostUsd(controller.config.model, usage);
    const recentMessages = controller
      .getRecentSessionMessages(20)
      .map((m) => ({ ...m, content: sanitizeDisplayMessage(m.content) }))
      .filter((m) => m.content.length > 0 || (m.images && m.images.length > 0));
    let gitBranch = "";
    try {
      gitBranch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
        cwd: controller.config.workspaceRoot,
        encoding: "utf8",
        timeout: 1500,
      }).trim();
    } catch {
      gitBranch = "";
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
      model: controller.config.model,
      baseUrl: controller.config.baseUrl,
      protocol: controller.config.protocol ?? "openai",
      providers: controller.config.providers.map((p) => ({
        name: p.name,
        protocol: p.protocol ?? "openai",
        baseUrl: p.baseUrl,
        defaultModel: p.defaultModel,
      })),
      reasoningEffort: controller.config.reasoningEffort,
      permissionMode: controller.permissionGate.getMode(),
      sandboxMode: controller.config.sandboxMode,
      maxContextTokens: controller.config.maxContextTokens,
      compactThresholdRatio: controller.config.compactThresholdRatio,
      contextTokens: currentContextTokens,
      contextBreakdown,
      usage,
      cacheHitRate,
      estimatedCostUsd,
      plan: controller.planTracker.getPlan(),
      checkpoints: controller.checkpointManager.listCheckpoints(),
      sessions: controller.listSavedSessions(),
      recentMessages,
      timeline: controller.getSessionTimeline(120),
      plugins: controller.pluginLoader.getLoadedPlugins(),
      pluginsSummary: controller.pluginLoader.getStatusSummary(),
      lspSummary: controller.persistentLsp.getStatusSummary(),
      mcpSummary: controller.mcpClient.getStatusSummary(),
      tasksSummary: controller.backgroundTasks.getSummary(""),
      subagentsSummary: controller.subagentRunner.getSummary(""),
      subagents: controller.subagentRunner.listSummaries(),
      backgroundTasks: controller.backgroundTasks.listSummaries(),
    };
  };

  const unsubscribe = controller.eventBus.subscribe((ev: AgentEvent) => {
    if (ev.type === "status_update") {
      sessionContextTokens.set(controller.getSessionId(), ev.contextTokens);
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
  const staticUiDir = getStaticUiDir();

  // Multi-instance native ConPTY / PTY terminal manager with graceful pipe fallback
  const ptyManager = new PtyManager({ cwd: controller.config.workspaceRoot });

  // Multi-workspace registry (shared by Electron, --app, and --web modes)
  const workspaceRegistry = new WorkspaceRegistry({ filePath: options.workspacesFilePath });
  workspaceRegistry.add(controller.config.workspaceRoot);

  // Zero-dependency scheduled tasks & notification engine
  const schedulerEngine = new SchedulerEngine({
    runPrompt: (prompt, task) =>
      controller.runEphemeralChat([{ role: "user", content: prompt }], { model: task?.model }),
    onNotification: (notification) => {
      broadcast({ type: "notification", notification });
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

      if (method === "GET" && pathname === "/api/skills") {
        controller.skillLoader.reload();
        const skills = controller.skillLoader.listSkills().map((s) => ({
          name: s.name,
          description: s.description,
          scope: s.scope,
          source: s.source,
          filePath: s.filePath,
          body: controller.skillLoader.readSkillBody(s.name) ?? "",
        }));
        sendJson(res, 200, { skills });
        return;
      }

      if (method === "GET" && pathname === "/api/skills/detail") {
        const name = (parsedUrl.searchParams.get("name") ?? "").trim();
        controller.skillLoader.reload();
        const found = controller.skillLoader.listSkills().find((s) => s.name === name);
        if (!found) {
          sendJson(res, 404, { error: `Skill "${name}" not found` });
          return;
        }
        const detail = buildLocalSkillDetail(found.name, found.description, found.scope, found.source, found.filePath);
        sendJson(res, 200, { detail });
        return;
      }

      if (method === "GET" && pathname === "/api/skills/file") {
        const name = (parsedUrl.searchParams.get("name") ?? "").trim();
        const rel = (parsedUrl.searchParams.get("path") ?? "").trim();
        controller.skillLoader.reload();
        const found = controller.skillLoader.listSkills().find((s) => s.name === name);
        if (!found || !rel || rel.includes("..")) {
          sendJson(res, 404, { error: "Skill or file not found" });
          return;
        }
        const dir = path.dirname(found.filePath);
        const abs = path.resolve(dir, rel);
        if (abs !== dir && !abs.startsWith(dir + path.sep) || !fs.existsSync(abs)) {
          sendJson(res, 403, { error: "Invalid file path" });
          return;
        }
        try {
          const content = fs.readFileSync(abs, "utf8").slice(0, 120_000);
          sendJson(res, 200, { path: rel, content });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return;
      }

      if (method === "DELETE" && pathname === "/api/skills") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        controller.skillLoader.reload();
        const found = controller.skillLoader.listSkills().find((s) => s.name === name);
        if (!found) {
          sendJson(res, 404, { error: "Skill not found" });
          return;
        }
        const skillDir = path.dirname(found.filePath);
        // Only allow deleting skills inside .dancoder/skills to avoid touching external tool directories unexpectedly
        const normalized = skillDir.replace(/\\/g, "/").toLowerCase();
        if (!normalized.includes("/.dancoder/skills/")) {
          sendJson(res, 400, { error: `该技能来自外部目录 (${found.source || found.scope})，请手动在文件管理器中管理` });
          return;
        }
        fs.rmSync(skillDir, { recursive: true, force: true });
        controller.skillLoader.reload();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/skills") {
        const body = await readJsonBody(req);
        const rawName = String(body.name ?? "").trim().replace(/[^a-zA-Z0-9_-]/g, "-").toLowerCase();
        const description = String(body.description ?? "Custom DanCoder skill").trim();
        const content = String(body.content ?? "# Instructions\n1. Follow project conventions.\n").trim();
        const scope = body.scope === "user" ? "user" : "project";
        if (!rawName) {
          sendJson(res, 400, { error: "Skill name is required" });
          return;
        }
        const skillDir =
          scope === "user"
            ? path.join(os.homedir(), ".dancoder", "skills", rawName)
            : path.join(controller.config.workspaceRoot, ".dancoder", "skills", rawName);
        fs.mkdirSync(skillDir, { recursive: true });
        const md = `---\nname: ${rawName}\ndescription: ${description}\n---\n\n${content}\n`;
        fs.writeFileSync(path.join(skillDir, "SKILL.md"), md, "utf8");
        controller.skillLoader.reload();
        sendJson(res, 200, { ok: true, name: rawName, filePath: path.join(skillDir, "SKILL.md") });
        return;
      }

      if (method === "POST" && pathname === "/api/provider") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "custom").trim();
        const baseUrl = String(body.baseUrl ?? "").trim();
        const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
        const model = String(body.model ?? "").trim();
        const protocol = body.protocol === "anthropic" ? "anthropic" : "openai";
        if (!baseUrl) {
          sendJson(res, 400, { error: "baseUrl is required" });
          return;
        }
        controller.updateProviderRuntime({
          baseUrl,
          apiKey: apiKey || controller.config.apiKey,
          model: model || controller.config.model,
          protocol,
        });
        saveUserProviderProfile({
          name,
          protocol,
          baseUrl,
          apiKey: apiKey || controller.config.apiKey,
          defaultModel: model || controller.config.model,
        });
        sendJson(res, 200, { ok: true, state: buildStateSnapshot() });
        return;
      }

      if (method === "POST" && (pathname === "/api/provider/test" || pathname === "/api/provider/fetch-models")) {
        const body = await readJsonBody(req);
        const baseUrl = String(body.baseUrl ?? controller.config.baseUrl).trim().replace(/\/+$/, "");
        const protocol = body.protocol === "anthropic" ? "anthropic" : "openai";
        const rawKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
        const apiKey = rawKey || controller.config.apiKey;
        if (!baseUrl) {
          sendJson(res, 400, { ok: false, error: "接口地址不能为空" });
          return;
        }
        const startedAt = Date.now();
        try {
          const modelsUrl = baseUrl.endsWith("/models") ? baseUrl : `${baseUrl}/models`;
          const headers: Record<string, string> = { Accept: "application/json" };
          if (protocol === "anthropic") {
            if (apiKey) headers["x-api-key"] = apiKey;
            headers["anthropic-version"] = "2023-06-01";
          } else if (apiKey) {
            headers["Authorization"] = `Bearer ${apiKey}`;
          }
          const resp = await fetch(modelsUrl, {
            method: "GET",
            headers,
            signal: AbortSignal.timeout(8000),
          });
          const latencyMs = Date.now() - startedAt;
          if (!resp.ok) {
            const errText = (await resp.text().catch(() => "")).slice(0, 200);
            sendJson(res, 200, {
              ok: false,
              latencyMs,
              models: [],
              error: `HTTP ${resp.status}: ${errText || resp.statusText}`,
            });
            return;
          }
          const data = (await resp.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
          const list = Array.isArray(data.data)
            ? data.data.map((m) => String(m.id ?? "").trim()).filter(Boolean)
            : [];
          sendJson(res, 200, {
            ok: true,
            latencyMs,
            modelCount: list.length,
            models: list.slice(0, 120),
          });
        } catch (err) {
          sendJson(res, 200, {
            ok: false,
            latencyMs: Date.now() - startedAt,
            models: [],
            error: (err as Error).message,
          });
        }
        return;
      }

      if (method === "GET" && pathname === "/api/marketplace/clawhub") {
        const q = (parsedUrl.searchParams.get("q") ?? "").trim();
        try {
          const skills = await searchClawHubSkills(q, 24);
          sendJson(res, 200, { skills, source: "clawhub.ai" });
        } catch (err) {
          sendJson(res, 502, { skills: [], error: `ClawHub 市场请求失败: ${(err as Error).message}` });
        }
        return;
      }

      if (method === "GET" && pathname === "/api/marketplace/clawhub/detail") {
        const slug = (parsedUrl.searchParams.get("slug") ?? "").trim();
        if (!slug) {
          sendJson(res, 400, { error: "slug is required" });
          return;
        }
        try {
          const detail = await fetchClawHubSkillDetail(slug);
          sendJson(res, 200, { detail });
        } catch (err) {
          sendJson(res, 502, { error: `获取 ClawHub 详情失败: ${(err as Error).message}` });
        }
        return;
      }

      if (method === "GET" && pathname === "/api/marketplace/clawhub/file") {
        const slug = (parsedUrl.searchParams.get("slug") ?? "").trim();
        const rel = (parsedUrl.searchParams.get("path") ?? "").trim();
        if (!slug || !rel) {
          sendJson(res, 400, { error: "slug and path are required" });
          return;
        }
        try {
          const content = await fetchClawHubSkillFile(slug, rel);
          sendJson(res, 200, { path: rel, content });
        } catch (err) {
          sendJson(res, 502, { error: `读取技能文件失败: ${(err as Error).message}` });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/marketplace/clawhub/install") {
        const body = await readJsonBody(req);
        const slug = String(body.slug ?? "").trim();
        const scope = body.scope === "project" ? "project" : "user";
        if (!slug) {
          sendJson(res, 400, { error: "slug is required" });
          return;
        }
        try {
          const result = await installClawHubSkillBundle(slug, controller.config.workspaceRoot, scope);
          controller.skillLoader.reload();
          sendJson(res, 200, { ok: true, ...result });
        } catch (err) {
          sendJson(res, 500, { error: `安装 ClawHub 技能失败: ${(err as Error).message}` });
        }
        return;
      }

      if (method === "GET" && pathname === "/api/marketplace/skills/detail") {
        const source = (parsedUrl.searchParams.get("source") ?? "").trim();
        const skillId = (parsedUrl.searchParams.get("skillId") ?? "").trim();
        const installs = Number(parsedUrl.searchParams.get("installs") ?? "0") || 0;
        if (!source || !skillId) {
          sendJson(res, 400, { error: "source and skillId are required" });
          return;
        }
        try {
          const detail = await fetchSkillsShDetail(source, skillId, installs);
          sendJson(res, 200, { detail });
        } catch (err) {
          sendJson(res, 502, { error: (err as Error).message });
        }
        return;
      }

      if (method === "GET" && pathname === "/api/marketplace/skills") {
        const q = (parsedUrl.searchParams.get("q") ?? "").trim() || "agent";
        try {
          const r = await fetch(
            `https://skills.sh/api/search?q=${encodeURIComponent(q)}&limit=24`,
            { signal: AbortSignal.timeout(8000) },
          );
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const data = (await r.json()) as {
            skills?: Array<{ id: string; source: string; skillId: string; name: string; installs?: number }>;
          };
          sendJson(res, 200, { skills: data.skills ?? [], source: "skills.sh" });
        } catch (err) {
          sendJson(res, 502, { skills: [], error: `Skills.sh 市场请求失败: ${(err as Error).message}` });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/marketplace/skills/install") {
        const body = await readJsonBody(req);
        const source = String(body.source ?? "").trim();
        const skillId = String(body.skillId ?? body.name ?? "").trim();
        const scope = body.scope === "project" ? "project" : "user";
        if (!source || !skillId || !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(source)) {
          sendJson(res, 400, { error: "Invalid source or skillId" });
          return;
        }
        const safeName = skillId.replace(/[^a-zA-Z0-9_-]/g, "-").toLowerCase();
        const candidates = [
          `https://raw.githubusercontent.com/${source}/main/skills/${skillId}/SKILL.md`,
          `https://raw.githubusercontent.com/${source}/main/${skillId}/SKILL.md`,
          `https://raw.githubusercontent.com/${source}/master/skills/${skillId}/SKILL.md`,
          `https://raw.githubusercontent.com/${source}/master/${skillId}/SKILL.md`,
          `https://raw.githubusercontent.com/${source}/main/SKILL.md`,
        ];
        let content: string | null = null;
        for (const url of candidates) {
          try {
            const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
            if (r.ok) {
              const text = await r.text();
              if (text.trim().length > 10) {
                content = text;
                break;
              }
            }
          } catch {
            // try next candidate
          }
        }
        if (!content) {
          sendJson(res, 404, { error: `未能在 ${source} 找到 ${skillId}/SKILL.md` });
          return;
        }
        const baseDir =
          scope === "project"
            ? path.join(controller.config.workspaceRoot, ".dancoder", "skills", safeName)
            : path.join(os.homedir(), ".dancoder", "skills", safeName);
        fs.mkdirSync(baseDir, { recursive: true });
        fs.writeFileSync(path.join(baseDir, "SKILL.md"), content, "utf8");
        controller.skillLoader.reload();
        sendJson(res, 200, { ok: true, name: safeName, filePath: path.join(baseDir, "SKILL.md") });
        return;
      }

      if (method === "GET" && pathname === "/api/marketplace/mcp") {
        const q = (parsedUrl.searchParams.get("q") ?? "").trim();
        try {
          const url = q
            ? `https://registry.modelcontextprotocol.io/v0/servers?limit=24&search=${encodeURIComponent(q)}`
            : `https://registry.modelcontextprotocol.io/v0/servers?limit=24`;
          const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const data = (await r.json()) as {
            servers?: Array<{
              server?: {
                name?: string;
                description?: string;
                version?: string;
                websiteUrl?: string;
                remotes?: Array<{ type?: string; url?: string }>;
                packages?: Array<{ registryType?: string; identifier?: string }>;
              };
            }>;
          };
          const seen = new Set<string>();
          const items: Array<{
            id: string;
            name: string;
            desc: string;
            version: string;
            target: string;
            websiteUrl?: string;
          }> = [];
          for (const wrap of data.servers ?? []) {
            const s = wrap.server;
            if (!s?.name) continue;
            const shortName = s.name.split("/").pop() || s.name;
            if (seen.has(s.name)) continue;
            seen.add(s.name);
            const remoteUrl = s.remotes?.find((rm) => rm.url)?.url;
            const npmPkg = s.packages?.find((p) => p.registryType === "npm" && p.identifier)?.identifier;
            const target = remoteUrl || (npmPkg ? `npx -y ${npmPkg}` : "");
            if (!target) continue;
            items.push({
              id: shortName.replace(/[^a-zA-Z0-9_-]/g, "-"),
              name: shortName,
              desc: s.description || s.name,
              version: s.version || "",
              target,
              websiteUrl: s.websiteUrl,
            });
          }
          sendJson(res, 200, { servers: items, source: "registry.modelcontextprotocol.io" });
        } catch (err) {
          sendJson(res, 502, { servers: [], error: `官方 MCP Registry 请求失败: ${(err as Error).message}` });
        }
        return;
      }

      if (method === "GET" && pathname === "/api/mcp-list") {
        sendJson(res, 200, { servers: controller.config.mcpServers ?? [] });
        return;
      }

      if (method === "DELETE" && pathname === "/api/mcp") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        if (!name) {
          sendJson(res, 400, { error: "name is required" });
          return;
        }
        const nextList = (controller.config.mcpServers ?? []).filter((m) => m.name !== name);
        controller.config.mcpServers = nextList;
        saveProjectSettings(controller.config.workspaceRoot, { mcpServers: nextList });
        sendJson(res, 200, { ok: true, servers: nextList, state: buildStateSnapshot() });
        return;
      }

      if (method === "POST" && pathname === "/api/mcp-add") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        const url = typeof body.url === "string" ? body.url.trim() : "";
        const command = typeof body.command === "string" ? body.command.trim() : "";
        const args = Array.isArray(body.args)
          ? body.args.map(String)
          : typeof body.args === "string" && body.args.trim()
            ? body.args.trim().split(/\s+/)
            : [];
        if (!name || (!url && !command)) {
          sendJson(res, 400, { error: "name and either url or command are required" });
          return;
        }
        const env =
          body.env && typeof body.env === "object" && !Array.isArray(body.env)
            ? Object.fromEntries(
                Object.entries(body.env as Record<string, unknown>)
                  .map(([k, v]) => [k.trim(), String(v ?? "").trim()])
                  .filter(([k, v]) => k && v),
              )
            : undefined;
        const entry = url
          ? { name, url }
          : env && Object.keys(env).length > 0
            ? { name, command, args, env }
            : { name, command, args };
        const nextList = [...controller.config.mcpServers.filter((m) => m.name !== name), entry];
        controller.config.mcpServers = nextList;
        saveProjectSettings(controller.config.workspaceRoot, { mcpServers: nextList });
        sendJson(res, 200, { ok: true, message: `Saved MCP server "${name}" to .dancoder/settings.json (restart session to connect).`, state: buildStateSnapshot() });
        return;
      }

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

      if (method === "GET" && pathname.startsWith("/api/preview")) {
        try {
          let rel = decodeURIComponent(pathname.slice("/api/preview".length)).replace(/^\/+/, "");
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

      if (method === "POST" && pathname === "/api/mobile/rotate-token") {
        sendJson(res, 200, await mobileGateway.rotateToken());
        return;
      }

      // Opt-in Playwright Browser Automation endpoints
      if (method === "GET" && pathname === "/api/browser/status") {
        sendJson(res, 200, controller.browserController.getStatus());
        return;
      }

      if (method === "POST" && pathname === "/api/browser/config") {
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

      if (method === "GET" && pathname === "/api/git-branches") {
        try {
          const out = execFileSync("git", ["branch", "--format=%(refname:short)"], {
            cwd: controller.config.workspaceRoot,
            encoding: "utf8",
            timeout: 2500,
          });
          const branches = out
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean);
          sendJson(res, 200, { branches });
        } catch {
          sendJson(res, 200, { branches: [] });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/git-checkout") {
        const body = await readJsonBody(req);
        const branch = String(body.branch ?? "").trim();
        if (!branch || !/^[a-zA-Z0-9._/-]+$/.test(branch)) {
          sendJson(res, 400, { error: "Invalid branch name" });
          return;
        }
        try {
          execFileSync("git", ["checkout", branch], {
            cwd: controller.config.workspaceRoot,
            encoding: "utf8",
            timeout: 5000,
          });
          sendJson(res, 200, { ok: true, state: buildStateSnapshot() });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return;
      }

      if (method === "GET" && pathname === "/api/git-worktrees") {
        try {
          const out = execFileSync("git", ["worktree", "list", "--porcelain"], {
            cwd: controller.config.workspaceRoot,
            encoding: "utf8",
            timeout: 5000,
          });
          const worktrees: Array<{ path: string; head: string; branch: string; isMain: boolean }> = [];
          const blocks = out.trim().split(/\r?\n\r?\n/);
          for (let idx = 0; idx < blocks.length; idx++) {
            const block = blocks[idx];
            if (!block.trim()) continue;
            let wtPath = "";
            let head = "";
            let branch = "";
            for (const line of block.split(/\r?\n/)) {
              if (line.startsWith("worktree ")) wtPath = path.resolve(line.slice("worktree ".length).trim());
              else if (line.startsWith("HEAD ")) head = line.slice("HEAD ".length).trim().slice(0, 7);
              else if (line.startsWith("branch ")) {
                branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
              }
            }
            if (wtPath) {
              worktrees.push({ path: wtPath, head, branch: branch || "(detached)", isMain: idx === 0 });
            }
          }
          sendJson(res, 200, {
            ok: true,
            isGit: true,
            currentPath: path.resolve(controller.config.workspaceRoot),
            worktrees,
          });
        } catch {
          sendJson(res, 200, {
            ok: true,
            isGit: false,
            currentPath: path.resolve(controller.config.workspaceRoot),
            worktrees: [],
          });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/git-worktrees/create") {
        const body = await readJsonBody(req);
        const rawName = String(body.name ?? "").trim();
        const safeSlug = (rawName || `wt-${Date.now().toString(36).slice(-5)}`)
          .replace(/[^a-zA-Z0-9._-]+/g, "-")
          .replace(/^-+|-+$/g, "");
        if (!safeSlug) {
          sendJson(res, 400, { error: "无效的 worktree 名称" });
          return;
        }
        try {
          const toplevel = path.resolve(
            execFileSync("git", ["rev-parse", "--show-toplevel"], {
              cwd: controller.config.workspaceRoot,
              encoding: "utf8",
              timeout: 4000,
            }).trim(),
          );
          const repoName = path.basename(toplevel);
          const wtBaseDir = path.join(path.dirname(toplevel), ".dancoder-worktrees");
          fs.mkdirSync(wtBaseDir, { recursive: true });
          const targetDir = path.join(wtBaseDir, `${repoName}-${safeSlug}`);
          const branchName = `dancoder/${safeSlug}`;
          execFileSync("git", ["worktree", "add", "-b", branchName, targetDir], {
            cwd: toplevel,
            encoding: "utf8",
            timeout: 15000,
          });
          workspaceRegistry.add(targetDir);
          sendJson(res, 200, { ok: true, path: targetDir, branch: branchName });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/git-worktrees/remove") {
        const body = await readJsonBody(req);
        const targetPath = String(body.path ?? "").trim();
        if (!targetPath) {
          sendJson(res, 400, { error: "path is required" });
          return;
        }
        try {
          const resolvedTarget = path.resolve(targetPath);
          execFileSync("git", ["worktree", "remove", "--force", resolvedTarget], {
            cwd: controller.config.workspaceRoot,
            encoding: "utf8",
            timeout: 10000,
          });
          workspaceRegistry.remove(resolvedTarget);
          sendJson(res, 200, { ok: true });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return;
      }

      // Multi-workspace management endpoints
      if (method === "GET" && pathname === "/api/workspaces") {
        sendJson(res, 200, {
          active: controller.config.workspaceRoot,
          workspaces: workspaceRegistry.list(),
        });
        return;
      }

      if (method === "POST" && pathname === "/api/workspaces/add") {
        const body = await readJsonBody(req);
        const rawPath = String(body.path ?? "").trim();
        if (!rawPath) {
          sendJson(res, 400, { error: "path is required" });
          return;
        }
        const absPath = path.resolve(rawPath);
        if (!fs.existsSync(absPath) || !fs.statSync(absPath).isDirectory()) {
          sendJson(res, 400, { error: `Directory does not exist: ${absPath}` });
          return;
        }
        const workspace = workspaceRegistry.add(absPath);
        const shouldSwitch = Boolean(body.switchTo);
        if (shouldSwitch) {
          controller.switchWorkspace(absPath);
          ptyManager.setCwd(absPath);
          sessionContextTokens.delete(controller.getSessionId());
        }
        sendJson(res, 200, {
          ok: true,
          workspace,
          active: controller.config.workspaceRoot,
          workspaces: workspaceRegistry.list(),
          ...(shouldSwitch ? { state: buildStateSnapshot() } : {}),
        });
        return;
      }

      if (method === "POST" && pathname === "/api/workspaces/create") {
        const body = await readJsonBody(req);
        const rawDir = String(body.path ?? "").trim();
        const name = String(body.name ?? "").trim();
        const parentDir = rawDir || path.dirname(controller.config.workspaceRoot);
        if (!name || /[<>:"|?*]/.test(name)) {
          sendJson(res, 400, { error: "请输入合法的文件夹名称" });
          return;
        }
        const absPath = path.resolve(parentDir, name);
        try {
          fs.mkdirSync(absPath, { recursive: true });
          const entry = workspaceRegistry.add(absPath);
          controller.switchWorkspace(absPath);
          ptyManager.setCwd(absPath);
          sessionContextTokens.delete(controller.getSessionId());
          sendJson(res, 200, {
            ok: true,
            workspace: entry,
            workspaces: workspaceRegistry.list(),
            state: buildStateSnapshot(),
          });
        } catch (err) {
          sendJson(res, 500, { error: `创建文件夹失败: ${(err as Error).message}` });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/workspaces/switch") {
        const body = await readJsonBody(req);
        const rawPath = String(body.path ?? "").trim();
        if (!rawPath) {
          sendJson(res, 400, { error: "path is required" });
          return;
        }
        const absPath = path.resolve(rawPath);
        if (!fs.existsSync(absPath) || !fs.statSync(absPath).isDirectory()) {
          sendJson(res, 400, { error: `Directory does not exist: ${absPath}` });
          return;
        }
        controller.switchWorkspace(absPath);
        ptyManager.setCwd(absPath);
        sessionContextTokens.delete(controller.getSessionId());
        workspaceRegistry.add(absPath);
        sendJson(res, 200, {
          ok: true,
          active: controller.config.workspaceRoot,
          state: buildStateSnapshot(),
          workspaces: workspaceRegistry.list(),
        });
        return;
      }

      if (method === "POST" && pathname === "/api/workspaces/pick-folder") {
        try {
          if (process.platform === "win32") {
            const initialDir = path.dirname(controller.config.workspaceRoot).replace(/'/g, "''");
            const psScript = [
              "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
              "Add-Type -AssemblyName System.Windows.Forms",
              "$f = New-Object System.Windows.Forms.Form",
              "$f.TopMost = $true",
              "$d = New-Object System.Windows.Forms.FolderBrowserDialog",
              "$d.Description = '选择或新建项目文件夹'",
              "$d.ShowNewFolderButton = $true",
              `if (Test-Path -LiteralPath '${initialDir}') { $d.SelectedPath = '${initialDir}' }`,
              "if ($d.ShowDialog($f) -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }",
              "$f.Dispose()",
            ].join("; ");
            const out = await new Promise<string>((resolve, reject) => {
              const child = spawn("powershell.exe", ["-NoProfile", "-STA", "-Command", psScript], {
                windowsHide: true,
              });
              let stdout = "";
              let stderr = "";
              child.stdout.on("data", (c) => { stdout += c.toString("utf8"); });
              child.stderr.on("data", (c) => { stderr += c.toString("utf8"); });
              child.on("error", reject);
              child.on("close", (code) => {
                if (code === 0) resolve(stdout.trim());
                else reject(new Error(stderr.trim() || `exit ${code}`));
              });
            });
            sendJson(res, 200, { ok: true, path: out || null, cancelled: !out });
            return;
          }
          if (process.platform === "darwin") {
            const out = await new Promise<string>((resolve) => {
              const child = spawn("osascript", ["-e", 'POSIX path of (choose folder with prompt "选择项目文件夹")']);
              let stdout = "";
              child.stdout.on("data", (c) => { stdout += c.toString("utf8"); });
              child.on("close", () => resolve(stdout.trim()));
            });
            sendJson(res, 200, { ok: true, path: out || null, cancelled: !out });
            return;
          }
          sendJson(res, 200, { ok: false, unsupported: true });
        } catch (err) {
          sendJson(res, 200, { ok: false, unsupported: true, error: (err as Error).message });
        }
        return;
      }

      if (method === "GET" && pathname === "/api/fs/dirs") {
        const rawDir = (parsedUrl.searchParams.get("path") ?? "").trim();
        const targetDir = rawDir ? path.resolve(rawDir) : path.dirname(controller.config.workspaceRoot);
        try {
          if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
            sendJson(res, 400, { error: "目录不存在" });
            return;
          }
          const entries = fs
            .readdirSync(targetDir, { withFileTypes: true })
            .filter((e) => e.isDirectory() && !e.name.startsWith("."))
            .sort((a, b) => a.name.localeCompare(b.name))
            .slice(0, 120)
            .map((e) => ({ name: e.name, path: path.join(targetDir, e.name) }));
          const parent = path.dirname(targetDir);
          sendJson(res, 200, {
            current: targetDir,
            parent: parent !== targetDir ? parent : null,
            entries,
          });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/workspaces/pin") {
        const body = await readJsonBody(req);
        const rawPath = String(body.path ?? "").trim();
        if (!rawPath) {
          sendJson(res, 400, { error: "path is required" });
          return;
        }
        const updated = workspaceRegistry.togglePin(rawPath);
        if (!updated) {
          sendJson(res, 404, { error: "Workspace not found" });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          active: controller.config.workspaceRoot,
          workspace: updated,
          workspaces: workspaceRegistry.list(),
        });
        return;
      }

      if (method === "DELETE" && pathname === "/api/workspaces") {
        const body = await readJsonBody(req).catch(() => ({}));
        const rawPath = String((body as Record<string, unknown>).path ?? parsedUrl.searchParams.get("path") ?? "").trim();
        if (!rawPath) {
          sendJson(res, 400, { error: "path is required" });
          return;
        }
        workspaceRegistry.remove(rawPath);
        sendJson(res, 200, {
          ok: true,
          active: controller.config.workspaceRoot,
          workspaces: workspaceRegistry.list(),
        });
        return;
      }

      if (method === "POST" && pathname === "/api/open-in-editor") {
        const body = await readJsonBody(req).catch(() => ({}));
        const target = String((body as Record<string, unknown>).target ?? "vscode");
        const rawPath = typeof (body as Record<string, unknown>).path === "string"
          ? String((body as Record<string, unknown>).path).trim()
          : "";
        const ws = controller.config.workspaceRoot;
        const resolvedPath = rawPath
          ? (path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(ws, rawPath))
          : ws;
        const openTarget = fs.existsSync(resolvedPath) ? resolvedPath : ws;
        try {
          if (target === "default") {
            if (process.platform === "win32") {
              spawn("cmd.exe", ["/c", "start", "", openTarget], {
                detached: true,
                stdio: "ignore",
                windowsHide: true,
              }).unref();
            } else if (process.platform === "darwin") {
              spawn("open", [openTarget], { detached: true, stdio: "ignore" }).unref();
            } else {
              spawn("xdg-open", [openTarget], { detached: true, stdio: "ignore" }).unref();
            }
          } else if (target === "explorer") {
            if (process.platform === "win32") {
              const isFile = fs.existsSync(openTarget) && fs.statSync(openTarget).isFile();
              spawn("explorer.exe", isFile ? [`/select,${openTarget}`] : [openTarget], {
                detached: true,
                stdio: "ignore",
              }).unref();
            } else if (process.platform === "darwin") {
              const isFile = fs.existsSync(openTarget) && fs.statSync(openTarget).isFile();
              spawn("open", isFile ? ["-R", openTarget] : [openTarget], {
                detached: true,
                stdio: "ignore",
              }).unref();
            } else {
              const dir = fs.existsSync(openTarget) && fs.statSync(openTarget).isFile()
                ? path.dirname(openTarget)
                : openTarget;
              spawn("xdg-open", [dir], { detached: true, stdio: "ignore" }).unref();
            }
          } else if (target === "terminal") {
            if (process.platform === "win32") {
              spawn("cmd.exe", ["/c", "start", "powershell.exe", "-NoExit", "-Command", `Set-Location -LiteralPath '${ws.replace(/'/g, "''")}'`], {
                detached: true,
                stdio: "ignore",
                windowsHide: true,
              }).unref();
            } else if (process.platform === "darwin") {
              spawn("open", ["-a", "Terminal", ws], { detached: true, stdio: "ignore" }).unref();
            } else {
              spawn("x-terminal-emulator", [], { cwd: ws, detached: true, stdio: "ignore" }).unref();
            }
          } else if (target === "cursor") {
            spawn(process.platform === "win32" ? "cursor.cmd" : "cursor", [openTarget], {
              detached: true,
              stdio: "ignore",
              shell: process.platform === "win32",
            }).unref();
          } else {
            spawn(process.platform === "win32" ? "code.cmd" : "code", [openTarget], {
              detached: true,
              stdio: "ignore",
              shell: process.platform === "win32",
            }).unref();
          }
          sendJson(res, 200, { ok: true, target });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/sessions/rename") {
        const body = await readJsonBody(req);
        const sessionId = String(body.sessionId ?? "").trim();
        const title = String(body.title ?? "").trim();
        if (!sessionId || !title) {
          sendJson(res, 400, { error: "sessionId and title are required" });
          return;
        }
        const ok = SessionStore.renameSession(controller.config.sessionsDir, sessionId, title);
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
        const ok = SessionStore.deleteSession(controller.config.sessionsDir, sessionId);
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
        const store = new SessionStore(
          controller.config.sessionsDir,
          controller.config.workspaceRoot,
          controller.config.model,
          sessionId,
        );
        if (!store.isPersisted()) {
          sendJson(res, 404, { error: "Session not found" });
          return;
        }
        const titlePath = path.join(controller.config.sessionsDir, sessionId, "title.txt");
        let title = sessionId;
        try {
          if (fs.existsSync(titlePath)) {
            const custom = fs.readFileSync(titlePath, "utf8").trim();
            if (custom) title = custom;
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

      if (method === "GET" && pathname.startsWith("/api/subagents/")) {
        const subId = decodeURIComponent(pathname.slice("/api/subagents/".length)).trim();
        const detail = controller.subagentRunner.getDetail(subId);
        if (!detail) {
          sendJson(res, 404, { error: `Subagent "${subId}" not found` });
          return;
        }
        sendJson(res, 200, { detail });
        return;
      }

      if (method === "POST" && pathname === "/api/tasks/clear-done") {
        const removed = controller.backgroundTasks.clearCompleted();
        sendJson(res, 200, { ok: true, removed, state: buildStateSnapshot() });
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

      if (method === "POST" && (pathname === "/api/git/stage" || pathname === "/api/git/unstage" || pathname === "/api/git/discard")) {
        const body = await readJsonBody(req);
        const rel = typeof body.path === "string" ? body.path.trim() : "";
        const all = Boolean(body.all);
        const cwd = controller.config.workspaceRoot;
        try {
          if (pathname === "/api/git/stage") {
            const args = all || !rel ? ["add", "-A"] : ["add", "--", rel];
            const out = execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
            sendJson(res, 200, { ok: true, output: out });
          } else if (pathname === "/api/git/unstage") {
            const args = all || !rel ? ["reset", "HEAD"] : ["reset", "HEAD", "--", rel];
            const out = execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
            sendJson(res, 200, { ok: true, output: out });
          } else {
            if (!rel) {
              sendJson(res, 400, { error: "path is required" });
              return;
            }
            const statusOut = execFileSync("git", ["status", "--porcelain", "--", rel], {
              cwd,
              encoding: "utf8",
              windowsHide: true,
            }).trim();
            if (statusOut.startsWith("??")) {
              const abs = path.resolve(cwd, rel);
              if (abs.startsWith(path.resolve(cwd) + path.sep) && fs.existsSync(abs)) {
                fs.rmSync(abs, { recursive: true, force: true });
              }
            } else {
              execFileSync("git", ["checkout", "--", rel], { cwd, encoding: "utf8", windowsHide: true });
            }
            sendJson(res, 200, { ok: true });
          }
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/git/commit") {
        const body = await readJsonBody(req);
        const message = String(body.message ?? "").trim();
        if (!message) {
          sendJson(res, 400, { error: "Commit message is required" });
          return;
        }
        const cwd = controller.config.workspaceRoot;
        try {
          const cached = execFileSync("git", ["diff", "--cached", "--name-only"], {
            cwd,
            encoding: "utf8",
            windowsHide: true,
          }).trim();
          if (!cached) {
            execFileSync("git", ["add", "-A"], { cwd, encoding: "utf8", windowsHide: true });
          }
          const out = execFileSync("git", ["commit", "-m", message], {
            cwd,
            encoding: "utf8",
            windowsHide: true,
          });
          sendJson(res, 200, { ok: true, output: out.trim() });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/git/generate-commit") {
        const cwd = controller.config.workspaceRoot;
        try {
          let diff = execFileSync("git", ["diff", "--cached"], {
            cwd,
            encoding: "utf8",
            windowsHide: true,
            maxBuffer: 1024 * 1024,
          }).trim();
          if (!diff) {
            diff = execFileSync("git", ["diff"], {
              cwd,
              encoding: "utf8",
              windowsHide: true,
              maxBuffer: 1024 * 1024,
            }).trim();
          }
          if (!diff) {
            diff = execFileSync("git", ["status", "--short"], {
              cwd,
              encoding: "utf8",
              windowsHide: true,
            }).trim();
          }
          if (!diff) {
            sendJson(res, 400, { error: "当前没有可提交的改动" });
            return;
          }
          const clipped = diff.slice(0, 8000);
          const msg = await controller.runEphemeralChat(
            [{ role: "user", content: `Generate a concise single-line Conventional Commit message (e.g. feat(ui): ...) for this git diff:\n\n${clipped}` }],
            {
              systemPrompt: "Output ONLY a single-line Conventional Commit message with no markdown fences, quotes, or explanation.",
              reasoningEffort: "none",
            },
          );
          sendJson(res, 200, { message: msg.replace(/^["'`]+|["'`]+$/g, "").split(/\r?\n/)[0].trim() });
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
          effortRaw === "none" || effortRaw === "low" || effortRaw === "medium" || effortRaw === "high"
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
        const text = String(body.text ?? "").trim();
        const images = Array.isArray(body.images) ? (body.images as ImageAttachment[]) : undefined;
        if (!text) {
          sendJson(res, 400, { error: "text is required" });
          return;
        }
        // Fire-and-forget so HTTP returns immediately while events stream over SSE
        void controller
          .submitInput(text, images)
          .catch((err) => {
            broadcast({ type: "error", message: (err as Error).message || String(err) });
          })
          .finally(() => {
            if (!controller.isRunning()) {
              broadcast({
                type: "agent_status",
                state: "idle",
                step: 0,
                sessionId: controller.getSessionId(),
              });
            }
          });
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

      const attached = ptyManager.attach(
        termId,
        {
          onData: (data) => sendFrame({ type: "data", data }),
          onExit: (code) => sendFrame({ type: "exit", code }),
        },
        cols,
        rows,
      );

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
        attached.unsubscribe();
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

  return {
    url,
    port: addr.port,
    close: async () => {
      unsubscribe();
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
