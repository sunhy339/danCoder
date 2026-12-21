import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";

const DEFAULT_IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".arch",
  ".dancoder",
  ".next",
  "__pycache__",
  "target",
]);

const BINARY_EXTS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".tiff", ".psd",
  ".pdf", ".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar",
  ".exe", ".dll", ".so", ".dylib", ".bin", ".o", ".obj", ".a", ".lib", ".wasm",
  ".mp3", ".wav", ".ogg", ".flac", ".mp4", ".mov", ".avi", ".mkv", ".webm",
  ".ttf", ".otf", ".woff", ".woff2", ".eot",
  ".sqlite", ".sqlite3", ".db", ".class", ".jar", ".pyc", ".pyd", ".node",
]);

let cachedRgAvailable: boolean | null = null;

export function hasRipgrep(): boolean {
  if (cachedRgAvailable !== null) return cachedRgAvailable;
  try {
    execFileSync("rg", ["--version"], { stdio: "ignore", timeout: 2000, windowsHide: true });
    cachedRgAvailable = true;
  } catch {
    cachedRgAvailable = false;
  }
  return cachedRgAvailable;
}

export function globToRegExp(glob: string): RegExp {
  const normalized = glob.replace(/\\/g, "/");
  let re = "^";
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        i += 1;
        if (normalized[i + 1] === "/") {
          i += 1;
          re += "(?:.*/)?";
        } else {
          re += ".*";
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else if (".+^${}()|[]\\".includes(ch)) {
      re += "\\" + ch;
    } else {
      re += ch;
    }
  }
  re += "$";
  return new RegExp(re, "i");
}

interface GitignoreRule {
  negated: boolean;
  dirOnly: boolean;
  regex: RegExp;
}

export function loadGitignoreMatcher(rootDir: string): (relPath: string, isDir: boolean) => boolean {
  const gitignorePath = path.join(rootDir, ".gitignore");
  if (!fs.existsSync(gitignorePath)) return () => false;
  let raw = "";
  try {
    raw = fs.readFileSync(gitignorePath, "utf8");
  } catch {
    return () => false;
  }
  const rules: GitignoreRule[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const negated = trimmed.startsWith("!");
    let body = negated ? trimmed.slice(1).trim() : trimmed;
    if (!body) continue;
    const dirOnly = body.endsWith("/");
    if (dirOnly) body = body.slice(0, -1);
    const anchored = body.startsWith("/");
    if (anchored) body = body.slice(1);
    const hasSlash = body.includes("/");
    const pattern = anchored || hasSlash ? body : `**/${body}`;
    rules.push({ negated, dirOnly, regex: globToRegExp(pattern) });
  }
  if (rules.length === 0) return () => false;

  return (relPath: string, isDir: boolean): boolean => {
    const norm = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
    let ignored = false;
    for (const r of rules) {
      if (r.dirOnly && !isDir) {
        // Also ignore files nested under an ignored directory
        const parts = norm.split("/");
        let dirHit = false;
        for (let i = 1; i < parts.length; i++) {
          if (r.regex.test(parts.slice(0, i).join("/"))) {
            dirHit = true;
            break;
          }
        }
        if (dirHit) ignored = !r.negated;
        continue;
      }
      if (r.regex.test(norm)) {
        ignored = !r.negated;
      }
    }
    return ignored;
  };
}

function findNearestGitignoreRoot(startDir: string): string {
  let cur = path.resolve(startDir);
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(cur, ".gitignore")) || fs.existsSync(path.join(cur, ".git"))) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.resolve(startDir);
}

function walkFilesRespectingIgnore(dir: string, root: string, maxFiles = 6000): string[] {
  const ignoreRoot = findNearestGitignoreRoot(root);
  const isIgnored = loadGitignoreMatcher(ignoreRoot);
  const out: string[] = [];
  const walk = (cur: string) => {
    if (out.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (out.length >= maxFiles) break;
      const full = path.join(cur, ent.name);
      const rel = path.relative(root, full).replace(/\\/g, "/");
      const relFromIgnore = path.relative(ignoreRoot, full).replace(/\\/g, "/");
      if (ent.isDirectory()) {
        if (DEFAULT_IGNORED_DIRS.has(ent.name) || isIgnored(relFromIgnore, true)) continue;
        walk(full);
      } else if (ent.isFile()) {
        if (isIgnored(relFromIgnore, false)) continue;
        out.push(rel);
      }
    }
  };
  walk(dir);
  return out;
}

