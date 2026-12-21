import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { CalendarClock, PanelLeft, PanelRight, Settings, Smartphone, Store, Terminal, Workflow, X } from "lucide-react";
import { Toaster } from "sonner";
import { InlineFeedbackBanner } from "./components/ui/ConfirmModal";
import type { AppNotification, AppState, ImageChip, TimelineItem, WorkspaceEntry } from "./types";
import { chatStore, useChatStore, type QueuedSteerItem } from "./stores/chatStore";
import { useUIStore } from "./stores/uiStore";
import { useWorkbenchStore } from "./stores/workbenchStore";
import { useWorkflowLiveStore } from "./stores/workflowLiveStore";
import { useAppSse, useDecisionActions, useWorkspaceAndSessionActions } from "./features/app";
import { Sidebar } from "./components/Sidebar";
import { ChatArea } from "./components/ChatArea";
import type { OpenWorkbenchTab } from "./components/Inspector";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { applyGeneralPrefsToDom, playSoftNotificationTone, type GeneralPrefsConfig } from "./features/settings/generalPrefsDom";
import { ActivityPopoverButton, OpenInEditorButton, SubagentDetailView } from "./components/TopBarExtras";
import { StatusDot } from "./components/ui/Badge";
import { TooltipProvider, Hint } from "./components/ui/tooltip";
import { FolderPickerModal } from "./components/FolderPickerModal";

const CommandPalette = lazy(() => import("./components/CommandPalette").then((m) => ({ default: m.CommandPalette })));
const ConnectorsView = lazy(() => import("./components/StudioViews").then((m) => ({ default: m.ConnectorsView })));
const SettingsView = lazy(() => import("./components/StudioViews").then((m) => ({ default: m.SettingsView })));
const SchedulesView = lazy(() => import("./components/SchedulesView").then((m) => ({ default: m.SchedulesView })));
const MobileConnectView = lazy(() => import("./components/MobileConnectView").then((m) => ({ default: m.MobileConnectView })));
const AcpWorkflowStudio = lazy(() => import("./features/spatial/WorkflowHubView").then((m) => ({ default: m.WorkflowHubView })));
const TerminalDrawer = lazy(() => import("./components/TerminalDrawer").then((m) => ({ default: m.TerminalDrawer })));
const Inspector = lazy(() => import("./components/Inspector").then((m) => ({ default: m.Inspector })));

