import React, { Suspense, lazy, useEffect, useRef, useState } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { CalendarClock, PanelLeft, PanelRight, Settings, Smartphone, Store, Terminal, Workflow, X } from "lucide-react";
import { Toaster } from "sonner";
import { InlineFeedbackBanner } from "./components/ui/ConfirmModal";
import type { AppNotification, AppState, ImageChip, TimelineItem, WorkspaceEntry } from "./types";
import { chatStore, useChatStore } from "./stores/chatStore";
import { useUIStore } from "./stores/uiStore";
import { useWorkbenchStore } from "./stores/workbenchStore";
import { useWorkflowLiveStore } from "./stores/workflowLiveStore";
import { EventStreamClient } from "./api/eventStream";
import { Sidebar, type MainView } from "./components/Sidebar";
import { ChatArea } from "./components/ChatArea";
import { Inspector, type OpenWorkbenchTab } from "./components/Inspector";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { applyGeneralPrefsToDom, playSoftNotificationTone, type GeneralPrefsConfig } from "./components/SettingsExtrasSections";
import { ActivityPopoverButton, OpenInEditorButton, SubagentDetailView } from "./components/TopBarExtras";
import { StatusDot } from "./components/ui/Badge";
import { TooltipProvider, Hint } from "./components/ui/tooltip";

const CommandPalette = lazy(() => import("./components/StudioViews").then((m) => ({ default: m.CommandPalette })));
const ConnectorsView = lazy(() => import("./components/StudioViews").then((m) => ({ default: m.ConnectorsView })));
const SettingsView = lazy(() => import("./components/StudioViews").then((m) => ({ default: m.SettingsView })));
const SchedulesView = lazy(() => import("./components/SchedulesView").then((m) => ({ default: m.SchedulesView })));
const MobileConnectView = lazy(() => import("./components/MobileConnectView").then((m) => ({ default: m.MobileConnectView })));
const AcpWorkflowStudio = lazy(() => import("./components/AcpWorkflowStudio").then((m) => ({ default: m.AcpWorkflowStudio })));
const TerminalDrawer = lazy(() => import("./components/TerminalDrawer").then((m) => ({ default: m.TerminalDrawer })));

