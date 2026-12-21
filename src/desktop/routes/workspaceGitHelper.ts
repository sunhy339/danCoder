import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { readCachedSessionEngineTag, setCachedSessionEngineTag } from "../../core/sessionListing.js";

export interface WorkspaceGitInfo {
  gitBranch: string;
  isWorktree: boolean;
}

export interface GitWorktreeItem {
  path: string;
  head: string;
  branch: string;
  isMain: boolean;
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
  return readCachedSessionEngineTag(sessionsRoot, sessionId);
}

export function writeSessionEngineTag(sessionDir: string, engineId: string): void {
  try {
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(sessionDir, "engine.txt"), `${engineId.trim()}\n`, "utf8");
    setCachedSessionEngineTag(path.dirname(sessionDir), path.basename(sessionDir), engineId);
  } catch {
    // non-fatal
  }
}

function normCmpPath(p: string): string {
  const r = path.resolve(p);
  return process.platform === "win32" ? r.toLowerCase() : r;
}

export function listGitWorktrees(cwd: string): { isGit: boolean; worktrees: GitWorktreeItem[] } {
  try {
    const out = execFileSync("git", ["worktree", "list", "--porcelain"], {
      cwd,
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
    const worktrees: GitWorktreeItem[] = [];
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
        else if (line.startsWith("branch ")) branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
      }
      if (wtPath) worktrees.push({ path: wtPath, head, branch: branch || "(detached)", isMain: idx === 0 });
    }
    return { isGit: true, worktrees };
  } catch {
    return { isGit: false, worktrees: [] };
  }
}

export function createGitWorktree(cwd: string, rawName: string): { ok: true; path: string; branch: string } | { ok: false; status: number; error: string } {
  const safeSlug = (rawName.trim() || `wt-${Date.now().toString(36).slice(-5)}`)
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!safeSlug) return { ok: false, status: 400, error: "无效的 worktree 名称" };
  try {
    execFileSync("git", ["rev-parse", "--verify", "HEAD"], { cwd, stdio: "ignore", timeout: 3000, windowsHide: true });
  } catch {
    return { ok: false, status: 400, error: "当前仓库尚无初始提交（HEAD 不存在），请先至少提交一次后再创建独立工作树。" };
  }
  try {
    const toplevel = path.resolve(
      execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8", timeout: 4000, windowsHide: true }).trim(),
    );
    const repoName = path.basename(toplevel);
    const wtBaseDir = path.join(path.dirname(toplevel), ".dancoder-worktrees");
    fs.mkdirSync(wtBaseDir, { recursive: true });
    const targetDir = path.join(wtBaseDir, `${repoName}-${safeSlug}`);
    const branchName = `dancoder/${safeSlug}`;
    execFileSync("git", ["worktree", "add", "-b", branchName, targetDir], { cwd: toplevel, encoding: "utf8", timeout: 15000, windowsHide: true });
    clearWorkspaceGitCache();
    return { ok: true, path: targetDir, branch: branchName };
  } catch (err) {
    return { ok: false, status: 500, error: (err as Error).message };
  }
}

export function removeGitWorktreeSafely(cwd: string, targetPath: string): { ok: true; removedPath: string } | { ok: false; status: number; error: string } {
  const resolvedTarget = path.resolve(targetPath);
  const { isGit, worktrees } = listGitWorktrees(cwd);
  if (!isGit) return { ok: false, status: 400, error: "当前目录不是 Git 仓库" };
  const match = worktrees.find((w) => normCmpPath(w.path) === normCmpPath(resolvedTarget));
  if (!match) return { ok: false, status: 400, error: "目标路径不属于当前仓库的已知 Worktree，已拒绝移除。" };
  if (match.isMain) return { ok: false, status: 400, error: "不能移除主工作树。" };
  try {
    execFileSync("git", ["worktree", "remove", "--force", match.path], { cwd, encoding: "utf8", timeout: 10000, windowsHide: true });
    try { execFileSync("git", ["worktree", "prune"], { cwd, stdio: "ignore", timeout: 5000, windowsHide: true }); } catch { /* ignore */ }
    if (match.branch.startsWith("dancoder/")) {
      try { execFileSync("git", ["branch", "-D", match.branch], { cwd, stdio: "ignore", timeout: 5000, windowsHide: true }); } catch { /* ignore */ }
    }
    clearWorkspaceGitCache();
    return { ok: true, removedPath: match.path };
  } catch (err) {
    return { ok: false, status: 500, error: (err as Error).message };
  }
}

