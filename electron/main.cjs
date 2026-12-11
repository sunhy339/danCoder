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
  screen,
  shell,
} = require("electron");

// Ensure local bridge HTTP/SSE/WebSocket traffic always bypasses system proxies (e.g. Clash/V2Ray)
app.commandLine.appendSwitch("proxy-bypass-list", "<-loopback>;127.0.0.1;localhost;[::1]");

let mainWindow = null;
let petWindow = null;
let tray = null;
let bridgeHandle = null;
let controller = null;
let shuttingDown = false;
let isQuitting = false;
let sleepBlockerId = null;

const PET_COLLAPSED_W = 128;
const PET_COLLAPSED_H = 136;
const PET_EXPANDED_W = 392;
const PET_EXPANDED_H = 486;
let petExpanded = false;
let petTargetW = PET_COLLAPSED_W;
let petTargetH = PET_COLLAPSED_H;
let petAnchorRight = null;
let petAnchorBottom = null;
let petDragTimer = null;
let petDragMoved = false;

function getPetConfigFile() {
  return path.join(os.homedir(), ".dancoder", "pet.json");
}

function readPetConfigSync() {
  try {
    const file = getPetConfigFile();
    if (!fs.existsSync(file)) return { enabled: false, hotkey: "Alt+Space" };
    return JSON.parse(fs.readFileSync(file, "utf8")) || { enabled: false, hotkey: "Alt+Space" };
  } catch {
    return { enabled: false, hotkey: "Alt+Space" };
  }
}

function writePetConfigSync(patch) {
  try {
    const file = getPetConfigFile();
    const cur = readPetConfigSync();
    const next = { ...cur, ...patch };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(next, null, 2), "utf8");
    return next;
  } catch {
    return readPetConfigSync();
  }
}

function stopPetDragLoop(save = true) {
  if (petDragTimer) {
    clearInterval(petDragTimer);
    petDragTimer = null;
  }
  const moved = petDragMoved;
  petDragMoved = false;
  if (moved && save && petWindow && !petWindow.isDestroyed()) {
    const cur = petWindow.getBounds();
    const collapsedX = (petAnchorRight ?? cur.x + cur.width) - PET_COLLAPSED_W;
    const collapsedY = (petAnchorBottom ?? cur.y + cur.height) - PET_COLLAPSED_H;
    writePetConfigSync({ x: Math.round(collapsedX), y: Math.round(collapsedY) });
  }
  return moved;
}

function startPetDragLoop() {
  stopPetDragLoop(false);
  if (!petWindow || petWindow.isDestroyed()) return false;
  const startCursor = screen.getCursorScreenPoint();
  const startBounds = petWindow.getBounds();
  const fixedW = petTargetW;
  const fixedH = petTargetH;
  let lastCursorX = startCursor.x;
  let lastCursorY = startCursor.y;
  let lastAppliedX = startBounds.x;
  let lastAppliedY = startBounds.y;
  petDragMoved = false;

  petDragTimer = setInterval(() => {
    if (!petWindow || petWindow.isDestroyed()) {
      stopPetDragLoop(false);
      return;
    }
    const curCursor = screen.getCursorScreenPoint();
    if (curCursor.x === lastCursorX && curCursor.y === lastCursorY) {
      return;
    }
    lastCursorX = curCursor.x;
    lastCursorY = curCursor.y;

    const dx = curCursor.x - startCursor.x;
    const dy = curCursor.y - startCursor.y;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      petDragMoved = true;
    }
    if (!petDragMoved) return;
    const target = clampRectToWorkArea(
      startBounds.x + dx,
      startBounds.y + dy,
      fixedW,
      fixedH,
    );
    if (target.x === lastAppliedX && target.y === lastAppliedY) {
      return;
    }
    lastAppliedX = target.x;
    lastAppliedY = target.y;
    // Always pass fixed logical width/height to setBounds (never setPosition) to prevent
    // Windows fractional-DPI (125%/150%) cumulative window growth & bottom-right drift.
    petWindow.setBounds({ x: target.x, y: target.y, width: fixedW, height: fixedH }, false);
    petAnchorRight = target.x + fixedW;
    petAnchorBottom = target.y + fixedH;
  }, 16);
  return true;
}
function clampRectToWorkArea(x, y, width, height) {
  const display = screen.getDisplayNearestPoint({ x: Math.round(x + width / 2), y: Math.round(y + height / 2) });
  const wa = display.workArea;
  const cx = Math.max(wa.x, Math.min(wa.x + wa.width - width, Math.round(x)));
  const cy = Math.max(wa.y, Math.min(wa.y + wa.height - height, Math.round(y)));
  return { x: cx, y: cy, width, height };
}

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

