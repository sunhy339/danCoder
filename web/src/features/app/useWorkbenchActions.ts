import { useEffect, useRef } from "react";
import type { OpenWorkbenchTab } from "../../components/Inspector";
import { chatStore } from "../../stores/chatStore";
import { useWorkbenchStore } from "../../stores/workbenchStore";
import type { MainView } from "../../stores/uiStore";

export function useWorkbenchActions(params: {
  workspaceRoot: string | undefined;
  setActiveView: (v: MainView) => void;
  setShowRight: (show: boolean | ((prev: boolean) => boolean)) => void;
  setShowPalette: (show: boolean | ((prev: boolean) => boolean)) => void;
  setShowTerminal: (show: boolean | ((prev: boolean) => boolean)) => void;
  setRightTab: (id: string) => void;
  setOpenTabs: React.Dispatch<React.SetStateAction<OpenWorkbenchTab[]>>;
  openSingletonTabStore: (
    kind: "files" | "review" | "browser" | "side_chat" | "terminal" | "workflow",
    title: string,
  ) => void;
  closeWorkbenchTabStore: (id: string) => void;
  setShellError: (err: string | null) => void;
}) {
  const {
    workspaceRoot,
    setActiveView,
    setShowRight,
    setShowPalette,
    setShowTerminal,
    setRightTab,
    setOpenTabs,
    openSingletonTabStore,
    closeWorkbenchTabStore,
    setShellError,
  } = params;

  const fileTabSeqRef = useRef(0);
  const diffTabSeqRef = useRef(0);

  const openWorkbenchSingleton = (
    kind: "files" | "review" | "browser" | "side_chat" | "terminal" | "workflow",
    title: string,
  ) => {
    openSingletonTabStore(kind, title);
    setShowRight(true);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const inEditorOrTerminal = Boolean((e.target as HTMLElement | null)?.closest?.(".xterm, .cm-editor"));
      const k = e.key.toLowerCase();
      if (k === "k" && !inEditorOrTerminal) {
        e.preventDefault();
        setShowPalette((v) => !v);
      } else if (e.key === "`") {
        e.preventDefault();
        setShowTerminal((v) => !v);
      } else if (k === "t" && !inEditorOrTerminal) {
        e.preventDefault();
        openWorkbenchSingleton("browser", "新标签页");
      } else if (k === "p" && !inEditorOrTerminal) {
        e.preventDefault();
        openWorkbenchSingleton("files", "文件");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handleOpenFileTab = async (relPath: string) => {
    const tabId = `file:${relPath}`;
    const seq = ++fileTabSeqRef.current;
    try {
      const res = await fetch(`/api/file?path=${encodeURIComponent(relPath)}`);
      const data = (await res.json().catch(() => ({}))) as {
        content?: string;
        truncated?: boolean;
        totalBytes?: number;
        error?: string;
      };
      if (seq !== fileTabSeqRef.current) return;
      if (!res.ok) {
        setShellError(data.error || `打开文件失败 (HTTP ${res.status})`);
        return;
      }
      const title = relPath.split("/").pop() || relPath;
      setOpenTabs((prev) => {
        const exists = prev.some((t) => t.id === tabId);
        const nextTab: OpenWorkbenchTab = {
          id: tabId,
          title,
          kind: "file",
          path: relPath,
          content: data.content ?? data.error ?? "(empty)",
          truncated: Boolean(data.truncated),
          totalBytes: typeof data.totalBytes === "number" ? data.totalBytes : undefined,
        };
        return exists ? prev.map((t) => (t.id === tabId ? nextTab : t)) : [...prev, nextTab];
      });
      setShowRight(true);
      setRightTab(tabId);
    } catch (err) {
      if (seq === fileTabSeqRef.current) setShellError(`打开文件失败：${(err as Error).message}`);
    }
  };

  useEffect(() => {
    const onOpenFileEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<{ path?: string }>).detail;
      if (!detail?.path) return;
      let raw = detail.path.trim();
      try {
        raw = decodeURIComponent(raw);
      } catch {
        // ignore invalid URI encoding
      }
      raw = raw.replace(/^file:\/+/i, "").replace(/#.*$/, "").replace(/\\/g, "/");
      if (/^\/[a-zA-Z]:\//.test(raw)) raw = raw.slice(1);
      const wsNorm = (workspaceRoot ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
      if (wsNorm && raw.toLowerCase().startsWith(wsNorm.toLowerCase() + "/")) {
        raw = raw.slice(wsNorm.length + 1);
      } else {
        raw = raw.replace(/^\.\//, "").replace(/^\/+/, "");
      }
      if (raw) void handleOpenFileTab(raw);
    };
    window.addEventListener("dancoder:open-file", onOpenFileEvent);
    return () => window.removeEventListener("dancoder:open-file", onOpenFileEvent);
  }, [workspaceRoot]);

  useEffect(() => {
    const onOpenUrlEvent = (ev: Event) => {
      const url = (ev as CustomEvent<{ url?: string }>).detail?.url?.trim();
      if (!url) return;
      let tabTitle = "浏览器";
      let originKey = url;
      try {
        const parsed = new URL(url);
        tabTitle = parsed.host || parsed.hostname || "浏览器";
        originKey = parsed.origin || url;
      } catch {
        // fallback title
      }
      setActiveView("chat");
      setShowRight(true);
      let targetTabId = "";
      setOpenTabs((prev) => {
        const match = prev.find((t) => {
          if (t.kind !== "browser" || !t.path) return false;
          try {
            return new URL(t.path).origin === originKey;
          } catch {
            return t.path === url;
          }
        });
        if (match) {
          targetTabId = match.id;
          return prev.map((t) => (t.id === match.id ? { ...t, path: url, title: tabTitle } : t));
        }
        targetTabId = `browser:${Date.now()}`;
        return [...prev, { id: targetTabId, title: tabTitle, kind: "browser", path: url, content: "" }];
      });
      setRightTab(targetTabId);
    };
    window.addEventListener("dancoder:open-url", onOpenUrlEvent);
    return () => window.removeEventListener("dancoder:open-url", onOpenUrlEvent);
  }, []);

  const handleOpenDiffTab = async (relPath: string) => {
    const tabId = `diff:${relPath || "all"}`;
    const seq = ++diffTabSeqRef.current;
    try {
      const res = await fetch(`/api/git-diff?path=${encodeURIComponent(relPath)}`);
      const data = (await res.json().catch(() => ({}))) as { diff?: string; synthetic?: boolean; error?: string };
      if (seq !== diffTabSeqRef.current) return;
      if (!res.ok) {
        setShellError(data.error || `读取 Diff 失败 (HTTP ${res.status})`);
        return;
      }

      const snap = chatStore.getSnapshot();
      const liveTimeline = snap.appState ? (snap.timelinesBySession[snap.appState.sessionId] ?? []) : [];
      const normTarget = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
      let timelineDiff = "";
      if (normTarget) {
        for (let i = liveTimeline.length - 1; i >= 0; i--) {
          const it = liveTimeline[i];
          if (it.kind !== "tool" || !it.diff) continue;
          const a = it.args || {};
          const p = String(a.path || a.file_path || a.filePath || a.target_file || "")
            .replace(/\\/g, "/")
            .replace(/^\.\//, "");
          if (p === normTarget || p.endsWith(`/${normTarget}`) || normTarget.endsWith(`/${p}`)) {
            timelineDiff = it.diff;
            break;
          }
        }
      }

      const bestDiff =
        data.diff?.trim() && !data.synthetic
          ? data.diff
          : timelineDiff.trim() || data.diff?.trim() || "(暂无未暂存改动)";

      const title = relPath ? relPath.split("/").pop() || relPath : "All Diff";
      setOpenTabs((prev) => {
        const exists = prev.some((t) => t.id === tabId);
        const nextTab: OpenWorkbenchTab = { id: tabId, title, kind: "diff", path: relPath, content: bestDiff };
        return exists ? prev.map((t) => (t.id === tabId ? nextTab : t)) : [...prev, nextTab];
      });
      setShowRight(true);
      setRightTab(tabId);
    } catch (err) {
      if (seq === diffTabSeqRef.current) setShellError(`读取 Diff 失败：${(err as Error).message}`);
    }
  };

  const handleCloseTab = (id: string) => {
    closeWorkbenchTabStore(id);
    if (useWorkbenchStore.getState().openTabs.length === 0) setShowRight(false);
  };

  return { openWorkbenchSingleton, handleOpenFileTab, handleOpenDiffTab, handleCloseTab };
}
