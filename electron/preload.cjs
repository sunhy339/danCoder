"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("dancoderDesktop", {
  isElectron: true,
  platform: process.platform,
  pickFolder: () => ipcRenderer.invoke("dancoder:pick-folder"),
  setTitleBarTheme: (dark) => ipcRenderer.invoke("dancoder:set-titlebar-theme", Boolean(dark)),
});