export const App: React.FC = () => {
  const isElectron = Boolean(window.dancoderDesktop?.isElectron);
  const isMacElectron = isElectron && window.dancoderDesktop?.platform === "darwin";
  const [targetWorkflowId, setTargetWorkflowId] = useState<string | undefined>(undefined);
  const state = useChatStore((s) => s.appState);
  const agentStatus = useChatStore((s) => s.agentStatus);
  const turnStartedAt = useChatStore((s) => s.turnStartedAt);
  const queuedSteers = useChatStore((s) => s.queuedSteers);
  const openSessionTabs = useChatStore((s) => s.openSessionTabs);
  const notifications = useChatStore((s) => s.notifications);
  const [workspaces, setWorkspaces] = useState<WorkspaceEntry[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [shellError, setShellError] = useState<string | null>(null);
  const fileTabSeqRef = useRef(0);
  const diffTabSeqRef = useRef(0);
  const quickCmdSeqRef = useRef(0);

  const attentionSessionIds = useMemo(
    () =>
      new Set([
        ...(state?.pendingApprovals ?? []).map((p) => p.sessionId),
        ...(state?.pendingQuestions ?? []).map((q) => q.sessionId),
        ...(state?.pendingPlanApprovals ?? []).map((p) => p.sessionId),
        ...(state?.pendingContinues ?? []).map((c) => c.sessionId),
      ]),
    [state?.pendingApprovals, state?.pendingQuestions, state?.pendingPlanApprovals, state?.pendingContinues],
  );
  const sessionQueuedSteers = useMemo(
    () => queuedSteers.filter((q) => !q.sessionId || q.sessionId === state?.sessionId),
    [queuedSteers, state?.sessionId],
  );

  const notifyUserIfEnabled = useCallback((title: string, body: string, onlyWhenHidden = false) => {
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
  }, []);

  useEffect(() => {
    fetch("/api/general/config")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: GeneralPrefsConfig | null) => {
        if (d) applyGeneralPrefsToDom(d);
      })
      .catch(() => {});
  }, []);
  const setTimeline = (updater: TimelineItem[] | ((prev: TimelineItem[]) => TimelineItem[])) =>
    chatStore.setActiveTimeline(updater);

  const setQueuedSteers = (
    updater: QueuedSteerItem[] | ((prev: QueuedSteerItem[]) => QueuedSteerItem[]),
  ) => chatStore.setQueuedSteers(updater);

  const setNotifications = (
    updater: AppNotification[] | ((prev: AppNotification[]) => AppNotification[]),
  ) => chatStore.setNotifications(updater);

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

  const { refreshState } = useAppSse({
    setModels,
    setWorkspaces,
    notifyUserIfEnabled,
  });

  const {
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
  } = useWorkspaceAndSessionActions({
    state,
    activeView,
    openSessionTabs,
    openCenterTabs,
    setActiveView,
    setActiveSubagentId,
    setWorkspaces,
    setShellError,
  });

  const {
    handleResolveApproval,
    handleResolveQuestion,
    handleResolvePlan,
    handleResolveContinue,
    handleMarkAllRead,
  } = useDecisionActions(refreshState);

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

  const handleQuickCommand = async (command: string) => {
    const seq = ++quickCmdSeqRef.current;
    try {
      const res = await fetch("/api/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command }),
      });
      const data = (await res.json().catch(() => ({}))) as { output?: string; state?: AppState; error?: string };
      if (!res.ok) {
        if (seq === quickCmdSeqRef.current) {
          setShellError(data.error || `执行命令失败 (HTTP ${res.status})`);
        }
        return;
      }
      const isSessionMutatingCmd = /^\/(rewind|undo|branch|fork|handoff)\b/i.test(command.trim());
      const isSilentStateCmd = /^\/(mode|model|effort|sandbox|status|compact|rewind|config|resume)\b/.test(
        command.trim(),
      );
      if (data.state && seq === quickCmdSeqRef.current) {
        chatStore.applyAuthoritativeState(data.state, { forceHydrate: isSessionMutatingCmd });
      }
      if (data.output && activeView === "chat" && !isSilentStateCmd) {
        setTimeline((prev) => {
          const last = prev[prev.length - 1];
          if (last && last.kind === "notice" && last.text === data.output) return prev;
          return [...prev, { id: nextId(), kind: "notice", text: data.output! }];
        });
      }
    } catch (err) {
      if (seq === quickCmdSeqRef.current) {
        setShellError(`执行命令失败：${(err as Error).message}`);
      }
    }
  };

  const handleSend = async (
    overrideText?: string,
    options?: {
      agentTeam?: boolean;
      forceImmediate?: boolean;
      images?: Array<{ path: string; mimeType: string; dataUrl: string }>; acpEngine?: { agentId: string; model?: string; effort?: string };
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
        { id: nextId(), sessionId: liveSessionId, text, images: imgs.length > 0 ? imgs : undefined, agentTeam: options?.agentTeam, acpEngine: options?.acpEngine },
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
        body: JSON.stringify({ text: outboundText || "Describe the attached image(s).", images: imgs, agentTeam: Boolean(options?.agentTeam), ...(options?.acpEngine ? { acpEngine: options.acpEngine } : {}) }),
      });
      if (res.ok) {
        void refreshWorkspaces();
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        chatStore.applyServerEvent({ type: "agent_status", state: "idle", step: 0, sessionId: liveSessionId });
        chatStore.applyServerEvent({
          type: "error",
          sessionId: liveSessionId,
          message: errData.error || `请求失败 (HTTP ${res.status})`,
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

  const handleRetry = async (mode: "continue" | "regenerate" = "continue", acpEngine?: { agentId: string; model?: string; effort?: string }) => {
    const liveSnap = chatStore.getSnapshot();
    const liveSessionId = liveSnap.appState?.sessionId ?? state?.sessionId;
    if (liveSnap.agentStatus.state !== "idle") return;
    setActiveView("chat");
    setTimeline((prev) => {
      const next = [...prev];
      while (next.length > 0 && next[next.length - 1]?.kind === "notice") next.pop();
      if (mode === "regenerate") {
        if (acpEngine) { while (next.length > 0 && next[next.length - 1]?.kind !== "user") next.pop(); }
        else if (next.length > 0 && next[next.length - 1]?.kind === "assistant") next.pop();
      }
      return next;
    });
    chatStore.applyServerEvent({ type: "agent_status", state: "thinking", step: 1, sessionId: liveSessionId });
    try {
      const res = await fetch("/api/retry", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode, ...(acpEngine ? { acpEngine } : {}) }) });
      if (res.ok) { void refreshWorkspaces(); }
      else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        chatStore.applyServerEvent({ type: "agent_status", state: "idle", step: 0, sessionId: liveSessionId });
        chatStore.applyServerEvent({ type: "error", sessionId: liveSessionId, message: errData.error || `重试失败 (HTTP ${res.status})` });
      }
    } catch (err) {
      chatStore.applyServerEvent({ type: "agent_status", state: "idle", step: 0, sessionId: liveSessionId });
      chatStore.applyServerEvent({ type: "error", sessionId: liveSessionId, message: `无法连接到本地 DanCoder 服务: ${(err as Error).message}` });
    }
  };

  // Auto-dispatch the next queued follow-up message once the active turn finishes cleanly.
  useEffect(() => {
    const activeSid = state?.sessionId;
    if (!activeSid) return;
    const activeBusy = agentStatus.state !== "idle" && (!agentStatus.sessionId || agentStatus.sessionId === activeSid);
    if (activeBusy) return;
    const nextItem = queuedSteers.find((q) => !q.sessionId || q.sessionId === activeSid);
    if (!nextItem) return;
    setQueuedSteers((prev) => prev.filter((q) => q.id !== nextItem.id));
    void handleSend(nextItem.text, { forceImmediate: true, images: nextItem.images, agentTeam: nextItem.agentTeam, acpEngine: nextItem.acpEngine });
  }, [agentStatus.state, agentStatus.sessionId, state?.sessionId, queuedSteers]);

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
      if (seq === fileTabSeqRef.current) {
        setShellError(`打开文件失败：${(err as Error).message}`);
      }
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
    const seq = ++diffTabSeqRef.current;
    try {
      const res = await fetch(`/api/git-diff?path=${encodeURIComponent(relPath)}`);
      const data = (await res.json().catch(() => ({}))) as { diff?: string; synthetic?: boolean; error?: string };
      if (seq !== diffTabSeqRef.current) return;
      if (!res.ok) {
        setShellError(data.error || `读取 Diff 失败 (HTTP ${res.status})`);
        return;
      }

      // Also look up the latest tool-captured diff for this file in the current timeline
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
    } catch (err) {
      if (seq === diffTabSeqRef.current) {
        setShellError(`读取 Diff 失败：${(err as Error).message}`);
      }
    }
  };

  const handleCloseTab = (id: string) => {
    closeWorkbenchTabStore(id);
    if (useWorkbenchStore.getState().openTabs.length === 0) {
      setShowRight(false);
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
                attentionSessionIds={attentionSessionIds}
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
              className={`flex h-11 shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-[#EAEAEA] bg-[#FAFAFA] ${
                !showLeft && isMacElectron ? "pl-[76px]" : "pl-3"
              } ${
                isElectron
                  ? isMacElectron || (showRight && activeView === "chat")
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
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] transition-colors cursor-pointer ${
                      activeView === "schedules"
                        ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs ring-1 ring-[var(--dc-border)]"
                        : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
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
                      className="rounded p-0.5 text-[var(--dc-subtle)] hover:bg-[var(--dc-active)] hover:text-[var(--dc-text)] cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}

                {openCenterTabs.includes("mobile") && (
                  <div
                    onClick={() => setActiveView("mobile")}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] transition-colors cursor-pointer ${
                      activeView === "mobile"
                        ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs ring-1 ring-[var(--dc-border)]"
                        : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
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
                      className="rounded p-0.5 text-[var(--dc-subtle)] hover:bg-[var(--dc-active)] hover:text-[var(--dc-text)] cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}

                {openCenterTabs.includes("connectors") && (
                  <div
                    onClick={() => setActiveView("connectors")}
                    className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] transition-colors cursor-pointer ${
                      activeView === "connectors"
                        ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs ring-1 ring-[var(--dc-border)]"
                        : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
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
                      className="rounded p-0.5 text-[var(--dc-subtle)] hover:bg-[var(--dc-active)] hover:text-[var(--dc-text)] cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}

                {openCenterTabs.includes("workflows") && (
                  <div
                    onClick={() => setActiveView("workflows")}
                    className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] transition-colors cursor-pointer ${
                      activeView === "workflows"
                        ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs ring-1 ring-[var(--dc-border)]"
                        : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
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
                      className="rounded p-0.5 text-[var(--dc-subtle)] hover:bg-[var(--dc-active)] hover:text-[var(--dc-text)] cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}

                {openCenterTabs.includes("settings") && (
                  <div
                    onClick={() => setActiveView("settings")}
                    className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] transition-colors cursor-pointer ${
                      activeView === "settings"
                        ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs ring-1 ring-[var(--dc-border)]"
                        : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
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
                      className="rounded p-0.5 text-[var(--dc-subtle)] hover:bg-[var(--dc-active)] hover:text-[var(--dc-text)] cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}

                <button
                  onClick={() => void handleNewSession()}
                  title="新建对话标签"
                  className="ml-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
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
                    className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors cursor-pointer ${
                      showTerminal ? "bg-[var(--dc-active)] text-[var(--dc-text)]" : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
                    }`}
                  >
                    <Terminal className="h-4 w-4" />
                  </button>
                </Hint>
                <Hint label="切换右侧工作区">
                  <button
                    onClick={() => setShowRight((v) => !v)}
                    className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors cursor-pointer ${
                      showRight ? "bg-[var(--dc-active)] text-[var(--dc-text)]" : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
                    }`}
                  >
                    <PanelRight className="h-4 w-4" />
                  </button>
                </Hint>
              </div>
            </header>

            {shellError && (
              <div className="border-b border-[var(--dc-border)] bg-[var(--dc-surface)] px-4 py-2">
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
                        busy={busy}
                        turnStartedAt={turnStartedAt}
                        agentStatus={agentStatus}
                        onSwitchWorkspace={(p) => void handleSwitchWorkspace(p)}
                        onAddWorkspace={() => void handleAddWorkspace()}
                        onCreateWorkspace={(name) => void handleCreateWorkspace(name)}
                        queuedSteers={sessionQueuedSteers}
                        onEditQueuedSteer={(id, text, imgs) => {
                          setQueuedSteers((prev) => prev.filter((q) => q.id !== id));
                          setInput(text);
                          if (imgs && imgs.length > 0) setImages(imgs);
                        }}
                        onRemoveQueuedSteer={(id) => {
                          setQueuedSteers((prev) => prev.filter((q) => q.id !== id));
                        }}
                        onSteerNow={(id, text, imgs) => {
                          const queuedItem = sessionQueuedSteers.find((q) => q.id === id);
                          setQueuedSteers((prev) => prev.filter((q) => q.id !== id));
                          const liveSnap = chatStore.getSnapshot();
                          const steerImgs = imgs ?? [];
                          if (liveSnap.agentStatus.state === "idle") {
                            void handleSend(text, { forceImmediate: true, images: steerImgs, agentTeam: queuedItem?.agentTeam, acpEngine: queuedItem?.acpEngine });
                            return;
                          }
                          if (queuedItem?.acpEngine) {
                            setQueuedSteers((prev) => [queuedItem, ...prev.filter((q) => q.id !== id)]);
                            void fetch("/api/interrupt", { method: "POST" });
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
                        onRetry={(mode, acpEngine) => void handleRetry(mode, acpEngine)}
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
                            workspaceRoot={state.workspaceRoot}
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
                <Suspense fallback={<div className="flex h-full items-center justify-center text-xs text-[var(--dc-muted)]">正在加载工作台...</div>}>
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
                </Suspense>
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
      <FolderPickerModal
        open={folderModalOpen}
        path={folderModalPath}
        parent={folderModalParent}
        dirs={folderModalDirs}
        loading={folderModalLoading}
        onPathChange={setFolderModalPath}
        onLoadDirs={(target) => void loadFolderModalDirs(target)}
        onConfirm={(dirPath) => void addAndSwitchWorkspace(dirPath)}
        onClose={() => setFolderModalOpen(false)}
      />
      <Toaster
        position="top-center"
        duration={2200}
        visibleToasts={2}
        toastOptions={{
          className: "!rounded-xl !border !border-zinc-200/90 !bg-white/95 !backdrop-blur-md !text-[12.5px] !text-zinc-800 !shadow-md !py-2.5 !px-3.5",
        }}
      />
    </div>
    </TooltipProvider>
  );
};