function runRgLines(
  args: string[],
  cwd: string,
  maxLines: number,
  abortSignal?: AbortSignal,
): Promise<{ lines: string[]; aborted: boolean; failed: boolean }> {
  return new Promise((resolve) => {
    if (abortSignal?.aborted) {
      resolve({ lines: [], aborted: true, failed: false });
      return;
    }
    const child = spawn("rg", args, { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const lines: string[] = [];
    let carry = "";
    let settled = false;

    const done = (aborted: boolean, failed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      abortSignal?.removeEventListener("abort", onAbort);
      resolve({ lines, aborted, failed });
    };

    const killChild = () => {
      try { child.kill(); } catch { /* ignore */ }
    };

    const onAbort = () => {
      killChild();
      done(true, false);
    };
    const timer = setTimeout(() => {
      killChild();
      done(false, lines.length === 0);
    }, 10_000);
    abortSignal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", (buf: Buffer) => {
      carry += buf.toString("utf8");
      const parts = carry.split(/\r?\n/);
      carry = parts.pop() ?? "";
      for (const ln of parts) {
        if (!ln) continue;
        lines.push(ln);
        if (lines.length >= maxLines) {
          killChild();
          done(false, false);
          return;
        }
      }
    });
    child.on("error", () => done(false, true));
    child.on("close", (code) => {
      if (carry.trim() && lines.length < maxLines) lines.push(carry.trim());
      // rg exit 0 = matches, 1 = no matches, 2 = error
      done(false, code !== null && code >= 2 && lines.length === 0);
    });
  });
}

export async function fastGlobFiles(opts: {
  searchRoot: string;
  pattern: string;
  maxResults?: number;
  abortSignal?: AbortSignal;
  forceFallback?: boolean;
}): Promise<{ files: string[]; engine: "rg" | "js"; aborted?: boolean }> {
  const maxResults = opts.maxResults ?? 200;
  if (!opts.forceFallback && hasRipgrep()) {
    const rgArgs = ["--files", "--hidden", "--no-require-git", "--color=never", "-g", "!.git/**", "-g", "!node_modules/**", "-g", "!.dancoder/**"];
    const res = await runRgLines(rgArgs, opts.searchRoot, Math.max(100_000, maxResults), opts.abortSignal);
    if (res.aborted) return { files: [], engine: "rg", aborted: true };
    if (!res.failed) {
      const regex = globToRegExp(opts.pattern);
      return {
        files: res.lines.map((f) => f.replace(/\\/g, "/")).filter((f) => regex.test(f)).slice(0, maxResults),
        engine: "rg",
      };
    }
  }
  const all = walkFilesRespectingIgnore(opts.searchRoot, opts.searchRoot);
  const regex = globToRegExp(opts.pattern);
  return { files: all.filter((f) => regex.test(f)).slice(0, maxResults), engine: "js" };
}

