"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  powerSaveBlocker,
  shell,
} = require("electron");
const {
  readPetConfigSync,
  writePetConfigSync,
  createPetWindowController,
} = require("./petWindow.cjs");

// Ensure local bridge HTTP/SSE/WebSocket traffic always bypasses system proxies (e.g. Clash/V2Ray)
app.commandLine.appendSwitch("proxy-bypass-list", "<-loopback>;127.0.0.1;localhost;[::1]");

// Enforce single-instance desktop app (focus existing window on second launch)
const allowMultiInstance = process.env.DANCODER_ALLOW_MULTI_INSTANCE === "1";
const gotSingleInstanceLock = allowMultiInstance ? true : app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else if (!allowMultiInstance) {
  app.on("second-instance", () => {
    showOrCreateMainWindow();
  });
}

let mainWindow = null;
let tray = null;
let bridgeHandle = null;
let controller = null;
let shuttingDown = false;
let isQuitting = false;
let sleepBlockerId = null;
const preventSleepSources = new Set();

function assertTrustedSender(event) {
  const baseUrl = bridgeHandle?.url;
  const senderUrl = event?.senderFrame?.url || event?.sender?.getURL?.() || "";
  if (!baseUrl || !senderUrl.startsWith(baseUrl)) {
    throw new Error("Untrusted IPC sender");
  }
}

function handleTrustedIpc(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    assertTrustedSender(event);
    return handler(event, ...args);
  });
}

const petController = createPetWindowController({
  getBridgeUrl: () => bridgeHandle?.url || null,
  getMainWindow: () => mainWindow,
  ensureTray: () => ensureTray(),
  updateTrayMenu: () => updateTrayMenu(),
  assertTrustedSender,
});

function showOrCreateMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  if (bridgeHandle) {
    mainWindow = createMainWindow(bridgeHandle.url);
  }
}