export const App: React.FC = () => {
  const isElectron = Boolean(window.dancoderDesktop?.isElectron);
  const [targetWorkflowId, setTargetWorkflowId] = useState<string | undefined>(undefined);
  const {
    appState: state,
    timelinesBySession,
    agentStatus,
    turnStartedAt,
    tokensPerSec,
    queuedSteers,
    openSessionTabs,
    notifications,
  } = useChatStore();
  const [workspaces, setWorkspaces] = useState<WorkspaceEntry[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [shellError, setShellError] = useState<string | null>(null);

  const notifyUserIfEnabled = (title: string, body: string, onlyWhenHidden = false) => {
    try {
      const soundOn = localStorage.getItem("dc_sound_notify") === "1";
      const desktopOn = localStorage.getItem("dc_desktop_notify") !== "0";
      if (soundOn) playSoftNotificationTone();
      if (desktopOn && (!onlyWhenHidden || document.hidden) && typeof Notification !== "undefined" && Notification.permission === "granted") {
        new Notification(title, { body });
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    fetch("/api/general/config")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: GeneralPrefsConfig | null) => {
        if (d) applyGeneralPrefsToDom(d);
      })
      .catch(() => {});
  }, []);
  const timeline = state ? (timelinesBySession[state.sessionId] ?? []) : [];

  const setSessionTimeline = (
    sid: string,
    updater: TimelineItem[] | ((prev: TimelineItem[]) => TimelineItem[]),
  ) => chatStore.setSessionTimeline(sid, updater);

  const setTimeline = (updater: TimelineItem[] | ((prev: TimelineItem[]) => TimelineItem[])) =>
    chatStore.setActiveTimeline(updater);

  const setQueuedSteers = (
    updater:
      | Array<{ id: string; text: string }>
      | ((prev: Array<{ id: string; text: string }>) => Array<{ id: string; text: string }>),
  ) => chatStore.setQueuedSteers(updater);

  const setNotifications = (
    updater: AppNotification[] | ((prev: AppNotification[]) => AppNotification[]),
  ) => chatStore.setNotifications(updater);

  const setOpenSessionTabs = (
    updater:
      | Array<{ sessionId: string; title: string }>
      | ((prev: Array<{ sessionId: string; title: string }>) => Array<{ sessionId: string; title: string }>),
  ) => chatStore.setOpenSessionTabs(updater);

  const nextId = () => chatStore.nextId();
  const [input, setInput] = useState("");
  const [images, setImages] = useState<ImageChip[]>([]);
  // Per-session composer draft isolation so switching tabs never leaks unsent text into another conversation
  const draftsBySessionRef = useRef<Record<string, { text: string; images: ImageChip[] }>>({});
  const lastDraftSessionIdRef = useRef<string | null>(null);

  useEffect(() => {
    const sid = state?.sessionId ?? null;
    if (!sid) return;
    if (lastDraftSessionIdRef.current === sid) {
      draftsBySessionRef.current[sid] = { text: input, images };
      return;
    }
    const nextDraft = draftsBySessionRef.current[sid];
    lastDraftSessionIdRef.current = sid;
    setInput(nextDraft?.text ?? "");
    setImages(nextDraft?.images ?? []);
  }, [state?.sessionId]);

  useEffect(() => {
    const sid = state?.sessionId;
    if (!sid || lastDraftSessionIdRef.current !== sid) return;
    draftsBySessionRef.current[sid] = { text: input, images };
  }, [input, images, state?.sessionId]);
  const activeView = useUIStore((s) => s.activeView);
  const setActiveView = useUIStore((s) => s.setActiveView);
  const openView = useUIStore((s) => s.openView);
  const openCenterTabs = useUIStore((s) => s.openCenterTabs);
  const closeCenterTab = useUIStore((s) => s.closeCenterTab);
  const showLeft = useUIStore((s) => s.showLeft);
  const setShowLeft = useUIStore((s) => s.setShowLeft);
  const showRight = useUIStore((s) => s.showRight);
  const setShowRight = useUIStore((s) => s.setShowRight);
  const showTerminal = useUIStore((s) => s.showTerminal);
  const setShowTerminal = useUIStore((s) => s.setShowTerminal);
  const showPalette = useUIStore((s) => s.showPalette);
  const setShowPalette = useUIStore((s) => s.setShowPalette);
  const rightTab = useWorkbenchStore((s) => s.activeTab);
  const setRightTab = useWorkbenchStore((s) => s.setActiveTab);
  const openTabs = useWorkbenchStore((s) => s.openTabs);
  const setOpenTabs = useWorkbenchStore((s) => s.setOpenTabs);
  const openSingletonTabStore = useWorkbenchStore((s) => s.openSingletonTab);
  const closeWorkbenchTabStore = useWorkbenchStore((s) => s.closeTab);
  const [activeSubagentId, setActiveSubagentId] = useState<string | null>(null);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [folderModalPath, setFolderModalPath] = useState("");
  const [folderModalParent, setFolderModalParent] = useState<string | null>(null);
  const [folderModalDirs, setFolderModalDirs] = useState<Array<{ name: string; path: string }>>([]);
  const [folderModalLoading, setFolderModalLoading] = useState(false);

  const openWorkbenchSingleton = (
    kind: "files" | "review" | "browser" | "side_chat" | "terminal" | "workflow",
    title: string,
  ) => {
    openSingletonTabStore(kind, title);
    setShowRight(true);
  };

  useEffect(() => {
    document.documentElement.classList.remove("dark");
    void window.dancoderDesktop?.setTitleBarTheme?.(false);
  }, []);

  const refreshState = async (forceHydrate = false) => {
    const res = await fetch("/api/state");
    const data = (await res.json()) as AppState;
    chatStore.applyAuthoritativeState(data, { forceHydrate });
    void fetch("/api/models")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { models?: string[] } | null) => {
        if (Array.isArray(d?.models)) setModels(d.models);
      })
      .catch(() => {});
    return data;
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === "k") {
        e.preventDefault();
        setShowPalette((v) => !v);
      } else if (e.key === "`") {
        e.preventDefault();
        setShowTerminal((v) => !v);
      } else if (k === "t") {
        e.preventDefault();
        openWorkbenchSingleton("browser", "新标签页");
      } else if (k === "p") {
        e.preventDefault();
        openWorkbenchSingleton("files", "文件");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    void refreshState(true);
    void fetch("/api/models")
      .then((r) => r.json())
      .then((d: { models?: string[] }) => {
        if (d.models) setModels(d.models);
      })
      .catch(() => {});
    void fetch("/api/schedules")
      .then((r) => r.json())
      .then((d: { notifications?: AppNotification[] }) => {
        if (Array.isArray(d.notifications)) setNotifications(d.notifications);
      })
      .catch(() => {});
    void fetch("/api/workspaces")
      .then((r) => r.json())
      .then((d: { workspaces?: WorkspaceEntry[] }) => {
        if (Array.isArray(d.workspaces)) setWorkspaces(d.workspaces);
      })
      .catch(() => {});

    const streamClient = new EventStreamClient({
      url: "/api/events",
      onStatusChange: (st) => chatStore.setConnectionStatus(st),
      onReconnect: () => {
        void refreshState(false);
      },
      onEvent: (ev) => {
        if (ev.type === "workflow_progress" && ev.event && typeof ev.event === "object") {
          const wfEv = ev.event as Record<string, unknown>;
          useWorkflowLiveStore.getState().applyProgressEvent(wfEv);
          if (wfEv.type === "pipeline_start" && useUIStore.getState().activeView === "chat") {
            useUIStore.getState().setShowRight(true);
            useWorkbenchStore.getState().openSingletonTab("workflow", "节点编排");
          }
          return;
        }
        chatStore.applyServerEvent(ev, {
          onRefreshState: () => void refreshState(false),
          onNotify: notifyUserIfEnabled,
        });
      },
    });
    streamClient.start();
    return () => streamClient.stop();
  }, []);

  const handleQuickCommand = async (command: string) => {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command }),
    });
    const data = (await res.json()) as { output?: string; state?: AppState };
    const isSessionMutatingCmd = /^\/(rewind|undo|branch|fork|handoff)\b/i.test(command.trim());
    const isSilentStateCmd = /^\/(mode|model|effort|sandbox|status|compact|rewind|config|resume)\b/.test(
      command.trim(),
    );
    if (data.state) {
      chatStore.applyAuthoritativeState(data.state, { forceHydrate: isSessionMutatingCmd });
    }
    if (data.output && activeView === "chat" && !isSilentStateCmd) {
      setTimeline((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.kind === "notice" && last.text === data.output) return prev;
        return [...prev, { id: nextId(), kind: "notice", text: data.output! }];
      });
    }
  };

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
    setTimeline([]);
    setActiveView("chat");
    setActiveSubagentId(null);
    chatStore.resetStreamCursors();
    if (data.state) {
      chatStore.applyAuthoritativeState(data.state, { forceHydrate: true });
      setSessionTimeline(data.state.sessionId, []);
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
        // Session no longer exists on disk (e.g. unpersisted empty draft) — clean stale tab silently
        setOpenSessionTabs((prev) => prev.filter((t) => t.sessionId !== id));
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
        setOpenSessionTabs((prev) =>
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
        setOpenSessionTabs((prev) => prev.filter((t) => t.sessionId !== sessionId));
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
    setOpenSessionTabs(remaining);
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

  const handleSend = async (
    overrideText?: string,
    options?: {
      agentTeam?: boolean;
      forceImmediate?: boolean;
      images?: Array<{ path: string; mimeType: string; dataUrl: string }>;
    },
  ) => {
    const text = (overrideText ?? input).trim();
    const imgs = options?.images ?? (overrideText !== undefined ? [] : [...images]);
    if (!text && imgs.length === 0) return;
    if (overrideText === undefined) {
      setInput("");
      setImages([]);
      if (state?.sessionId) {
        delete draftsBySessionRef.current[state.sessionId];
      }
    }

    setActiveView("chat");

    // Lock-free /btw side question: runs concurrently even while a long turn or /goal is active
    if (/^\/btw(?:\s+|$)/i.test(text)) {
      const q = text.replace(/^\/btw\s*/i, "").trim();
      if (!q) {
        setTimeline((prev) => [
          ...prev,
          {
            id: nextId(),
            kind: "notice",
            text: "用法：`/btw <顺便问的问题>` — 即使主任务正在运行，也可并发秒问且不写入主上下文。",
          },
        ]);
        return;
      }
      const placeholderId = nextId();
      setTimeline((prev) => [
        ...prev,
        {
          id: placeholderId,
          kind: "notice",
          text: `### 💬 旁路快问（/btw）\n> ${q}\n\n正在基于当前上下文快速回答...`,
        },
      ]);
      void fetch("/api/btw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q }),
      })
        .then((r) => r.json() as Promise<{ ok?: boolean; output?: string; error?: string }>)
        .then((d) => {
          const finalText = d.output || d.error || "旁路快问失败";
          setTimeline((prev) =>
            prev.map((it) => (it.id === placeholderId ? { ...it, text: finalText, isError: Boolean(d.error) } : it)),
          );
        })
        .catch((err) => {
          setTimeline((prev) =>
            prev.map((it) =>
              it.id === placeholderId
                ? { ...it, text: `旁路快问失败：${(err as Error).message}`, isError: true }
                : it,
            ),
          );
        });
      return;
    }

    const liveSnap = chatStore.getSnapshot();
    const liveSessionId = liveSnap.appState?.sessionId ?? state?.sessionId;
    const boundWfId = liveSessionId ? useWorkflowLiveStore.getState().boundWorkflowBySession[liveSessionId] : undefined;
    const sessionVars = liveSessionId ? useWorkflowLiveStore.getState().sessionVarsBySession[liveSessionId] : undefined;
    let outboundText = text;
    if (boundWfId && text && !text.startsWith("/")) {
      const varLines = Object.entries(sessionVars ?? {})
        .filter(([k, v]) => k.trim() && v.trim())
        .map(([k, v]) => `${k}=${v}`);
      const ctxSuffix = varLines.length > 0 ? `\n[会话变量: ${varLines.join("; ")}]` : "";
      outboundText = `/wf ${boundWfId} ${text}${ctxSuffix}`;
    }
    const isCurrentlyBusy = !options?.forceImmediate && liveSnap.agentStatus.state !== "idle";
    const isLocalInstantCmd = /^\/(lsp|cost|diff|status|help|permissions|mode|model|effort|sandbox|plugins|clear|rewind|repomap|agents)\b/i.test(
      text,
    );
    if (isCurrentlyBusy && !isLocalInstantCmd) {
      // Queue strictly on the frontend until the turn finishes (or the user clicks "引导" to inject mid-turn),
      // so editing/deleting queued items never leaks into the backend steer queue.
      setQueuedSteers((prev) => [
        ...prev,
        { id: nextId(), text, images: imgs.length > 0 ? imgs : undefined },
      ]);
      return;
    }
    if (!isLocalInstantCmd) {
      chatStore.applyServerEvent({ type: "agent_status", state: "thinking", step: 1, sessionId: liveSessionId });
    }
    setTimeline((prev) => [
      ...prev,
      {
        id: nextId(),
        kind: "user",
        text,
        timestamp: Date.now(),
        imagesCount: imgs.length,
        images: imgs.map((i) => i.dataUrl),
      },
    ]);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: outboundText || "Describe the attached image(s).",
          images: imgs,
          agentTeam: Boolean(options?.agentTeam),
        }),
      });
      if (res.ok) {
        void refreshWorkspaces();
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        chatStore.applyServerEvent({ type: "agent_status", state: "idle", step: 0, sessionId: state?.sessionId });
        chatStore.applyServerEvent({
          type: "error",
          sessionId: state?.sessionId,
          message: errData.error || `请求失败 (HTTP ${res.status})`,
        });
      }
    } catch (err) {
      chatStore.applyServerEvent({ type: "agent_status", state: "idle", step: 0, sessionId: state?.sessionId });
      chatStore.applyServerEvent({
        type: "error",
        sessionId: state?.sessionId,
        message: `无法连接到本地 DanCoder 服务: ${(err as Error).message}`,
      });
    }
  };

  const handleRetry = async (mode: "continue" | "regenerate" = "continue") => {
    const liveSnap = chatStore.getSnapshot();
    const liveSessionId = liveSnap.appState?.sessionId ?? state?.sessionId;
    if (liveSnap.agentStatus.state !== "idle") return;
    setActiveView("chat");
    setTimeline((prev) => {
      const next = [...prev];
      while (next.length > 0 && next[next.length - 1]?.kind === "notice") {
        next.pop();
      }
      if (mode === "regenerate" && next.length > 0 && next[next.length - 1]?.kind === "assistant") {
        next.pop();
      }
      return next;
    });
    chatStore.applyServerEvent({ type: "agent_status", state: "thinking", step: 1, sessionId: liveSessionId });
    try {
      const res = await fetch("/api/retry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      if (res.ok) {
        void refreshWorkspaces();
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        chatStore.applyServerEvent({ type: "agent_status", state: "idle", step: 0, sessionId: liveSessionId });
        chatStore.applyServerEvent({
          type: "error",
          sessionId: liveSessionId,
          message: errData.error || `重试失败 (HTTP ${res.status})`,
        });
      }
    } catch (err) {
      chatStore.applyServerEvent({ type: "agent_status", state: "idle", step: 0, sessionId: liveSessionId });
      chatStore.applyServerEvent({
        type: "error",
        sessionId: liveSessionId,
        message: `无法连接到本地 DanCoder 服务: ${(err as Error).message}`,
      });
    }
  };

  // Auto-dispatch the next queued follow-up message once the active turn finishes cleanly.
  useEffect(() => {
    if (agentStatus.state !== "idle") return;
    if (queuedSteers.length === 0) return;
    const [nextItem, ...rest] = queuedSteers;
    if (!nextItem) return;
    setQueuedSteers(rest);
    void handleSend(nextItem.text, { forceImmediate: true, images: nextItem.images });
  }, [agentStatus.state, queuedSteers]);

  const handleOpenFileTab = async (relPath: string) => {
    const tabId = `file:${relPath}`;
    const res = await fetch(`/api/file?path=${encodeURIComponent(relPath)}`);
    const data = (await res.json()) as { content?: string; error?: string };
    const title = relPath.split("/").pop() || relPath;
    setOpenTabs((prev) => {
      const exists = prev.some((t) => t.id === tabId);
      const nextTab: OpenWorkbenchTab = {
        id: tabId,
        title,
        kind: "file",
        path: relPath,
        content: data.content ?? data.error ?? "(empty)",
      };
      return exists ? prev.map((t) => (t.id === tabId ? nextTab : t)) : [...prev, nextTab];
    });
    setShowRight(true);
    setRightTab(tabId);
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
      // Strip file:// scheme and #L... line anchors
      raw = raw.replace(/^file:\/+/i, "").replace(/#.*$/, "").replace(/\\/g, "/");
      // If Windows path lost leading slash/has leading slash before drive letter (e.g. /D:/...)
      if (/^\/[a-zA-Z]:\//.test(raw)) raw = raw.slice(1);
      const wsNorm = (state?.workspaceRoot ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
      if (wsNorm && raw.toLowerCase().startsWith(wsNorm.toLowerCase() + "/")) {
        raw = raw.slice(wsNorm.length + 1);
      } else {
        raw = raw.replace(/^\.\//, "").replace(/^\/+/, "");
      }
      if (raw) void handleOpenFileTab(raw);
    };
    window.addEventListener("dancoder:open-file", onOpenFileEvent);
    return () => window.removeEventListener("dancoder:open-file", onOpenFileEvent);
  }, [state?.workspaceRoot]);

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
          if (t.kind !== "browser") return false;
          if (!t.path) return false;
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
    const res = await fetch(`/api/git-diff?path=${encodeURIComponent(relPath)}`);
    const data = (await res.json()) as { diff?: string; synthetic?: boolean };

    // Also look up the latest tool-captured diff for this file in the current timeline
    const normTarget = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
    let timelineDiff = "";
    if (normTarget) {
      for (let i = timeline.length - 1; i >= 0; i--) {
        const it = timeline[i];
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
      const nextTab: OpenWorkbenchTab = {
        id: tabId,
        title,
        kind: "diff",
        path: relPath,
        content: bestDiff,
      };
      return exists ? prev.map((t) => (t.id === tabId ? nextTab : t)) : [...prev, nextTab];
    });
    setShowRight(true);
    setRightTab(tabId);
  };

  const handleCloseTab = (id: string) => {
    closeWorkbenchTabStore(id);
    if (useWorkbenchStore.getState().openTabs.length === 0) {
      setShowRight(false);
    }
  };

  const handleResolveApproval = async (callId: string, decision: string, reason?: string) => {
    setTimeline((prev) =>
      prev.filter((it) => !(it.kind === "approval" && it.request.callId === callId)),
    );
    await fetch("/api/approval", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ callId, decision, reason }),
    });
  };

  const handleResolveQuestion = async (
    id: string,
    selected: string[],
    customText?: string,
    cancelled?: boolean,
  ) => {
    setTimeline((prev) =>
      prev.map((it) =>
        it.kind === "question" && it.questionId === id
          ? { ...it, resolved: cancelled ? "已取消" : [...selected, customText].filter(Boolean).join(", ") }
          : it,
      ),
    );
    await fetch("/api/question", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, selected, customText, cancelled }),
    });
  };

  const handleResolvePlan = async (id: string, decision: string) => {
    setTimeline((prev) =>
      prev.map((it) => (it.kind === "plan_approval" && it.planId === id ? { ...it, resolved: decision } : it)),
    );
    await fetch("/api/plan-approval", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, decision }),
    });
    void refreshState();
  };

  const handleResolveContinue = async (id: string, continueRunning: boolean, extraSteps = 20) => {
    setTimeline((prev) =>
      prev.map((it) =>
        it.kind === "continue" && it.continueId === id
          ? { ...it, resolved: continueRunning ? `继续 +${extraSteps} 步` : "已停止" }
          : it,
      ),
    );
    await fetch("/api/continue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, continueRunning, extraSteps }),
    });
  };

  const handleMarkAllRead = async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    try {
      await fetch("/api/notifications/read-all", { method: "POST" });
    } catch {
      // ignore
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
      const data = (await res.json()) as { ok?: boolean; path?: string | null; cancelled?: boolean; unsupported?: boolean };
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

  if (!state) {
    return (
      <div className="flex h-screen items-center justify-center bg-white text-sm text-zinc-400">
        正在连接 DanCoder Harness...
      </div>
    );
  }

  const busy = agentStatus.state !== "idle" && (!agentStatus.sessionId || agentStatus.sessionId === state.sessionId);
  const currentSess = state.sessions.find((s) => s.sessionId === state.sessionId);

  return (
    <TooltipProvider delayDuration={350}>
    <div className="h-screen w-screen overflow-hidden bg-[var(--dc-bg)] text-[var(--dc-text)]">
      <PanelGroup direction="horizontal" autoSaveId="dancoder-layout-h-v2">
        {showLeft && (
          <>
            <Panel defaultSize={13} minSize={10} maxSize={22}>
              <Sidebar
                workspaceRoot={state.workspaceRoot}
                workspaces={workspaces}
                activeSessionId={state.sessionId}
                runningSessionId={state.runningSessionId}
                attentionSessionIds={
                  new Set([
                    ...(state.pendingApprovals ?? []).map((p) => p.sessionId),
                    ...(state.pendingQuestions ?? []).map((q) => q.sessionId),
                    ...(state.pendingPlanApprovals ?? []).map((p) => p.sessionId),
                    ...(state.pendingContinues ?? []).map((c) => c.sessionId),
                  ])
                }
                sessions={state.sessions}
                notifications={notifications}
                activeView={activeView}
                onSelectView={(v) => openView(v)}
                onNewSession={(wsPath) => void handleNewSession(wsPath)}
                onResumeSession={(id, wsPath) => void handleResumeSession(id, wsPath)}
                onRenameSession={(id, title) => void handleRenameSession(id, title)}
                onDeleteSession={(id) => void handleDeleteSession(id)}
                onAddWorkspace={() => void handleAddWorkspace()}
                onSwitchWorkspace={(p) => void handleSwitchWorkspace(p)}
                onPinWorkspace={(p) => void handlePinWorkspace(p)}
                onRemoveWorkspace={(p) => void handleRemoveWorkspace(p)}
                onOpenCommandPalette={() => setShowPalette(true)}
                onMarkAllRead={() => void handleMarkAllRead()}
                onCollapse={() => setShowLeft(false)}
                onOpenFilesTab={() => openWorkbenchSingleton("files", "文件")}
              />
            </Panel>
            <PanelResizeHandle className="w-[1px] bg-[#EAEAEA]" />
          </>
        )}

        <Panel defaultSize={showLeft && showRight ? 61 : 78} minSize={35}>
          <div className="flex h-full flex-col overflow-hidden">
            {/* CC-Haha Top Multi-Tab Strip */}
            <header
              className={`flex h-11 shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-[#EAEAEA] bg-[#FAFAFA] pl-3 ${
                isElectron
                  ? showRight && activeView === "chat"
                    ? "electron-drag pr-3"
                    : "electron-drag pr-[152px]"
                  : "pr-3"
              }`}
            >
              <div className={`no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto ${isElectron ? "electron-no-drag" : ""}`}>
                {!showLeft && (
                  <button
                    onClick={() => setShowLeft(true)}
                    className="mr-1 rounded-md p-1.5 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 cursor-pointer"
                    title="展开侧边栏"
                  >
                    <PanelLeft className="h-4 w-4" />
                  </button>
                )}

                {(openSessionTabs.length > 0
                  ? openSessionTabs
                  : [{ sessionId: state.sessionId, title: currentSess?.preview || "当前对话" }]
                ).map((tab) => {
                  const isActiveTab = activeView === "chat" && state.sessionId === tab.sessionId;
                  const tabNeedsAttention =
                    (state.pendingApprovals ?? []).some((p) => p.sessionId === tab.sessionId) ||
                    (state.pendingQuestions ?? []).some((q) => q.sessionId === tab.sessionId) ||
                    (state.pendingPlanApprovals ?? []).some((p) => p.sessionId === tab.sessionId) ||
                    (state.pendingContinues ?? []).some((c) => c.sessionId === tab.sessionId);
                  const tabRunning = state.runningSessionId === tab.sessionId || (isActiveTab && busy);
                  return (
                    <div
                      key={tab.sessionId}
                      onClick={() => {
                        setActiveView("chat");
                        if (state.sessionId !== tab.sessionId) {
                          void handleResumeSession(tab.sessionId);
                        }
                      }}
                      className={`group inline-flex max-w-[200px] shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] transition-colors cursor-pointer ${
                        isActiveTab
                          ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs ring-1 ring-[var(--dc-border)]"
                          : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
                      }`}
                    >
                      {tabNeedsAttention ? (
                        <StatusDot tone="warning" pulse title="等待审批或回复" />
                      ) : tabRunning ? (
                        <StatusDot tone="brand" pulse title="运行中" />
                      ) : isActiveTab ? (
                        <StatusDot tone="success" />
                      ) : (
                        <StatusDot tone="neutral" />
                      )}
                      <span className="truncate">{tab.title}</span>
                      {(openSessionTabs.length > 1 || openCenterTabs.length > 0) && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleCloseSessionTab(tab.sessionId);
                          }}
                          title="关闭对话标签"
                          className={`rounded p-0.5 text-[var(--dc-subtle)] hover:bg-[var(--dc-active)] hover:text-[var(--dc-text)] cursor-pointer ${
                            isActiveTab ? "opacity-75 hover:opacity-100" : "opacity-0 group-hover:opacity-100"
                          }`}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  );
                })}

                {openCenterTabs.includes("schedules") && (
                  <div
                    onClick={() => setActiveView("schedules")}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] transition-colors cursor-pointer ${
                      activeView === "schedules"
                        ? "bg-white font-medium text-zinc-900 shadow-2xs ring-1 ring-zinc-200/80"
                        : "text-zinc-500 hover:bg-zinc-200/50 hover:text-zinc-800"
                    }`}
                  >
                    <CalendarClock className="h-3.5 w-3.5" />
                    <span>定时任务</span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        closeCenterTab("schedules");
                      }}
                      title="关闭标签页"
                      className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}

                {openCenterTabs.includes("mobile") && (
                  <div
                    onClick={() => setActiveView("mobile")}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] transition-colors cursor-pointer ${
                      activeView === "mobile"
                        ? "bg-white font-medium text-zinc-900 shadow-2xs ring-1 ring-zinc-200/80"
                        : "text-zinc-500 hover:bg-zinc-200/50 hover:text-zinc-800"
                    }`}
                  >
                    <Smartphone className="h-3.5 w-3.5" />
                    <span>手机连接</span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        closeCenterTab("mobile");
                      }}
                      title="关闭标签页"
                      className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}

                {openCenterTabs.includes("connectors") && (
                  <div
                    onClick={() => setActiveView("connectors")}
                    className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] transition-colors cursor-pointer ${
                      activeView === "connectors"
                        ? "bg-white font-medium text-zinc-900 shadow-2xs ring-1 ring-zinc-200/80"
                        : "text-zinc-500 hover:bg-zinc-200/50 hover:text-zinc-800"
                    }`}
                  >
                    <Store className="h-3.5 w-3.5 shrink-0" />
                    <span>技能·连接器</span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        closeCenterTab("connectors");
                      }}
                      title="关闭标签页"
                      className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}

                {openCenterTabs.includes("workflows") && (
                  <div
                    onClick={() => setActiveView("workflows")}
                    className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] transition-colors cursor-pointer ${
                      activeView === "workflows"
                        ? "bg-white font-medium text-zinc-900 shadow-2xs ring-1 ring-zinc-200/80"
                        : "text-zinc-500 hover:bg-zinc-200/50 hover:text-zinc-800"
                    }`}
                  >
                    <Workflow className="h-3.5 w-3.5 shrink-0" />
                    <span>节点编排</span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        closeCenterTab("workflows");
                      }}
                      title="关闭标签页"
                      className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}

                {openCenterTabs.includes("settings") && (
                  <div
                    onClick={() => setActiveView("settings")}
                    className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] transition-colors cursor-pointer ${
                      activeView === "settings"
                        ? "bg-white font-medium text-zinc-900 shadow-2xs ring-1 ring-zinc-200/80"
                        : "text-zinc-500 hover:bg-zinc-200/50 hover:text-zinc-800"
                    }`}
                  >
                    <Settings className="h-3.5 w-3.5 shrink-0" />
                    <span>设置</span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        closeCenterTab("settings");
                      }}
                      title="关闭标签页"
                      className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}

                <button
                  onClick={() => void handleNewSession()}
                  title="新建对话标签"
                  className="ml-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-200/60 hover:text-zinc-800 transition-colors cursor-pointer"
                >
                  <span className="text-[16px] leading-none font-normal">+</span>
                </button>
              </div>

              <div className={`flex shrink-0 items-center gap-1 ${isElectron ? "electron-no-drag" : ""}`}>
                <OpenInEditorButton />
                <ActivityPopoverButton
                  state={state}
                  onRefreshState={() => void refreshState()}
                  onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
                  onOpenSubagent={(id) => {
                    setActiveView("chat");
                    setActiveSubagentId(id);
                  }}
                />
                <Hint label="切换底部内置终端">
                  <button
                    onClick={() => setShowTerminal((v) => !v)}
                    className={`flex h-7 w-7 items-center justify-center rounded-lg cursor-pointer ${
                      showTerminal ? "bg-[var(--dc-active)] text-zinc-900" : "text-zinc-500 hover:bg-[var(--dc-hover)] hover:text-zinc-900"
                    }`}
                  >
                    <Terminal className="h-4 w-4" />
                  </button>
                </Hint>
                <Hint label="切换右侧工作区">
                  <button
                    onClick={() => setShowRight((v) => !v)}
                    className={`flex h-7 w-7 items-center justify-center rounded-lg cursor-pointer ${
                      showRight ? "bg-[var(--dc-active)] text-zinc-900" : "text-zinc-500 hover:bg-[var(--dc-hover)] hover:text-zinc-900"
                    }`}
                  >
                    <PanelRight className="h-4 w-4" />
                  </button>
                </Hint>
              </div>
            </header>

            {shellError && (
              <div className="border-b border-[#EAEAEA] bg-white px-4 py-2">
                <InlineFeedbackBanner message={shellError} onDismiss={() => setShellError(null)} />
              </div>
            )}

            {/* Vertical Split: Main View + Optional Bottom Terminal */}
            <div className="flex-1 overflow-hidden">
              <PanelGroup direction="vertical" autoSaveId="dancoder-layout-v">
                <Panel defaultSize={showTerminal ? 70 : 100} minSize={35}>
                  <div className="flex h-full flex-col overflow-hidden">
                    {activeView === "chat" && activeSubagentId ? (
                      <SubagentDetailView
                        subagentId={activeSubagentId}
                        parentSessionId={state.sessionId}
                        onBack={() => setActiveSubagentId(null)}
                      />
                    ) : activeView === "chat" ? (
                      <ChatArea
                        state={state}
                        models={models}
                        workspaces={workspaces}
                        timeline={timeline}
                        busy={busy}
                        turnStartedAt={turnStartedAt}
                        tokensPerSec={tokensPerSec}
                        agentStatus={agentStatus}
                        onSwitchWorkspace={(p) => void handleSwitchWorkspace(p)}
                        onAddWorkspace={() => void handleAddWorkspace()}
                        onCreateWorkspace={(name) => void handleCreateWorkspace(name)}
                        queuedSteers={queuedSteers}
                        onEditQueuedSteer={(id, text, imgs) => {
                          setQueuedSteers((prev) => prev.filter((q) => q.id !== id));
                          setInput(text);
                          if (imgs && imgs.length > 0) setImages(imgs);
                        }}
                        onRemoveQueuedSteer={(id) => {
                          setQueuedSteers((prev) => prev.filter((q) => q.id !== id));
                        }}
                        onSteerNow={(id, text, imgs) => {
                          setQueuedSteers((prev) => prev.filter((q) => q.id !== id));
                          const liveSnap = chatStore.getSnapshot();
                          const steerImgs = imgs ?? [];
                          if (liveSnap.agentStatus.state === "idle") {
                            void handleSend(text, { forceImmediate: true, images: steerImgs });
                            return;
                          }
                          // Inject mid-turn without calling /api/interrupt: backend appends to steerQueue
                          // and reactLoop seamlessly drains it at the next step boundary with no "已停止" notice.
                          setTimeline((prev) => [
                            ...prev,
                            {
                              id: nextId(),
                              kind: "user",
                              text,
                              timestamp: Date.now(),
                              imagesCount: steerImgs.length,
                              images: steerImgs.map((i) => i.dataUrl),
                            },
                          ]);
                          void fetch("/api/chat", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              text: text || "Describe the attached image(s).",
                              images: steerImgs,
                            }),
                          }).catch((err) => {
                            chatStore.applyServerEvent({
                              type: "error",
                              sessionId: liveSnap.appState?.sessionId ?? state?.sessionId,
                              message: `发送引导失败: ${(err as Error).message}`,
                            });
                          });
                        }}
                        input={input}
                        setInput={setInput}
                        images={images}
                        setImages={setImages}
                        onSend={(t, opts) => void handleSend(t, opts)}
                        onRetry={(mode) => void handleRetry(mode)}
                        onStop={() => {
                          chatStore.markImmediateStop();
                          void fetch("/api/interrupt", { method: "POST" });
                        }}
                        onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
                        onOpenSideChat={() => openWorkbenchSingleton("side_chat", "侧边聊天")}
                        onOpenWorkflowPane={() => openWorkbenchSingleton("workflow", "节点编排")}
                        onOpenWorkflowStudio={(wfId) => {
                          setTargetWorkflowId(typeof wfId === "string" && wfId.trim() ? wfId.trim() : undefined);
                          openView("workflows");
                        }}
                        onOpenDiffTab={(p) => void handleOpenDiffTab(p)}
                        onOpenFileTab={(p) => void handleOpenFileTab(p)}
                        onResumeSession={(id) => void handleResumeSession(id)}
                        onResolveApproval={(c, d, r) => void handleResolveApproval(c, d, r)}
                        onResolveQuestion={(id, s, c, x) => void handleResolveQuestion(id, s, c, x)}
                        onResolvePlan={(id, d) => void handleResolvePlan(id, d)}
                        onResolveContinue={(id, cont, extra) => void handleResolveContinue(id, cont, extra)}
                      />
                    ) : (
                      <Suspense fallback={<div className="flex h-full items-center justify-center text-[13px] text-zinc-400">加载视图中...</div>}>
                        {activeView === "schedules" ? (
                          <SchedulesView
                            workspaceRoot={state.workspaceRoot}
                            defaultModel={state.model}
                            models={models}
                            onNotificationsSync={setNotifications}
                          />
                        ) : activeView === "mobile" ? (
                          <MobileConnectView />
                        ) : activeView === "connectors" ? (
                          <ConnectorsView
                            state={state}
                            onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
                            onPrefillInput={(text) => {
                              setActiveView("chat");
                              setInput(text);
                            }}
                          />
                        ) : activeView === "workflows" ? (
                          <AcpWorkflowStudio
                            initialWorkflowId={targetWorkflowId}
                            onConsumedInitialWorkflow={() => setTargetWorkflowId(undefined)}
                            onSendToChat={(text) => {
                              setActiveView("chat");
                              setInput(text);
                            }}
                          />
                        ) : (
                          <SettingsView
                            state={state}
                            models={models}
                            onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
                            onRefreshState={() => void refreshState()}
                          />
                        )}
                      </Suspense>
                    )}
                  </div>
                </Panel>
                {showTerminal && (
                  <>
                    <PanelResizeHandle className="h-[1px] bg-[#EAEAEA]" />
                    <Panel defaultSize={30} minSize={15} maxSize={65}>
                      <Suspense fallback={<div className="flex h-full items-center justify-center text-[12px] text-zinc-400">加载终端中...</div>}>
                        <TerminalDrawer
                          workspaceRoot={state.workspaceRoot}
                          onClose={() => setShowTerminal(false)}
                        />
                      </Suspense>
                    </Panel>
                  </>
                )}
              </PanelGroup>
            </div>
          </div>
        </Panel>

        {showRight && activeView === "chat" && (
          <>
            <PanelResizeHandle className="w-[1px] bg-[#EAEAEA]" />
            <Panel defaultSize={26} minSize={16} maxSize={45}>
              <ErrorBoundary
                scope="工作台"
                onReset={() => {
                  setOpenTabs((prev) => prev.filter((t) => t.kind !== "file" && t.kind !== "diff"));
                  setRightTab("files");
                }}
              >
                <Inspector
                  state={state}
                  models={models}
                  activeTab={rightTab}
                  setActiveTab={setRightTab}
                  openTabs={openTabs}
                  setOpenTabs={setOpenTabs}
                  onOpenFileTab={(p) => void handleOpenFileTab(p)}
                  onOpenDiffTab={(p) => void handleOpenDiffTab(p)}
                  onCloseTab={handleCloseTab}
                  onAttachFile={(p) => {
                    setActiveView("chat");
                    setInput((prev) => `${prev}${prev && !prev.endsWith(" ") ? " " : ""}@${p} `);
                  }}
                  onRefresh={() => void refreshState()}
                  onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
                  onToggleTerminal={() => setShowTerminal((v) => !v)}
                  sessionGoalHint={
                    openSessionTabs.find((t) => t.sessionId === state.sessionId)?.title !== "新对话"
                      ? openSessionTabs.find((t) => t.sessionId === state.sessionId)?.title
                      : undefined
                  }
                  onSendWorkflowToChat={(text) => {
                    setActiveView("chat");
                    void handleSend(text);
                  }}
                  onOpenWorkflowStudio={() => openView("workflows")}
                />
              </ErrorBoundary>
            </Panel>
          </>
        )}
      </PanelGroup>

      {/* Ctrl+K Command Palette */}
      {showPalette && (
        <Suspense fallback={null}>
          <CommandPalette
            sessions={state.sessions}
            onClose={() => setShowPalette(false)}
            onResumeSession={(id) => void handleResumeSession(id)}
            onOpenFile={(relPath) => void handleOpenFileTab(relPath)}
            onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
            onNavigate={(v) => openView(v)}
          />
        </Suspense>
      )}

      {/* Fallback in-app Folder Picker Modal (when native OS dialog is unavailable) */}
      {folderModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[1px] p-4"
          onClick={() => setFolderModalOpen(false)}
        >
          <div
            className="w-full max-w-[460px] rounded-2xl border border-[#E5E5E5] bg-white shadow-2xl overflow-hidden dc-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-[#EFEFEF]">
              <span className="text-[14px] font-semibold text-[#111]">选择项目文件夹</span>
              <button
                onClick={() => setFolderModalOpen(false)}
                className="w-6 h-6 rounded-md flex items-center justify-center text-[#777] hover:bg-[#F3F3F3]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div className="flex items-center gap-1.5">
                <input
                  value={folderModalPath}
                  onChange={(e) => setFolderModalPath(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && folderModalPath.trim()) {
                      void loadFolderModalDirs(folderModalPath.trim());
                    }
                  }}
                  placeholder="输入绝对路径，回车浏览..."
                  className="flex-1 h-8 rounded-lg border border-[#E5E5E5] bg-[#FAFAFA] px-2.5 text-[12px] font-mono text-[#222] outline-none focus:border-[#111] focus:bg-white"
                />
                {folderModalParent && (
                  <button
                    onClick={() => void loadFolderModalDirs(folderModalParent)}
                    className="h-8 px-2.5 rounded-lg border border-[#E5E5E5] text-[12px] text-[#555] hover:bg-[#F5F5F5]"
                  >
                    上级
                  </button>
                )}
              </div>
              <div className="h-[220px] overflow-y-auto rounded-xl border border-[#ECECEC] divide-y divide-[#F4F4F4]">
                {folderModalLoading ? (
                  <div className="py-10 text-center text-[12px] text-[#999]">加载目录中...</div>
                ) : folderModalDirs.length === 0 ? (
                  <div className="py-10 text-center text-[12px] text-[#999]">当前目录下没有子文件夹</div>
                ) : (
                  folderModalDirs.map((d) => (
                    <button
                      key={d.path}
                      onClick={() => void loadFolderModalDirs(d.path)}
                      className="w-full flex items-center gap-2 px-3 py-2 text-left text-[12.5px] text-[#222] hover:bg-[#F7F7F7]"
                    >
                      <span className="text-[#888]">📁</span>
                      <span className="truncate flex-1">{d.name}</span>
                    </button>
                  ))
                )}
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  onClick={() => setFolderModalOpen(false)}
                  className="h-8 px-3 rounded-lg border border-[#E5E5E5] text-[12px] text-[#555] hover:bg-[#F5F5F5]"
                >
                  取消
                </button>
                <button
                  disabled={!folderModalPath.trim()}
                  onClick={() => void addAndSwitchWorkspace(folderModalPath.trim())}
                  className="h-8 px-4 rounded-lg bg-[#111] text-[12px] font-medium text-white hover:bg-[#2B2B2B] disabled:opacity-40"
                >
                  打开此文件夹
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      <Toaster
        position="top-center"
        duration={2200}
        visibleToasts={2}
        toastOptions={{
          className:
            "!rounded-xl !border !border-zinc-200/90 !bg-white/95 !backdrop-blur-md !text-[12.5px] !text-zinc-800 !shadow-md !py-2.5 !px-3.5",
        }}
      />
    </div>
    </TooltipProvider>
  );
};
