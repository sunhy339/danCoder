import { create } from "zustand";

export type MainView = "chat" | "schedules" | "mobile" | "connectors" | "workflows" | "settings";
export type CenterTabId = "schedules" | "mobile" | "connectors" | "workflows" | "settings";
export type SettingsTabId =
  | "model"
  | "general"
  | "permissions"
  | "im"
  | "agents"
  | "memory"
  | "browser"
  | "computer"
  | "usage"
  | "about";

function readBoolStorage(key: string, fallback: boolean): boolean {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    // ignore storage errors in non-browser/test environments
  }
  return fallback;
}

function writeBoolStorage(key: string, value: boolean): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, value ? "true" : "false");
    }
  } catch {
    // ignore
  }
}

export interface UIStoreState {
  activeView: MainView;
  openCenterTabs: CenterTabId[];
  activeSettingsTab: SettingsTabId;
  showLeft: boolean;
  showRight: boolean;
  showTerminal: boolean;
  showPalette: boolean;
  experimentalWorkflows: boolean;

  setActiveView: (view: MainView) => void;
  openView: (view: MainView) => void;
  closeCenterTab: (tab: CenterTabId) => void;
  setActiveSettingsTab: (tab: SettingsTabId) => void;
  openSettingsSection: (tab: SettingsTabId) => void;
  setShowLeft: (v: boolean | ((prev: boolean) => boolean)) => void;
  setShowRight: (v: boolean | ((prev: boolean) => boolean)) => void;
  setShowTerminal: (v: boolean | ((prev: boolean) => boolean)) => void;
  setShowPalette: (v: boolean | ((prev: boolean) => boolean)) => void;
  setExperimentalWorkflows: (v: boolean) => void;
}

export const useUIStore = create<UIStoreState>((set) => ({
  activeView: "chat",
  openCenterTabs: [],
  activeSettingsTab: "model",
  showLeft: readBoolStorage("dc_ui_show_left", true),
  showRight: readBoolStorage("dc_ui_show_right", true),
  showTerminal: false,
  showPalette: false,
  experimentalWorkflows: readBoolStorage("dc_ui_exp_workflows", false),

  setActiveView: (view) => set({ activeView: view }),

  openView: (view) =>
    set((s) => ({
      activeView: view,
      openCenterTabs:
        view !== "chat" && !s.openCenterTabs.includes(view)
          ? [...s.openCenterTabs, view]
          : s.openCenterTabs,
    })),

  closeCenterTab: (tab) =>
    set((s) => ({
      openCenterTabs: s.openCenterTabs.filter((t) => t !== tab),
      activeView: s.activeView === tab ? "chat" : s.activeView,
    })),

  setActiveSettingsTab: (tab) => set({ activeSettingsTab: tab }),

  openSettingsSection: (tab) =>
    set((s) => ({
      activeView: "settings",
      activeSettingsTab: tab,
      openCenterTabs: s.openCenterTabs.includes("settings")
        ? s.openCenterTabs
        : [...s.openCenterTabs, "settings"],
    })),

  setShowLeft: (v) =>
    set((s) => {
      const next = typeof v === "function" ? v(s.showLeft) : v;
      writeBoolStorage("dc_ui_show_left", next);
      return { showLeft: next };
    }),

  setShowRight: (v) =>
    set((s) => {
      const next = typeof v === "function" ? v(s.showRight) : v;
      writeBoolStorage("dc_ui_show_right", next);
      return { showRight: next };
    }),

  setShowTerminal: (v) =>
    set((s) => ({
      showTerminal: typeof v === "function" ? v(s.showTerminal) : v,
    })),

  setShowPalette: (v) =>
    set((s) => ({
      showPalette: typeof v === "function" ? v(s.showPalette) : v,
    })),

  setExperimentalWorkflows: (v) =>
    set((s) => {
      writeBoolStorage("dc_ui_exp_workflows", v);
      return {
        experimentalWorkflows: v,
        openCenterTabs: v ? s.openCenterTabs : s.openCenterTabs.filter((t) => t !== "workflows"),
        activeView: !v && s.activeView === "workflows" ? "chat" : s.activeView,
      };
    }),
}));
