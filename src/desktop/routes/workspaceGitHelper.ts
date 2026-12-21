import fs from "node:fs";
import path from "node:path";

export interface WorkspaceGitInfo {
  gitBranch: string;
  isWorktree: boolean;
}

const CACHE_TTL_MS = 8_000;
const gitInfoCache = new Map<string, { info: WorkspaceGitInfo; at: number }>();

function parseHeadContent(raw: string): string {
  const line = raw.trim();
  if (!line) return "";
  if (line.startsWith("ref:")) {
    const ref = line.slice(4).trim();
    const prefix = "refs/heads/";
    return ref.startsWith(prefix) ? ref.slice(prefix.length) : ref;
  }
  return line.slice(0, 7);
}

function probeGitDir(startDir: string): WorkspaceGitInfo {
  let dir = path.resolve(startDir);
  for (let depth = 0; depth < 5; depth += 1) {
    const dotGit = path.join(dir, ".git");
    try {
      const stat = fs.statSync(dotGit);
      if (stat.isDirectory()) {
        const head = fs.readFileSync(path.join(dotGit, "HEAD"), "utf8");
        return { gitBranch: parseHeadContent(head), isWorktree: false };
      }
      if (stat.isFile()) {
        const pointer = fs.readFileSync(dotGit, "utf8").trim();
        const match = /^gitdir:\s*(.+)$/i.exec(pointer);
        if (match?.[1]) {
          const gitDir = path.resolve(dir, match[1].trim());
          const head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8");
          const isWt = /[\\/]\.git[\\/]worktrees[\\/]/i.test(gitDir);
          return { gitBranch: parseHeadContent(head), isWorktree: isWt };
        }
      }
    } catch {
      // walk up
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return { gitBranch: "", isWorktree: false };
}

export function readWorkspaceGitInfo(wsPath: string): WorkspaceGitInfo {
  const key = path.resolve(wsPath).toLowerCase();
  const cached = gitInfoCache.get(key);
  const now = Date.now();
  if (cached && now - cached.at < CACHE_TTL_MS) return cached.info;
  const info = probeGitDir(wsPath);
  gitInfoCache.set(key, { info, at: now });
  return info;
}

export function clearWorkspaceGitCache(wsPath?: string): void {
  if (!wsPath) {
    gitInfoCache.clear();
    return;
  }
  gitInfoCache.delete(path.resolve(wsPath).toLowerCase());
}

export function readSessionEngineTag(sessionsRoot: string, sessionId: string): string | undefined {
  try {
    const raw = fs.readFileSync(path.join(sessionsRoot, sessionId, "engine.txt"), "utf8").trim();
    return raw || undefined;
  } catch {
    return undefined;
  }
}

export function writeSessionEngineTag(sessionDir: string, engineId: string): void {
  try {
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(sessionDir, "engine.txt"), `${engineId.trim()}\n`, "utf8");
  } catch {
    // non-fatal
  }
}
