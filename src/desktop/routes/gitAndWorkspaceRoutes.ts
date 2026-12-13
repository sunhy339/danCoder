import { windowsEditorBins } from './windowsEditorBins.js';
import fs from "node:fs";
import path from "node:path";
import { execFile, execFileSync, spawn } from "node:child_process";
import { listForDisplay } from '../../core/sessionListing.js';
import { SessionStore } from "../../core/sessionStore.js";
import { getProjectSessionsDir } from "../../input/configLoader.js";
import { readJsonBody, sendJson, type RouteContext } from "./routeContext.js";

interface DetectedOpenTarget {
  id: string;
  label: string;
  kind: "ide" | "file_manager" | "terminal";
}

const IDE_TARGET_REGISTRY: Array<{
  id: string;
  label: string;
  winBins: string[];
  posixBins: string[];
}> = [
  { id: "vscode", label: "VS Code", winBins: ["code.cmd", "code.exe"], posixBins: ["code"] },
  { id: "cursor", label: "Cursor", winBins: ["cursor.cmd", "cursor.exe"], posixBins: ["cursor"] },
  { id: "antigravity", label: "Antigravity", winBins: ["antigravity.cmd", "antigravity.exe"], posixBins: ["antigravity"] },
  { id: "windsurf", label: "Windsurf", winBins: ["windsurf.cmd", "windsurf.exe"], posixBins: ["windsurf"] },
  { id: "subl", label: "Sublime Text", winBins: ["subl.exe"], posixBins: ["subl"] },
  { id: "goland", label: "GoLand", winBins: ["goland.cmd", "goland64.exe"], posixBins: ["goland"] },
  { id: "pycharm", label: "PyCharm", winBins: ["pycharm.cmd", "pycharm64.exe"], posixBins: ["pycharm"] },
];

let cachedOpenTargets: { expiresAt: number; targets: DetectedOpenTarget[] } | null = null;

let pendingTargets: Promise<DetectedOpenTarget[]> | undefined;
async function firstInstalled(bins: readonly string[]) {
  for (const bin of bins) {
    const found = await new Promise<boolean>(resolve => {
      execFile(process.platform === "win32" ? "where" : "which", [bin],
        { timeout: 1500, windowsHide: true }, error => resolve(!error));
    });
    if (found) return bin;
  }
}

