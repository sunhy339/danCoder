import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { windowsEditorBins } from "./windowsEditorBins.js";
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
    const found = await new Promise<boolean>((resolve) => {
      execFile(
        process.platform === "win32" ? "where" : "which",
        [bin],
        { timeout: 1500, windowsHide: true },
        (error) => resolve(!error),
      );
    });
    if (found) return bin;
  }
}

export async function detectInstalledOpenTargets(): Promise<DetectedOpenTarget[]> {
  if (cachedOpenTargets && cachedOpenTargets.expiresAt > Date.now()) return cachedOpenTargets.targets;
  return (pendingTargets ??= scanOpenTargets().finally(() => {
    pendingTargets = undefined;
  }));
}

async function scanOpenTargets(): Promise<DetectedOpenTarget[]> {
  const detected: DetectedOpenTarget[] = [];
  const installed =
    process.platform === "win32"
      ? await windowsEditorBins(IDE_TARGET_REGISTRY.flatMap((entry) => entry.winBins))
      : undefined;
  for (const entry of IDE_TARGET_REGISTRY) {
    const bins = process.platform === "win32" ? entry.winBins : entry.posixBins;
    if (installed ? bins.some((bin) => installed.has(bin)) : await firstInstalled(bins)) {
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

function isWithinAllowedRoots(candidate: string, allowedRoots: string[]): boolean {
  const norm = (p: string) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  const target = norm(candidate);
  return allowedRoots.some((root) => {
    const base = norm(root);
    return target === base || target.startsWith(base + path.sep);
  });
}

export async function handlePickFolderRoute(ctx: RouteContext): Promise<void> {
  const { res, controller } = ctx;
  try {
    if (process.platform === "win32") {
      const initialDir = path.dirname(controller.config.workspaceRoot);
      const psScript = [
        "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false",
        "Add-Type -AssemblyName System.Windows.Forms",
        "$f = New-Object System.Windows.Forms.Form",
        "$f.TopMost = $true",
        "$d = New-Object System.Windows.Forms.FolderBrowserDialog",
        "$d.Description = '选择或新建项目文件夹'",
        "$d.ShowNewFolderButton = $true",
        "if ($env:DC_DIR -and (Test-Path -LiteralPath $env:DC_DIR)) { $d.SelectedPath = $env:DC_DIR }",
        "if ($d.ShowDialog($f) -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }",
        "$f.Dispose()",
      ].join("; ");
      const out = await new Promise<string>((resolve, reject) => {
        const child = spawn("powershell.exe", ["-NoProfile", "-STA", "-Command", psScript], {
          windowsHide: true,
          env: { ...process.env, DC_DIR: initialDir },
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
      return;
    }
    if (process.platform === "darwin") {
      const out = await new Promise<string>((resolve) => {
        const child = spawn("osascript", ["-e", 'POSIX path of (choose folder with prompt "选择项目文件夹")']);
        let stdout = "";
        child.stdout.on("data", (c) => { stdout += c.toString("utf8"); });
        child.on("close", () => resolve(stdout.trim()));
      });
      sendJson(res, 200, { ok: true, path: out || null, cancelled: !out });
      return;
    }
    sendJson(res, 200, { ok: false, unsupported: true });
  } catch (err) {
    sendJson(res, 200, { ok: false, unsupported: true, error: (err as Error).message });
  }
}

export async function handleOpenInEditorRoute(ctx: RouteContext): Promise<void> {
  const { req, res, controller, workspaceRegistry } = ctx;
  const body = await readJsonBody(req).catch(() => ({}));
  const target = String((body as Record<string, unknown>).target ?? "vscode");
  const rawPath =
    typeof (body as Record<string, unknown>).path === "string"
      ? String((body as Record<string, unknown>).path).trim()
      : "";
  if (rawPath.startsWith("\\\\") || rawPath.startsWith("//")) {
    sendJson(res, 403, { error: "UNC paths are not allowed" });
    return;
  }
  const ws = path.resolve(controller.config.workspaceRoot);
  const resolvedPath = rawPath ? (path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(ws, rawPath)) : ws;
  const allowedRoots = [ws, ...workspaceRegistry.list().map((w) => w.path)];
  if (!isWithinAllowedRoots(resolvedPath, allowedRoots)) {
    sendJson(res, 403, { error: "Path escapes allowed workspace roots" });
    return;
  }
  const openTarget = fs.existsSync(resolvedPath) ? resolvedPath : ws;
  try {
    if (target === "default") {
      if (process.platform === "win32") {
        spawn(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", "Start-Process -FilePath $env:DC_TARGET"],
          {
            detached: true,
            stdio: "ignore",
            windowsHide: true,
            env: { ...process.env, DC_TARGET: openTarget },
          },
        ).unref();
      } else if (process.platform === "darwin") {
        spawn("open", [openTarget], { detached: true, stdio: "ignore" }).unref();
      } else {
        spawn("xdg-open", [openTarget], { detached: true, stdio: "ignore" }).unref();
      }
    } else if (target === "explorer") {
      const isFile = fs.existsSync(openTarget) && fs.statSync(openTarget).isFile();
      if (process.platform === "win32") {
        spawn("explorer.exe", isFile ? [`/select,${openTarget}`] : [openTarget], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        }).unref();
      } else if (process.platform === "darwin") {
        spawn("open", isFile ? ["-R", openTarget] : [openTarget], { detached: true, stdio: "ignore" }).unref();
      } else {
        spawn("xdg-open", [isFile ? path.dirname(openTarget) : openTarget], {
          detached: true,
          stdio: "ignore",
        }).unref();
      }
    } else if (target === "terminal") {
      if (process.platform === "win32") {
        spawn(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoExit' -WorkingDirectory $env:DC_DIR",
          ],
          {
            detached: true,
            stdio: "ignore",
            windowsHide: true,
            env: { ...process.env, DC_DIR: ws },
          },
        ).unref();
      } else if (process.platform === "darwin") {
        spawn("open", ["-a", "Terminal", ws], { detached: true, stdio: "ignore" }).unref();
      } else {
        spawn("x-terminal-emulator", [], { cwd: ws, detached: true, stdio: "ignore" }).unref();
      }
    } else {
      const ideSpec = IDE_TARGET_REGISTRY.find((item) => item.id === target);
      if (!ideSpec) {
        sendJson(res, 400, { error: `Unsupported open target: ${target}` });
        return;
      }
      const bins = process.platform === "win32" ? ideSpec.winBins : ideSpec.posixBins;
      const chosen = (await firstInstalled(bins)) ?? bins[0]!;
      const useCmdShim = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(chosen);
      if (useCmdShim) {
        spawn(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", "& $env:DC_BIN $env:DC_TARGET"],
          {
            detached: true,
            stdio: "ignore",
            windowsHide: true,
            env: { ...process.env, DC_BIN: chosen, DC_TARGET: openTarget },
          },
        ).unref();
      } else {
        spawn(chosen, [openTarget], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        }).unref();
      }
    }
    sendJson(res, 200, { ok: true, target });
  } catch (err) {
    sendJson(res, 500, { error: (err as Error).message });
  }
}
