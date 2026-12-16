"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { BrowserWindow, dialog, globalShortcut, ipcMain, screen, shell } = require("electron");

const PET_COLLAPSED_W = 128;
const PET_COLLAPSED_H = 136;
const PET_EXPANDED_W = 392;
const PET_EXPANDED_H = 486;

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

function clampRectToWorkArea(x, y, width, height) {
  const display = screen.getDisplayNearestPoint({
    x: Math.round(x + width / 2),
    y: Math.round(y + height / 2),
  });
  const wa = display.workArea;
  const cx = Math.max(wa.x, Math.min(wa.x + wa.width - width, Math.round(x)));
  const cy = Math.max(wa.y, Math.min(wa.y + wa.height - height, Math.round(y)));
  return { x: cx, y: cy, width, height };
}

/**
 * Encapsulates Desktop Pet floating window lifecycle, DPI-safe 60fps cursor drag loop,
 * global hotkey toggle, and pet-specific IPC handlers.
 */
function createPetWindowController(host) {
  let petWindow = null;
  let petExpanded = false;
  let petTargetW = PET_COLLAPSED_W;
  let petTargetH = PET_COLLAPSED_H;
  let petAnchorRight = null;
  let petAnchorBottom = null;
  let petDragTimer = null;
  let petDragMoved = false;

  function isAlive() {
    return Boolean(petWindow && !petWindow.isDestroyed());
  }

  function stopDragLoop(save = true) {
    if (petDragTimer) {
      clearInterval(petDragTimer);
      petDragTimer = null;
    }
    const moved = petDragMoved;
    petDragMoved = false;
    if (moved && save && isAlive()) {
      const cur = petWindow.getBounds();
      const collapsedX = (petAnchorRight ?? cur.x + cur.width) - PET_COLLAPSED_W;
      const collapsedY = (petAnchorBottom ?? cur.y + cur.height) - PET_COLLAPSED_H;
      writePetConfigSync({ x: Math.round(collapsedX), y: Math.round(collapsedY) });
    }
    return moved;
  }

  function startDragLoop() {
    stopDragLoop(false);
    if (!isAlive()) return false;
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
      if (!isAlive()) {
        stopDragLoop(false);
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
      const target = clampRectToWorkArea(startBounds.x + dx, startBounds.y + dy, fixedW, fixedH);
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

  function createWindow() {
    const bridgeUrl = host.getBridgeUrl();
    if (!bridgeUrl) return null;
    if (isAlive()) {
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
    win.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
      if (/^https?:\/\//i.test(targetUrl)) {
        void shell.openExternal(targetUrl);
      }
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (event, navUrl) => {
      const allowedPrefix = host.getBridgeUrl() || bridgeUrl;
      if (!navUrl.startsWith(allowedPrefix)) {
        event.preventDefault();
        if (/^https?:\/\//i.test(navUrl)) {
          void shell.openExternal(navUrl);
        }
      }
    });
    win.on("closed", () => {
      stopDragLoop(false);
      if (petWindow === win) {
        petWindow = null;
        petExpanded = false;
      }
    });

    void win.loadURL(`${bridgeUrl}/?mode=pet`);
    petWindow = win;
    return win;
  }

  function setExpandedState(expanded, customW, customH) {
    if (!isAlive()) return false;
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

  function closeWindow() {
    if (isAlive()) {
      petWindow.close();
    }
  }

  function dispatchPetSummon(win, tab) {
    const emit = () => {
      if (isAlive() && petWindow === win) {
        win.webContents.send("dancoder:pet-summon", { tab });
      }
    };
    if (win.webContents.isLoading()) {
      win.webContents.once("did-finish-load", emit);
    } else {
      setTimeout(emit, 60);
    }
  }

  function summon(tab = "quick") {
    const win = createWindow();
    if (!win) return;
    setExpandedState(true);
    dispatchPetSummon(win, tab);
  }

  function registerHotkey() {
    try {
      globalShortcut.unregisterAll();
      const cfg = readPetConfigSync();
      const accelerator = cfg.hotkey || "Alt+Space";
      globalShortcut.register(accelerator, () => {
        const win = createWindow();
        if (!win) return;
        if (petExpanded && win.isFocused()) {
          setExpandedState(false);
          return;
        }
        setExpandedState(true);
        dispatchPetSummon(win, "quick");
      });
    } catch {
      // ignore shortcut collision with other apps
    }
  }

  function handleTrusted(channel, handler) {
    ipcMain.handle(channel, (event, ...args) => {
      if (typeof host.assertTrustedSender === "function") {
        host.assertTrustedSender(event);
      }
      return handler(event, ...args);
    });
  }

  function registerIpcHandlers() {
    handleTrusted("dancoder:pet-get-enabled", () => {
      return Boolean(readPetConfigSync().enabled);
    });

    handleTrusted("dancoder:pet-set-enabled", (_event, enabled) => {
      const next = Boolean(enabled);
      writePetConfigSync({ enabled: next });
      if (next) {
        host.ensureTray();
        createWindow();
      } else {
        closeWindow();
      }
      host.updateTrayMenu();
      return next;
    });

    handleTrusted("dancoder:pet-set-expanded", (_event, expanded, w, h) => {
      return setExpandedState(Boolean(expanded), w, h);
    });

    handleTrusted("dancoder:pet-start-drag", () => {
      return startDragLoop();
    });

    handleTrusted("dancoder:pet-stop-drag", () => {
      return { moved: stopDragLoop(true) };
    });

    handleTrusted("dancoder:pet-move-by", (_event, dx, dy) => {
      if (!isAlive()) return false;
      const cur = petWindow.getBounds();
      const next = clampRectToWorkArea(cur.x + dx, cur.y + dy, petTargetW, petTargetH);
      petWindow.setBounds({ x: next.x, y: next.y, width: petTargetW, height: petTargetH }, false);
      petAnchorRight = next.x + petTargetW;
      petAnchorBottom = next.y + petTargetH;
      return true;
    });

    handleTrusted("dancoder:pet-save-position", () => {
      if (!isAlive()) return false;
      const cur = petWindow.getBounds();
      const collapsedX = (petAnchorRight ?? cur.x + cur.width) - PET_COLLAPSED_W;
      const collapsedY = (petAnchorBottom ?? cur.y + cur.height) - PET_COLLAPSED_H;
      writePetConfigSync({ x: Math.round(collapsedX), y: Math.round(collapsedY) });
      return true;
    });

    handleTrusted("dancoder:pick-pet-skin", async () => {
      const mainWin = host.getMainWindow();
      const parent = mainWin && !mainWin.isDestroyed() ? mainWin : isAlive() ? petWindow : undefined;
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
  }

  return {
    isAlive,
    createWindow,
    closeWindow,
    setExpandedState,
    summon,
    registerHotkey,
    registerIpcHandlers,
  };
}

module.exports = {
  readPetConfigSync,
  writePetConfigSync,
  createPetWindowController,
};