export async function fastGrepFiles(opts: {
  searchRoot: string;
  pattern: string;
  filePattern?: string;
  filesOnly?: boolean;
  contextLines?: number;
  caseSensitive?: boolean;
  maxMatches?: number;
  abortSignal?: AbortSignal;
  forceFallback?: boolean;
}): Promise<{ hits: string[]; fellBackToLiteral: boolean; engine: "rg" | "js"; aborted?: boolean }> {
  const maxMatches = opts.maxMatches ?? 100;
  const ctxLines = Math.max(0, Math.min(5, Math.floor(opts.contextLines ?? 0)));
  const flags = opts.caseSensitive ? "" : "i";
  let regex: RegExp;
  let fellBackToLiteral = false;
  try {
    regex = new RegExp(opts.pattern, flags);
  } catch {
    regex = new RegExp(opts.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
    fellBackToLiteral = true;
  }

  if (!opts.forceFallback && hasRipgrep()) {
    const rgArgs = ["--no-heading", "--no-require-git", "--color=never"];
    if (!opts.caseSensitive) rgArgs.push("-i");
    if (fellBackToLiteral) rgArgs.push("-F");
    if (opts.filesOnly) {
      rgArgs.push("-l");
    } else {
      rgArgs.push("--line-number");
      if (ctxLines > 0) rgArgs.push("-C", String(ctxLines));
    }
    const cleanFilePattern = opts.filePattern?.replace(/\\/g, "/").trim();
    if (cleanFilePattern && cleanFilePattern !== "*" && cleanFilePattern !== "**/*") {
      rgArgs.push("-g", cleanFilePattern);
    }
    rgArgs.push("--", opts.pattern);

    const lineCap = opts.filesOnly ? maxMatches : maxMatches * (ctxLines > 0 ? ctxLines * 2 + 2 : 1);
    const res = await runRgLines(rgArgs, opts.searchRoot, Math.min(400, lineCap), opts.abortSignal);
    if (res.aborted) return { hits: [], fellBackToLiteral, engine: "rg", aborted: true };
    if (!res.failed) {
      const normalized = opts.filesOnly
        ? res.lines.map((f) => f.replace(/\\/g, "/"))
        : res.lines.map((ln) => {
            const m = ln.match(/^(.+?):(\d+):(.*)$/);
            if (m) return `${m[1].replace(/\\/g, "/")}:${m[2]}: ${m[3].trim()}`;
            const cm = ln.match(/^(.+?)-(\d+)-(.*)$/);
            if (cm) return `${cm[1].replace(/\\/g, "/")}-${cm[2]}- ${cm[3].trim()}`;
            return ln;
          });
      return { hits: normalized.slice(0, Math.min(400, lineCap)), fellBackToLiteral, engine: "rg" };
    }
  }

  // .gitignore-aware JS fallback
  const files = walkFilesRespectingIgnore(opts.searchRoot, opts.searchRoot);
  const fileRegex = opts.filePattern ? globToRegExp(opts.filePattern) : null;
  const hits: string[] = [];
  for (const rel of files) {
    if (opts.abortSignal?.aborted) return { hits: [], fellBackToLiteral, engine: "js", aborted: true };
    if (fileRegex && !fileRegex.test(rel)) continue;
    if (BINARY_EXTS.has(path.extname(rel).toLowerCase())) continue;
    const abs = path.join(opts.searchRoot, rel);
    try {
      const stat = fs.statSync(abs);
      if (stat.size > 512 * 1024) continue;
      const buf = fs.readFileSync(abs);
      let isBin = false;
      const sample = Math.min(buf.length, 4096);
      for (let k = 0; k < sample; k++) if (buf[k] === 0) { isBin = true; break; }
      if (isBin) continue;
      const lines = buf.toString("utf8").split(/\r?\n/);
      if (opts.filesOnly) {
        if (lines.some((ln) => regex.test(ln))) {
          hits.push(rel);
          if (hits.length >= maxMatches) break;
        }
        continue;
      }
      for (let i = 0; i < lines.length; i++) {
        if (!regex.test(lines[i]!)) continue;
        const from = Math.max(0, i - ctxLines);
        const to = Math.min(lines.length - 1, i + ctxLines);
        for (let j = from; j <= to; j++) {
          const sep = j === i ? ":" : "-";
          hits.push(`${rel}:${j + 1}${sep} ${lines[j]!.trim()}`);
        }
        if (ctxLines > 0) hits.push("--");
        if (hits.length >= maxMatches * (ctxLines > 0 ? 3 : 1)) break;
      }
    } catch {
      // ignore unreadable file
    }
    if (hits.length >= maxMatches * (ctxLines > 0 ? 3 : 1)) break;
  }
  return { hits, fellBackToLiteral, engine: "js" };
}
