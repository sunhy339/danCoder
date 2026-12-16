import fs from "node:fs";
import path from "node:path";
import type { Readable } from "node:stream";

export interface SafeSpawnSpec {
  file: string;
  args: string[];
  windowsVerbatimArguments: boolean;
}

const CURATED_MCP_ENV_KEYS = [
  "PATH",
  "Path",
  "PATHEXT",
  "SYSTEMROOT",
  "SystemRoot",
  "COMSPEC",
  "ComSpec",
  "WINDIR",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "NODE_ENV",
  "NODE_OPTIONS",
  "NODE_PATH",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "SHELL",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "NODE_EXTRA_CA_CERTS",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "UV_CACHE_DIR",
  "PYTHONUTF8",
  "VIRTUAL_ENV",
];

/**
 * Build a minimal curated environment for external stdio MCP subprocesses so unrelated
 * host API keys / secrets do not leak into third-party MCP servers.
 */
export function buildCuratedMcpEnv(extraEnv?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of CURATED_MCP_ENV_KEYS) {
    const val = process.env[key];
    if (val !== undefined) env[key] = val;
  }
  if (extraEnv) {
    for (const [k, v] of Object.entries(extraEnv)) {
      env[k] = v;
    }
  }
  return env;
}

/**
 * Drain a child process stderr stream into a bounded ring buffer so the OS pipe (64KB on Windows)
 * can never fill up and deadlock the child process.
 */
export function attachBoundedStderr(stream: Readable | null | undefined, maxChars = 4096): () => string {
  let buf = "";
  if (stream) {
    stream.on("data", (chunk: Buffer | string) => {
      buf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (buf.length > maxChars) {
        buf = buf.slice(buf.length - maxChars);
      }
    });
    stream.on("error", () => {
      // ignore stream errors during shutdown
    });
  }
  return () => buf;
}

function tryResolveNpmCmdShim(cmdPath: string): string | null {
  try {
    if (!fs.existsSync(cmdPath) || !fs.statSync(cmdPath).isFile()) return null;
    const raw = fs.readFileSync(cmdPath, "utf8");
    // Standard npm/pnpm/yarn shim references "%dp0%\..\pkg\bin\cli.js" or "%~dp0\..."
    const m = /"%?(?:~?dp0)%?\\([^"\r\n]+\.(?:m?c?js))"/i.exec(raw);
    if (!m?.[1]) return null;
    const target = path.resolve(path.dirname(cmdPath), m[1]);
    return fs.existsSync(target) && fs.statSync(target).isFile() ? target : null;
  } catch {
    return null;
  }
}

function quoteCmdToken(token: string, isCommand: boolean): string {
  if (/[\r\n\0]/.test(token)) {
    throw new Error("Blocked unsafe control characters in Windows spawn argument.");
  }
  if (isCommand && /[&|<>^%!"]/.test(token)) {
    throw new Error(`Blocked unsafe shell metacharacters in Windows command: ${token}`);
  }
  if (!isCommand && /["%]/.test(token)) {
    throw new Error("Blocked unsafe quote/percent character in Windows cmd.exe argument.");
  }
  if (!token || /[\s&|<>^()!]/.test(token)) {
    return `"${token}"`;
  }
  return token;
}

/**
 * Build a safe cross-platform spawn specification:
 * - Direct exec on POSIX and for `.exe`/`.com` on Windows
 * - Direct `node` spawn for npm `.cmd` shims when resolvable
 * - Hardened `cmd.exe /d /s /c "..."` with `windowsVerbatimArguments: true` and metachar rejection otherwise
 */
export function buildSafeSpawnSpec(command: string, args: string[]): SafeSpawnSpec {
  if (process.platform !== "win32") {
    return { file: command, args, windowsVerbatimArguments: false };
  }
  for (const part of [command, ...args]) {
    if (/[\r\n\0]/.test(part)) {
      throw new Error("Blocked unsafe control characters in spawn arguments.");
    }
  }
  if (path.isAbsolute(command) && /\.(?:exe|com)$/i.test(command)) {
    return { file: command, args, windowsVerbatimArguments: false };
  }
  if (/\.(?:cmd)$/i.test(command) && path.isAbsolute(command)) {
    const resolvedJs = tryResolveNpmCmdShim(command);
    if (resolvedJs) {
      return { file: process.execPath, args: [resolvedJs, ...args], windowsVerbatimArguments: false };
    }
  }
  const cmdLine = [quoteCmdToken(command, true), ...args.map((a) => quoteCmdToken(a, false))].join(" ");
  return {
    file: process.env.ComSpec || "cmd.exe",
    args: ["/d", "/s", "/c", `"${cmdLine}"`],
    windowsVerbatimArguments: true,
  };
}
