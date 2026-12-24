import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { initWorkspaceGitRepo } from "../workflow/integrationWorktree.js";
import { isSubagentWorktreeCleanAndMerged } from "./subagentLifecycle.js";
import type { SubagentRecord } from "./subagentRunner.js";
import type { SubagentSummaryItem } from "./subagentPersistence.js";

export interface SubagentWorktreeDiff {
  available: boolean;
  merged?: boolean;
  branchName?: string;
  worktreePath?: string;
  changedFiles: Array<{ path: string; status: string }>;
  diff: string;
  hasChanges: boolean;
  error?: string;
}

export interface SubagentWorktreeMergeResult {
  ok: boolean;
  commitHash?: string;
  mergedFiles?: string[];
  conflicts?: string[];
  cleaned?: boolean;
  message?: string;
  error?: string;
}

export function runGitSync(args: string[], cwd: string): { ok: boolean; out: string } {
  try {
    const out = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    return { ok: true, out: args[0] === "status" ? out.replace(/[\r\n]+$/, "") : out.trim() };
  } catch (err) {
    const stderr = (err as { stderr?: string }).stderr ?? (err as Error).message;
    return { ok: false, out: String(stderr).trim() };
  }
}

const IGNORED_WORKTREE_JUNK_RE =
  /(?:^|\/)(?:__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.dancoder|node_modules|\.DS_Store)(?:\/|$)|\.py[cod]$/i;

export function isIgnoredWorktreeJunkPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  return !norm || IGNORED_WORKTREE_JUNK_RE.test(norm);
}

/**
 * Detects uncommitted non-junk files in the main workspace that a `use_worktree=true`
 * subagent expects to read (explicitly referenced by filename/path in `taskText`, or
 * shared contract docs such as `*_CONTRACT.md` / `contract.md`). Because git worktrees
 * branch from HEAD, uncommitted files on the main branch are invisible inside worktrees.
 */
export function findUncommittedReferencedFiles(workspaceRoot: string, taskText: string): string[] {
  const st = runGitSync(["status", "--porcelain", "-uall"], workspaceRoot);
  if (!st.ok || !st.out.trim()) return [];
  const lowerTask = (taskText || "").toLowerCase();
  const hits: string[] = [];
  for (const line of st.out.split(/\r?\n/)) {
    if (line.length < 4) continue;
    const rawPath = line.slice(3).trim().replace(/^"(.*)"$/, "$1");
    const filePath = rawPath.includes(" -> ") ? rawPath.split(" -> ").pop()!.trim() : rawPath;
    if (!filePath || isIgnoredWorktreeJunkPath(filePath)) continue;
    const norm = filePath.replace(/\\/g, "/");
    const base = path.posix.basename(norm);
    const isContractDoc = /(?:^|[_-])contract(?:\.[a-z0-9]+)?$/i.test(base);
    const isReferenced =
      lowerTask.includes(norm.toLowerCase()) ||
      (base.length >= 5 && lowerTask.includes(base.toLowerCase()));
    if (isContractDoc || isReferenced) {
      hits.push(norm);
    }
  }
  return [...new Set(hits)];
}

export function checkWorktreeContractSync(workspaceRoot: string, taskText: string): string | null {
  const missing = findUncommittedReferencedFiles(workspaceRoot, taskText);
  if (missing.length === 0) return null;
  return (
    `Cannot spawn isolated worktree yet: main workspace has uncommitted shared/referenced file(s) [${missing.join(", ")}] ` +
    `that worktrees branched from HEAD will NOT see. Commit them on the current branch first ` +
    `(e.g. git add ${missing.join(" ")} && git commit -m "chore: commit shared contract"), then call delegate_subagent(use_worktree=true).`
  );
}

