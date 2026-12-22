import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { maskSensitiveText } from "./templateResolver.js";
import {
  computeWorktreeArtifactFingerprint,
  type WorktreeVerificationReport,
} from "./worktreeVerification.js";

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_COMMON_DIR;
  return env;
}

function runGit(
  cwd: string,
  args: string[],
  timeoutMs = 15_000,
  trimLeading = true,
): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync("git", args, {
      cwd,
      env: cleanGitEnv(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: timeoutMs,
      windowsHide: true,
    });
    return { ok: true, stdout: trimLeading ? stdout.trim() : stdout.trimEnd(), stderr: "" };
  } catch (err) {
    const e = err as { stdout?: Buffer | string; stderr?: Buffer | string; message?: string };
    return {
      ok: false,
      stdout: String(e.stdout ?? "").trim(),
      stderr: String(e.stderr ?? e.message ?? "").trim(),
    };
  }
}

function normalizeRealPath(p: string): string {
  let resolved = path.resolve(p);
  try {
    resolved = fs.realpathSync(resolved);
  } catch {
    // keep lexical path if missing
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function findBranchWorktreePath(repoRoot: string, branch: string): string | null {
  const listRes = runGit(repoRoot, ["worktree", "list", "--porcelain"], 10_000, false);
  if (!listRes.ok || !listRes.stdout) return null;

  const targetRef = `refs/heads/${branch}`;
  let currentPath: string | null = null;
  for (const rawLine of listRes.stdout.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line) {
      currentPath = null;
      continue;
    }
    if (line.startsWith("worktree ")) {
      currentPath = line.slice("worktree ".length).trim();
    } else if (line.startsWith("branch ") && currentPath) {
      if (line.slice("branch ".length).trim() === targetRef) {
        return currentPath;
      }
    }
  }
  return null;
}

/**
 * Locate any linked worktree checked out on `branch` and auto-commit uncommitted edits
 * so `git merge` never silently drops dirty working-tree changes.
 */
function snapshotDirtyBranchWorktree(repoRoot: string, branch: string): { ok: boolean; error?: string } {
  const repoKey = normalizeRealPath(repoRoot);
  const matchedPath = findBranchWorktreePath(repoRoot, branch);
  if (!matchedPath || !fs.existsSync(matchedPath)) return { ok: true };
  if (normalizeRealPath(matchedPath) === repoKey) return { ok: true };

  const stRes = runGit(matchedPath, ["status", "--porcelain"], 10_000, false);
  if (!stRes.ok || stRes.stdout.trimEnd().length === 0) return { ok: true };

  const addRes = runGit(matchedPath, ["add", "-A"], 15_000);
  if (!addRes.ok) {
    return { ok: false, error: `自动暂存分支 ${branch} 的未提交改动失败：${addRes.stderr}` };
  }
  const commitRes = runGit(
    matchedPath,
    [
      "-c",
      "user.name=DanCoder",
      "-c",
      "user.email=dancoder@local",
      "commit",
      "-m",
      `chore(worktree): snapshot uncommitted changes on ${branch}`,
    ],
    15_000,
  );
  if (!commitRes.ok && !/nothing to commit/i.test(`${commitRes.stdout}\n${commitRes.stderr}`)) {
    return { ok: false, error: `自动提交分支 ${branch} 的未提交改动失败：${commitRes.stderr || commitRes.stdout}` };
  }
  return { ok: true };
}

export interface RetryDecision {
  allowed: boolean;
  reason: string;
  redactedPrompt?: string;
}

/**
 * P0 Task 14: Opt-in, bounded (max 1 in v1) repair retry with redacted failure logs.
 * Never retries when disabled, stopped/aborted, or already at attempt limit.
 */
export function buildRedactedRetryPrompt(
  report: WorktreeVerificationReport,
  opts: { enabled?: boolean; attemptCount: number; maxAttempts?: number; aborted?: boolean },
): RetryDecision {
  if (opts.aborted) {
    return { allowed: false, reason: "任务已停止，不再触发自动打回重试" };
  }
  if (opts.enabled !== true) {
    return { allowed: false, reason: "自动打回默认关闭，等待用户确认后再修复" };
  }
  const limit = Math.min(1, Math.max(0, opts.maxAttempts ?? 1));
  if (opts.attemptCount >= limit) {
    return { allowed: false, reason: `已达到首版自动修复上限（${limit} 次），停止重试并等待用户处理` };
  }
  const failedChecks = report.checks.filter((c) => !c.passed);
  if (failedChecks.length === 0) {
    return { allowed: false, reason: "未检测到可修复的验收失败项" };
  }
  const details = failedChecks
    .map((c) => {
      const log = maskSensitiveText((c.stderrTail || c.stdoutTail || "无输出").slice(0, 600));
      return `- 检查项「${c.label}」退出码 ${c.exitCode}：\n${log}`;
    })
    .join("\n");
  return {
    allowed: true,
    reason: "允许执行 1 次受限自动修复",
    redactedPrompt:
      `上次工程验收未通过（成果指纹 #${report.artifactFingerprint}），请仅针对以下失败项在当前独立工作副本中修复，修复后请勿扩大写入范围：\n${details}`,
  };
}

export interface IntegrationMemberResult {
  branch: string;
  status: "merged" | "conflicted" | "skipped";
  conflictFiles: string[];
  message?: string;
}

export interface IntegrationCopyResult {
  ok: boolean;
  status: "ready_for_verification" | "conflicted" | "error";
  integrationId: string;
  integrationBranch: string;
  integrationPath: string;
  baseCommit: string;
  members: IntegrationMemberResult[];
  conflictFiles: string[];
  error?: string;
}

/**
 * P0 Task 15 (E08): Merge multiple member branches into a dedicated isolated Integration Copy
 * branched from baseCommit. Preserves conflict markers in the integration copy without touching
 * the user's main workspace.
 */
export function createIntegrationCopy(
  repoRoot: string,
  memberBranches: string[],
  opts?: { baseCommit?: string },
): IntegrationCopyResult {
  const id = `int-${Date.now().toString(36)}-${crypto.randomBytes(2).toString("hex")}`;
  const integrationBranch = `dancoder-int/${id}`;
  const integrationPath = path.join(repoRoot, ".dancoder", "worktrees", id);

  const headRes = runGit(repoRoot, ["rev-parse", "HEAD"]);
  const baseCommit = opts?.baseCommit?.trim() || (headRes.ok ? headRes.stdout : "");
  if (!baseCommit) {
    return {
      ok: false,
      status: "error",
      integrationId: id,
      integrationBranch,
      integrationPath,
      baseCommit: "",
      members: [],
      conflictFiles: [],
      error: "无法读取当前仓库基础提交（HEAD），请确认项目已初始化 Git",
    };
  }

  fs.mkdirSync(path.dirname(integrationPath), { recursive: true });
  const addRes = runGit(repoRoot, ["worktree", "add", "-b", integrationBranch, integrationPath, baseCommit]);
  if (!addRes.ok) {
    return {
      ok: false,
      status: "error",
      integrationId: id,
      integrationBranch,
      integrationPath,
      baseCommit,
      members: [],
      conflictFiles: [],
      error: `创建独立集成副本失败：${addRes.stderr}`,
    };
  }

  const members: IntegrationMemberResult[] = [];
  let hasConflict = false;
  let allConflicts: string[] = [];

  for (const rawBranch of memberBranches) {
    const branch = rawBranch.trim();
    if (!branch) continue;
    if (hasConflict) {
      members.push({ branch, status: "skipped", conflictFiles: [], message: "因前序合并存在冲突已暂停" });
      continue;
    }

    const snapRes = snapshotDirtyBranchWorktree(repoRoot, branch);
    if (!snapRes.ok) {
      hasConflict = true;
      members.push({ branch, status: "conflicted", conflictFiles: [], message: snapRes.error || "自动快照失败" });
      continue;
    }

    const mergeRes = runGit(integrationPath, [
      "-c",
      "user.name=DanCoder",
      "-c",
      "user.email=dancoder@local",
      "merge",
      "--no-ff",
      "--no-edit",
      branch,
    ]);
    if (mergeRes.ok) {
      members.push({ branch, status: "merged", conflictFiles: [] });
      continue;
    }

    // Preserve conflict state inside the isolated integration copy (do NOT abort or discard!)
    const conflictRes = runGit(integrationPath, ["diff", "--name-only", "--diff-filter=U"]);
    const conflictFiles = conflictRes.ok
      ? conflictRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
      : [];
    hasConflict = true;
    allConflicts = conflictFiles;
    members.push({
      branch,
      status: "conflicted",
      conflictFiles,
      message: conflictFiles.length > 0
        ? `检测到 ${conflictFiles.length} 个冲突文件，已在独立集成副本中保留双方修改，原项目未受影响`
        : mergeRes.stderr || "合并冲突",
    });
  }

  return {
    ok: !hasConflict,
    status: hasConflict ? "conflicted" : "ready_for_verification",
    integrationId: id,
    integrationBranch,
    integrationPath,
    baseCommit,
    members,
    conflictFiles: allConflicts,
  };
}

export interface SafeApplyResult {
  ok: boolean;
  code: number;
  reason?: "base_moved" | "workspace_dirty" | "merge_conflict" | "invalid_branch" | "no_changes" | "fingerprint_mismatch";
  expectedBaseCommit?: string;
  currentHead?: string;
  expectedFingerprint?: string;
  currentFingerprint?: string;
  dirtyFiles?: string[];
  mergedBranch?: string;
  error?: string;
}

/**
 * P0 Task 18 (E11): Safe Confirm-Apply into the user's main workspace.
 * Rechecks baseCommit, optional verified content fingerprint, and main workspace cleanliness
 * before merging; aborts cleanly on conflict and NEVER auto-pushes.
 */
export function safeApplyWorktreeBranch(input: {
  repoRoot: string;
  branch: string;
  expectedBaseCommit?: string;
  worktreePath?: string;
  expectedFingerprint?: string;
}): SafeApplyResult {
  const branch = input.branch.trim();
  if (!branch) {
    return { ok: false, code: 400, reason: "invalid_branch", error: "缺少待应用的分支名" };
  }

  if (input.expectedFingerprint && input.expectedFingerprint.trim()) {
    const verifyDir = input.worktreePath?.trim()
      ? path.resolve(input.worktreePath.trim())
      : findBranchWorktreePath(input.repoRoot, branch);
    if (!verifyDir || !fs.existsSync(verifyDir)) {
      return {
        ok: false,
        code: 409,
        reason: "fingerprint_mismatch",
        expectedFingerprint: input.expectedFingerprint.trim(),
        error: "无法定位待应用分支对应的工作副本以复核验收指纹，请重新验收。",
      };
    }
    const currentSnap = computeWorktreeArtifactFingerprint(verifyDir);
    if (currentSnap.fingerprint !== input.expectedFingerprint.trim()) {
      return {
        ok: false,
        code: 409,
        reason: "fingerprint_mismatch",
        expectedFingerprint: input.expectedFingerprint.trim(),
        currentFingerprint: currentSnap.fingerprint,
        error: `待应用工作副本在验收后发生了内容变化（期望 #${input.expectedFingerprint.trim()}，当前 #${currentSnap.fingerprint}），已拒绝应用，请重新验收。`,
      };
    }
  }

  // 1. Recheck base commit drift
  const headRes = runGit(input.repoRoot, ["rev-parse", "HEAD"]);
  const currentHead = headRes.ok ? headRes.stdout : "";
  if (input.expectedBaseCommit && currentHead && input.expectedBaseCommit.trim() !== currentHead) {
    return {
      ok: false,
      code: 409,
      reason: "base_moved",
      expectedBaseCommit: input.expectedBaseCommit.trim(),
      currentHead,
      error: "原项目基础版本已发生变化，已停止应用。请重新审查差异后再确认。",
    };
  }

  // 2. Recheck main workspace for local uncommitted changes (ignore .dancoder/)
  const statusRes = runGit(input.repoRoot, ["status", "--porcelain"], 15_000, false);
  const dirtyFiles = (statusRes.ok ? statusRes.stdout : "")
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0 && !l.includes(".dancoder/"))
    .map((l) => l.slice(3).trim().replace(/^"(.*)"$/, "$1"));

  if (dirtyFiles.length > 0) {
    return {
      ok: false,
      code: 409,
      reason: "workspace_dirty",
      dirtyFiles,
      currentHead,
      error: `原项目存在 ${dirtyFiles.length} 处未提交本地修改（${dirtyFiles.slice(0, 3).join("、")}），已拒绝覆盖，请先处理并重新审查。`,
    };
  }

  // 2.5 Auto-commit dirty changes in linked worktree checked out on `branch`, then verify ahead commits
  const snapRes = snapshotDirtyBranchWorktree(input.repoRoot, branch);
  if (!snapRes.ok) {
    return {
      ok: false,
      code: 409,
      reason: "merge_conflict",
      currentHead,
      error: snapRes.error || `无法自动快照分支 ${branch} 的工作副本改动`,
    };
  }

  const aheadRes = runGit(input.repoRoot, ["rev-list", "--count", `HEAD..${branch}`]);
  if (!aheadRes.ok) {
    return {
      ok: false,
      code: 400,
      reason: "invalid_branch",
      currentHead,
      error: `找不到待应用分支 ${branch}：${aheadRes.stderr}`,
    };
  }
  const aheadCount = Number.parseInt(aheadRes.stdout.trim(), 10) || 0;
  if (aheadCount === 0) {
    return {
      ok: false,
      code: 409,
      reason: "no_changes",
      currentHead,
      error: `分支 ${branch} 相对当前主分支没有任何新增提交或改动，已取消空合并。`,
    };
  }

  // 3. Perform merge; rollback cleanly if unexpected conflict happens
  const mergeRes = runGit(input.repoRoot, [
    "-c",
    "user.name=DanCoder",
    "-c",
    "user.email=dancoder@local",
    "merge",
    "--no-ff",
    "--no-edit",
    branch,
  ]);
  if (!mergeRes.ok) {
    runGit(input.repoRoot, ["merge", "--abort"]);
    return {
      ok: false,
      code: 409,
      reason: "merge_conflict",
      currentHead,
      error: `合并分支 ${branch} 时发生冲突，已自动回滚原项目目录：${mergeRes.stderr}`,
    };
  }

  return {
    ok: true,
    code: 200,
    currentHead,
    mergedBranch: branch,
  };
}

