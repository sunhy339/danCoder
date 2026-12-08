"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("dancoderDesktop", {
  isElectron: true,
  platform: process.platform,
  pickFolder: () => ipcRenderer.invoke("dancoder:pick-folder"),
  setTitleBarTheme: (dark) => ipcRenderer.invoke("dancoder:set-titlebar-theme", Boolean(dark)),
  setPreventSleep: (enabled) => ipcRenderer.invoke("dancoder:set-prevent-sleep", Boolean(enabled)),
  getAutoLaunch: () => ipcRenderer.invoke("dancoder:get-auto-launch"),
  setAutoLaunch: (enabled) => ipcRenderer.invoke("dancoder:set-auto-launch", Boolean(enabled)),
  readClipboardText: () => ipcRenderer.invoke("dancoder:clipboard-read"),
  writeClipboardText: (text) => ipcRenderer.invoke("dancoder:clipboard-write", String(text ?? "")),
});