export function createSubagentWorktree(
  workspaceRoot: string,
  agentId: string,
): { worktreePath: string; branchName: string } | { error: string } {
  if (!runGitSync(["rev-parse", "HEAD"], workspaceRoot).ok) {
    const init = initWorkspaceGitRepo(workspaceRoot);
    if (!init.ok) {
      return { error: init.error || "Current workspace is not a Git repository; cannot create git worktree." };
    }
  }
  const repoHash = crypto.createHash("sha1").update(path.resolve(workspaceRoot).toLowerCase()).digest("hex").slice(0, 10);
  const worktreesDir = path.join(os.homedir(), ".dancoder", "worktrees", repoHash);
  fs.mkdirSync(worktreesDir, { recursive: true });
  let slug = agentId;
  let worktreePath = path.join(worktreesDir, slug);
  let branchName = `dancoder-sub-${slug}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const branchExists = runGitSync(["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`], workspaceRoot).ok;
    if (!branchExists && !fs.existsSync(worktreePath)) break;
    slug = `${agentId}-${crypto.randomBytes(2).toString("hex")}`;
    worktreePath = path.join(worktreesDir, slug);
    branchName = `dancoder-sub-${slug}`;
  }

  const res = runGitSync(["worktree", "add", "-b", branchName, worktreePath], workspaceRoot);
  if (!res.ok) return { error: `git worktree add failed: ${res.out}` };
  return { worktreePath, branchName };
}

export function safeRemoveSubagentWorktree(worktreePath: string, root: string): boolean {
  const rmRes = runGitSync(["worktree", "remove", "--force", worktreePath], root);
  if (!rmRes.ok && fs.existsSync(worktreePath)) {
    try {
      fs.rmSync(worktreePath, { recursive: true, force: true });
    } catch {
      // best-effort fallback on Windows file locks
    }
  }
  runGitSync(["worktree", "prune"], root);
  return !fs.existsSync(worktreePath);
}

export function resolveSubagentWorktreeTarget(params: {
  id: string;
  workspaceRoot: string;
  agents: ReadonlyMap<string, SubagentRecord>;
  loadPersistedSummaries: () => SubagentSummaryItem[];
}): { rec?: SubagentRecord; worktreePath?: string; branchName?: string; merged?: boolean } {
  const rec = params.agents.get(params.id);
  if (rec) return { rec, worktreePath: rec.worktreePath, branchName: rec.branchName, merged: rec.worktreeMerged };
  const persisted = params.loadPersistedSummaries().find((s) => s.id === params.id);
  if (persisted?.branchName) {
    const repoHash = crypto.createHash("sha1").update(path.resolve(params.workspaceRoot).toLowerCase()).digest("hex").slice(0, 10);
    const primary = path.join(os.homedir(), ".dancoder", "worktrees", repoHash, params.id);
    const legacy = path.join(params.workspaceRoot, ".dancoder", "worktrees", params.id);
    const hit = fs.existsSync(primary) ? primary : fs.existsSync(legacy) ? legacy : undefined;
    return { worktreePath: hit, branchName: persisted.branchName };
  }
  return {};
}

