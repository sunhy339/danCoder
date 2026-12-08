"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow, clipboard, dialog, ipcMain, powerSaveBlocker, shell } = require("electron");

// Ensure local bridge HTTP/SSE/WebSocket traffic always bypasses system proxies (e.g. Clash/V2Ray)
app.commandLine.appendSwitch("proxy-bypass-list", "<-loopback>;127.0.0.1;localhost;[::1]");

let mainWindow = null;
let bridgeHandle = null;
let controller = null;
let shuttingDown = false;
let sleepBlockerId = null;

async function shutdownBackend() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (bridgeHandle) {
    try {
      await bridgeHandle.close();
    } catch {
      // ignore teardown errors
    }
    bridgeHandle = null;
  }
  if (controller) {
    try {
      controller.dispose();
    } catch {
      // ignore teardown errors
    }
    controller = null;
  }
}

async function startLocalBridge() {
  const distDir = path.join(__dirname, "..", "dist");
  const [{ loadConfig }, { AgentController }, { startDesktopBridgeServer }, { WorkspaceRegistry }] = await Promise.all([
    import(pathToFileURL(path.join(distDir, "input", "configLoader.js")).href),
    import(pathToFileURL(path.join(distDir, "input", "agentController.js")).href),
    import(pathToFileURL(path.join(distDir, "desktop", "bridgeServer.js")).href),
    import(pathToFileURL(path.join(distDir, "desktop", "workspaceRegistry.js")).href),
  ]);

  // Restore the most recently opened project; when packaged, never fall back to Program Files
  const recent = new WorkspaceRegistry().list().find((w) => w.path && fs.existsSync(w.path));
  let fallbackWorkspace;
  if (!recent && app.isPackaged) {
    try {
      fallbackWorkspace = app.getPath("documents");
    } catch {
      fallbackWorkspace = os.homedir();
    }
  }
  const initialWorkspace = recent?.path || fallbackWorkspace;
  const config = loadConfig(initialWorkspace ? { workspaceRoot: initialWorkspace } : {});
  controller = new AgentController(config);
  bridgeHandle = await startDesktopBridgeServer(controller, {
    host: "127.0.0.1",
    port: 0,
  });
  return bridgeHandle;
}

function createMainWindow(url) {
  const isMac = process.platform === "darwin";

  const iconPath = path.join(__dirname, "..", "build", "icon.png");
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1000,
    minHeight: 680,
    backgroundColor: "#ffffff",
    title: "DanCoder",
    ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    titleBarStyle: isMac ? "hiddenInset" : "hidden",
    ...(isMac
      ? {}
      : {
          titleBarOverlay: {
            color: "#FAFAFA",
            symbolColor: "#52525b",
            height: 44,
          },
        }),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (/^https?:\/\//i.test(targetUrl)) {
      void shell.openExternal(targetUrl);
    }
    return { action: "deny" };
  });

  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  void win.loadURL(url);
  return win;
}

function registerIpcHandlers() {
  ipcMain.handle("dancoder:pick-folder", async () => {
    const res = await dialog.showOpenDialog(mainWindow ?? undefined, {
      title: "选择项目文件夹",
      properties: ["openDirectory"],
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
      return null;
    }
    return res.filePaths[0];
  });

  ipcMain.handle("dancoder:set-titlebar-theme", (_event, dark) => {
    if (
      process.platform !== "darwin" &&
      mainWindow &&
      !mainWindow.isDestroyed() &&
      typeof mainWindow.setTitleBarOverlay === "function"
    ) {
      mainWindow.setTitleBarOverlay({
        color: dark ? "#161619" : "#FAFAFA",
        symbolColor: dark ? "#a1a1aa" : "#52525b",
      });
    }
  });

  ipcMain.handle("dancoder:set-prevent-sleep", (_event, enabled) => {
    if (enabled) {
      if (sleepBlockerId === null || !powerSaveBlocker.isStarted(sleepBlockerId)) {
        sleepBlockerId = powerSaveBlocker.start("prevent-app-suspension");
      }
      return true;
    }
    if (sleepBlockerId !== null && powerSaveBlocker.isStarted(sleepBlockerId)) {
      powerSaveBlocker.stop(sleepBlockerId);
    }
    sleepBlockerId = null;
    return false;
  });

  ipcMain.handle("dancoder:get-auto-launch", () => {
    try {
      return Boolean(app.getLoginItemSettings().openAtLogin);
    } catch {
      return false;
    }
  });

  ipcMain.handle("dancoder:set-auto-launch", (_event, enabled) => {
    try {
      app.setLoginItemSettings({ openAtLogin: Boolean(enabled) });
      return Boolean(app.getLoginItemSettings().openAtLogin);
    } catch {
      return false;
    }
  });

  ipcMain.handle("dancoder:clipboard-read", () => {
    try {
      return clipboard.readText() || "";
    } catch {
      return "";
    }
  });

  ipcMain.handle("dancoder:clipboard-write", (_event, text) => {
    try {
      clipboard.writeText(typeof text === "string" ? text : String(text ?? ""));
      return true;
    } catch {
      return false;
    }
  });
}

app.whenReady().then(async () => {
  try {
    registerIpcHandlers();
    const bridge = await startLocalBridge();
    mainWindow = createMainWindow(bridge.url);

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0 && bridgeHandle) {
        mainWindow = createMainWindow(bridgeHandle.url);
      }
    });
  } catch (err) {
    dialog.showErrorBox("DanCoder 启动失败", String(err && err.message ? err.message : err));
    await shutdownBackend();
    app.quit();
  }
});

app.on("before-quit", (e) => {
  if (!shuttingDown && (bridgeHandle || controller)) {
    e.preventDefault();
    void shutdownBackend().finally(() => {
      app.quit();
    });
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
