import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";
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
import { renderDesktopHtml } from "./desktopHtml.js";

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
      contextTokens: lastContextTokens,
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
  const staticUiDir = getStaticUiDir();

  // Multi-instance persistent interactive shell sessions (isolated by termId)
  interface TermSession {
    proc: ChildProcessWithoutNullStreams | null;
    clients: Set<http.ServerResponse>;
    buffer: string[];
  }
  const termSessions = new Map<string, TermSession>();

  const getTermSession = (id: string): TermSession => {
    let s = termSessions.get(id);
    if (!s) {
      s = { proc: null, clients: new Set(), buffer: [] };
      termSessions.set(id, s);
    }
    return s;
  };

  const emitTerm = (id: string, raw: string) => {
    const s = getTermSession(id);
    const chunk = raw.replace(/\r?\n/g, "\r\n");
    s.buffer.push(chunk);
    if (s.buffer.length > 250) s.buffer.shift();
    const payload = `data: ${JSON.stringify({ type: "data", chunk })}\n\n`;
    for (const c of s.clients) {
      try {
        c.write(payload);
      } catch {
        s.clients.delete(c);
      }
    }
  };

  const ensureTerminal = (id: string) => {
    const s = getTermSession(id);
    if (s.proc && !s.proc.killed && s.proc.exitCode === null) return s.proc;
    const isWin = process.platform === "win32";
    const shellCmd = isWin ? "powershell.exe" : process.env.SHELL || "/bin/bash";
    const shellArgs = isWin ? ["-NoLogo", "-NoExit", "-Command", "-"] : ["-i"];
    const child = spawn(shellCmd, shellArgs, {
      cwd: controller.config.workspaceRoot,
      env: { ...process.env, TERM: "xterm-256color", FORCE_COLOR: "1" },
    });
    s.proc = child;
    if (isWin) {
      child.stdin.write(
        "[Console]::InputEncoding = [System.Text.Encoding]::UTF8; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8\r\n",
      );
      emitTerm(id, `\x1b[32mDanCoder Shell Ready\x1b[0m (${controller.config.workspaceRoot})\r\n\x1b[34mPS ${controller.config.workspaceRoot}>\x1b[0m `);
    } else {
      emitTerm(id, `\x1b[32mDanCoder Shell Ready\x1b[0m (${controller.config.workspaceRoot})\r\n`);
    }
    child.stdout.on("data", (buf: Buffer) => emitTerm(id, buf.toString("utf8")));
    child.stderr.on("data", (buf: Buffer) => emitTerm(id, `\x1b[31m${buf.toString("utf8")}\x1b[0m`));
    child.on("close", (code) => {
      if (s.proc === child) {
        emitTerm(id, `\r\n\x1b[90m[shell exited with code ${code ?? 0}]\x1b[0m\r\n`);
        s.proc = null;
      }
    });
    return child;
  };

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
          filePath: s.filePath,
          body: controller.skillLoader.readSkillBody(s.name) ?? "",
        }));
        sendJson(res, 200, { skills });
        return;
      }

      if (method === "POST" && pathname === "/api/skills") {
        const body = await readJsonBody(req);
        const rawName = String(body.name ?? "").trim().replace(/[^a-zA-Z0-9_-]/g, "-").toLowerCase();
        const description = String(body.description ?? "Custom DanCoder skill").trim();
        const content = String(body.content ?? "# Instructions\n1. Follow project conventions.\n").trim();
        if (!rawName) {
          sendJson(res, 400, { error: "Skill name is required" });
          return;
        }
        const skillDir = path.join(controller.config.workspaceRoot, ".dancoder", "skills", rawName);
        fs.mkdirSync(skillDir, { recursive: true });
        const md = `---\nname: ${rawName}\ndescription: ${description}\n---\n\n${content}\n`;
        fs.writeFileSync(path.join(skillDir, "SKILL.md"), md, "utf8");
        controller.skillLoader.reload();
        sendJson(res, 200, { ok: true, name: rawName });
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
        const entry = url ? { name, url } : { name, command, args };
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
        try {
          const args = relPath ? ["diff", "--", relPath] : ["diff"];
          const diff = execFileSync("git", args, {
            cwd: controller.config.workspaceRoot,
            encoding: "utf8",
            timeout: 4000,
            maxBuffer: 1024 * 1024,
          });
          sendJson(res, 200, { path: relPath, diff });
        } catch {
          sendJson(res, 200, { path: relPath, diff: "" });
        }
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
        ensureTerminal(termId);
        const s = getTermSession(termId);
        for (const chunk of s.buffer) {
          res.write(`data: ${JSON.stringify({ type: "data", chunk })}\n\n`);
        }
        s.clients.add(res);
        req.on("close", () => s.clients.delete(res));
        return;
      }

      if (method === "POST" && pathname === "/api/term/input") {
        const body = await readJsonBody(req);
        const termId = String(body.id ?? "bottom");
        const data = String(body.data ?? "");
        const proc = ensureTerminal(termId);
        if (data) {
          proc.stdin.write(data.replace(/\r/g, "\n"));
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/term/interrupt") {
        const body = await readJsonBody(req).catch(() => ({}));
        const termId = String((body as Record<string, unknown>).id ?? "bottom");
        const s = getTermSession(termId);
        if (s.proc && !s.proc.killed) {
          if (process.platform === "win32" && s.proc.pid) {
            try {
              execFileSync("taskkill", ["/PID", String(s.proc.pid), "/T", "/F"], { stdio: "ignore" });
            } catch {
              s.proc.kill();
            }
            s.proc = null;
            emitTerm(termId, "\r\n\x1b[33m^C [已中断并重置 Shell]\x1b[0m\r\n");
            ensureTerminal(termId);
          } else {
            s.proc.kill("SIGINT");
          }
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/term/reset") {
        const body = await readJsonBody(req).catch(() => ({}));
        const termId = String((body as Record<string, unknown>).id ?? "bottom");
        const s = getTermSession(termId);
        if (s.proc && !s.proc.killed) {
          if (process.platform === "win32" && s.proc.pid) {
            try {
              execFileSync("taskkill", ["/PID", String(s.proc.pid), "/T", "/F"], { stdio: "ignore" });
            } catch {
              s.proc.kill();
            }
          } else {
            s.proc.kill();
          }
          s.proc = null;
        }
        s.buffer.length = 0;
        ensureTerminal(termId);
        sendJson(res, 200, { ok: true });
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

      if (method === "POST" && pathname === "/api/open-explorer") {
        const target = controller.config.workspaceRoot;
        try {
          if (process.platform === "win32") {
            spawn("explorer.exe", [target], { detached: true, stdio: "ignore" }).unref();
          } else if (process.platform === "darwin") {
            spawn("open", [target], { detached: true, stdio: "ignore" }).unref();
          } else {
            spawn("xdg-open", [target], { detached: true, stdio: "ignore" }).unref();
          }
          sendJson(res, 200, { ok: true });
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
        void controller.submitInput(text, images).catch((err) => {
          broadcast({ type: "error", message: (err as Error).message || String(err) });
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