async function detectInstalledOpenTargets() {
  if (cachedOpenTargets && cachedOpenTargets.expiresAt > Date.now()) return cachedOpenTargets.targets;
  return pendingTargets ??= scanOpenTargets().finally(() => { pendingTargets = undefined; });
}
async function scanOpenTargets() {
  const detected: DetectedOpenTarget[] = [];
  const installed = process.platform === "win32"
    ? await windowsEditorBins(IDE_TARGET_REGISTRY.flatMap(entry => entry.winBins)) : undefined;
  for (const entry of IDE_TARGET_REGISTRY) {
    const bins = process.platform === "win32" ? entry.winBins : entry.posixBins;
    if (installed ? bins.some(bin => installed.has(bin)) : await firstInstalled(bins)) {
      detected.push({ id: entry.id, label: entry.label, kind: "ide" });
    }
  }
  detected.push({
    id: "explorer",
    label: process.platform === "darwin" ? "Finder" : process.platform === "win32" ? "文件资源管理器" : "文件管理器",
    kind: "file_manager",
  });
  detected.push({
    id: "terminal",
    label: process.platform === "win32" ? "系统终端 (PowerShell)" : "系统终端",
    kind: "terminal",
  });
  cachedOpenTargets = { expiresAt: Date.now() + 60_000, targets: detected };
  return detected;
}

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
          });
          sendJson(res, 200, { ok: true, state: buildStateSnapshot() });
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
          });
          workspaceRegistry.remove(resolvedTarget);
          sendJson(res, 200, { ok: true });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return true;
      }

      const listWorkspacesWithSessions = () => Promise.all(workspaceRegistry.list().map(async ws => ({
        ...ws, sessions: await listForDisplay(getProjectSessionsDir(ws.path), 30).catch(() => []),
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
        try {
          if (process.platform === "win32") {
            const initialDir = path.dirname(controller.config.workspaceRoot).replace(/'/g, "''");
            const psScript = [
              "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false",
              "Add-Type -AssemblyName System.Windows.Forms",
              "$f = New-Object System.Windows.Forms.Form",
              "$f.TopMost = $true",
              "$d = New-Object System.Windows.Forms.FolderBrowserDialog",
              "$d.Description = '选择或新建项目文件夹'",
              "$d.ShowNewFolderButton = $true",
              `if (Test-Path -LiteralPath '${initialDir}') { $d.SelectedPath = '${initialDir}' }`,
              "if ($d.ShowDialog($f) -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }",
              "$f.Dispose()",
            ].join("; ");
            const out = await new Promise<string>((resolve, reject) => {
              const child = spawn("powershell.exe", ["-NoProfile", "-STA", "-Command", psScript], {
                windowsHide: true,
              });
              let stdout = "";
              let stderr = "";
              child.stdout.on("data", (c) => { stdout += c.toString("utf8"); });
              child.stderr.on("data", (c) => { stderr += c.toString("utf8"); });
              child.on("error", reject);
              child.on("close", (code) => {
                if (code === 0) resolve(stdout.trim());
                else reject(new Error(stderr.trim() || `exit ${code}`));
              });
            });
            sendJson(res, 200, { ok: true, path: out || null, cancelled: !out });
            return true;
          }
          if (process.platform === "darwin") {
            const out = await new Promise<string>((resolve) => {
              const child = spawn("osascript", ["-e", 'POSIX path of (choose folder with prompt "选择项目文件夹")']);
              let stdout = "";
              child.stdout.on("data", (c) => { stdout += c.toString("utf8"); });
              child.on("close", () => resolve(stdout.trim()));
            });
            sendJson(res, 200, { ok: true, path: out || null, cancelled: !out });
            return true;
          }
          sendJson(res, 200, { ok: false, unsupported: true });
        } catch (err) {
          sendJson(res, 200, { ok: false, unsupported: true, error: (err as Error).message });
        }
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
        const body = await readJsonBody(req).catch(() => ({}));
        const target = String((body as Record<string, unknown>).target ?? "vscode");
        const rawPath = typeof (body as Record<string, unknown>).path === "string"
          ? String((body as Record<string, unknown>).path).trim()
          : "";
        const ws = controller.config.workspaceRoot;
        const resolvedPath = rawPath
          ? (path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(ws, rawPath))
          : ws;
        const openTarget = fs.existsSync(resolvedPath) ? resolvedPath : ws;
        try {
          if (target === "default") {
            if (process.platform === "win32") {
              spawn("cmd.exe", ["/c", "start", "", openTarget], {
                detached: true,
                stdio: "ignore",
                windowsHide: true,
              }).unref();
            } else if (process.platform === "darwin") {
              spawn("open", [openTarget], { detached: true, stdio: "ignore" }).unref();
            } else {
              spawn("xdg-open", [openTarget], { detached: true, stdio: "ignore" }).unref();
            }
          } else if (target === "explorer") {
            if (process.platform === "win32") {
              const isFile = fs.existsSync(openTarget) && fs.statSync(openTarget).isFile();
              spawn("explorer.exe", isFile ? [`/select,${openTarget}`] : [openTarget], {
                detached: true,
                stdio: "ignore",
              }).unref();
            } else if (process.platform === "darwin") {
              const isFile = fs.existsSync(openTarget) && fs.statSync(openTarget).isFile();
              spawn("open", isFile ? ["-R", openTarget] : [openTarget], {
                detached: true,
                stdio: "ignore",
              }).unref();
            } else {
              const dir = fs.existsSync(openTarget) && fs.statSync(openTarget).isFile()
                ? path.dirname(openTarget)
                : openTarget;
              spawn("xdg-open", [dir], { detached: true, stdio: "ignore" }).unref();
            }
          } else if (target === "terminal") {
            if (process.platform === "win32") {
              spawn("cmd.exe", ["/c", "start", "powershell.exe", "-NoExit", "-Command", `Set-Location -LiteralPath '${ws.replace(/'/g, "''")}'`], {
                detached: true,
                stdio: "ignore",
                windowsHide: true,
              }).unref();
            } else if (process.platform === "darwin") {
              spawn("open", ["-a", "Terminal", ws], { detached: true, stdio: "ignore" }).unref();
            } else {
              spawn("x-terminal-emulator", [], { cwd: ws, detached: true, stdio: "ignore" }).unref();
            }
          } else {
            const ideSpec = IDE_TARGET_REGISTRY.find((item) => item.id === target);
            if (!ideSpec) {
              sendJson(res, 400, { error: `Unsupported open target: ${target}` });
              return true;
            }
            const bins = process.platform === "win32" ? ideSpec.winBins : ideSpec.posixBins;
            const chosen = (await firstInstalled(bins)) ?? bins[0]!;
            const useCmdShim = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(chosen);
            spawn(
              useCmdShim ? "cmd.exe" : chosen,
              useCmdShim ? ["/d", "/s", "/c", chosen, openTarget] : [openTarget],
              {
                detached: true,
                stdio: "ignore",
                windowsHide: true,
              },
            ).unref();
          }
          sendJson(res, 200, { ok: true, target });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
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
            const statusOut = execFileSync("git", ["status", "--porcelain", "--", rel], {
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
        if (!message) {
          sendJson(res, 400, { error: "Commit message is required" });
          return true;
        }
        const cwd = controller.config.workspaceRoot;
        try {
          const cached = execFileSync("git", ["diff", "--cached", "--name-only"], {
            cwd,
            encoding: "utf8",
            windowsHide: true,
          }).trim();
          if (!cached) {
            execFileSync("git", ["add", "-A"], { cwd, encoding: "utf8", windowsHide: true });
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
            diff = execFileSync("git", ["status", "--short"], {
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