export function getSubagentWorktreeDiff(params: {
  id: string;
  workspaceRoot: string;
  agents: ReadonlyMap<string, SubagentRecord>;
  loadPersistedSummaries: () => SubagentSummaryItem[];
}): SubagentWorktreeDiff {
  const { worktreePath, branchName, merged } = resolveSubagentWorktreeTarget(params);
  if (!worktreePath || !fs.existsSync(worktreePath)) {
    return {
      available: false,
      merged,
      branchName,
      changedFiles: [],
      diff: "",
      hasChanges: false,
      error: merged ? "该子代理 Worktree 已合入主分支并清理。" : "该子代理没有活跃的 Git Worktree。",
    };
  }

  const root = params.workspaceRoot;
  const fileMap = new Map<string, string>();
  const diffChunks: string[] = [];

  if (branchName) {
    const committedNames = runGitSync(["diff", "--name-status", `HEAD...${branchName}`], root);
    if (committedNames.ok && committedNames.out) {
      for (const line of committedNames.out.split(/\r?\n/)) {
        const m = line.match(/^([A-Z?]+)\t(.+)$/);
        if (m) fileMap.set(m[2]!.trim(), m[1]!.trim());
      }
    }
    const committedDiff = runGitSync(["diff", `HEAD...${branchName}`], root);
    if (committedDiff.ok && committedDiff.out) diffChunks.push(committedDiff.out);
  }

  const wtStatus = runGitSync(["status", "--porcelain", "-uall"], worktreePath);
  const untrackedFiles: string[] = [];
  if (wtStatus.ok && wtStatus.out) {
    for (const line of wtStatus.out.split(/\r?\n/)) {
      if (line.length < 4) continue;
      const code = line.slice(0, 2).trim() || "M";
      const filePath = line.slice(3).trim().replace(/^"(.*)"$/, "$1");
      if (!filePath || isIgnoredWorktreeJunkPath(filePath)) continue;
      fileMap.set(filePath, code === "??" ? "A" : code);
      if (code === "??") untrackedFiles.push(filePath);
    }
  }

  const unstagedDiff = runGitSync(["diff", "HEAD"], worktreePath);
  if (unstagedDiff.ok && unstagedDiff.out) diffChunks.push(unstagedDiff.out);

  for (const relFile of untrackedFiles.slice(0, 20)) {
    const absFile = path.join(worktreePath, relFile);
    try {
      const stat = fs.statSync(absFile);
      if (!stat.isFile() || stat.size > 64 * 1024) continue;
      const raw = fs.readFileSync(absFile);
      if (raw.includes(0)) continue;
      const text = raw.toString("utf8").slice(0, 4000);
      const addedLines = text.split(/\r?\n/).map((l) => `+${l}`).join("\n");
      diffChunks.push(`diff --git a/${relFile} b/${relFile}\nnew file\n--- /dev/null\n+++ b/${relFile}\n@@ -0,0 +1 @@\n${addedLines}`);
    } catch {
      // ignore unreadable untracked files
    }
  }

  const changedFiles = [...fileMap.entries()].map(([p, status]) => ({ path: p, status }));
  const combinedDiff = diffChunks.join("\n\n");
  const cappedDiff =
    combinedDiff.length > 64_000 ? `${combinedDiff.slice(0, 64_000)}\n\n... (diff truncated at 64KB)` : combinedDiff;

  return {
    available: true,
    merged,
    branchName,
    worktreePath,
    changedFiles,
    diff: cappedDiff,
    hasChanges: changedFiles.length > 0 || cappedDiff.trim().length > 0,
  };
}