/**
 * Initialize a plain folder as a Git repository with an initial commit so isolated
 * worktrees ("独立工作副本") can be created immediately on user request.
 */
export function initWorkspaceGitRepo(repoRoot: string): { ok: boolean; headSha?: string; message?: string; error?: string } {
  const existingHead = runGit(repoRoot, ["rev-parse", "HEAD"]);
  if (existingHead.ok && existingHead.stdout) {
    return { ok: true, headSha: existingHead.stdout, message: "当前目录已是有效的 Git 工作区" };
  }

  const isRepo = runGit(repoRoot, ["rev-parse", "--is-inside-work-tree"]);
  if (!isRepo.ok) {
    const initRes = runGit(repoRoot, ["init"]);
    if (!initRes.ok) {
      return { ok: false, error: `初始化 Git 失败：${initRes.stderr}` };
    }
  }

  // Ensure local repo has author identity so initial commit never fails on fresh Windows machines
  if (!runGit(repoRoot, ["config", "user.name"]).ok) {
    runGit(repoRoot, ["config", "user.name", "DanCoder User"]);
  }
  if (!runGit(repoRoot, ["config", "user.email"]).ok) {
    runGit(repoRoot, ["config", "user.email", "user@dancoder.local"]);
  }

  runGit(repoRoot, ["add", "-A"]);
  const commitRes = runGit(repoRoot, ["commit", "--allow-empty", "-m", "chore: initial workspace snapshot"]);
  if (!commitRes.ok) {
    return { ok: false, error: `创建初始提交失败：${commitRes.stderr}` };
  }
  const headRes = runGit(repoRoot, ["rev-parse", "HEAD"]);
  return {
    ok: true,
    headSha: headRes.ok ? headRes.stdout : undefined,
    message: "已初始化 Git 工作区并创建初始快照，现在可以使用独立工作副本",
  };
}