export function mergeGitWorktreeIntoMain(cwd: string): { ok: true; mainPath: string; mergedBranch: string; targetBranch: string } | { ok: false; status: number; error: string } {
  const { isGit, worktrees } = listGitWorktrees(cwd);
  if (!isGit || worktrees.length < 2) return { ok: false, status: 400, error: "当前不在独立工作树中" };
  const current = worktrees.find((w) => normCmpPath(w.path) === normCmpPath(cwd));
  const main = worktrees.find((w) => w.isMain);
  if (!current || current.isMain || !main) return { ok: false, status: 400, error: "请先进入独立工作树后再合并回主分支" };
  if (!current.branch || current.branch === "(detached)") return { ok: false, status: 400, error: "当前工作树处于游离 HEAD 状态，无法合并" };
  try {
    const wtDirty = execFileSync("git", ["status", "--porcelain"], { cwd: current.path, encoding: "utf8", timeout: 5000, windowsHide: true }).trim();
    if (wtDirty) return { ok: false, status: 400, error: "当前独立工作树存在未提交改动，请先在右侧 Git 面板提交后再合并回主分支。" };
    const mainDirty = execFileSync("git", ["status", "--porcelain"], { cwd: main.path, encoding: "utf8", timeout: 5000, windowsHide: true }).trim();
    if (mainDirty) return { ok: false, status: 400, error: `主工作树（${main.branch}）存在未提交改动，请先提交或 Stash 后再合并。` };
    try {
      execFileSync("git", ["merge", "--no-edit", current.branch], { cwd: main.path, encoding: "utf8", timeout: 15000, windowsHide: true });
    } catch (mergeErr) {
      try { execFileSync("git", ["merge", "--abort"], { cwd: main.path, stdio: "ignore", timeout: 5000, windowsHide: true }); } catch { /* ignore */ }
      return { ok: false, status: 409, error: `合并存在冲突，已自动回滚保持主工作树干净：${(mergeErr as Error).message}` };
    }
    clearWorkspaceGitCache();
    return { ok: true, mainPath: main.path, mergedBranch: current.branch, targetBranch: main.branch };
  } catch (err) {
    return { ok: false, status: 500, error: (err as Error).message };
  }
}

export function discardGitFileSafely(cwd: string, rel: string): void {
  const statusOut = execFileSync("git", ["-c", "core.quotepath=false", "status", "--porcelain", "--", rel], {
    cwd, encoding: "utf8", windowsHide: true,
  });
  const firstLine = statusOut.split(/\r?\n/).find((l) => l.length >= 2) ?? "";
  const indexStatus = firstLine[0] ?? " ";
  const wtStatus = firstLine[1] ?? " ";

  const removeIfInside = () => {
    const abs = path.resolve(cwd, rel);
    const resolvedCwd = path.resolve(cwd);
    const inside = normCmpPath(abs).startsWith(normCmpPath(resolvedCwd) + path.sep);
    if (inside && fs.existsSync(abs)) fs.rmSync(abs, { recursive: true, force: true });
  };

  if (indexStatus === "?" && wtStatus === "?") {
    removeIfInside();
    return;
  }
  if (indexStatus === "A") {
    try { execFileSync("git", ["reset", "HEAD", "--", rel], { cwd, stdio: "ignore", windowsHide: true }); } catch { /* unborn HEAD */ }
    try { execFileSync("git", ["rm", "--cached", "-f", "--", rel], { cwd, stdio: "ignore", windowsHide: true }); } catch { /* ignore */ }
    removeIfInside();
    return;
  }
  if (indexStatus !== " ") {
    try { execFileSync("git", ["reset", "HEAD", "--", rel], { cwd, stdio: "ignore", windowsHide: true }); } catch { /* ignore */ }
  }
  execFileSync("git", ["checkout", "--", rel], { cwd, encoding: "utf8", windowsHide: true });
}