export function mergeSubagentWorktree(params: {
  id: string;
  workspaceRoot: string;
  agents: ReadonlyMap<string, SubagentRecord>;
  loadPersistedSummaries: () => SubagentSummaryItem[];
  persistIndex: () => void;
  options?: { cleanup?: boolean };
}): SubagentWorktreeMergeResult {
  const { rec, worktreePath, branchName } = resolveSubagentWorktreeTarget(params);
  if (rec?.status === "running") return { ok: false, error: "子代理仍在运行中，请等待其完成后再合流。" };
  if (!worktreePath || !branchName || !fs.existsSync(worktreePath)) {
    return { ok: false, error: "未找到可合流的活跃 Git Worktree。" };
  }

  const root = params.workspaceRoot;
  const shouldCleanup = params.options?.cleanup !== false;

  const wtStatus = runGitSync(["status", "--porcelain", "-uall"], worktreePath);
  if (wtStatus.ok && wtStatus.out.trim().length > 0) {
    const pathsToStage: string[] = [];
    for (const line of wtStatus.out.split(/\r?\n/)) {
      if (line.length < 4) continue;
      const rawPath = line.slice(3).trim().replace(/^"(.*)"$/, "$1");
      const filePath = rawPath.includes(" -> ") ? rawPath.split(" -> ").pop()!.trim() : rawPath;
      if (!filePath || isIgnoredWorktreeJunkPath(filePath)) continue;
      pathsToStage.push(filePath);
    }
    if (pathsToStage.length > 0) {
      const addRes = runGitSync(["add", "-A", "--", ...pathsToStage], worktreePath);
      if (!addRes.ok) return { ok: false, error: `Worktree git add 失败: ${addRes.out}` };
      const commitRes = runGitSync(
        ["-c", "user.name=DanCoder", "-c", "user.email=dancoder@local", "commit", "-m", `subagent(${params.id}): apply isolated worktree changes`],
        worktreePath,
      );
      if (!commitRes.ok && !/nothing to commit/i.test(commitRes.out)) {
        return { ok: false, error: `Worktree 自动提交失败: ${commitRes.out}` };
      }
    }
  }

  const aheadRes = runGitSync(["rev-list", "--count", `HEAD..${branchName}`], root);
  const aheadCount = aheadRes.ok ? Number.parseInt(aheadRes.out.trim(), 10) || 0 : 0;
  if (aheadCount === 0) {
    let cleaned = false;
    if (shouldCleanup) {
      cleaned = safeRemoveSubagentWorktree(worktreePath, root);
      runGitSync(["branch", "-D", branchName], root);
      if (rec) {
        if (cleaned) rec.worktreePath = undefined;
        rec.worktreeMerged = true;
        params.persistIndex();
      }
    }
    return { ok: true, mergedFiles: [], cleaned, message: "子代理分支无新增文件改动，无需合并。" };
  }

  const filesRes = runGitSync(["diff", "--name-only", `HEAD...${branchName}`], root);
  const mergedFiles = filesRes.ok ? filesRes.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
  const mergeRes = runGitSync(
    ["-c", "user.name=DanCoder", "-c", "user.email=dancoder@local", "merge", "--no-ff", "--no-edit", branchName],
    root,
  );
  if (!mergeRes.ok) {
    const conflictSet = new Set<string>();
    const unmerged = runGitSync(["diff", "--name-only", "--diff-filter=U"], root);
    if (unmerged.ok && unmerged.out) {
      for (const f of unmerged.out.split(/\r?\n/)) if (f.trim()) conflictSet.add(f.trim());
    }
    for (const line of mergeRes.out.split(/\r?\n/)) {
      const m = line.match(/CONFLICT\s*\([^)]+\):\s*Merge conflict in\s+(.+)$/i);
      if (m?.[1]) conflictSet.add(m[1].trim());
    }
    const conflicts = [...conflictSet];
    runGitSync(["merge", "--abort"], root);
    return {
      ok: false,
      conflicts,
      error:
        conflicts.length > 0
          ? `合流存在冲突（已安全回滚，主工作区未受损），冲突文件：${conflicts.join(", ")}`
          : `合流失败（主工作区未受损）：${mergeRes.out}`,
    };
  }

  const headRes = runGitSync(["rev-parse", "--short", "HEAD"], root);
  const commitHash = headRes.ok ? headRes.out.trim() : undefined;
  let cleaned = false;
  if (shouldCleanup) {
    cleaned = safeRemoveSubagentWorktree(worktreePath, root);
    runGitSync(["branch", "-d", branchName], root);
    if (rec) {
      if (cleaned) rec.worktreePath = undefined;
      rec.worktreeMerged = true;
      params.persistIndex();
    }
  } else if (rec) {
    rec.worktreeMerged = true;
    params.persistIndex();
  }

  return {
    ok: true,
    commitHash,
    mergedFiles,
    cleaned,
    message: `已将 ${branchName}（${mergedFiles.length} 个文件）合入当前分支${commitHash ? ` (${commitHash})` : ""}。`,
  };
}

export function discardSubagentWorktree(params: {
  id: string;
  workspaceRoot: string;
  agents: ReadonlyMap<string, SubagentRecord>;
  loadPersistedSummaries: () => SubagentSummaryItem[];
  persistIndex: () => void;
}): { ok: boolean; message?: string; error?: string } {
  const { rec, worktreePath, branchName } = resolveSubagentWorktreeTarget(params);
  if (rec?.status === "running") return { ok: false, error: "子代理仍在运行中，无法丢弃 Worktree。" };
  if (!worktreePath || !fs.existsSync(worktreePath)) return { ok: false, error: "未找到活跃的 Git Worktree。" };
  const cleaned = safeRemoveSubagentWorktree(worktreePath, params.workspaceRoot);
  if (branchName) runGitSync(["branch", "-D", branchName], params.workspaceRoot);
  if (rec && cleaned) {
    rec.worktreePath = undefined;
    params.persistIndex();
  }
  return { ok: true, message: `已丢弃并清理子代理 Worktree (${branchName ?? params.id})。` };
}

export function cleanupAllSubagentWorktrees(
  agents: ReadonlyMap<string, SubagentRecord>,
  workspaceRoot: string,
  persistIndex: () => void,
): string {
  const removed: string[] = [];
  for (const rec of agents.values()) {
    if (rec.worktreePath && fs.existsSync(rec.worktreePath)) {
      const cleaned = safeRemoveSubagentWorktree(rec.worktreePath, workspaceRoot);
      if (rec.branchName) runGitSync(["branch", "-D", rec.branchName], workspaceRoot);
      if (cleaned) {
        removed.push(`${rec.id} (${rec.branchName ?? rec.worktreePath})`);
        rec.worktreePath = undefined;
      }
    }
  }
  if (removed.length > 0) persistIndex();
  return removed.length > 0
    ? `Cleaned up ${removed.length} subagent worktree(s): ${removed.join(", ")}`
    : "No active subagent git worktrees to clean up.";
}

