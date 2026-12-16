import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface WorkflowWorktreeHandle {
  worktreePath: string;
  branch: string;
  repoRoot: string;
}

export interface WorktreeFileChange {
  status: string;
  path: string;
  additions: number;
  deletions: number;
}

export interface WorktreeDiffSnapshot {
  worktreePath: string;
  branch: string;
  changedFiles: WorktreeFileChange[];
  diffStat: string;
  diffText: string;
  truncated: boolean;
}

const MAX_DIFF_BYTES = 120 * 1024;

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_COMMON_DIR;
  return env;
}

function runGit(cwd: string, args: string[], timeoutMs = 15_000, trimLeading = true): string {
  const out = execFileSync("git", args, {
    cwd,
    env: cleanGitEnv(),
    encoding: "utf8",
    timeout: timeoutMs,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  return trimLeading ? out.trim() : out.trimEnd();
}

export function isGitRepository(dir: string): boolean {
  try {
    return runGit(dir, ["rev-parse", "--is-inside-work-tree"], 3000) === "true";
  } catch {
    return false;
  }
}

function sanitizeSegment(raw: string): string {
  const slug = raw.replace(/[^a-zA-Z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 36);
  return slug && slug === raw ? slug : `${slug.slice(0, 22)}_${createHash('sha256').update(raw).digest('hex').slice(0, 12)}`;
}

/**
 * Creates an isolated git worktree under `.dancoder/worktrees/<runId>/<nodeId>`
 * on a dedicated branch so parallel coding agents never overwrite each other's files.
 */
export function createWorkflowWorktree(
  repoRoot: string,
  runId: string,
  nodeId: string,
): WorkflowWorktreeHandle | null {
  if (!isGitRepository(repoRoot)) return null;
  const runSlug = sanitizeSegment(runId);
  const nodeSlug = sanitizeSegment(nodeId);
  const branch = `dancoder-wf/${runSlug}-${nodeSlug}`;
  const worktreePath = path.join(repoRoot, ".dancoder", "worktrees", runSlug, nodeSlug);
  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });

  if (fs.existsSync(worktreePath)) {
    const common = (cwd: string) => {
      const rp = fs.realpathSync(path.resolve(cwd, runGit(cwd, ["rev-parse", "--git-common-dir"])));
      return process.platform === "win32" ? rp.toLowerCase() : rp;
    };
    if (fs.lstatSync(worktreePath).isSymbolicLink() ||
        !fs.statSync(path.join(worktreePath, '.git'), { throwIfNoEntry: false })?.isFile() ||
        common(worktreePath) !== common(repoRoot) ||
        runGit(worktreePath, ['branch', '--show-current']) !== branch) {
      throw new Error(`无法复用已有工作树，已保留原目录：${worktreePath}`);
    }
    return { worktreePath, branch, repoRoot };
  }

  runGit(repoRoot, ["worktree", "add", "-b", branch, worktreePath, "HEAD"], 25_000);
  return { worktreePath, branch, repoRoot };
}

/**
 * Inspects live git changes and unified diff inside a workspace or isolated worktree.
 */
export function inspectWorktreeDiff(worktreePath: string): WorktreeDiffSnapshot {
  if (!worktreePath || !fs.existsSync(worktreePath) || !isGitRepository(worktreePath)) {
    return {
      worktreePath,
      branch: "",
      changedFiles: [],
      diffStat: "",
      diffText: "",
      truncated: false,
    };
  }
  let branch = "";
  try {
    branch = runGit(worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"], 3000);
  } catch {
    branch = "";
  }

  const changedFiles: WorktreeFileChange[] = [];
  const numstatMap = new Map<string, { additions: number; deletions: number }>();
  try {
    const numstat = runGit(worktreePath, ["diff", "--numstat", "HEAD"], 8000);
    for (const line of numstat.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [addRaw, delRaw, ...rest] = line.split("\t");
      const filePath = rest.join("\t").trim();
      if (!filePath) continue;
      numstatMap.set(filePath, {
        additions: Number.parseInt(addRaw, 10) || 0,
        deletions: Number.parseInt(delRaw, 10) || 0,
      });
    }
  } catch {
    // ignore
  }

  try {
    const statusRaw = runGit(worktreePath, ["status", "--porcelain"], 6000, false);
    for (const line of statusRaw.split(/\r?\n/)) {
      if (line.length < 4) continue;
      const status = line.slice(0, 2).trim() || "M";
      const filePath = line.slice(3).trim();
      if (!filePath || filePath.startsWith(".dancoder/")) continue;
      const counts = numstatMap.get(filePath) ?? { additions: 0, deletions: 0 };
      changedFiles.push({ status, path: filePath, additions: counts.additions, deletions: counts.deletions });
    }
  } catch {
    // ignore
  }

  let diffStat = "";
  let diffText = "";
  let truncated = false;
  try {
    diffStat = runGit(worktreePath, ["diff", "--stat", "HEAD"], 8000);
    const rawDiff = runGit(worktreePath, ["diff", "HEAD"], 10_000);
    if (Buffer.byteLength(rawDiff, "utf8") > MAX_DIFF_BYTES) {
      diffText = rawDiff.slice(0, MAX_DIFF_BYTES) + "\n\n... [Diff truncated at 120KB] ...";
      truncated = true;
    } else {
      diffText = rawDiff;
    }
  } catch {
    // ignore
  }

  return { worktreePath, branch, changedFiles, diffStat, diffText, truncated };
}

/**
 * Merges a winning worktree branch (e.g. from multi-agent racing) back into the main repo branch.
 * Commits any uncommitted changes in the worktree first so the merge is atomic and auditable.
 */
export function mergeWorktreeBranch(
  repoRoot: string,
  worktreePath: string,
  branch: string,
): { ok: boolean; message: string } {
  if (!isGitRepository(repoRoot)) {
    return { ok: false, message: "当前工作区不是 Git 仓库，无法合并分支。" };
  }
  try {
    const mainDirty = runGit(repoRoot, ["status", "--porcelain"], 5000, false)
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0 && !l.includes(".dancoder/"));
    if (mainDirty.length > 0) {
      return { ok: false, message: `主工作区存在 ${mainDirty.length} 项未提交改动，已中止合并以防覆盖。` };
    }
    if (worktreePath && fs.existsSync(worktreePath)) {
      const dirty = runGit(worktreePath, ["status", "--porcelain"], 5000, false);
      if (dirty.trimEnd().length > 0) {
        runGit(worktreePath, ["add", "-A"], 8000);
        runGit(
          worktreePath,
          [
            "-c",
            "user.name=DanCoder",
            "-c",
            "user.email=dancoder@local",
            "commit",
            "-m",
            `chore(workflow): snapshot ${branch}`,
          ],
          10_000,
        );
      }
    }
    try {
      runGit(
        repoRoot,
        [
          "-c",
          "user.name=DanCoder",
          "-c",
          "user.email=dancoder@local",
          "merge",
          "--no-ff",
          branch,
          "-m",
          `Merge workflow branch ${branch}`,
        ],
        20_000,
      );
    } catch (mergeErr) {
      try {
        runGit(repoRoot, ["merge", "--abort"], 8000);
      } catch {
        // ignore if not in merge state
      }
      throw mergeErr;
    }
    return { ok: true, message: `已成功将分支 ${branch} 合并到当前主工作区。` };
  } catch (err) {
    return { ok: false, message: `合并分支 ${branch} 失败: ${(err as Error).message}` };
  }
}

export function removeWorkflowWorktree(
  repoRoot: string,
  worktreePath: string,
  branch?: string,
): { ok: boolean; message: string } {
  try {
    if (worktreePath && fs.existsSync(worktreePath)) {
      try {
        runGit(repoRoot, ["worktree", "remove", "--force", worktreePath], 15_000);
      } catch {
        // Fallback for locked/stale worktree directories on Windows
        fs.rmSync(worktreePath, { recursive: true, force: true });
      }
    }
    try {
      runGit(repoRoot, ["worktree", "prune"], 8000);
    } catch {
      // best-effort prune
    }
    if (branch) {
      try {
        runGit(repoRoot, ["branch", "-D", branch], 8000);
      } catch {
        // ignore if already deleted or checked out
      }
    }
    return { ok: true, message: "已清理临时 Worktree。" };
  } catch (err) {
    return { ok: false, message: `清理 Worktree 失败: ${(err as Error).message}` };
  }
}
