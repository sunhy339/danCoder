"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("dancoderDesktop", {
  isElectron: true,
  platform: process.platform,
  pickFolder: () => ipcRenderer.invoke("dancoder:pick-folder"),
  setTitleBarTheme: (dark) => ipcRenderer.invoke("dancoder:set-titlebar-theme", Boolean(dark)),
  setPreventSleep: (enabled, source) => ipcRenderer.invoke("dancoder:set-prevent-sleep", Boolean(enabled), source || "general"),
  getAutoLaunch: () => ipcRenderer.invoke("dancoder:get-auto-launch"),
  setAutoLaunch: (enabled) => ipcRenderer.invoke("dancoder:set-auto-launch", Boolean(enabled)),
  readClipboardText: () => ipcRenderer.invoke("dancoder:clipboard-read"),
  writeClipboardText: (text) => ipcRenderer.invoke("dancoder:clipboard-write", String(text ?? "")),
  readClipboardImage: () => ipcRenderer.invoke("dancoder:clipboard-read-image"),
  readClipboardPreview: () => ipcRenderer.invoke("dancoder:clipboard-preview"),
  // Desktop Pet & Tray APIs
  getPetEnabled: () => ipcRenderer.invoke("dancoder:pet-get-enabled"),
  setPetEnabled: (enabled) => ipcRenderer.invoke("dancoder:pet-set-enabled", Boolean(enabled)),
  setPetExpanded: (expanded, width, height) =>
    ipcRenderer.invoke("dancoder:pet-set-expanded", Boolean(expanded), width, height),
  startPetDrag: () => ipcRenderer.invoke("dancoder:pet-start-drag"),
  stopPetDrag: () => ipcRenderer.invoke("dancoder:pet-stop-drag"),
  movePetBy: (dx, dy) => ipcRenderer.invoke("dancoder:pet-move-by", Number(dx) || 0, Number(dy) || 0),
  savePetPosition: () => ipcRenderer.invoke("dancoder:pet-save-position"),
  pickPetSkin: () => ipcRenderer.invoke("dancoder:pick-pet-skin"),
  showMainWindow: () => ipcRenderer.invoke("dancoder:show-main-window"),
  quitApp: () => ipcRenderer.invoke("dancoder:quit-app"),
  onPetSummon: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("dancoder:pet-summon", listener);
    return () => ipcRenderer.removeListener("dancoder:pet-summon", listener);
  },
});
