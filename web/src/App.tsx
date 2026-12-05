import React, { useEffect, useRef, useState } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { Toaster, toast } from "sonner";
import { CalendarClock, PanelLeft, PanelRight, Settings, Smartphone, Store, Terminal, X } from "lucide-react";
import type { AppNotification, AppState, ImageChip, TimelineItem, WorkspaceEntry } from "./types";
import { Sidebar, type MainView } from "./components/Sidebar";
import { ChatArea } from "./components/ChatArea";
import { Inspector, type OpenWorkbenchTab } from "./components/Inspector";
import { CommandPalette, ConnectorsView, SettingsView } from "./components/StudioViews";
import { applyGeneralPrefsToDom, playSoftNotificationTone, type GeneralPrefsConfig } from "./components/SettingsExtrasSections";
import { SchedulesView } from "./components/SchedulesView";
import { MobileConnectView } from "./components/MobileConnectView";
import { TerminalDrawer } from "./components/TerminalDrawer";
import { ActivityPopoverButton, OpenInEditorButton, SubagentDetailView } from "./components/TopBarExtras";
import { TooltipProvider, Hint } from "./components/ui/tooltip";

export const App: React.FC = () => {
  const isElectron = Boolean(window.dancoderDesktop?.isElectron);
  const [state, setState] = useState<AppState | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceEntry[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [timelinesBySession, setTimelinesBySession] = useState<Record<string, TimelineItem[]>>({});
  const timelinesBySessionRef = useRef<Record<string, TimelineItem[]>>({});
  const activeSessionIdRef = useRef<string>("");
  const prevBusyRef = useRef<boolean>(false);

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
  ) => {
    if (!sid) return;
    setTimelinesBySession((prev) => {
      const cur = prev[sid] ?? [];
      const next = typeof updater === "function" ? updater(cur) : updater;
      const merged = { ...prev, [sid]: next };
      timelinesBySessionRef.current = merged;
      return merged;
    });
  };

  const setTimeline = (updater: TimelineItem[] | ((prev: TimelineItem[]) => TimelineItem[])) => {
    const sid = activeSessionIdRef.current;
    if (sid) setSessionTimeline(sid, updater);
  };

  const hydrateFromState = (s: AppState): TimelineItem[] => {
    if (s.timeline && s.timeline.length > 0) return s.timeline;
    return s.recentMessages.map((m) =>
      m.role === "user"
        ? { id: nextId(), kind: "user" as const, text: m.content, images: m.images, imagesCount: m.images?.length }
        : { id: nextId(), kind: "assistant" as const, text: m.content },
    );
  };
  const [agentStatus, setAgentStatus] = useState<{ state: string; step: number; sessionId?: string }>({
    state: "idle",
    step: 0,
  });
  const [input, setInput] = useState("");
  const [images, setImages] = useState<ImageChip[]>([]);
  const [queuedSteers, setQueuedSteers] = useState<Array<{ id: string; text: string }>>([]);
  const [activeView, setActiveView] = useState<MainView>("chat");
  const [openCenterTabs, setOpenCenterTabs] = useState<Array<"schedules" | "mobile" | "connectors" | "settings">>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [openSessionTabs, setOpenSessionTabs] = useState<Array<{ sessionId: string; title: string }>>([]);
  const [showLeft, setShowLeft] = useState(true);
  const [showRight, setShowRight] = useState(true);
  const [showTerminal, setShowTerminal] = useState(false);
  const [rightTab, setRightTab] = useState("files");
  const [openTabs, setOpenTabs] = useState<OpenWorkbenchTab[]>([
    { id: "files", title: "文件", kind: "files", path: "", content: "" },
  ]);
  const [showPalette, setShowPalette] = useState(false);
  const [activeSubagentId, setActiveSubagentId] = useState<string | null>(null);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [folderModalPath, setFolderModalPath] = useState("");
  const [folderModalParent, setFolderModalParent] = useState<string | null>(null);
  const [folderModalDirs, setFolderModalDirs] = useState<Array<{ name: string; path: string }>>([]);
  const [folderModalLoading, setFolderModalLoading] = useState(false);

  const openWorkbenchSingleton = (
    kind: "files" | "review" | "browser" | "side_chat" | "terminal",
    title: string,
  ) => {
    setOpenTabs((prev) =>
      prev.some((t) => t.id === kind) ? prev : [...prev, { id: kind, title, kind, path: "", content: "" }],
    );
    setShowRight(true);
    setRightTab(kind);
  };

  useEffect(() => {
    document.documentElement.classList.remove("dark");
    void window.dancoderDesktop?.setTitleBarTheme?.(false);
  }, []);

  const idSeq = useRef(0);
  const nextId = () => `t_${++idSeq.current}`;
  const activeAssistantId = useRef<string | null>(null);
  const activeThinkingId = useRef<string | null>(null);
  const streamMetricsRef = useRef<{ startedAt: number; lastDeltaAt: number; chars: number }>({
    startedAt: 0,
    lastDeltaAt: 0,
    chars: 0,
  });
  const [tokensPerSec, setTokensPerSec] = useState(0);
  const [turnStartedAt, setTurnStartedAt] = useState(0);

  const upsertSessionTab = (sessionId: string, title: string) => {
    setOpenSessionTabs((prev) => {
      const idx = prev.findIndex((t) => t.sessionId === sessionId);
      if (idx >= 0) {
        if (prev[idx].title === title) return prev;
        return prev.map((t, i) => (i === idx ? { ...t, title } : t));
      }
      return [...prev, { sessionId, title }];
    });
  };

  const refreshState = async () => {
    const res = await fetch("/api/state");
    const data = (await res.json()) as AppState;
    activeSessionIdRef.current = data.sessionId;
    setState(data);
    const cur = data.sessions.find((s) => s.sessionId === data.sessionId);
    upsertSessionTab(data.sessionId, cur?.preview || "新对话");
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
    void refreshState().then((s) => {
      const hydrated = hydrateFromState(s);
      if (hydrated.length > 0) {
        setSessionTimeline(s.sessionId, hydrated);
      }
    });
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

    const es = new EventSource("/api/events");
    es.onmessage = (e) => {
      const ev = JSON.parse(e.data);
      const evSid: string = typeof ev.sessionId === "string" && ev.sessionId ? ev.sessionId : activeSessionIdRef.current;
      const updateTarget = (updater: (prev: TimelineItem[]) => TimelineItem[]) => {
        if (evSid) setSessionTimeline(evSid, updater);
      };
      switch (ev.type) {
        case "thinking_delta": {
          const nowTs = Date.now();
          if (!streamMetricsRef.current.startedAt || nowTs - streamMetricsRef.current.lastDeltaAt > 3000) {
            streamMetricsRef.current = { startedAt: nowTs, lastDeltaAt: nowTs, chars: 0 };
          }
          streamMetricsRef.current.lastDeltaAt = nowTs;
          streamMetricsRef.current.chars += String(ev.delta ?? "").length;
          const elapsedS = Math.max(0.25, (nowTs - streamMetricsRef.current.startedAt) / 1000);
          setTokensPerSec(Math.max(1, Math.round(streamMetricsRef.current.chars / 3.5 / elapsedS)));
          const curId = activeThinkingId.current;
          if (!curId) {
            const id = nextId();
            activeThinkingId.current = id;
            updateTarget((prev) => [
              ...prev,
              { id, kind: "thinking", text: ev.delta, streaming: true, startedAt: Date.now() },
            ]);
          } else {
            updateTarget((prev) =>
              prev.map((it) => (it.id === curId && it.kind === "thinking" ? { ...it, text: it.text + ev.delta } : it)),
            );
          }
          break;
        }
        case "text_delta": {
          const nowTs = Date.now();
          if (!streamMetricsRef.current.startedAt || nowTs - streamMetricsRef.current.lastDeltaAt > 3000) {
            streamMetricsRef.current = { startedAt: nowTs, lastDeltaAt: nowTs, chars: 0 };
          }
          streamMetricsRef.current.lastDeltaAt = nowTs;
          streamMetricsRef.current.chars += String(ev.delta ?? "").length;
          const elapsedS = Math.max(0.25, (nowTs - streamMetricsRef.current.startedAt) / 1000);
          setTokensPerSec(Math.max(1, Math.round(streamMetricsRef.current.chars / 3.5 / elapsedS)));
          if (activeThinkingId.current) {
            const tid = activeThinkingId.current;
            activeThinkingId.current = null;
            const now = Date.now();
            updateTarget((prev) =>
              prev.map((it) =>
                it.id === tid && it.kind === "thinking"
                  ? { ...it, streaming: false, durationMs: it.startedAt ? now - it.startedAt : it.durationMs }
                  : it,
              ),
            );
          }
          const curId = activeAssistantId.current;
          if (!curId) {
            const id = nextId();
            activeAssistantId.current = id;
            updateTarget((prev) => [...prev, { id, kind: "assistant", text: ev.delta, timestamp: Date.now() }]);
          } else {
            updateTarget((prev) =>
              prev.map((it) => (it.id === curId && it.kind === "assistant" ? { ...it, text: it.text + ev.delta } : it)),
            );
          }
          break;
        }
        case "tool_start": {
          activeAssistantId.current = null;
          const tid = activeThinkingId.current;
          activeThinkingId.current = null;
          const now = Date.now();
          updateTarget((prev) => {
            const cleaned = prev.map((it) =>
              (tid && it.id === tid && it.kind === "thinking") || (it.kind === "thinking" && it.streaming)
                ? { ...it, streaming: false, durationMs: it.startedAt ? now - it.startedAt : it.durationMs }
                : it,
            );
            if (cleaned.some((it) => it.kind === "tool" && it.callId === ev.callId)) {
              return cleaned;
            }
            return [
              ...cleaned,
              {
                id: nextId(),
                kind: "tool",
                callId: ev.callId,
                toolName: ev.toolName,
                args: ev.args ?? {},
                status: "running",
                output: "",
                startedAt: now,
              },
            ];
          });
          break;
        }
        case "tool_output_delta": {
          updateTarget((prev) =>
            prev.map((it) =>
              it.kind === "tool" && it.callId === ev.callId ? { ...it, output: it.output + ev.chunk } : it,
            ),
          );
          break;
        }
        case "tool_end": {
          const endNow = Date.now();
          updateTarget((prev) =>
            prev.map((it) =>
              it.kind === "tool" && it.callId === ev.callId
                ? {
                    ...it,
                    status: ev.isError ? "error" : "ok",
                    output: ev.output || ev.summary,
                    diff: ev.diff,
                    durationMs:
                      typeof ev.durationMs === "number" && ev.durationMs > 0
                        ? ev.durationMs
                        : (it as { startedAt?: number }).startedAt
                          ? Math.max(1, endNow - ((it as { startedAt?: number }).startedAt ?? endNow))
                          : it.durationMs,
                  }
                : it,
            ),
          );
          void refreshState();
          break;
        }
        case "ask_approval": {
          updateTarget((prev) => [...prev, { id: nextId(), kind: "approval", request: ev.request }]);
          notifyUserIfEnabled("DanCoder 等待你的审批", `工具 ${ev.request?.toolName || ""} 需要确认后继续执行`, true);
          break;
        }
        case "ask_user_question": {
          updateTarget((prev) => [
            ...prev,
            { id: nextId(), kind: "question", questionId: ev.id, request: ev.request },
          ]);
          notifyUserIfEnabled("DanCoder 有问题需要你确认", ev.request?.question || "请返回窗口选择方案", true);
          break;
        }
        case "ask_plan_approval": {
          updateTarget((prev) => [
            ...prev,
            { id: nextId(), kind: "plan_approval", planId: ev.id, plan: ev.plan },
          ]);
          break;
        }
        case "agent_status": {
          const nextBusy = ev.state !== "idle";
          if (prevBusyRef.current && !nextBusy) {
            notifyUserIfEnabled("DanCoder 任务已完成", "请返回工作台查看执行结果", true);
          }
          prevBusyRef.current = nextBusy;
          setAgentStatus({ state: ev.state, step: ev.step ?? 0, sessionId: evSid || undefined });
          setTurnStartedAt((prev) => (nextBusy ? (prev > 0 ? prev : Date.now()) : 0));
          if (ev.state === "idle") void refreshState();
          break;
        }
        case "status_update": {
          setAgentStatus({ state: ev.state, step: ev.step, sessionId: evSid || undefined });
          setTurnStartedAt((prev) => (ev.state !== "idle" ? (prev > 0 ? prev : Date.now()) : 0));
          setState((prev) =>
            prev
              ? {
                  ...prev,
                  contextTokens: ev.contextTokens,
                  maxContextTokens: ev.maxContextTokens,
                  usage: ev.usage,
                }
              : prev,
          );
          break;
        }
        case "state_snapshot": {
          if (ev.state) {
            setState(ev.state as AppState);
          }
          break;
        }
        case "notification": {
          if (ev.notification) {
            const notif = ev.notification as AppNotification;
            setNotifications((prev) => [notif, ...prev.filter((n) => n.id !== notif.id)].slice(0, 50));
            toast.info(notif.title);
          }
          break;
        }
        case "system_notice": {
          const msg = String(ev.message ?? "");
          if (msg.includes("上下文") && msg.includes("压缩")) {
            toast.info(msg);
          }
          if (
            /^(Switched (permission mode|model|reasoning effort|sandbox)|Resumed session:|Started (?:a )?new session|Cleared (?:current )?session|Updated \w+ = )/i.test(
              msg,
            )
          ) {
            break;
          }
          if (msg.startsWith("Queued steering message")) {
            break;
          }
          if (msg.startsWith("Injected & persisted") && msg.includes("steer message")) {
            setQueuedSteers((prev) => {
              if (prev.length > 0) {
                updateTarget((tl) => [
                  ...tl,
                  ...prev.map((q) => ({ id: nextId(), kind: "user" as const, text: q.text })),
                ]);
              }
              return [];
            });
            break;
          }
          if (msg.includes("not a git repository") || msg.includes("当前工作区不是 Git 仓库")) {
            toast.info("当前工作区不是 Git 仓库");
            break;
          }
          updateTarget((prev) => {
            const last = prev[prev.length - 1];
            if (last && last.kind === "notice" && last.text === msg) return prev;
            return [...prev, { id: nextId(), kind: "notice", text: msg, isError: ev.level === "error" }];
          });
          break;
        }
        case "error": {
          const errMsg = String(ev.message || "请求异常");
          toast.error(errMsg.length > 68 ? `${errMsg.slice(0, 68)}…` : errMsg);
          updateTarget((prev) => [...prev, { id: nextId(), kind: "notice", text: errMsg, isError: true }]);
          break;
        }
        case "turn_end": {
          activeAssistantId.current = null;
          activeThinkingId.current = null;
          streamMetricsRef.current = { startedAt: 0, lastDeltaAt: 0, chars: 0 };
          const now = Date.now();
          updateTarget((prev) =>
            prev.map((it) =>
              it.kind === "thinking" && it.streaming
                ? { ...it, streaming: false, durationMs: it.startedAt ? now - it.startedAt : it.durationMs }
                : it,
            ),
          );
          setQueuedSteers([]);
          setTurnStartedAt(0);
          void refreshState();
          break;
        }
      }
    };
    return () => es.close();
  }, []);

  const handleQuickCommand = async (command: string) => {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command }),
    });
    const data = (await res.json()) as { output?: string; state?: AppState };
    const isRewind = command.trim().startsWith("/rewind");
    const isSilentStateCmd = /^\/(mode|model|effort|sandbox|status|compact|rewind|config|resume)\b/.test(
      command.trim(),
    );
    if (data.state) {
      activeSessionIdRef.current = data.state.sessionId;
      setState(data.state);
      if (isRewind) {
        setSessionTimeline(data.state.sessionId, hydrateFromState(data.state));
      }
    }
    if (data.output) {
      const trimmedCmd = command.trim();
      const modeMatch = /^\/mode\s+(default|auto-edit|plan|bypass)\b/i.exec(trimmedCmd);
      if (modeMatch) {
        const m = modeMatch[1].toLowerCase();
        if (m === "bypass") {
          toast.warning("已切换为「跳过权限」模式（高风险：自动执行文件修改与命令）");
        } else if (m === "auto-edit") {
          toast.success("已切换为「自动接受编辑」模式");
        } else if (m === "plan") {
          toast.success("已切换为「计划模式」（仅只读分析）");
        } else {
          toast.success("已切换为「询问权限」模式");
        }
      }
      const isNoToastCmd = /^\/(mode|model|effort|sandbox|status)\b/.test(trimmedCmd);
      if (!isNoToastCmd) {
        const formatFriendlyToast = (raw: string): string => {
          const line = raw.split(/\r?\n/)[0]?.trim() || "已保存";
          const upd = /^Updated\s+(\w+)\s*=\s*(.+?)\s*\((?:saved|current)/i.exec(line);
          if (upd) {
            const keyLabels: Record<string, string> = {
              maxContextTokens: "全局默认上下文上限",
              modelContext: "当前模型上下文上限",
              compactThresholdRatio: "自动压缩阈值",
              maxStepsPerTurn: "单轮最大步数",
              toolTimeoutMs: "工具超时",
              fastModel: "快模型路由",
              streamIdleTimeoutMs: "流式看门狗超时",
              maxConcurrentSubagents: "子代理最大并发",
              customShellPath: "自定义 Shell",
              outputStyle: "输出风格",
              sessionRetentionDays: "会话保留天数",
              permissionMode: "默认权限模式",
              reasoningEffort: "默认推理强度",
              sandboxMode: "命令执行隔离",
              model: "默认模型",
            };
            const valLabels: Record<string, string> = {
              default: "默认",
              "auto-edit": "自动编辑",
              plan: "规划模式",
              bypass: "Turbo 自动放行",
              local: "本地护栏",
              "os-sandbox": "轻量隔离",
              docker: "Docker 隔离",
              concise: "极简精炼",
              detailed: "详细讲解",
            };
            const label = keyLabels[upd[1]] ?? upd[1];
            const rawVal = upd[2].trim();
            const niceVal = valLabels[rawVal] ?? rawVal.replace(/^0\.\d+\s*\((\d+%)\)$/, "$1");
            return `已保存 · ${label}：${niceVal}`;
          }
          return line.length > 48 ? `${line.slice(0, 48)}…` : line;
        };
        toast.success(formatFriendlyToast(data.output));
      }
      if (activeView === "chat" && !isSilentStateCmd) {
        setTimeline((prev) => {
          const last = prev[prev.length - 1];
          if (last && last.kind === "notice" && last.text === data.output) return prev;
          return [...prev, { id: nextId(), kind: "notice", text: data.output! }];
        });
      }
    }
  };

  const handleNewSession = async () => {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: "/clear" }),
    });
    const data = (await res.json()) as { state?: AppState };
    setTimeline([]);
    setActiveView("chat");
    setActiveSubagentId(null);
    activeAssistantId.current = null;
    activeThinkingId.current = null;
    streamMetricsRef.current = { startedAt: 0, lastDeltaAt: 0, chars: 0 };
    setTokensPerSec(0);
    if (data.state) {
      activeSessionIdRef.current = data.state.sessionId;
      setState(data.state);
      setSessionTimeline(data.state.sessionId, []);
      upsertSessionTab(data.state.sessionId, "新对话");
    }
  };

  const handleResumeSession = async (id: string) => {
    const cachedLen = (timelinesBySessionRef.current[id] ?? []).length;
    if (state && state.sessionId === id && activeView === "chat" && cachedLen > 0) return;
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: `/resume ${id}` }),
    });
    const data = (await res.json()) as { state?: AppState };
    setActiveView("chat");
    setActiveSubagentId(null);
    activeAssistantId.current = null;
    activeThinkingId.current = null;
    streamMetricsRef.current = { startedAt: 0, lastDeltaAt: 0, chars: 0 };
    setTokensPerSec(0);
    if (data.state) {
      const nextSid = data.state.sessionId;
      activeSessionIdRef.current = nextSid;
      setState(data.state);
      const sess = data.state.sessions.find((s) => s.sessionId === nextSid);
      upsertSessionTab(nextSid, sess?.preview || "会话");
      const isThisSessionRunning = data.state.runningSessionId === nextSid;
      const existingCached = timelinesBySessionRef.current[nextSid];
      if (!isThisSessionRunning || !existingCached || existingCached.length === 0) {
        setSessionTimeline(nextSid, hydrateFromState(data.state));
      }
      if (isThisSessionRunning) {
        setAgentStatus((prev) =>
          prev.state !== "idle" && prev.sessionId === nextSid
            ? prev
            : { state: "thinking", step: prev.step || 1, sessionId: nextSid },
        );
      }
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
        setState(data.state);
        setOpenSessionTabs((prev) =>
          prev.map((t) => (t.sessionId === sessionId ? { ...t, title } : t)),
        );
      }
    } catch {
      toast.error("重命名会话失败");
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
        setState(data.state);
        setOpenSessionTabs((prev) => prev.filter((t) => t.sessionId !== sessionId));
        if (state?.sessionId === sessionId) {
          await handleNewSession();
        }
      }
    } catch {
      toast.error("删除会话失败");
    }
  };

  const handleCloseSessionTab = async (sessionId: string) => {
    const remaining = openSessionTabs.filter((t) => t.sessionId !== sessionId);
    setOpenSessionTabs(remaining);
    if (state?.sessionId === sessionId) {
      if (remaining.length > 0) {
        await handleResumeSession(remaining[remaining.length - 1].sessionId);
      } else {
        await handleNewSession();
      }
    }
  };

  const handleSend = async (overrideText?: string, options?: { agentTeam?: boolean }) => {
    const text = (overrideText ?? input).trim();
    if (!text && images.length === 0) return;
    if (!overrideText) setInput("");
    const imgs = overrideText ? [] : [...images];
    if (!overrideText) setImages([]);

    setActiveView("chat");
    const isCurrentlyBusy = agentStatus.state !== "idle";
    const isLocalInstantCmd = /^\/(lsp|cost|diff|status|help|permissions|mode|model|effort|sandbox|plugins|clear|rewind|repomap)\b/i.test(
      text,
    );
    if (isCurrentlyBusy) {
      setQueuedSteers((prev) => [...prev, { id: nextId(), text }]);
    } else {
      if (!isLocalInstantCmd) {
        setAgentStatus({ state: "thinking", step: 1, sessionId: state?.sessionId });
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
    }
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: text || "Describe the attached image(s).",
          images: imgs,
          agentTeam: Boolean(options?.agentTeam),
        }),
      });
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        setAgentStatus({ state: "idle", step: 0 });
        toast.error(errData.error || `请求失败 (HTTP ${res.status})`);
      }
    } catch (err) {
      setAgentStatus({ state: "idle", step: 0 });
      toast.error(`无法连接到本地 DanCoder 服务: ${(err as Error).message}`);
    }
  };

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
    setOpenTabs((prev) => {
      const next = prev.filter((t) => t.id !== id);
      if (next.length === 0) {
        setShowRight(false);
        setRightTab("");
      } else if (rightTab === id) {
        setRightTab(next[next.length - 1].id);
      }
      return next;
    });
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

  const handleMarkAllRead = async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    try {
      await fetch("/api/notifications/read-all", { method: "POST" });
    } catch {
      // ignore
    }
  };

  const applySwitchedWorkspaceState = (nextState: AppState, nextWorkspaces?: WorkspaceEntry[]) => {
    activeSessionIdRef.current = nextState.sessionId;
    activeAssistantId.current = null;
    activeThinkingId.current = null;
    streamMetricsRef.current = { startedAt: 0, lastDeltaAt: 0, chars: 0 };
    setTokensPerSec(0);
    setAgentStatus({ state: "idle", step: 0 });
    setQueuedSteers([]);
    setState(nextState);
    if (nextWorkspaces) setWorkspaces(nextWorkspaces);
    const cur = nextState.sessions.find((s) => s.sessionId === nextState.sessionId);
    setOpenSessionTabs([{ sessionId: nextState.sessionId, title: cur?.preview || "新对话" }]);
    setSessionTimeline(nextState.sessionId, hydrateFromState(nextState));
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
        toast.error(data.error || "添加项目文件夹失败");
        return;
      }
      if (data.state) {
        applySwitchedWorkspaceState(data.state, data.workspaces);
      } else if (data.workspaces) {
        setWorkspaces(data.workspaces);
      }
      setFolderModalOpen(false);
    } catch (err) {
      toast.error(`添加项目失败：${(err as Error).message}`);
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
        toast.error(data.error || "切换项目失败");
        return;
      }
      applySwitchedWorkspaceState(data.state, data.workspaces);
    } catch (err) {
      toast.error(`切换项目失败：${(err as Error).message}`);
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
      toast.error("置顶操作失败");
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
        toast.error(data.error || "新建文件夹失败");
        return;
      }
      applySwitchedWorkspaceState(data.state, data.workspaces);
    } catch (err) {
      toast.error(`新建文件夹失败：${(err as Error).message}`);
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
      toast.error("移除项目失败");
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
      <Toaster
        position="bottom-right"
        duration={2200}
        toastOptions={{
          className:
            "!w-auto !max-w-[340px] rounded-xl border border-zinc-200/80 bg-white/95 backdrop-blur-sm text-zinc-700 shadow-[0_6px_20px_rgba(0,0,0,0.06)] !px-3.5 !py-2.5 text-[12.5px] font-medium",
        }}
      />
      <PanelGroup direction="horizontal" autoSaveId="dancoder-layout-h-v2">
        {showLeft && (
          <>
            <Panel defaultSize={13} minSize={10} maxSize={22}>
              <Sidebar
                workspaceRoot={state.workspaceRoot}
                workspaces={workspaces}
                activeSessionId={state.sessionId}
                sessions={state.sessions}
                notifications={notifications}
                activeView={activeView}
                onSelectView={(v) => {
                  if (v === "schedules" || v === "mobile" || v === "connectors" || v === "settings") {
                    setOpenCenterTabs((prev) => (prev.includes(v) ? prev : [...prev, v]));
                  }
                  setActiveView(v);
                }}
                onNewSession={() => void handleNewSession()}
                onResumeSession={(id) => void handleResumeSession(id)}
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
              className={`flex h-11 shrink-0 items-center justify-between border-b border-[#EAEAEA] bg-[#FAFAFA] px-3 ${
                isElectron ? (showRight ? "electron-drag" : "electron-drag pr-36") : ""
              }`}
            >
              <div className={`no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto ${isElectron ? "electron-no-drag" : ""}`}>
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
                          ? "bg-white font-medium text-zinc-900 shadow-2xs ring-1 ring-zinc-200/80"
                          : "text-zinc-500 hover:bg-zinc-200/50 hover:text-zinc-800"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          isActiveTab && busy
                            ? "animate-pulse bg-blue-600"
                            : isActiveTab
                              ? "bg-emerald-500"
                              : "bg-zinc-300"
                        }`}
                      />
                      <span className="truncate">{tab.title}</span>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleCloseSessionTab(tab.sessionId);
                        }}
                        title="关闭对话标签"
                        className="rounded p-0.5 text-zinc-400 opacity-60 hover:bg-zinc-200 hover:text-zinc-700 group-hover:opacity-100 cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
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
                        setOpenCenterTabs((prev) => prev.filter((t) => t !== "schedules"));
                        if (activeView === "schedules") setActiveView("chat");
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
                        setOpenCenterTabs((prev) => prev.filter((t) => t !== "mobile"));
                        if (activeView === "mobile") setActiveView("chat");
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
                        setOpenCenterTabs((prev) => prev.filter((t) => t !== "connectors"));
                        if (activeView === "connectors") setActiveView("chat");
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
                        setOpenCenterTabs((prev) => prev.filter((t) => t !== "settings"));
                        if (activeView === "settings") setActiveView("chat");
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
                        onEditQueuedSteer={(id, text) => {
                          setQueuedSteers((prev) => prev.filter((q) => q.id !== id));
                          setInput(text);
                        }}
                        onRemoveQueuedSteer={(id) => {
                          setQueuedSteers((prev) => prev.filter((q) => q.id !== id));
                        }}
                        onSteerNow={(id, text) => {
                          setQueuedSteers((prev) => prev.filter((q) => q.id !== id));
                          void (async () => {
                            await fetch("/api/interrupt", { method: "POST" });
                            setTimeout(() => {
                              void handleSend(text);
                            }, 350);
                          })();
                        }}
                        input={input}
                        setInput={setInput}
                        images={images}
                        setImages={setImages}
                        onSend={(t, opts) => void handleSend(t, opts)}
                        onStop={() => void fetch("/api/interrupt", { method: "POST" })}
                        onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
                        onOpenSideChat={() => openWorkbenchSingleton("side_chat", "侧边聊天")}
                        onOpenDiffTab={(p) => void handleOpenDiffTab(p)}
                        onOpenFileTab={(p) => void handleOpenFileTab(p)}
                        onResumeSession={(id) => void handleResumeSession(id)}
                        onResolveApproval={(c, d, r) => void handleResolveApproval(c, d, r)}
                        onResolveQuestion={(id, s, c, x) => void handleResolveQuestion(id, s, c, x)}
                        onResolvePlan={(id, d) => void handleResolvePlan(id, d)}
                      />
                    ) : activeView === "schedules" ? (
                      <SchedulesView
                        workspaceRoot={state.workspaceRoot}
                        defaultModel={state.model}
                        models={models}
                        onNotificationsSync={setNotifications}
                      />
                    ) : activeView === "mobile" ? (
                      <MobileConnectView />
                    ) : activeView === "connectors" ? (
                      <ConnectorsView state={state} onQuickCommand={(cmd) => void handleQuickCommand(cmd)} />
                    ) : (
                      <SettingsView
                        state={state}
                        models={models}
                        onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
                        onRefreshState={() => void refreshState()}
                      />
                    )}
                  </div>
                </Panel>
                {showTerminal && (
                  <>
                    <PanelResizeHandle className="h-[1px] bg-[#EAEAEA]" />
                    <Panel defaultSize={30} minSize={15} maxSize={65}>
                      <TerminalDrawer
                        workspaceRoot={state.workspaceRoot}
                        onClose={() => setShowTerminal(false)}
                      />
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
              />
            </Panel>
          </>
        )}
      </PanelGroup>

      {/* Ctrl+K Command Palette */}
      {showPalette && (
        <CommandPalette
          sessions={state.sessions}
          onClose={() => setShowPalette(false)}
          onResumeSession={(id) => void handleResumeSession(id)}
          onOpenFile={(relPath) => void handleOpenFileTab(relPath)}
          onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
          onNavigate={(v) => {
            if (v === "connectors" || v === "settings") {
              setOpenCenterTabs((prev) => (prev.includes(v) ? prev : [...prev, v]));
            }
            setActiveView(v);
          }}
        />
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
    </div>
    </TooltipProvider>
  );
};