function updateTrayMenu() {
  if (!tray) return;
  const petAlive = petController.isAlive();
  const menu = Menu.buildFromTemplate([
    { label: "打开 DanCoder 主窗口", click: () => showOrCreateMainWindow() },
    {
      label: "极速微问答 (Alt+Space)",
      click: () => petController.summon("quick"),
    },
    { type: "separator" },
    {
      label: petAlive ? "隐藏桌面宠物" : "显示桌面宠物",
      click: () => {
        if (petAlive) {
          writePetConfigSync({ enabled: false });
          petController.closeWindow();
        } else {
          writePetConfigSync({ enabled: true });
          petController.createWindow();
        }
        updateTrayMenu();
      },
    },
    { type: "separator" },
    {
      label: "彻底退出 DanCoder",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function ensureTray() {
  if (tray) {
    updateTrayMenu();
    return;
  }
  try {
    const iconPath = path.join(__dirname, "..", "build", "icon.png");
    const img = fs.existsSync(iconPath)
      ? nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })
      : nativeImage.createEmpty();
    tray = new Tray(img);
    tray.setToolTip("DanCoder — 桌宠与本地 AI 引擎运行中");
    tray.on("click", () => showOrCreateMainWindow());
    updateTrayMenu();
  } catch {
    // ignore tray creation failure on headless setups
  }
}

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
      backgroundThrottling: false,
      webviewTag: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (/^https?:\/\//i.test(targetUrl)) {
      void shell.openExternal(targetUrl);
    }
    return { action: "deny" };
  });

  win.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    delete webPreferences.preload;
    delete webPreferences.preloadURL;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    const src = typeof params?.src === "string" ? params.src : "";
    if (src && !/^https?:\/\//i.test(src)) {
      event.preventDefault();
    }
  });

  win.webContents.on("will-navigate", (event, navUrl) => {
    const allowedPrefix = bridgeHandle?.url || url;
    if (!navUrl.startsWith(allowedPrefix)) {
      event.preventDefault();
      if (/^https?:\/\//i.test(navUrl)) {
        void shell.openExternal(navUrl);
      }
    }
  });

  win.on("close", (e) => {
    const petCfg = readPetConfigSync();
    const petRunning = petController.isAlive();
    if (!isQuitting && (petCfg.enabled || petRunning)) {
      e.preventDefault();
      win.hide();
      ensureTray();
    }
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
  handleTrustedIpc("dancoder:pick-folder", async () => {
    const res = await dialog.showOpenDialog(mainWindow ?? undefined, {
      title: "选择项目文件夹",
      properties: ["openDirectory"],
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
      return null;
    }
    return res.filePaths[0];
  });

  handleTrustedIpc("dancoder:set-titlebar-theme", (_event, dark) => {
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

  handleTrustedIpc("dancoder:set-prevent-sleep", (_event, enabled, source = "general") => {
    const key = typeof source === "string" && source.trim() ? source.trim() : "general";
    if (enabled) {
      preventSleepSources.add(key);
    } else {
      preventSleepSources.delete(key);
    }
    if (preventSleepSources.size > 0) {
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

  handleTrustedIpc("dancoder:get-auto-launch", () => {
    try {
      return Boolean(app.getLoginItemSettings().openAtLogin);
    } catch {
      return false;
    }
  });

  handleTrustedIpc("dancoder:set-auto-launch", (_event, enabled) => {
    try {
      app.setLoginItemSettings({ openAtLogin: Boolean(enabled) });
      return Boolean(app.getLoginItemSettings().openAtLogin);
    } catch {
      return false;
    }
  });

  handleTrustedIpc("dancoder:clipboard-read", async () => {
    try {
      const text = await clipboard.readText();
      return typeof text === "string" ? text : "";
    } catch {
      return "";
    }
  });

  handleTrustedIpc("dancoder:clipboard-write", async (_event, text) => {
    try {
      await clipboard.writeText(typeof text === "string" ? text : String(text ?? ""));
      return true;
    } catch {
      return false;
    }
  });

  handleTrustedIpc("dancoder:clipboard-read-image", async () => {
    try {
      // Legacy Electron (< 45) sync API
      if (typeof clipboard.readImage === "function") {
        const img = clipboard.readImage();
        if (img && !img.isEmpty()) {
          const size = img.getSize();
          return { dataUrl: img.toDataURL(), width: size.width, height: size.height };
        }
      }
      // Electron 45+ async Web Clipboard API
      if (typeof clipboard.read === "function") {
        const imageMimes = ["image/png", "image/jpeg", "image/webp", "image/bmp"];
        for (const mime of imageMimes) {
          if (typeof clipboard.has === "function") {
            const exists = await clipboard.has(mime).catch(() => false);
            if (!exists) continue;
          }
          const items = await clipboard.read(mime).catch(() => []);
          if (!Array.isArray(items) || items.length === 0) continue;
          for (const item of items) {
            if (item && typeof item.getType === "function") {
              const matchedMime =
                Array.isArray(item.types) && item.types.includes(mime)
                  ? mime
                  : Array.isArray(item.types)
                    ? item.types.find((t) => t.startsWith("image/"))
                    : mime;
              if (!matchedMime) continue;
              const blob = await item.getType(matchedMime);
              const buf = Buffer.from(await blob.arrayBuffer());
              if (buf.length === 0) continue;
              const img = nativeImage.createFromBuffer(buf);
              if (img && !img.isEmpty()) {
                const size = img.getSize();
                return {
                  dataUrl:
                    matchedMime === "image/png" || matchedMime === "image/jpeg" || matchedMime === "image/webp"
                      ? `data:${matchedMime};base64,${buf.toString("base64")}`
                      : img.toDataURL(),
                  width: size.width,
                  height: size.height,
                };
              }
            }
          }
        }
      }
      return null;
    } catch {
      return null;
    }
  });

  // Ultra-lightweight clipboard preview (no PNG/base64 encoding) for real-time live polling
  handleTrustedIpc("dancoder:clipboard-preview", async () => {
    try {
      // Legacy Electron (< 45)
      if (typeof clipboard.availableFormats === "function" && typeof clipboard.readImage === "function") {
        const formats = clipboard.availableFormats();
        if (formats.some((f) => f.startsWith("image/"))) {
          const img = clipboard.readImage();
          if (img && !img.isEmpty()) {
            const size = img.getSize();
            return { kind: "image", summary: `截屏图片 (${size.width}×${size.height})` };
          }
        }
      } else if (typeof clipboard.has === "function") {
        // Electron 45+ async API — zero-encoding check
        const imageMimes = ["image/png", "image/jpeg", "image/webp", "image/bmp"];
        for (const mime of imageMimes) {
          if (await clipboard.has(mime).catch(() => false)) {
            return { kind: "image", summary: "截屏图片（就绪，点下方按钮直接识别）" };
          }
        }
      }
      const rawText = await clipboard.readText();
      const text = (typeof rawText === "string" ? rawText : "").trim();
      if (text) {
        const oneLine = text.replace(/\s+/g, " ");
        return { kind: "text", summary: oneLine.length > 42 ? `${oneLine.slice(0, 42)}…` : oneLine };
      }
      return { kind: "empty", summary: "" };
    } catch {
      return { kind: "empty", summary: "" };
    }
  });

  petController.registerIpcHandlers();

  handleTrustedIpc("dancoder:show-main-window", () => {
    showOrCreateMainWindow();
    return true;
  });

  handleTrustedIpc("dancoder:quit-app", () => {
    isQuitting = true;
    app.quit();
    return true;
  });
}

if (gotSingleInstanceLock) {
app.whenReady().then(async () => {
  try {
    registerIpcHandlers();
    const bridge = await startLocalBridge();
    mainWindow = createMainWindow(bridge.url);
    ensureTray();
    petController.registerHotkey();
    if (readPetConfigSync().enabled) {
      petController.createWindow();
      updateTrayMenu();
    }

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0 && bridgeHandle) {
        mainWindow = createMainWindow(bridgeHandle.url);
      } else {
        showOrCreateMainWindow();
      }
    });
  } catch (err) {
    dialog.showErrorBox("DanCoder 启动失败", String(err && err.message ? err.message : err));
    await shutdownBackend();
    app.quit();
  }
});
}

app.on("before-quit", (e) => {
  isQuitting = true;
  try {
    globalShortcut.unregisterAll();
  } catch {
    // ignore
  }
  if (sleepBlockerId !== null && powerSaveBlocker.isStarted(sleepBlockerId)) {
    try {
      powerSaveBlocker.stop(sleepBlockerId);
    } catch {
      // ignore
    }
  }
  sleepBlockerId = null;
  preventSleepSources.clear();
  if (tray) {
    try {
      tray.destroy();
    } catch {
      // ignore
    }
    tray = null;
  }
  if (!shuttingDown && (bridgeHandle || controller)) {
    e.preventDefault();
    let finished = false;
    const finishQuit = () => {
      if (finished) return;
      finished = true;
      clearTimeout(quitTimer);
      app.quit();
    };
    const quitTimer = setTimeout(finishQuit, 3000);
    void shutdownBackend().finally(finishQuit);
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && (isQuitting || !readPetConfigSync().enabled)) {
    app.quit();
  }
});
