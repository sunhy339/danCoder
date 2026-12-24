import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { resolveSafePath } from "../../tools/sandbox.js";
import { readJsonBody, sendJson, type RouteContext } from "./routeContext.js";

const runFile = promisify(execFile);
// A review can request 20 diffs at once. Transfer each released slot to the oldest waiter.
const diffWaiters: Array<() => void> = [];
let activeDiffs = 0;

const IGNORED_TREE_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  ".arch",
  ".dancoder",
  "build",
  ".next",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".venv",
  "venv",
]);

const PREVIEW_MIME_MAP: Record<string, string> = {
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
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".pdf": "application/pdf",
};

function safePreviewTokenEquals(actual: string, expected: string): boolean {
  const a = Buffer.from(actual, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Handles workspace file tree, search, read/save, OS explorer reveal,
 * git changes/diff, and static workspace preview routes.
 */
export async function handleFileAndPreviewRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, pathname, parsedUrl, controller } = ctx;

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
    return true;
  }

  if (method === "GET" && pathname === "/api/deliverables") {
    const items: Array<{
      path: string;
      name: string;
      kind: "markdown" | "html" | "svg" | "pdf";
      size: number;
      mtimeMs: number;
      hasMermaid: boolean;
      isSourceEntry?: boolean;
      isBuildOutput?: boolean;
      priority: number;
    }> = [];
    const distIndexAbs = path.join(controller.config.workspaceRoot, "dist", "index.html");
    const hasDistIndex = fs.existsSync(distIndexAbs) && fs.statSync(distIndexAbs).isFile();
    const walk = (dir: string, depth: number) => {
      if (depth > 6 || items.length >= 80) return;
      let ents: fs.Dirent[];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (items.length >= 80) break;
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory()) {
          if (IGNORED_TREE_DIRS.has(e.name) || e.name.startsWith(".")) continue;
          walk(path.join(dir, e.name), depth + 1);
          continue;
        }
        const ext = path.extname(e.name).toLowerCase();
        const kind =
          ext === ".md" || ext === ".markdown" ? "markdown"
            : ext === ".html" || ext === ".htm" ? "html"
              : ext === ".svg" ? "svg"
                : ext === ".pdf" ? "pdf"
                  : null;
        if (!kind) continue;
        const full = path.join(dir, e.name);
        let stat: fs.Stats;
        try { stat = fs.statSync(full); } catch { continue; }
        const rel = path.relative(controller.config.workspaceRoot, full).replace(/\\/g, "/");
        let hasMermaid = false;
        let isSourceEntry = false;
        if (kind === "markdown" && stat.size <= 512_000) {
          try { hasMermaid = /```mermaid\b/i.test(fs.readFileSync(full, "utf8")); } catch { /* ignore */ }
        } else if (kind === "html" && stat.size <= 64_000) {
          try {
            const rawHtml = fs.readFileSync(full, "utf8");
            isSourceEntry = /<script[^>]+src=["']\/src\/[^"']+\.(?:[jt]sx?|mjs)["']/i.test(rawHtml);
          } catch { /* ignore */ }
        }
        const lower = rel.toLowerCase();
        const priority =
          lower === "readme.md" ? 0
            : kind === "html" && !isSourceEntry && /prototype|demo|index\.html$/.test(lower) ? 1
              : kind === "markdown" && /(prd|spec|arch|design|流程|架构|竞品|方案)/.test(lower) ? 2
                : kind === "markdown" ? 3
                  : kind === "html" && !isSourceEntry ? 4
                    : kind === "html" ? 6
                      : 5;
        items.push({ path: rel, name: e.name, kind, size: stat.size, mtimeMs: stat.mtimeMs, hasMermaid, isSourceEntry, priority });
      }
    };
    walk(controller.config.workspaceRoot, 0);
    if (hasDistIndex) {
      const stat = fs.statSync(distIndexAbs);
      items.push({
        path: "dist/index.html",
        name: "dist/index.html",
        kind: "html",
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        hasMermaid: false,
        isBuildOutput: true,
        priority: 1,
      });
    }
    items.sort((a, b) => a.priority - b.priority || b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path));
    sendJson(res, 200, {
      workspaceRoot: controller.config.workspaceRoot,
      items: items.map(({ priority: _p, ...rest }) => rest),
    });
    return true;
  }

  if (method === "GET" && pathname === "/api/search-files") {
    const q = (parsedUrl.searchParams.get("q") ?? "").toLowerCase();
    const matches: Array<{ path: string; isDir: boolean }> = [];
    const MAX_DEPTH = 16;
    const walk = (dir: string, depth: number) => {
      if (depth > MAX_DEPTH || matches.length >= 30) return;
      let ents: fs.Dirent[];
      try {
        ents = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of ents) {
        if (matches.length >= 30) break;
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory() && IGNORED_TREE_DIRS.has(e.name)) continue;
        const full = path.join(dir, e.name);
        const rel = path.relative(controller.config.workspaceRoot, full).replace(/\\/g, "/");
        const display = e.isDirectory() ? `${rel}/` : rel;
        if (!q || display.toLowerCase().includes(q)) {
          matches.push({ path: display, isDir: e.isDirectory() });
        }
        if (e.isDirectory()) walk(full, depth + 1);
      }
    };
    walk(controller.config.workspaceRoot, 0);
    sendJson(res, 200, { items: matches });
    return true;
  }

  if (method === "GET" && pathname === "/api/file") {
    const relPath = parsedUrl.searchParams.get("path") ?? "";
    if (!relPath) {
      sendJson(res, 400, { error: "path required" });
      return true;
    }
    const wantFull = parsedUrl.searchParams.get("full") === "1";
    const maxChars = wantFull ? 2 * 1024 * 1024 : 40_000;
    const maxReadBytes = wantFull ? 2 * 1024 * 1024 : 160_000;
    let abs: string;
    try {
      abs = resolveSafePath(controller.config.workspaceRoot, relPath);
    } catch (err) {
      sendJson(res, 403, { error: (err as Error).message });
      return true;
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(abs);
    } catch {
      sendJson(res, 404, { error: "File not found" });
      return true;
    }
    if (!stat.isFile()) {
      sendJson(res, 400, { error: "Path is a directory, not a file" });
      return true;
    }
    const totalBytes = stat.size;
    let rawText: string;
    let truncatedByBytes = false;
    if (totalBytes <= maxReadBytes) {
      rawText = fs.readFileSync(abs, "utf8");
    } else {
      const fd = fs.openSync(abs, "r");
      try {
        const buf = Buffer.alloc(maxReadBytes);
        const bytesRead = fs.readSync(fd, buf, 0, maxReadBytes, 0);
        rawText = buf.subarray(0, bytesRead).toString("utf8");
        truncatedByBytes = bytesRead < totalBytes;
      } finally {
        fs.closeSync(fd);
      }
    }
    const truncated = truncatedByBytes || rawText.length > maxChars;
    const content = rawText.length > maxChars ? rawText.slice(0, maxChars) : rawText;
    sendJson(res, 200, { path: relPath, content, truncated, totalBytes });
    return true;
  }

  if (method === "POST" && pathname === "/api/file/save") {
    const body = await readJsonBody(req);
    const rel = String(body.path ?? "").trim();
    const content = typeof body.content === "string" ? body.content : null;
    if (!rel || content === null) {
      sendJson(res, 400, { error: "path and content are required" });
      return true;
    }
    const root = path.resolve(controller.config.workspaceRoot);
    let abs: string;
    try {
      abs = resolveSafePath(root, rel);
    } catch (err) {
      sendJson(res, 403, { error: (err as Error).message });
      return true;
    }
    if (abs === root) {
      sendJson(res, 400, { error: "Cannot overwrite workspace root directory" });
      return true;
    }
    try {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, "utf8");
      sendJson(res, 200, { ok: true, path: rel, bytes: Buffer.byteLength(content, "utf8") });
    } catch (err) {
      sendJson(res, 500, { error: (err as Error).message });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/open-explorer") {
    const body = await readJsonBody(req).catch(() => ({}));
    const requested =
      typeof (body as Record<string, unknown>).path === "string"
        ? String((body as Record<string, unknown>).path).trim()
        : "";
    if (requested.startsWith("\\\\") || requested.startsWith("//")) {
      sendJson(res, 403, { error: "UNC paths are not allowed" });
      return true;
    }
    let target = path.resolve(controller.config.workspaceRoot);
    if (requested) {
      try {
        target = resolveSafePath(controller.config.workspaceRoot, requested);
      } catch (err) {
        sendJson(res, 403, { error: (err as Error).message });
        return true;
      }
      if (!fs.existsSync(target)) {
        sendJson(res, 404, { error: "Target path not found" });
        return true;
      }
    }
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
    return true;
  }

  if (method === "GET" && pathname === "/api/git-changes") {
    const cwd = controller.config.workspaceRoot;
    try {
      const { stdout: out } = await runFile("git", ["-c", "core.quotepath=false", "status", "-s"], {
        cwd, encoding: "utf8", timeout: 4000, windowsHide: true,
      });
      if (cwd !== controller.config.workspaceRoot) {
        sendJson(res, 409, { error: "Active workspace changed" });
        return true;
      }
      const files = out
        .split(/\r?\n/)
        .filter(Boolean)
        .map((ln) => {
          const indexCode = ln[0] ?? " ";
          const status = ln.slice(0, 2).trim() || "M";
          let filePath = ln.slice(3).trim();
          if ((status.startsWith("R") || status.startsWith("C")) && filePath.includes(" -> ")) {
            filePath = filePath.split(" -> ").pop()!.trim();
          }
          return { status, path: filePath, staged: indexCode !== " " && indexCode !== "?" };
        })
        .filter((f) => {
          if (f.staged) return true;
          const norm = f.path.replace(/\\/g, "/");
          return !(
            norm === ".dancoder" ||
            norm.startsWith(".dancoder/") ||
            norm.includes("/__pycache__/") ||
            norm.startsWith("__pycache__/") ||
            norm.startsWith(".pytest_cache/") ||
            norm.endsWith(".pyc")
          );
        })
        .map(({ status, path: filePath }) => ({ status, path: filePath }));
      sendJson(res, 200, { isGitRepo: true, files });
    } catch {
      if (cwd !== controller.config.workspaceRoot) sendJson(res, 409, { error: "Active workspace changed" });
      else sendJson(res, 200, { isGitRepo: false, files: [] });
    }
    return true;
  }

  if (method === "GET" && (pathname.startsWith("/api/preview") || pathname.startsWith("/workspace-preview"))) {
    try {
      const isTokenizedAssetRoute = pathname.startsWith("/workspace-preview");
      const prefix = isTokenizedAssetRoute ? "/workspace-preview" : "/api/preview";
      let rel = decodeURIComponent(pathname.slice(prefix.length)).replace(/^\/+/, "");
      const corsHeaders: Record<string, string> = {};
      if (isTokenizedAssetRoute && ctx.previewToken) {
        const slashIdx = rel.indexOf("/");
        const providedToken = slashIdx >= 0 ? rel.slice(0, slashIdx) : rel;
        if (!providedToken || !safePreviewTokenEquals(providedToken, ctx.previewToken)) {
          res.writeHead(401, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Unauthorized preview asset request");
          return true;
        }
        rel = slashIdx >= 0 ? rel.slice(slashIdx + 1) : "";
        corsHeaders["Access-Control-Allow-Origin"] = "*";
        corsHeaders["Cross-Origin-Resource-Policy"] = "cross-origin";
      }
      if (!rel) rel = "index.html";
      let abs = resolveSafePath(controller.config.workspaceRoot, rel);
      if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
        abs = path.join(abs, "index.html");
      }
      if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", ...corsHeaders });
        res.end(`Preview file not found: ${rel}`);
        return true;
      }
      const ext = path.extname(abs).toLowerCase();
      if (ext === ".html" || ext === ".htm") {
        let html = fs.readFileSync(abs, "utf8");
        const relDir = path.posix.dirname(rel.replace(/\\/g, "/"));
        const assetPrefix = ctx.previewToken ? `/workspace-preview/${ctx.previewToken}` : prefix;
        const baseDirUrl =
          relDir && relDir !== "."
            ? `${assetPrefix}/${relDir.split("/").map(encodeURIComponent).join("/")}/`
            : `${assetPrefix}/`;
        // Rewrite Vite/SPA root-relative asset URLs (/assets/...) to the tokenized preview directory
        html = html.replace(
          /\b(src|href)=["']\/((?:assets|static|images|img|css|js|fonts)\/[^"']+)["']/gi,
          `$1="${baseDirUrl}$2"`,
        );
        // Inject <base> + safe in-memory Storage shim for opaque-origin sandboxed iframes
        const baseTag = /<base\b/i.test(html) ? "" : `<base href="${baseDirUrl}">`;
        const storageShim = `<script>(function(){var mk=function(){var m={};return{get length(){return Object.keys(m).length},key:function(i){return Object.keys(m)[i]||null},getItem:function(k){return Object.prototype.hasOwnProperty.call(m,k)?m[k]:null},setItem:function(k,v){m[String(k)]=String(v)},removeItem:function(k){delete m[String(k)]},clear:function(){m={}}}};try{void window.localStorage}catch(e){try{Object.defineProperty(window,"localStorage",{value:mk()})}catch(_){}}try{void window.sessionStorage}catch(e){try{Object.defineProperty(window,"sessionStorage",{value:mk()})}catch(_){}}})();</script>`;
        const injected = `${baseTag}${storageShim}`;
        html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => `${m}${injected}`) : `${injected}${html}`;
        res.writeHead(200, { "Content-Type": PREVIEW_MIME_MAP[ext], "Cache-Control": "no-store", ...corsHeaders });
        res.end(html);
        return true;
      }
      res.writeHead(200, {
        "Content-Type": PREVIEW_MIME_MAP[ext] ?? "application/octet-stream",
        "Cache-Control": "no-store",
        ...corsHeaders,
      });
      const stream = fs.createReadStream(abs);
      stream.on("error", () => {
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        }
        try { res.end(); } catch { /* ignore */ }
      });
      stream.pipe(res);
    } catch (err) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end((err as Error).message);
    }
    return true;
  }

  if (method === "GET" && pathname === "/api/git-diff") {
    const relPath = parsedUrl.searchParams.get("path") ?? "";
    const cwd = controller.config.workspaceRoot;
    let diff = "";
    let synthetic = false;
    if (diffWaiters.length >= 40) {
      sendJson(res, 503, { error: "Git diff queue full" });
      return true;
    }
    if (activeDiffs < 3) activeDiffs++;
    else {
      const acquired = await new Promise<boolean>(resolve => {
        const take = () => { res.off('close', cancel); resolve(true); };
        const cancel = () => {
          const i = diffWaiters.indexOf(take);
          if (i >= 0) diffWaiters.splice(i, 1);
          resolve(false);
        };
        diffWaiters.push(take);
        res.once('close', cancel);
      });
      if (!acquired) return true;
    }
    const request = new AbortController();
    const abort = () => request.abort();
    res.once('close', abort);
    try {
      if (res.destroyed) return true;
      if (cwd === controller.config.workspaceRoot) {
        const options = { cwd, signal: request.signal, timeout: 4000, maxBuffer: 1024 * 1024, windowsHide: true };
        const args = relPath ? ["diff", "--", relPath] : ["diff"];
        diff = (await runFile("git", args, options)).stdout;
        if (!diff.trim() && relPath && !res.destroyed && cwd === controller.config.workspaceRoot) {
          diff = (await runFile("git", ["diff", "--cached", "--", relPath], options)).stdout;
        }
      }
    } catch {
      diff = "";
    } finally {
      res.off('close', abort);
      const next = diffWaiters.shift();
      if (next) next();
      else activeDiffs--;
    }
    if (res.destroyed) return true;
    if (cwd !== controller.config.workspaceRoot) {
      sendJson(res, 409, { error: "Active workspace changed" });
      return true;
    }
    if (!diff.trim() && relPath) {
      try {
        const abs = resolveSafePath(cwd, relPath);
        if ((await fs.promises.stat(abs)).isFile()) {
          // UTF-8 needs at most three bytes per UTF-16 code unit, plus a boundary byte.
          const limit = 80_000;
          let raw = "";
          const stream = fs.createReadStream(abs, { encoding: "utf8", end: limit * 3 });
          for await (const chunk of stream) {
            raw += chunk;
            if (raw.length >= limit) break;
          }
          raw = raw.slice(0, limit);
          if (cwd !== controller.config.workspaceRoot) {
            sendJson(res, 409, { error: "Active workspace changed" });
            return true;
          }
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
    return true;
  }

  return false;
}