function createPetWindow() {
  if (!bridgeHandle) return null;
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.show();
    return petWindow;
  }
  const cfg = readPetConfigSync();
  const primary = screen.getPrimaryDisplay().workArea;
  const initX = typeof cfg.x === "number" ? cfg.x : primary.x + primary.width - PET_COLLAPSED_W - 28;
  const initY = typeof cfg.y === "number" ? cfg.y : primary.y + primary.height - PET_COLLAPSED_H - 28;
  const rect = clampRectToWorkArea(initX, initY, PET_COLLAPSED_W, PET_COLLAPSED_H);
  petExpanded = false;
  petTargetW = PET_COLLAPSED_W;
  petTargetH = PET_COLLAPSED_H;
  petAnchorRight = rect.x + PET_COLLAPSED_W;
  petAnchorBottom = rect.y + PET_COLLAPSED_H;

  const win = new BrowserWindow({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    backgroundColor: "#00000000",
    title: "DanCoder Pet",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.setAlwaysOnTop(true, "floating");
  win.on("closed", () => {
    stopPetDragLoop(false);
    if (petWindow === win) {
      petWindow = null;
      petExpanded = false;
    }
  });

  const petUrl = `${bridgeHandle.url}/?mode=pet`;
  void win.loadURL(petUrl);
  petWindow = win;
  return win;
}

function setPetExpandedState(expanded, customW, customH) {
  if (!petWindow || petWindow.isDestroyed()) return false;
  const cur = petWindow.getBounds();
  if (!petExpanded && expanded) {
    petAnchorRight = cur.x + petTargetW;
    petAnchorBottom = cur.y + petTargetH;
  }
  const targetW = expanded ? Math.min(480, Math.max(320, Number(customW) || PET_EXPANDED_W)) : PET_COLLAPSED_W;
  const targetH = expanded ? Math.min(620, Math.max(300, Number(customH) || PET_EXPANDED_H)) : PET_COLLAPSED_H;
  const right = petAnchorRight ?? cur.x + petTargetW;
  const bottom = petAnchorBottom ?? cur.y + petTargetH;
  const nextRect = clampRectToWorkArea(right - targetW, bottom - targetH, targetW, targetH);
  petTargetW = targetW;
  petTargetH = targetH;
  petWindow.setBounds(nextRect, false);
  petExpanded = Boolean(expanded);
  if (expanded) {
    petWindow.show();
    petWindow.focus();
  }
  return true;
}

function updateTrayMenu() {
  if (!tray) return;
  const petAlive = Boolean(petWindow && !petWindow.isDestroyed());
  const menu = Menu.buildFromTemplate([
    { label: "打开 DanCoder 主窗口", click: () => showOrCreateMainWindow() },
    {
      label: "极速微问答 (Alt+Space)",
      click: () => {
        const win = createPetWindow();
        if (win) {
          setPetExpandedState(true);
          win.webContents.send("dancoder:pet-summon", { tab: "quick" });
        }
      },
    },
    { type: "separator" },
    {
      label: petAlive ? "隐藏桌面宠物" : "显示桌面宠物",
      click: () => {
        if (petAlive) {
          writePetConfigSync({ enabled: false });
          petWindow?.close();
        } else {
          writePetConfigSync({ enabled: true });
          createPetWindow();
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

function registerPetHotkey() {
  try {
    globalShortcut.unregisterAll();
    const cfg = readPetConfigSync();
    const accelerator = cfg.hotkey || "Alt+Space";
    globalShortcut.register(accelerator, () => {
      const win = createPetWindow();
      if (!win) return;
      if (petExpanded && win.isFocused()) {
        setPetExpandedState(false);
        return;
      }
      setPetExpandedState(true);
      setTimeout(() => {
        if (petWindow && !petWindow.isDestroyed()) {
          petWindow.webContents.send("dancoder:pet-summon", { tab: "quick" });
        }
      }, 60);
    });
  } catch {
    // ignore shortcut collision with other apps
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
      webviewTag: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (/^https?:\/\//i.test(targetUrl)) {
      void shell.openExternal(targetUrl);
    }
    return { action: "deny" };
  });

  win.on("close", (e) => {
    const petCfg = readPetConfigSync();
    const petRunning = Boolean(petWindow && !petWindow.isDestroyed());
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

  ipcMain.handle("dancoder:clipboard-read-image", () => {
    try {
      const img = clipboard.readImage();
      if (!img || img.isEmpty()) return null;
      const size = img.getSize();
      return {
        dataUrl: img.toDataURL(),
        width: size.width,
        height: size.height,
      };
    } catch {
      return null;
    }
  });

  // Ultra-lightweight clipboard preview (no PNG/base64 encoding) for real-time live polling
  ipcMain.handle("dancoder:clipboard-preview", () => {
    try {
      const formats = clipboard.availableFormats();
      if (formats.some((f) => f.startsWith("image/"))) {
        const img = clipboard.readImage();
        if (img && !img.isEmpty()) {
          const size = img.getSize();
          return { kind: "image", summary: `截屏图片 (${size.width}×${size.height})` };
        }
      }
      const text = (clipboard.readText() || "").trim();
      if (text) {
        const oneLine = text.replace(/\s+/g, " ");
        return { kind: "text", summary: oneLine.length > 42 ? `${oneLine.slice(0, 42)}…` : oneLine };
      }
      return { kind: "empty", summary: "" };
    } catch {
      return { kind: "empty", summary: "" };
    }
  });

  ipcMain.handle("dancoder:pet-get-enabled", () => {
    return Boolean(readPetConfigSync().enabled);
  });

  ipcMain.handle("dancoder:pet-set-enabled", (_event, enabled) => {
    const next = Boolean(enabled);
    writePetConfigSync({ enabled: next });
    if (next) {
      ensureTray();
      createPetWindow();
    } else if (petWindow && !petWindow.isDestroyed()) {
      petWindow.close();
    }
    updateTrayMenu();
    return next;
  });

  ipcMain.handle("dancoder:pet-set-expanded", (_event, expanded, w, h) => {
    return setPetExpandedState(Boolean(expanded), w, h);
  });

  ipcMain.handle("dancoder:pet-start-drag", () => {
    return startPetDragLoop();
  });

  ipcMain.handle("dancoder:pet-stop-drag", () => {
    return { moved: stopPetDragLoop(true) };
  });

  ipcMain.handle("dancoder:pet-move-by", (_event, dx, dy) => {
    if (!petWindow || petWindow.isDestroyed()) return false;
    const cur = petWindow.getBounds();
    const next = clampRectToWorkArea(cur.x + dx, cur.y + dy, petTargetW, petTargetH);
    petWindow.setBounds({ x: next.x, y: next.y, width: petTargetW, height: petTargetH }, false);
    petAnchorRight = next.x + petTargetW;
    petAnchorBottom = next.y + petTargetH;
    return true;
  });

  ipcMain.handle("dancoder:pet-save-position", () => {
    if (!petWindow || petWindow.isDestroyed()) return false;
    const cur = petWindow.getBounds();
    const collapsedX = (petAnchorRight ?? cur.x + cur.width) - PET_COLLAPSED_W;
    const collapsedY = (petAnchorBottom ?? cur.y + cur.height) - PET_COLLAPSED_H;
    writePetConfigSync({ x: Math.round(collapsedX), y: Math.round(collapsedY) });
    return true;
  });

  ipcMain.handle("dancoder:pick-pet-skin", async () => {
    const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : petWindow ?? undefined;
    const res = await dialog.showOpenDialog(parent, {
      title: "选择桌面宠物皮肤图片（PNG / GIF / WebP / SVG）",
      properties: ["openFile"],
      filters: [{ name: "图片与动图", extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg"] }],
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) return null;
    const picked = res.filePaths[0];
    writePetConfigSync({
      skinType: "custom",
      skinPath: picked,
      skinName: path.basename(picked),
    });
    return { path: picked, name: path.basename(picked) };
  });

  ipcMain.handle("dancoder:show-main-window", () => {
    showOrCreateMainWindow();
    return true;
  });

  ipcMain.handle("dancoder:quit-app", () => {
    isQuitting = true;
    app.quit();
    return true;
  });
}

app.whenReady().then(async () => {
  try {
    registerIpcHandlers();
    const bridge = await startLocalBridge();
    mainWindow = createMainWindow(bridge.url);
    ensureTray();
    registerPetHotkey();
    if (readPetConfigSync().enabled) {
      createPetWindow();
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

app.on("before-quit", (e) => {
  isQuitting = true;
  try {
    globalShortcut.unregisterAll();
  } catch {
    // ignore
  }
  if (!shuttingDown && (bridgeHandle || controller)) {
    e.preventDefault();
    void shutdownBackend().finally(() => {
      app.quit();
    });
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && (isQuitting || !readPetConfigSync().enabled)) {
    app.quit();
  }
});
