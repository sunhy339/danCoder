import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { listForDisplay } from '../../core/sessionListing.js';
import { SessionStore } from "../../core/sessionStore.js";
import { getProjectSessionsDir } from "../../input/configLoader.js";
import { getProtectedWritePathReason } from "../../tools/securityPolicies.js";
import { readJsonBody, sendJson, type RouteContext } from "./routeContext.js";
import { detectInstalledOpenTargets, handleOpenInEditorRoute, handlePickFolderRoute } from "./workspaceOsActions.js";
import { clearWorkspaceGitCache, readWorkspaceGitInfo } from "./workspaceGitHelper.js";

export async function handleGitAndWorkspaceRoutes(ctx: RouteContext): Promise<boolean> {
  const {
    req,
    res,
    method,
    pathname,
    parsedUrl,
    controller,
    workspaceRegistry,
    ptyManager,
    sessionContextTokens,
    buildStateSnapshot,
  } = ctx;

      if (method === "GET" && pathname === "/api/git-branches") {
        try {
          const out = execFileSync("git", ["branch", "--format=%(refname:short)"], {
            cwd: controller.config.workspaceRoot,
            encoding: "utf8",
            timeout: 2500,
            windowsHide: true,
          });
          const branches = out
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean);
          sendJson(res, 200, { branches });
        } catch {
          sendJson(res, 200, { branches: [] });
        }
        return true;
      }

      if (method === "POST" && pathname === "/api/git-checkout") {
        const body = await readJsonBody(req);
        const branch = String(body.branch ?? "").trim();
        if (!branch || branch.startsWith("-") || branch.includes("..") || !/^[a-zA-Z0-9._/-]+$/.test(branch)) {
          sendJson(res, 400, { error: "Invalid branch name" });
          return true;
        }
        try {
          execFileSync("git", ["checkout", branch], {
            cwd: controller.config.workspaceRoot,
            encoding: "utf8",
            timeout: 5000,
            windowsHide: true,
          });
          clearWorkspaceGitCache(controller.config.workspaceRoot);
          sendJson(res, 200, { ok: true, state: buildStateSnapshot() });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return true;
      }

      if (method === "POST" && pathname === "/api/git-branch/create") {
        const body = await readJsonBody(req);
        const branch = String(body.branch ?? "").trim();
        if (!branch || branch.startsWith("-") || branch.includes("..") || !/^[a-zA-Z0-9._/-]+$/.test(branch)) {
          sendJson(res, 400, { error: "Invalid branch name" });
          return true;
        }
        try {
          execFileSync("git", ["checkout", "-b", branch], {
            cwd: controller.config.workspaceRoot,
            encoding: "utf8",
            timeout: 5000,
            windowsHide: true,
          });
          clearWorkspaceGitCache(controller.config.workspaceRoot);
          sendJson(res, 200, { ok: true, branch, state: buildStateSnapshot() });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return true;
      }

      if (method === "GET" && pathname === "/api/git/log") {
        const cwd = controller.config.workspaceRoot;
        const limit = Math.max(1, Math.min(40, Number(parsedUrl.searchParams.get("limit") || 15)));
        try {
          const currentBranch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
            cwd, encoding: "utf8", timeout: 2500, windowsHide: true,
          }).trim();
          const branchesOut = execFileSync("git", ["branch", "--format=%(refname:short)"], {
            cwd, encoding: "utf8", timeout: 2500, windowsHide: true,
          });
          const branches = branchesOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
          const stagedOut = execFileSync("git", ["-c", "core.quotepath=false", "diff", "--cached", "--name-only"], {
            cwd, encoding: "utf8", timeout: 2500, windowsHide: true,
          });
          const stagedPaths = stagedOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
          let commits: Array<{ hash: string; shortHash: string; subject: string; author: string; relTime: string }> = [];
          try {
            const logOut = execFileSync("git", ["log", `-n`, String(limit), "--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%ar"], {
              cwd, encoding: "utf8", timeout: 3000, windowsHide: true,
            });
            commits = logOut.split(/\r?\n/).filter(Boolean).map((line) => {
              const [hash = "", shortHash = "", subject = "", author = "", relTime = ""] = line.split("\x1f");
              return { hash, shortHash, subject, author, relTime };
            });
          } catch {
            commits = [];
          }
          sendJson(res, 200, { ok: true, isGitRepo: true, currentBranch, branches, stagedPaths, commits });
        } catch {
          sendJson(res, 200, { ok: true, isGitRepo: false, currentBranch: "", branches: [], stagedPaths: [], commits: [] });
        }
        return true;
      }

      if (method === "POST" && pathname === "/api/git/stash") {
        const body = await readJsonBody(req);
        const action = String(body.action ?? "push").trim();
        const cwd = controller.config.workspaceRoot;
        try {
          const args =
            action === "pop" ? ["stash", "pop"]
              : action === "list" ? ["stash", "list"]
                : ["stash", "push", "-m", String(body.message ?? "DanCoder WIP").slice(0, 80)];
          const out = execFileSync("git", args, { cwd, encoding: "utf8", timeout: 8000, windowsHide: true }).trim();
          sendJson(res, 200, { ok: true, output: out });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return true;
      }

      if (method === "GET" && pathname === "/api/git-worktrees") {
        try {
          const out = execFileSync("git", ["worktree", "list", "--porcelain"], {
            cwd: controller.config.workspaceRoot,
            encoding: "utf8",
            timeout: 5000,
            windowsHide: true,
          });
          const worktrees: Array<{ path: string; head: string; branch: string; isMain: boolean }> = [];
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
              else if (line.startsWith("branch ")) {
                branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
              }
            }
            if (wtPath) {
              worktrees.push({ path: wtPath, head, branch: branch || "(detached)", isMain: idx === 0 });
            }
          }
          sendJson(res, 200, {
            ok: true,
            isGit: true,
            currentPath: path.resolve(controller.config.workspaceRoot),
            worktrees,
          });
        } catch {
          sendJson(res, 200, {
            ok: true,
            isGit: false,
            currentPath: path.resolve(controller.config.workspaceRoot),
            worktrees: [],
          });
        }
        return true;
      }

      if (method === "POST" && pathname === "/api/git-worktrees/create") {
        const body = await readJsonBody(req);
        const rawName = String(body.name ?? "").trim();
        const safeSlug = (rawName || `wt-${Date.now().toString(36).slice(-5)}`)
          .replace(/[^a-zA-Z0-9._-]+/g, "-")
          .replace(/^-+|-+$/g, "");
        if (!safeSlug) {
          sendJson(res, 400, { error: "无效的 worktree 名称" });
          return true;
        }
        try {
          const toplevel = path.resolve(
            execFileSync("git", ["rev-parse", "--show-toplevel"], {
              cwd: controller.config.workspaceRoot,
              encoding: "utf8",
              timeout: 4000,
              windowsHide: true,
            }).trim(),
          );
          const repoName = path.basename(toplevel);
          const wtBaseDir = path.join(path.dirname(toplevel), ".dancoder-worktrees");
          fs.mkdirSync(wtBaseDir, { recursive: true });
          const targetDir = path.join(wtBaseDir, `${repoName}-${safeSlug}`);
          const branchName = `dancoder/${safeSlug}`;
          execFileSync("git", ["worktree", "add", "-b", branchName, targetDir], {
            cwd: toplevel,
            encoding: "utf8",
            timeout: 15000,
            windowsHide: true,
          });
          workspaceRegistry.add(targetDir);
          sendJson(res, 200, { ok: true, path: targetDir, branch: branchName });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return true;
      }

      if (method === "POST" && pathname === "/api/git-worktrees/remove") {
        const body = await readJsonBody(req);
        const targetPath = String(body.path ?? "").trim();
        if (!targetPath) {
          sendJson(res, 400, { error: "path is required" });
          return true;
        }
        try {
          const resolvedTarget = path.resolve(targetPath);
          execFileSync("git", ["worktree", "remove", "--force", resolvedTarget], {
            cwd: controller.config.workspaceRoot,
            encoding: "utf8",
            timeout: 10000,
            windowsHide: true,
          });
          try {
            execFileSync("git", ["worktree", "prune"], { cwd: controller.config.workspaceRoot, stdio: "ignore", timeout: 5000, windowsHide: true });
          } catch { /* ignore */ }
          workspaceRegistry.remove(resolvedTarget);
          sendJson(res, 200, { ok: true });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return true;
      }

      if (method === "POST" && pathname === "/api/git/init") {
        try {
          execFileSync("git", ["init"], { cwd: controller.config.workspaceRoot, encoding: "utf8", timeout: 8000, windowsHide: true });
          clearWorkspaceGitCache(controller.config.workspaceRoot);
          const info = readWorkspaceGitInfo(controller.config.workspaceRoot);
          sendJson(res, 200, { ok: true, gitBranch: info.gitBranch || "master", state: buildStateSnapshot() });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return true;
      }

      const listWorkspacesWithSessions = () => Promise.all(workspaceRegistry.list().map(async ws => ({
        ...ws,
        ...readWorkspaceGitInfo(ws.path),
        sessions: await listForDisplay(getProjectSessionsDir(ws.path), 30).catch(() => []),
      })));

      // Multi-workspace management endpoints
      if (method === "GET" && pathname === "/api/workspaces") {
        sendJson(res, 200, {
          active: controller.config.workspaceRoot,
          workspaces: await listWorkspacesWithSessions(),
        });
        return true;
      }

      if (method === "POST" && pathname === "/api/workspaces/add") {
        const body = await readJsonBody(req);
        const rawPath = String(body.path ?? "").trim();
        if (!rawPath) {
          sendJson(res, 400, { error: "path is required" });
          return true;
        }
        const absPath = path.resolve(rawPath);
        if (!fs.existsSync(absPath) || !fs.statSync(absPath).isDirectory()) {
          sendJson(res, 400, { error: `Directory does not exist: ${absPath}` });
          return true;
        }
        const workspace = workspaceRegistry.add(absPath);
        const shouldSwitch = Boolean(body.switchTo);
        if (shouldSwitch) {
          ctx.clearPendingPrompts?.();
          await SessionStore.flushAll();
          controller.switchWorkspace(absPath);
          ptyManager.setCwd(absPath);
          sessionContextTokens.delete(controller.getSessionId());
        }
        sendJson(res, 200, {
          ok: true,
          workspace,
          active: controller.config.workspaceRoot,
          workspaces: await listWorkspacesWithSessions(),
          ...(shouldSwitch ? { state: buildStateSnapshot() } : {}),
        });
        return true;
      }

      if (method === "POST" && pathname === "/api/workspaces/create") {
        const body = await readJsonBody(req);
        const rawDir = String(body.path ?? "").trim();
        const name = String(body.name ?? "").trim();
        const parentDir = path.resolve(rawDir || path.dirname(controller.config.workspaceRoot));
        if (!name || name === "." || name === ".." || /[<>:"|?*\/\\]/.test(name) || name.includes("..")) {
          sendJson(res, 400, { error: "请输入合法的文件夹名称" });
          return true;
        }
        const absPath = path.resolve(parentDir, name);
        const insideParent =
          process.platform === "win32"
            ? absPath.toLowerCase().startsWith(parentDir.toLowerCase() + path.sep)
            : absPath.startsWith(parentDir + path.sep);
        if (!insideParent) {
          sendJson(res, 400, { error: "文件夹路径超出目标父目录边界" });
          return true;
        }
        try {
          fs.mkdirSync(absPath, { recursive: true });
          const entry = workspaceRegistry.add(absPath);
          ctx.clearPendingPrompts?.();
          await SessionStore.flushAll();
          controller.switchWorkspace(absPath);
          ptyManager.setCwd(absPath);
          sessionContextTokens.delete(controller.getSessionId());
          sendJson(res, 200, {
            ok: true,
            workspace: entry,
            workspaces: await listWorkspacesWithSessions(),
            state: buildStateSnapshot(),
          });
        } catch (err) {
          sendJson(res, 500, { error: `创建文件夹失败: ${(err as Error).message}` });
        }
        return true;
      }

      if (method === "POST" && pathname === "/api/workspaces/switch") {
        const body = await readJsonBody(req);
        const rawPath = String(body.path ?? "").trim();
        if (!rawPath) {
          sendJson(res, 400, { error: "path is required" });
          return true;
        }
        const absPath = path.resolve(rawPath);
        if (!fs.existsSync(absPath) || !fs.statSync(absPath).isDirectory()) {
          sendJson(res, 400, { error: `Directory does not exist: ${absPath}` });
          return true;
        }
        ctx.clearPendingPrompts?.();
        await SessionStore.flushAll();
        controller.switchWorkspace(absPath);
        ptyManager.setCwd(absPath);
        sessionContextTokens.delete(controller.getSessionId());
        workspaceRegistry.add(absPath, { touch: false });
        sendJson(res, 200, {
          ok: true,
          active: controller.config.workspaceRoot,
          state: buildStateSnapshot(),
          workspaces: await listWorkspacesWithSessions(),
        });
        return true;
      }

      if (method === "POST" && pathname === "/api/workspaces/pick-folder") {
        await handlePickFolderRoute(ctx);
        return true;
      }

      if (method === "GET" && pathname === "/api/fs/dirs") {
        const rawDir = (parsedUrl.searchParams.get("path") ?? "").trim();
        const targetDir = rawDir ? path.resolve(rawDir) : path.dirname(controller.config.workspaceRoot);
        try {
          if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
            sendJson(res, 400, { error: "目录不存在" });
            return true;
          }
          const entries = fs
            .readdirSync(targetDir, { withFileTypes: true })
            .filter((e) => e.isDirectory() && !e.name.startsWith("."))
            .sort((a, b) => a.name.localeCompare(b.name))
            .slice(0, 120)
            .map((e) => ({ name: e.name, path: path.join(targetDir, e.name) }));
          const parent = path.dirname(targetDir);
          sendJson(res, 200, {
            current: targetDir,
            parent: parent !== targetDir ? parent : null,
            entries,
          });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return true;
      }

      if (method === "POST" && pathname === "/api/workspaces/pin") {
        const body = await readJsonBody(req);
        const rawPath = String(body.path ?? "").trim();
        if (!rawPath) {
          sendJson(res, 400, { error: "path is required" });
          return true;
        }
        const updated = workspaceRegistry.togglePin(rawPath);
        if (!updated) {
          sendJson(res, 404, { error: "Workspace not found" });
          return true;
        }
        sendJson(res, 200, {
          ok: true,
          active: controller.config.workspaceRoot,
          workspace: updated,
          workspaces: await listWorkspacesWithSessions(),
        });
        return true;
      }

      if (method === "DELETE" && pathname === "/api/workspaces") {
        const body = await readJsonBody(req).catch(() => ({}));
        const rawPath = String((body as Record<string, unknown>).path ?? parsedUrl.searchParams.get("path") ?? "").trim();
        if (!rawPath) {
          sendJson(res, 400, { error: "path is required" });
          return true;
        }
        workspaceRegistry.remove(rawPath);
        sendJson(res, 200, {
          ok: true,
          active: controller.config.workspaceRoot,
          workspaces: await listWorkspacesWithSessions(),
        });
        return true;
      }

      if (method === "GET" && pathname === "/api/open-in-editor/targets") {
        sendJson(res, 200, {
          platform: process.platform,
          targets: await detectInstalledOpenTargets(),
        });
        return true;
      }

      if (method === "POST" && pathname === "/api/open-in-editor") {
        await handleOpenInEditorRoute(ctx);
        return true;
      }

      if (method === "POST" && (pathname === "/api/git/stage" || pathname === "/api/git/unstage" || pathname === "/api/git/discard")) {
        const body = await readJsonBody(req);
        const rel = typeof body.path === "string" ? body.path.trim() : "";
        const all = Boolean(body.all);
        const cwd = controller.config.workspaceRoot;
        try {
          if (pathname === "/api/git/stage") {
            const args = all || !rel ? ["add", "-A"] : ["add", "--", rel];
            const out = execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
            sendJson(res, 200, { ok: true, output: out });
          } else if (pathname === "/api/git/unstage") {
            const args = all || !rel ? ["reset", "HEAD"] : ["reset", "HEAD", "--", rel];
            const out = execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
            sendJson(res, 200, { ok: true, output: out });
          } else {
            if (!rel) {
              sendJson(res, 400, { error: "path is required" });
              return true;
            }
            const statusOut = execFileSync("git", ["-c", "core.quotepath=false", "status", "--porcelain", "--", rel], {
              cwd,
              encoding: "utf8",
              windowsHide: true,
            }).trim();
            if (statusOut.startsWith("??")) {
              const abs = path.resolve(cwd, rel);
              const resolvedCwd = path.resolve(cwd);
              const inside =
                process.platform === "win32"
                  ? abs.toLowerCase().startsWith(resolvedCwd.toLowerCase() + path.sep)
                  : abs.startsWith(resolvedCwd + path.sep);
              if (inside && fs.existsSync(abs)) {
                fs.rmSync(abs, { recursive: true, force: true });
              }
            } else {
              execFileSync("git", ["checkout", "--", rel], { cwd, encoding: "utf8", windowsHide: true });
            }
            sendJson(res, 200, { ok: true });
          }
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return true;
      }

      if (method === "POST" && pathname === "/api/git/commit") {
        const body = await readJsonBody(req);
        const message = String(body.message ?? "").trim();
        const stageAll = Boolean(body.stageAll);
        const allowSecrets = Boolean(body.allowSecrets);
        if (!message) {
          sendJson(res, 400, { error: "Commit message is required" });
          return true;
        }
        const cwd = controller.config.workspaceRoot;
        try {
          let stagedList = execFileSync("git", ["-c", "core.quotepath=false", "diff", "--cached", "--name-only"], {
            cwd,
            encoding: "utf8",
            windowsHide: true,
          }).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

          if (stagedList.length === 0) {
            if (!stageAll) {
              sendJson(res, 400, { error: "暂存区为空：请先点击 + 暂存要提交的文件，或勾选「提交全部改动」后再提交。" });
              return true;
            }
            const statusOut = execFileSync("git", ["-c", "core.quotepath=false", "status", "--porcelain"], {
              cwd, encoding: "utf8", windowsHide: true,
            });
            const allChanged = statusOut.split(/\r?\n/).filter(Boolean).map((ln) => ln.slice(3).trim().replace(/^"(.*)"$/, "$1"));
            const risky = allowSecrets ? [] : allChanged.filter((p) => Boolean(getProtectedWritePathReason(p)));
            if (risky.length > 0) {
              sendJson(res, 400, { error: `已阻止一键全部暂存：检测到敏感文件（${risky.slice(0, 4).join(", ")}），请逐个手动暂存安全文件。` });
              return true;
            }
            execFileSync("git", ["add", "-A"], { cwd, encoding: "utf8", windowsHide: true });
            stagedList = allChanged;
          } else if (!allowSecrets) {
            const risky = stagedList.filter((p) => Boolean(getProtectedWritePathReason(p)));
            if (risky.length > 0) {
              sendJson(res, 400, { error: `暂存区包含受保护敏感文件（${risky.slice(0, 4).join(", ")}），请先取消暂存后再提交。` });
              return true;
            }
          }
          const out = execFileSync("git", ["commit", "-m", message], {
            cwd,
            encoding: "utf8",
            windowsHide: true,
          });
          sendJson(res, 200, { ok: true, output: out.trim() });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return true;
      }

      if (method === "POST" && pathname === "/api/git/generate-commit") {
        const cwd = controller.config.workspaceRoot;
        try {
          let diff = execFileSync("git", ["diff", "--cached"], {
            cwd,
            encoding: "utf8",
            windowsHide: true,
            maxBuffer: 1024 * 1024,
          }).trim();
          if (!diff) {
            diff = execFileSync("git", ["diff"], {
              cwd,
              encoding: "utf8",
              windowsHide: true,
              maxBuffer: 1024 * 1024,
            }).trim();
          }
          if (!diff) {
            diff = execFileSync("git", ["-c", "core.quotepath=false", "status", "--short"], {
              cwd,
              encoding: "utf8",
              windowsHide: true,
            }).trim();
          }
          if (!diff) {
            sendJson(res, 400, { error: "当前没有可提交的改动" });
            return true;
          }
          const clipped = diff.slice(0, 8000);
          const msg = await controller.runEphemeralChat(
            [{ role: "user", content: `Generate a concise single-line Conventional Commit message (e.g. feat(ui): ...) for this git diff:\n\n${clipped}` }],
            {
              systemPrompt: "Output ONLY a single-line Conventional Commit message with no markdown fences, quotes, or explanation.",
              reasoningEffort: "none",
            },
          );
          sendJson(res, 200, { message: msg.replace(/^["'`]+|["'`]+$/g, "").split(/\r?\n/)[0].trim() });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return true;
      }

  return false;
}