export function markSubagentBranchMerged(
  agents: ReadonlyMap<string, SubagentRecord>,
  workspaceRoot: string,
  branchName: string,
  persistIndex: (dir?: string) => void,
  cleanup = true,
): { marked: number; cleaned: number } {
  const target = branchName.trim();
  if (!target) return { marked: 0, cleaned: 0 };
  let marked = 0;
  let cleaned = 0;
  const touchedDirs = new Set<string | undefined>();

  for (const rec of agents.values()) {
    if (rec.branchName !== target) continue;
    rec.worktreeMerged = true;
    marked += 1;
    touchedDirs.add(rec.parentSessionDir);
    if (cleanup && rec.worktreePath && fs.existsSync(rec.worktreePath)) {
      if (safeRemoveSubagentWorktree(rec.worktreePath, workspaceRoot)) {
        runGitSync(["branch", "-D", target], workspaceRoot);
        rec.worktreePath = undefined;
        cleaned += 1;
      }
    }
  }

  for (const dir of touchedDirs) {
    persistIndex(dir);
  }
  return { marked, cleaned };
}

export function cleanupSafeSubagentWorktrees(
  agents: ReadonlyMap<string, SubagentRecord>,
  workspaceRoot: string,
  persistIndex: () => void,
): number {
  let count = 0;
  for (const rec of agents.values()) {
    if (rec.status === "running" || !rec.worktreePath || !fs.existsSync(rec.worktreePath)) continue;
    if (rec.worktreeMerged || isSubagentWorktreeCleanAndMerged(rec.worktreePath, rec.branchName, workspaceRoot)) {
      if (safeRemoveSubagentWorktree(rec.worktreePath, workspaceRoot)) {
        if (rec.branchName) runGitSync(["branch", "-D", rec.branchName], workspaceRoot);
        rec.worktreePath = undefined;
        rec.worktreeMerged = true;
        count += 1;
      }
    }
  }
  if (count > 0) persistIndex();
  return count;
}

/**
 * Safely prunes stale, clean/already-merged orphan worktrees under
 * `~/.dancoder/worktrees/<repoHash>/` older than `maxAgeDays` (never touches active
 * or dirty/unmerged worktrees with uncommitted or unmerged commits).
 */
export function pruneStaleOrphanWorktrees(
  workspaceRoot: string,
  options?: { maxAgeDays?: number; activePaths?: ReadonlySet<string>; nowMs?: number },
): number {
  const repoHash = crypto.createHash("sha1").update(path.resolve(workspaceRoot).toLowerCase()).digest("hex").slice(0, 10);
  const worktreesDir = path.join(os.homedir(), ".dancoder", "worktrees", repoHash);
  if (!fs.existsSync(worktreesDir)) return 0;

  const maxAgeMs = Math.max(0, options?.maxAgeDays ?? 7) * 24 * 60 * 60 * 1000;
  const now = options?.nowMs ?? Date.now();
  const active = new Set([...(options?.activePaths ?? [])].map((p) => path.resolve(p).toLowerCase()));
  let pruned = 0;

  for (const entry of fs.readdirSync(worktreesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const wtPath = path.join(worktreesDir, entry.name);
    if (active.has(path.resolve(wtPath).toLowerCase())) continue;
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(wtPath).mtimeMs;
    } catch {
      continue;
    }
    if (now - mtimeMs < maxAgeMs) continue;

    const branchRes = runGitSync(["rev-parse", "--abbrev-ref", "HEAD"], wtPath);
    const branchName = branchRes.ok && branchRes.out && branchRes.out !== "HEAD" ? branchRes.out : undefined;
    if (!isSubagentWorktreeCleanAndMerged(wtPath, branchName, workspaceRoot)) continue;

    if (safeRemoveSubagentWorktree(wtPath, workspaceRoot)) {
      if (branchName && branchName.startsWith("dancoder-sub-")) {
        runGitSync(["branch", "-d", branchName], workspaceRoot);
      }
      pruned += 1;
    }
  }
  return pruned;
}
