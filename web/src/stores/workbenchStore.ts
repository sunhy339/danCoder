import { create } from "zustand";
import type { OpenWorkbenchTab } from "../components/Inspector";

export type WorkbenchSingletonKind = "files" | "review" | "browser" | "side_chat" | "terminal" | "workflow" | "deliverables";

export interface WorkbenchStoreState {
  activeTab: string;
  openTabs: OpenWorkbenchTab[];
  setActiveTab: (id: string) => void;
  setOpenTabs: (updater: OpenWorkbenchTab[] | ((prev: OpenWorkbenchTab[]) => OpenWorkbenchTab[])) => void;
  openSingletonTab: (kind: WorkbenchSingletonKind, title: string) => void;
  upsertTab: (tab: OpenWorkbenchTab) => void;
  closeTab: (id: string) => void;
  resetToFiles: () => void;
}

const DEFAULT_FILES_TAB: OpenWorkbenchTab = {
  id: "files",
  title: "文件",
  kind: "files",
  path: "",
  content: "",
};

export const useWorkbenchStore = create<WorkbenchStoreState>((set) => ({
  activeTab: "files",
  openTabs: [DEFAULT_FILES_TAB],

  setActiveTab: (id) => set({ activeTab: id }),

  setOpenTabs: (updater) =>
    set((state) => ({
      openTabs: typeof updater === "function" ? updater(state.openTabs) : updater,
    })),

  openSingletonTab: (kind, title) =>
    set((state) => {
      const exists = state.openTabs.some((t) => t.id === kind);
      return {
        openTabs: exists ? state.openTabs : [...state.openTabs, { id: kind, title, kind, path: "", content: "" }],
        activeTab: kind,
      };
    }),

  upsertTab: (tab) =>
    set((state) => {
      const exists = state.openTabs.some((t) => t.id === tab.id);
      return {
        openTabs: exists
          ? state.openTabs.map((t) => (t.id === tab.id ? tab : t))
          : [...state.openTabs, tab],
        activeTab: tab.id,
      };
    }),

  closeTab: (id) =>
    set((state) => {
      const idx = state.openTabs.findIndex((t) => t.id === id);
      if (idx === -1) return state;
      const nextTabs = state.openTabs.filter((t) => t.id !== id);
      if (state.activeTab !== id) {
        return { openTabs: nextTabs };
      }
      const fallback = nextTabs[Math.max(0, idx - 1)]?.id ?? "";
      return { openTabs: nextTabs, activeTab: fallback };
    }),

  resetToFiles: () =>
    set({
      openTabs: [DEFAULT_FILES_TAB],
      activeTab: "files",
    }),
}));
