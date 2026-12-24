import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  createIntegrationCopy,
  initWorkspaceGitRepo,
  inspectWorktreeDiff,
  InvalidRequiredFilePathError,
  mergeWorktreeBranch,
  removeWorkflowWorktree,
  runWorktreeVerification,
  safeApplyWorktreeBranch,
  type VerificationCommandSpec,
} from "../../workflow/index.js";
import { readJsonBody, sendJson, type RouteContext } from "./routeContext.js";

function normalizeCmpPath(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isWithinDir(candidate: string, baseDir: string): boolean {
  const c = normalizeCmpPath(candidate);
  const b = normalizeCmpPath(baseDir);
  return c === b || c.startsWith(b + path.sep);
}

function listRegisteredGitWorktrees(workspaceRoot: string): string[] {
  try {
    const out = execFileSync("git", ["worktree", "list", "--porcelain"], {
      cwd: workspaceRoot,
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    return out
      .split(/\r?\n/)
      .filter((ln) => ln.startsWith("worktree "))
      .map((ln) => path.resolve(ln.slice("worktree ".length).trim()))
      .filter(Boolean);
  } catch {
    return [];
  }
}

function resolveSafeWorktreePath(workspaceRoot: string, rawPath?: string | null): string | null {
  const normalizedRoot = path.resolve(workspaceRoot);
  if (!rawPath || !rawPath.trim()) return normalizedRoot;
  const resolved = path.resolve(normalizedRoot, rawPath.trim());
  if (isWithinDir(resolved, normalizedRoot)) {
    return resolved;
  }
  const managedWorktreesDir = path.join(os.homedir(), ".dancoder", "worktrees");
  if (isWithinDir(resolved, managedWorktreesDir) && normalizeCmpPath(resolved) !== normalizeCmpPath(managedWorktreesDir)) {
    return resolved;
  }
  const registered = listRegisteredGitWorktrees(normalizedRoot);
  if (registered.some((wt) => isWithinDir(resolved, wt))) {
    return resolved;
  }
  return null;
}

/**
 * Handles live workflow node worktree diff inspection, racing-branch merge,
 * and temporary worktree cleanup.
 */
export async function handleWorkflowWorktreeRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, pathname, parsedUrl, controller } = ctx;
  const workspaceRoot = controller.config.workspaceRoot;

  if (method === "GET" && pathname === "/api/workflow/worktree/diff") {
    const requestedPath = parsedUrl.searchParams.get("path");
    const targetDir = resolveSafeWorktreePath(workspaceRoot, requestedPath);
    if (!targetDir) {
      sendJson(res, 400, { ok: false, error: "Invalid or out-of-scope worktree path" });
      return true;
    }
    const snapshot = inspectWorktreeDiff(targetDir);
    sendJson(res, 200, { ok: true, ...snapshot });
    return true;
  }

  if (method === "POST" && pathname === "/api/workflow/worktree/verify") {
    const body = await readJsonBody(req);
    const worktreePath = resolveSafeWorktreePath(
      workspaceRoot,
      typeof body.worktreePath === "string" ? body.worktreePath : "",
    );
    if (!worktreePath) {
      sendJson(res, 400, { ok: false, error: "Invalid or out-of-scope worktree path" });
      return true;
    }
    const rawCommands = Array.isArray(body.commands) ? (body.commands as Array<Record<string, unknown>>) : [];
    const commands: VerificationCommandSpec[] = rawCommands
      .filter((c) => typeof c?.command === "string" && c.command.trim().length > 0)
      .map((c, idx) => ({
        id: typeof c.id === "string" ? c.id : `check_${idx + 1}`,
        label: typeof c.label === "string" && c.label.trim() ? c.label.trim() : String(c.command),
        command: String(c.command).trim(),
        timeoutMs: typeof c.timeoutMs === "number" ? c.timeoutMs : undefined,
      }));
    const requiredFiles = Array.isArray(body.requiredFiles)
      ? (body.requiredFiles as unknown[]).filter((f): f is string => typeof f === "string" && f.trim().length > 0)
      : undefined;
    try {
      const report = await runWorktreeVerification({
        worktreePath,
        commands,
        requiredFiles,
      });
      sendJson(res, 200, { ok: true, report });
    } catch (err) {
      if (err instanceof InvalidRequiredFilePathError) {
        sendJson(res, 400, { ok: false, error: err.message });
      } else {
        throw err;
      }
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/workflow/worktree/init-git") {
    const result = initWorkspaceGitRepo(workspaceRoot);
    sendJson(res, result.ok ? 200 : 400, result);
    return true;
  }

  if (method === "POST" && pathname === "/api/workflow/worktree/integrate") {
    const body = await readJsonBody(req);
    const rawBranches = Array.isArray(body.branches)
      ? body.branches
      : Array.isArray(body.memberBranches)
        ? body.memberBranches
        : [];
    const branches = (rawBranches as unknown[]).map((b) => String(b ?? "").trim()).filter(Boolean);
    if (branches.length === 0) {
      sendJson(res, 400, { ok: false, error: "请至少提供一个待集成的成员分支" });
      return true;
    }
    const baseCommit = typeof body.baseCommit === "string" ? body.baseCommit.trim() : undefined;
    const result = createIntegrationCopy(workspaceRoot, branches, { baseCommit });
    sendJson(res, result.status === "error" ? 400 : result.status === "conflicted" ? 409 : 200, result);
    return true;
  }

  if (method === "POST" && pathname === "/api/workflow/worktree/safe-apply") {
    const body = await readJsonBody(req);
    const branch = String(body.branch ?? "").trim();
    const expectedBaseCommit = typeof body.expectedBaseCommit === "string" ? body.expectedBaseCommit.trim() : undefined;
    const expectedFingerprint = typeof body.expectedFingerprint === "string" ? body.expectedFingerprint.trim() : undefined;
    const rawWt = typeof body.worktreePath === "string" ? body.worktreePath : "";
    const worktreePath = rawWt.trim() ? resolveSafeWorktreePath(workspaceRoot, rawWt) : undefined;
    if (rawWt.trim() && !worktreePath) {
      sendJson(res, 400, { ok: false, error: "Invalid or out-of-scope worktree path" });
      return true;
    }
    const shouldCleanup = body.cleanup !== false;
    const sourceBranches = Array.isArray(body.sourceBranches)
      ? (body.sourceBranches as unknown[]).map((b) => String(b ?? "").trim()).filter(Boolean)
      : [];
    const result = safeApplyWorktreeBranch({
      repoRoot: workspaceRoot,
      branch,
      expectedBaseCommit,
      worktreePath: worktreePath ?? undefined,
      expectedFingerprint,
    });
    if (result.ok && shouldCleanup) {
      controller.subagentRunner.markBranchMerged(branch, true);
      for (const sb of sourceBranches) {
        controller.subagentRunner.markBranchMerged(sb, true);
      }
      if (worktreePath && normalizeCmpPath(worktreePath) !== normalizeCmpPath(workspaceRoot)) {
        removeWorkflowWorktree(workspaceRoot, worktreePath, branch);
      }
    }
    sendJson(res, result.code, {
      ...result,
      cleaned: result.ok && shouldCleanup,
      message: result.ok
        ? `已安全合入分支 ${branch} 到主工作区${shouldCleanup ? "并自动清理隔离副本" : ""}`
        : undefined,
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/workflow/worktree/merge") {
    const body = await readJsonBody(req);
    const branch = String(body.branch ?? "").trim();
    const worktreePath = resolveSafeWorktreePath(workspaceRoot, typeof body.worktreePath === "string" ? body.worktreePath : "");
    if (!worktreePath) {
      sendJson(res, 400, { ok: false, error: "Invalid or out-of-scope worktree path" });
      return true;
    }
    if (!branch) {
      sendJson(res, 400, { ok: false, error: "branch is required" });
      return true;
    }
    const result = mergeWorktreeBranch(workspaceRoot, worktreePath, branch);
    sendJson(res, result.ok ? 200 : 400, result);
    return true;
  }

  if (method === "POST" && pathname === "/api/workflow/worktree/cleanup") {
    const body = await readJsonBody(req);
    const worktreePath = resolveSafeWorktreePath(workspaceRoot, typeof body.worktreePath === "string" ? body.worktreePath : "");
    const branch = typeof body.branch === "string" ? body.branch.trim() : undefined;
    if (!worktreePath) {
      sendJson(res, 400, { ok: false, error: "Invalid or out-of-scope worktree path" });
      return true;
    }
    if (normalizeCmpPath(worktreePath) === normalizeCmpPath(workspaceRoot)) {
      sendJson(res, 400, { ok: false, error: "Refusing to remove the main workspace root" });
      return true;
    }
    const result = removeWorkflowWorktree(workspaceRoot, worktreePath, branch);
    sendJson(res, result.ok ? 200 : 400, result);
    return true;
  }

  return false;
}
