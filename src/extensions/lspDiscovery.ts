import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { LspServerConfig } from "../contracts/types.js";

export interface ResolvedLspLaunch {
  command: string;
  args: string[];
  available: boolean;
  source: "local" | "venv" | "path" | "missing";
}

const FALLBACK_CANDIDATES: Record<string, Array<{ command: string; args: string[] }>> = {
  python: [
    { command: "basedpyright-langserver", args: ["--stdio"] },
    { command: "pyright-langserver", args: ["--stdio"] },
    { command: "pylsp", args: [] },
  ],
  csharp: [
    { command: "csharp-ls", args: [] },
    { command: "omnisharp", args: ["--languageserver"] },
  ],
};

const pathProbeCache = new Map<string, boolean>();

function isCommandInPath(cmd: string): boolean {
  const key = cmd.toLowerCase();
  if (pathProbeCache.has(key)) return pathProbeCache.get(key)!;
  if (path.isAbsolute(cmd)) {
    const exists = fs.existsSync(cmd);
    pathProbeCache.set(key, exists);
    return exists;
  }
  try {
    execFileSync(process.platform === "win32" ? "where" : "which", [cmd], {
      stdio: "ignore",
      timeout: 2000,
      windowsHide: true,
    });
    pathProbeCache.set(key, true);
    return true;
  } catch {
    pathProbeCache.set(key, false);
    return false;
  }
}

function findLocalCandidate(workspaceRoot: string, cmd: string): { resolved: string; source: "local" | "venv" } | null {
  const win = process.platform === "win32";
  const nodeBin = path.join(workspaceRoot, "node_modules", ".bin", win ? `${cmd}.cmd` : cmd);
  if (fs.existsSync(nodeBin)) return { resolved: nodeBin, source: "local" };

  for (const venvDir of [".venv", "venv"]) {
    const sub = win ? "Scripts" : "bin";
    const candidates = win ? [`${cmd}.exe`, `${cmd}.cmd`, cmd] : [cmd];
    for (const c of candidates) {
      const p = path.join(workspaceRoot, venvDir, sub, c);
      if (fs.existsSync(p)) return { resolved: p, source: "venv" };
    }
  }
  return null;
}

/**
 * Resolves the best available LSP executable for a language config:
 * 1. Project-local `node_modules/.bin` or `.venv` / `venv`
 * 2. Configured command on global PATH
 * 3. Language fallback candidates (e.g. basedpyright -> pyright -> pylsp)
 */
export function resolveLspServerLaunch(config: LspServerConfig, workspaceRoot: string): ResolvedLspLaunch {
  const primary = { command: config.command, args: config.args ?? [] };
  const extras = FALLBACK_CANDIDATES[config.languageId.toLowerCase()] ?? [];
  const ordered = [primary, ...extras.filter((e) => e.command !== primary.command)];

  for (const cand of ordered) {
    const local = findLocalCandidate(workspaceRoot, cand.command);
    if (local) {
      return { command: local.resolved, args: cand.args, available: true, source: local.source };
    }
    if (isCommandInPath(cand.command)) {
      return { command: cand.command, args: cand.args, available: true, source: "path" };
    }
  }
  return { command: primary.command, args: primary.args, available: false, source: "missing" };
}

/**
 * Heavyweight JVM / Rust / C++ / C# language servers need longer cold-start initialization.
 */
export function getLspInitTimeoutMs(languageId: string): number {
  const lang = languageId.toLowerCase();
  if (lang === "java" || lang === "rust" || lang === "cpp" || lang === "csharp") {
    return 15_000;
  }
  return 8_000;
}

export class LspRestartPolicy {
  private failures = 0;
  private lastFailureAt = 0;
  constructor(
    private readonly maxFailures = 3,
    private readonly cooldownMs = 10_000,
  ) {}

  canAttempt(now = Date.now()): boolean {
    if (this.failures === 0) return true;
    if (this.failures >= this.maxFailures) return false;
    return now - this.lastFailureAt >= this.cooldownMs;
  }

  recordFailure(now = Date.now()): void {
    this.failures += 1;
    this.lastFailureAt = now;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.lastFailureAt = 0;
  }
}

export interface LspServerStatusEntry {
  languageId: string;
  command: string;
  resolvedCommand: string;
  available: boolean;
  source: "local" | "venv" | "path" | "missing";
  active: boolean;
  extensions: string[];
}

export function buildLspStatusReport(
  configs: readonly LspServerConfig[],
  workspaceRoot: string,
  activeLanguages: Set<string>,
  tsEngineReady: boolean,
): { tsEngineReady: boolean; servers: LspServerStatusEntry[] } {
  return {
    tsEngineReady,
    servers: configs.map((c) => {
      const resolved = resolveLspServerLaunch(c, workspaceRoot);
      return {
        languageId: c.languageId,
        command: c.command,
        resolvedCommand: resolved.command,
        available: resolved.available,
        source: resolved.source,
        active: activeLanguages.has(c.languageId),
        extensions: c.extensions,
      };
    }),
  };
}
