import { useState } from "react";
import type { AppState, WorkspaceEntry } from "../../types";
import { chatStore } from "../../stores/chatStore";
import type { MainView } from "../../components/Sidebar";

export interface UseWorkspaceAndSessionActionsParams {
  state: AppState | null;
  activeView: MainView;
  openSessionTabs: Array<{ sessionId: string; title: string }>;
  openCenterTabs: MainView[];
  setActiveView: (view: MainView) => void;
  setActiveSubagentId: (id: string | null) => void;
  setWorkspaces: (ws: WorkspaceEntry[]) => void;
  setShellError: (msg: string | null) => void;
}

export function useWorkspaceAndSessionActions({
  state,
  activeView,
  openSessionTabs,
  openCenterTabs,
  setActiveView,
  setActiveSubagentId,
  setWorkspaces,
  setShellError,
}: UseWorkspaceAndSessionActionsParams) {
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [folderModalPath, setFolderModalPath] = useState("");
  const [folderModalParent, setFolderModalParent] = useState<string | null>(null);
  const [folderModalDirs, setFolderModalDirs] = useState<Array<{ name: string; path: string }>>([]);
  const [folderModalLoading, setFolderModalLoading] = useState(false);

  const refreshWorkspaces = async () => {
    try {
      const res = await fetch("/api/workspaces");
      if (res.ok) {
        const d = (await res.json()) as { workspaces?: WorkspaceEntry[] };
        if (Array.isArray(d.workspaces)) setWorkspaces(d.workspaces);
      }
    } catch {
      // ignore transient errors
    }
  };

  const applySwitchedWorkspaceState = (nextState: AppState, nextWorkspaces?: WorkspaceEntry[]) => {
    chatStore.resetStreamCursors();
    chatStore.setQueuedSteers([]);
    chatStore.applyAuthoritativeState(nextState, { forceHydrate: true, replaceTabs: true });
    if (nextWorkspaces) setWorkspaces(nextWorkspaces);
    setActiveView("chat");
  };

  const loadFolderModalDirs = async (targetPath?: string) => {
    setFolderModalLoading(true);
    try {
      const q = targetPath ? `?path=${encodeURIComponent(targetPath)}` : "";
      const res = await fetch(`/api/fs/dirs${q}`);
      const data = (await res.json()) as {
        current?: string;
        parent?: string | null;
        entries?: Array<{ name: string; path: string }>;
        error?: string;
      };
      if (res.ok && data.current) {
        setFolderModalPath(data.current);
        setFolderModalParent(data.parent ?? null);
        setFolderModalDirs(data.entries ?? []);
      }
    } finally {
      setFolderModalLoading(false);
    }
  };

  const addAndSwitchWorkspace = async (trimmed: string) => {
    try {
      const res = await fetch("/api/workspaces/add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: trimmed, switchTo: true }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        state?: AppState;
        workspaces?: WorkspaceEntry[];
        workspace?: WorkspaceEntry;
      };
      if (!res.ok || !data.ok) {
        setShellError(data.error || "添加项目文件夹失败");
        return;
      }
      if (data.state) {
        applySwitchedWorkspaceState(data.state, data.workspaces);
      } else if (data.workspaces) {
        setWorkspaces(data.workspaces);
      }
      setFolderModalOpen(false);
    } catch (err) {
      setShellError(`添加项目失败：${(err as Error).message}`);
    }
  };

  const handleAddWorkspace = async () => {
    if (window.dancoderDesktop?.pickFolder) {
      const picked = await window.dancoderDesktop.pickFolder();
      if (picked?.trim()) await addAndSwitchWorkspace(picked.trim());
      return;
    }
    try {
      const res = await fetch("/api/workspaces/pick-folder", { method: "POST" });
      const data = (await res.json()) as {
        ok?: boolean;
        path?: string | null;
        cancelled?: boolean;
        unsupported?: boolean;
      };
      if (res.ok && data.ok) {
        if (data.path?.trim()) await addAndSwitchWorkspace(data.path.trim());
        return;
      }
    } catch {
      // fall through to in-app folder modal
    }
    setFolderModalOpen(true);
    void loadFolderModalDirs();
  };

  const handleSwitchWorkspace = async (dirPath: string) => {
    try {
      const res = await fetch("/api/workspaces/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: dirPath }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        state?: AppState;
        workspaces?: WorkspaceEntry[];
      };
      if (!res.ok || !data.ok || !data.state) {
        setShellError(data.error || "切换项目失败");
        return;
      }
      applySwitchedWorkspaceState(data.state, data.workspaces);
    } catch (err) {
      setShellError(`切换项目失败：${(err as Error).message}`);
    }
  };

  const handlePinWorkspace = async (dirPath: string) => {
    try {
      const res = await fetch("/api/workspaces/pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: dirPath }),
      });
      const data = (await res.json()) as { ok?: boolean; workspaces?: WorkspaceEntry[] };
      if (res.ok && data.workspaces) {
        setWorkspaces(data.workspaces);
      }
    } catch {
      setShellError("置顶操作失败");
    }
  };

  const handleCreateWorkspace = async (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      const res = await fetch("/api/workspaces/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        state?: AppState;
        workspaces?: WorkspaceEntry[];
      };
      if (!res.ok || !data.ok || !data.state) {
        setShellError(data.error || "新建文件夹失败");
        return;
      }
      applySwitchedWorkspaceState(data.state, data.workspaces);
    } catch (err) {
      setShellError(`新建文件夹失败：${(err as Error).message}`);
    }
  };

  const handleRemoveWorkspace = async (dirPath: string) => {
    try {
      const res = await fetch("/api/workspaces", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: dirPath }),
      });
      const data = (await res.json()) as { ok?: boolean; workspaces?: WorkspaceEntry[] };
      if (res.ok && data.workspaces) {
        setWorkspaces(data.workspaces);
      }
    } catch {
      setShellError("移除项目失败");
    }
  };

  const handleNewSession = async (workspacePath?: string) => {
    if (
      workspacePath &&
      state?.workspaceRoot &&
      workspacePath.replace(/\\/g, "/").toLowerCase() !== state.workspaceRoot.replace(/\\/g, "/").toLowerCase()
    ) {
      await handleSwitchWorkspace(workspacePath);
    }
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: "/clear" }),
    });
    const data = (await res.json()) as { state?: AppState };
    chatStore.setActiveTimeline([]);
    setActiveView("chat");
    setActiveSubagentId(null);
    chatStore.resetStreamCursors();
    if (data.state) {
      chatStore.applyAuthoritativeState(data.state, { forceHydrate: true });
      chatStore.setSessionTimeline(data.state.sessionId, []);
    }
    void refreshWorkspaces();
  };

  const handleResumeSession = async (id: string, workspacePath?: string) => {
    const sameWorkspace =
      !workspacePath ||
      (state?.workspaceRoot &&
        workspacePath.replace(/\\/g, "/").toLowerCase() === state.workspaceRoot.replace(/\\/g, "/").toLowerCase());
    if (state && state.sessionId === id && sameWorkspace) {
      if (activeView !== "chat") setActiveView("chat");
      return;
    }
    try {
      const res = await fetch("/api/sessions/resume", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: id, workspacePath }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; state?: AppState };
      setActiveView("chat");
      setActiveSubagentId(null);
      chatStore.resetStreamCursors();
      if (res.ok && data.state) {
        chatStore.applyAuthoritativeState(data.state, { forceHydrate: true });
        void refreshWorkspaces();
      } else {
        chatStore.setOpenSessionTabs((prev) => prev.filter((t) => t.sessionId !== id));
        if (data.state) {
          chatStore.applyAuthoritativeState(data.state);
        }
        void refreshWorkspaces();
      }
    } catch {
      setShellError("切换会话失败，请确认 DanCoder 桌面端服务正在运行");
    }
  };

  const handleRenameSession = async (sessionId: string, title: string) => {
    try {
      const res = await fetch("/api/sessions/rename", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, title }),
      });
      const data = (await res.json()) as { ok?: boolean; state?: AppState };
      if (res.ok && data.state) {
        chatStore.applyAuthoritativeState(data.state);
        chatStore.setOpenSessionTabs((prev) =>
          prev.map((t) => (t.sessionId === sessionId ? { ...t, title } : t)),
        );
        void refreshWorkspaces();
      }
    } catch {
      setShellError("重命名会话失败");
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      const res = await fetch("/api/sessions", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      });
      const data = (await res.json()) as { ok?: boolean; state?: AppState };
      if (res.ok && data.state) {
        chatStore.applyAuthoritativeState(data.state);
        chatStore.setOpenSessionTabs((prev) => prev.filter((t) => t.sessionId !== sessionId));
        if (state?.sessionId === sessionId) {
          await handleNewSession();
        } else {
          void refreshWorkspaces();
        }
      }
    } catch {
      setShellError("删除会话失败");
    }
  };

  const handleCloseSessionTab = async (sessionId: string) => {
    const remaining = openSessionTabs.filter((t) => t.sessionId !== sessionId);
    if (remaining.length === 0 && openCenterTabs.length === 0) {
      return;
    }
    chatStore.setOpenSessionTabs(remaining);
    if (state?.sessionId === sessionId) {
      if (remaining.length > 0) {
        await handleResumeSession(remaining[remaining.length - 1].sessionId);
      } else if (openCenterTabs.length > 0) {
        setActiveView(openCenterTabs[openCenterTabs.length - 1]);
      } else {
        await handleNewSession();
      }
    }
  };

  return {
    folderModalOpen,
    setFolderModalOpen,
    folderModalPath,
    setFolderModalPath,
    folderModalParent,
    folderModalDirs,
    folderModalLoading,
    refreshWorkspaces,
    loadFolderModalDirs,
    addAndSwitchWorkspace,
    handleAddWorkspace,
    handleSwitchWorkspace,
    handlePinWorkspace,
    handleCreateWorkspace,
    handleRemoveWorkspace,
    handleNewSession,
    handleResumeSession,
    handleRenameSession,
    handleDeleteSession,
    handleCloseSessionTab,
  };
}
