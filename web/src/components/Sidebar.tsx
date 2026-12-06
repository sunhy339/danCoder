import React, { useEffect, useRef, useState } from "react";
import {
  Bell,
  CalendarClock,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  EyeOff,
  Folder,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  Smartphone,
  SquarePen,
  Store,
  Trash2,
  X,
} from "lucide-react";
import type { AppNotification, SessionSummary, WorkspaceEntry } from "../types";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Hint } from "./ui/tooltip";
import { ConfirmModal } from "./ui/ConfirmModal";
import { StatusDot } from "./ui/Badge";

export type MainView = "chat" | "schedules" | "mobile" | "connectors" | "settings";

interface SidebarProps {
  workspaceRoot: string;
  workspaces: WorkspaceEntry[];
  activeSessionId: string;
  runningSessionId?: string | null;
  attentionSessionIds?: Set<string>;
  sessions: SessionSummary[];
  notifications: AppNotification[];
  activeView: MainView;
  onSelectView: (v: MainView) => void;
  onNewSession: () => void;
  onResumeSession: (id: string) => void;
  onRenameSession?: (id: string, title: string) => void;
  onDeleteSession?: (id: string) => void;
  onAddWorkspace: () => void;
  onSwitchWorkspace: (path: string) => void;
  onPinWorkspace: (path: string) => void;
  onRemoveWorkspace: (path: string) => void;
  onOpenCommandPalette: () => void;
  onMarkAllRead: () => void;
  onCollapse: () => void;
  onOpenFilesTab: () => void;
}

function sameWorkspacePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  return norm(a) === norm(b);
}

function formatRelTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}分钟前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}小时前`;
  return `${Math.floor(hrs / 24)}天前`;
}

function groupSessionsByTime(
  sessions: SessionSummary[],
  pinnedIds: string[],
): Array<{ label: string; items: SessionSummary[] }> {
  const pinnedSet = new Set(pinnedIds);
  const pinned: SessionSummary[] = [];
  const today: SessionSummary[] = [];
  const yesterday: SessionSummary[] = [];
  const last7Days: SessionSummary[] = [];
  const earlier: SessionSummary[] = [];

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const startOfLast7Days = startOfToday - 7 * 24 * 60 * 60 * 1000;

  for (const s of sessions) {
    if (pinnedSet.has(s.sessionId)) {
      pinned.push(s);
    } else if (s.createdAt >= startOfToday) {
      today.push(s);
    } else if (s.createdAt >= startOfYesterday) {
      yesterday.push(s);
    } else if (s.createdAt >= startOfLast7Days) {
      last7Days.push(s);
    } else {
      earlier.push(s);
    }
  }

  return [
    { label: "置顶", items: pinned },
    { label: "今天", items: today },
    { label: "昨天", items: yesterday },
    { label: "近 7 天", items: last7Days },
    { label: "更早", items: earlier },
  ].filter((g) => g.items.length > 0);
}

export const Sidebar: React.FC<SidebarProps> = ({
  workspaceRoot,
  workspaces,
  activeSessionId,
  runningSessionId,
  attentionSessionIds,
  sessions,
  notifications,
  activeView,
  onSelectView,
  onNewSession,
  onResumeSession,
  onRenameSession,
  onDeleteSession,
  onAddWorkspace,
  onSwitchWorkspace,
  onPinWorkspace,
  onRemoveWorkspace,
  onOpenCommandPalette,
  onMarkAllRead,
  onCollapse,
}) => {
  const isElectron = Boolean(window.dancoderDesktop?.isElectron);
  const wsName = workspaceRoot.split(/[\\/]/).filter(Boolean).pop() || workspaceRoot;
  const workspaceList: WorkspaceEntry[] =
    workspaces.length > 0
      ? workspaces
      : [{ path: workspaceRoot, name: wsName, lastOpenedAt: Date.now() }];
  const [openMenuPath, setOpenMenuPath] = useState<string | null>(null);
  const [showNotifPopover, setShowNotifPopover] = useState(false);
  const [collapsedWs, setCollapsedWs] = useState<Record<string, boolean>>({});
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [openSessionMenuId, setOpenSessionMenuId] = useState<string | null>(null);
  const projMenuRef = useRef<HTMLDivElement>(null);
  const notifRef = useRef<HTMLDivElement>(null);
  const unreadCount = notifications.filter((n) => !n.read).length;

  useEffect(() => {
    if (!openMenuPath && !showNotifPopover) return;
    const onDown = (e: MouseEvent) => {
      if (openMenuPath && projMenuRef.current && !projMenuRef.current.contains(e.target as Node)) {
        setOpenMenuPath(null);
      }
      if (showNotifPopover && notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setShowNotifPopover(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [openMenuPath, showNotifPopover]);

  const [pinnedSessions, setPinnedSessions] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem("dc_pinned_sessions") || "[]");
      return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  });

  const togglePinSession = (sessionId: string) => {
    setPinnedSessions((prev) => {
      const exists = prev.includes(sessionId);
      const next = exists ? prev.filter((id) => id !== sessionId) : [sessionId, ...prev];
      try {
        localStorage.setItem("dc_pinned_sessions", JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const [pendingDeleteSession, setPendingDeleteSession] = useState<SessionSummary | null>(null);
  const [sessionFilter, setSessionFilter] = useState("");

  const openInExplorer = async (targetPath: string) => {
    setOpenMenuPath(null);
    try {
      await fetch("/api/open-explorer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: targetPath }),
      });
    } catch {
      // ignore launch failure silently
    }
  };

  return (
    <aside className="flex h-full w-full flex-col bg-[var(--dc-sidebar)] select-none">
      {/* Brand Row */}
      <div className={`flex h-11 items-center justify-between px-3.5 ${isElectron ? "electron-drag" : ""}`}>
        <button
          onClick={() => onSelectView("chat")}
          className={`text-[15px] font-bold tracking-tight text-zinc-900 cursor-pointer ${isElectron ? "electron-no-drag" : ""}`}
        >
          dan<span className="text-blue-600">coder</span>
        </button>
        <div className={`flex items-center gap-0.5 ${isElectron ? "electron-no-drag" : ""}`}>
          <Popover open={showNotifPopover} onOpenChange={setShowNotifPopover}>
            <Hint label="通知中心">
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className={`relative flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 hover:bg-[var(--dc-hover)] hover:text-zinc-700 cursor-pointer outline-none ${
                    showNotifPopover ? "bg-[var(--dc-hover)] text-zinc-900" : ""
                  }`}
                >
                  <Bell className="h-3.5 w-3.5" />
                  {unreadCount > 0 && (
                    <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-blue-600 ring-2 ring-[var(--dc-sidebar)]" />
                  )}
                </button>
              </PopoverTrigger>
            </Hint>

            <PopoverContent align="start" className="w-76 p-0 overflow-hidden">
              <div className="flex items-center justify-between border-b border-[var(--dc-border)] px-3.5 py-2.5">
                <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-zinc-900">
                  <span>通知</span>
                  {unreadCount > 0 && (
                    <span className="rounded-full bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-medium text-blue-600">
                      {unreadCount}
                    </span>
                  )}
                </div>
                <button
                  onClick={() => {
                    onMarkAllRead();
                  }}
                  disabled={unreadCount === 0}
                  className="inline-flex items-center gap-1 text-[11.5px] text-blue-600 hover:text-blue-700 disabled:text-zinc-300 cursor-pointer"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  <span>全部已读</span>
                </button>
              </div>
              <div className="max-h-72 overflow-y-auto p-1.5">
                {notifications.length === 0 ? (
                  <div className="px-3 py-6 text-center text-[12px] text-zinc-400">暂无通知</div>
                ) : (
                  notifications.map((n) => (
                    <div
                      key={n.id}
                      onClick={() => {
                        if (n.taskId) {
                          setShowNotifPopover(false);
                          onSelectView("schedules");
                        }
                      }}
                      className={`rounded-xl px-3 py-2 text-left transition-colors ${
                        n.taskId ? "cursor-pointer hover:bg-zinc-50" : ""
                      } ${!n.read ? "bg-blue-50/40" : ""}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              n.level === "error"
                                ? "bg-rose-500"
                                : n.level === "success"
                                  ? "bg-emerald-500"
                                  : "bg-blue-500"
                            }`}
                          />
                          <span className="truncate text-[12px] font-medium text-zinc-800">{n.title}</span>
                        </div>
                        <span className="shrink-0 text-[10.5px] text-zinc-400">
                          {formatRelTime(n.createdAt)}
                        </span>
                      </div>
                      {n.body && (
                        <div className="mt-0.5 pl-3 text-[11.5px] text-zinc-500 line-clamp-2">{n.body}</div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </PopoverContent>
          </Popover>

          <Hint label="收起侧边栏">
            <button
              onClick={onCollapse}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 hover:bg-[var(--dc-hover)] hover:text-zinc-700 cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          </Hint>
        </div>
      </div>

      {/* Search + New Chat */}
      <div className="flex items-center gap-1.5 px-3 pb-2.5">
        <button
          onClick={onOpenCommandPalette}
          className="flex h-8 min-w-0 flex-1 items-center justify-between rounded-xl border border-[var(--dc-border)] bg-white px-2.5 text-[12.5px] text-zinc-400 shadow-[var(--dc-shadow-sm)] hover:border-[var(--dc-border-strong)] cursor-pointer"
        >
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
            <Search className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">搜索聊天</span>
          </span>
          <span className="ml-1 shrink-0 rounded-md bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
            Ctrl+K
          </span>
        </button>

        <Hint label="新建对话">
          <button
            onClick={onNewSession}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--dc-border)] bg-white text-zinc-600 shadow-[var(--dc-shadow-sm)] hover:border-[var(--dc-border-strong)] hover:text-zinc-900 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
          </button>
        </Hint>
      </div>

      {/* Primary Nav */}
      <div className="space-y-0.5 px-2 pb-3">
        <button
          onClick={() => onSelectView("schedules")}
          className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] transition-all cursor-pointer ${
            activeView === "schedules"
              ? "bg-white font-medium text-zinc-900 shadow-2xs ring-1 ring-zinc-200/70"
              : "text-zinc-600 hover:bg-zinc-200/45 hover:text-zinc-900"
          }`}
        >
          <CalendarClock className="h-4 w-4 text-zinc-500" />
          <span>定时任务</span>
        </button>
        <button
          onClick={() => onSelectView("mobile")}
          className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] transition-all cursor-pointer ${
            activeView === "mobile"
              ? "bg-white font-medium text-zinc-900 shadow-2xs ring-1 ring-zinc-200/70"
              : "text-zinc-600 hover:bg-zinc-200/45 hover:text-zinc-900"
          }`}
        >
          <Smartphone className="h-4 w-4 text-zinc-500" />
          <span>手机连接</span>
        </button>
        <button
          onClick={() => onSelectView("connectors")}
          className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] transition-all cursor-pointer ${
            activeView === "connectors"
              ? "bg-white font-medium text-zinc-900 shadow-2xs ring-1 ring-zinc-200/70"
              : "text-zinc-600 hover:bg-zinc-200/45 hover:text-zinc-900"
          }`}
        >
          <Store className="h-4 w-4 text-zinc-500" />
          <span>技能·连接器</span>
        </button>
      </div>

      {/* Projects & Sessions */}
      <div className="flex-1 overflow-y-auto px-2">
        <div className="flex items-center justify-between px-2.5 pb-1.5">
          <span className="text-[11px] font-medium text-zinc-400">项目</span>
          <button
            onClick={onAddWorkspace}
            title="添加项目文件夹"
            className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-800 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="space-y-1">
          {workspaceList.map((ws) => {
            const isActiveWs = sameWorkspacePath(ws.path, workspaceRoot);
            const isFolded = Boolean(collapsedWs[ws.path]);
            const menuOpen = openMenuPath === ws.path;
            return (
              <div key={ws.path} className="space-y-0.5">
                <div
                  onClick={() => {
                    if (!isActiveWs) {
                      onSwitchWorkspace(ws.path);
                    } else {
                      setCollapsedWs((prev) => ({ ...prev, [ws.path]: !prev[ws.path] }));
                    }
                  }}
                  className={`group relative flex items-center justify-between rounded-lg px-2 py-1.5 text-[12.5px] transition-all cursor-pointer ${
                    isActiveWs
                      ? "bg-zinc-200/60 font-medium text-zinc-900"
                      : "font-normal text-zinc-600 hover:bg-zinc-200/45 hover:text-zinc-900"
                  }`}
                >
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    {isActiveWs ? (
                      isFolded ? (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                      )
                    ) : (
                      <span className="w-3.5 shrink-0" />
                    )}
                    {isActiveWs ? (
                      <FolderOpen className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                    ) : (
                      <Folder className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    )}
                    <span className="truncate" title={ws.path}>
                      {ws.name}
                    </span>
                    {ws.pinned && (
                      <Pin className="h-3 w-3 shrink-0 text-zinc-400" />
                    )}
                  </span>
                  <div
                    className="flex shrink-0 items-center gap-0.5"
                    ref={menuOpen ? projMenuRef : undefined}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {isActiveWs && (
                      <span className="font-mono text-[11px] text-zinc-400 group-hover:hidden">
                        {sessions.length}
                      </span>
                    )}
                    <button
                      onClick={() => setOpenMenuPath(menuOpen ? null : ws.path)}
                      title="项目更多操作"
                      className={`rounded p-0.5 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-800 cursor-pointer ${
                        menuOpen ? "inline-flex bg-zinc-200/70 text-zinc-800" : "hidden group-hover:inline-flex"
                      }`}
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </button>
                    {isActiveWs && (
                      <button
                        onClick={onNewSession}
                        title="在此项目新建对话"
                        className="hidden rounded p-0.5 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-800 group-hover:inline-flex cursor-pointer"
                      >
                        <SquarePen className="h-3.5 w-3.5" />
                      </button>
                    )}

                    {menuOpen && (
                      <div className="absolute right-0 top-8 z-40 w-52 rounded-2xl border border-zinc-200/90 bg-white p-1.5 shadow-xl text-[12.5px] font-normal">
                        <button
                          onClick={() => {
                            setOpenMenuPath(null);
                            if (isActiveWs) {
                              onNewSession();
                            } else {
                              onSwitchWorkspace(ws.path);
                            }
                          }}
                          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                        >
                          <SquarePen className="h-3.5 w-3.5 text-zinc-500" />
                          <span>新建对话</span>
                        </button>
                        <button
                          onClick={() => {
                            setOpenMenuPath(null);
                            onPinWorkspace(ws.path);
                          }}
                          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                        >
                          {ws.pinned ? (
                            <>
                              <PinOff className="h-3.5 w-3.5 text-zinc-500" />
                              <span>取消置顶</span>
                            </>
                          ) : (
                            <>
                              <Pin className="h-3.5 w-3.5 text-zinc-500" />
                              <span>置顶</span>
                            </>
                          )}
                        </button>
                        <button
                          onClick={() => void openInExplorer(ws.path)}
                          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                        >
                          <FolderOpen className="h-3.5 w-3.5 text-zinc-500" />
                          <span>在文件资源管理器中打开</span>
                        </button>
                        <button
                          onClick={() => {
                            setOpenMenuPath(null);
                            navigator.clipboard?.writeText(ws.path);
                          }}
                          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                        >
                          <Copy className="h-3.5 w-3.5 text-zinc-500" />
                          <span>复制路径</span>
                        </button>
                        <div className="my-1 h-[1px] bg-zinc-100" />
                        <button
                          onClick={() => {
                            setOpenMenuPath(null);
                            onRemoveWorkspace(ws.path);
                          }}
                          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-rose-600 hover:bg-rose-50 cursor-pointer"
                        >
                          <EyeOff className="h-3.5 w-3.5" />
                          <span>从侧边栏隐藏</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {isActiveWs && !isFolded && (
                  <div className="space-y-0.5 pl-2.5">
                    {sessions.length >= 4 && (
                      <div className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2 py-1">
                        <Search className="h-3 w-3 shrink-0 text-[var(--dc-subtle)]" />
                        <input
                          value={sessionFilter}
                          onChange={(e) => setSessionFilter(e.target.value)}
                          placeholder="搜索历史会话..."
                          className="min-w-0 flex-1 bg-transparent text-[11.5px] text-[var(--dc-text)] outline-none placeholder:text-[var(--dc-subtle)]"
                        />
                        {sessionFilter && (
                          <button
                            type="button"
                            onClick={() => setSessionFilter("")}
                            className="rounded p-0.5 text-[var(--dc-subtle)] hover:text-[var(--dc-text)] cursor-pointer"
                            title="清空搜索"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    )}
                    {sessions.length === 0 ? (
                      <div className="px-3 py-2 text-[12px] text-zinc-400">暂无历史会话</div>
                    ) : (() => {
                      const q = sessionFilter.trim().toLowerCase();
                      const visibleSessions = q
                        ? sessions.filter((s) => s.preview.toLowerCase().includes(q))
                        : sessions;
                      if (visibleSessions.length === 0) {
                        return (
                          <div className="px-3 py-2 text-[12px] text-[var(--dc-muted)]">
                            没有匹配的会话
                          </div>
                        );
                      }
                      const groups = groupSessionsByTime(visibleSessions, pinnedSessions);
                      const showGroupHeaders = groups.length > 1 || visibleSessions.length >= 6;
                      return groups.map((group) => (
                        <div key={group.label} className="space-y-0.5">
                          {showGroupHeaders && (
                            <div className="px-3 pt-2 pb-0.5 text-[10.5px] font-medium tracking-wide text-[var(--dc-subtle)]">
                              {group.label}
                            </div>
                          )}
                          {group.items.map((s) => {
                        const isPinned = pinnedSessions.includes(s.sessionId);
                        const isActive = activeView === "chat" && s.sessionId === activeSessionId;
                        const needsAttention = Boolean(attentionSessionIds?.has(s.sessionId));
                        const isRunning = runningSessionId === s.sessionId;
                        const isRenaming = renamingSessionId === s.sessionId;
                        const isMenuOpen = openSessionMenuId === s.sessionId;
                        const submitRename = () => {
                          const trimmed = renameDraft.trim();
                          setRenamingSessionId(null);
                          if (trimmed && trimmed !== s.preview) {
                            onRenameSession?.(s.sessionId, trimmed);
                          }
                        };
                        return (
                          <div
                            key={s.sessionId}
                            onClick={() => {
                              if (!isRenaming) onResumeSession(s.sessionId);
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setOpenSessionMenuId(s.sessionId);
                            }}
                            className={`group relative flex w-full items-center justify-between gap-1.5 rounded-lg py-1.5 pl-3 pr-2 text-left transition-all cursor-pointer ${
                              isActive
                                ? "bg-white text-zinc-900 font-medium shadow-2xs ring-1 ring-zinc-200/70"
                                : "text-zinc-600 hover:bg-[var(--dc-hover)] hover:text-zinc-900"
                            }`}
                          >
                            {isActive && (
                              <span className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-r-full bg-blue-600" />
                            )}
                            {isRenaming ? (
                              <input
                                autoFocus
                                value={renameDraft}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                onBlur={submitRename}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") submitRename();
                                  if (e.key === "Escape") setRenamingSessionId(null);
                                }}
                                className="flex-1 min-w-0 rounded border border-blue-400 bg-white px-1.5 py-0.5 text-[12px] text-zinc-900 outline-none"
                              />
                            ) : (
                              <>
                                <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
                                  {needsAttention ? (
                                    <StatusDot tone="warning" pulse title="等待审批或回复" />
                                  ) : isRunning ? (
                                    <StatusDot tone="brand" pulse title="后台执行中" />
                                  ) : isPinned ? (
                                    <Pin className="h-3 w-3 shrink-0 text-blue-500" />
                                  ) : null}
                                  <span className="truncate text-[12.5px]">{s.preview}</span>
                                </span>
                                <span className={`shrink-0 text-[11px] text-zinc-400 ${isMenuOpen ? "hidden" : "group-hover:hidden"}`}>
                                  {formatRelTime(s.createdAt)}
                                </span>
                                <div
                                  className={`shrink-0 items-center ${isMenuOpen ? "flex" : "hidden group-hover:flex"}`}
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <DropdownMenu
                                    open={isMenuOpen}
                                    onOpenChange={(open) => setOpenSessionMenuId(open ? s.sessionId : null)}
                                  >
                                    <DropdownMenuTrigger asChild>
                                      <button
                                        type="button"
                                        className={`flex h-5 w-5 items-center justify-center rounded-md cursor-pointer outline-none ${
                                          isMenuOpen
                                            ? "bg-zinc-200/70 text-zinc-900"
                                            : "text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-800"
                                        }`}
                                      >
                                        <MoreHorizontal className="h-3.5 w-3.5" />
                                      </button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" sideOffset={4} className="w-40">
                                      <DropdownMenuItem onSelect={() => togglePinSession(s.sessionId)}>
                                        {isPinned ? (
                                          <>
                                            <PinOff className="h-3.5 w-3.5 text-zinc-500" />
                                            <span>取消置顶</span>
                                          </>
                                        ) : (
                                          <>
                                            <Pin className="h-3.5 w-3.5 text-zinc-500" />
                                            <span>置顶对话</span>
                                          </>
                                        )}
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        onSelect={() => {
                                          setRenameDraft(s.preview);
                                          setRenamingSessionId(s.sessionId);
                                        }}
                                      >
                                        <Pencil className="h-3.5 w-3.5 text-zinc-500" />
                                        <span>重命名</span>
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        onSelect={async () => {
                                          try {
                                            const res = await fetch(
                                              `/api/sessions/${encodeURIComponent(s.sessionId)}/export`,
                                            );
                                            const data = await res.json();
                                              if (!res.ok || !data.markdown) {
                                                return;
                                              }
                                              const blob = new Blob([data.markdown], {
                                                type: "text/markdown;charset=utf-8",
                                              });
                                              const url = URL.createObjectURL(blob);
                                              const a = document.createElement("a");
                                              const safeName = (data.title || s.sessionId)
                                                .replace(/[\\/:*?"<>|]+/g, "_")
                                                .slice(0, 48);
                                              a.href = url;
                                              a.download = `${safeName}.md`;
                                              a.click();
                                              URL.revokeObjectURL(url);
                                            } catch {
                                              // ignore export failure
                                            }
                                          }}
                                        >
                                          <Download className="h-3.5 w-3.5 text-zinc-500" />
                                          <span>导出 Markdown</span>
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                          onSelect={() => {
                                            navigator.clipboard?.writeText(s.sessionId);
                                          }}
                                        >
                                          <Copy className="h-3.5 w-3.5 text-zinc-500" />
                                          <span>复制 ID</span>
                                        </DropdownMenuItem>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem
                                          onSelect={() => setPendingDeleteSession(s)}
                                          className="text-rose-600 focus:bg-rose-50 focus:text-rose-700"
                                        >
                                        <Trash2 className="h-3.5 w-3.5" />
                                        <span>删除会话</span>
                                      </DropdownMenuItem>
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                </div>
                              </>
                            )}
                          </div>
                        );
                          })}
                        </div>
                      ));
                    })()}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Footer Settings */}
      <div className="flex items-center justify-between border-t border-[#EAEAEA] px-3 py-2.5">
        <button
          onClick={() => onSelectView("settings")}
          className={`inline-flex items-center gap-2 rounded-lg px-2.5 py-1 text-[13px] transition-all cursor-pointer ${
            activeView === "settings"
              ? "bg-white font-medium text-zinc-900 shadow-2xs ring-1 ring-zinc-200/70"
              : "text-zinc-600 hover:bg-zinc-200/45 hover:text-zinc-900"
          }`}
        >
          <Settings className="h-4 w-4 text-zinc-500" />
          <span>设置</span>
        </button>
        <span className="rounded-md bg-zinc-200/50 px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-500">
          v0.1.0
        </span>
      </div>
      <ConfirmModal
        open={Boolean(pendingDeleteSession)}
        title="删除此会话?"
        confirmLabel="确认删除"
        cancelLabel="取消"
        variant="danger"
        onCancel={() => setPendingDeleteSession(null)}
        onConfirm={() => {
          if (pendingDeleteSession) {
            onDeleteSession?.(pendingDeleteSession.sessionId);
            setPendingDeleteSession(null);
          }
        }}
      >
        <p className="text-[13px] leading-relaxed text-zinc-600">
          删除后将永久移除该会话的历史对话记录，无法恢复：
        </p>
        {pendingDeleteSession && (
          <div className="mt-3 rounded-xl border border-zinc-200 bg-[#FAFAFA] px-3 py-2 text-[12.5px] text-zinc-800 break-words">
            {pendingDeleteSession.preview || pendingDeleteSession.sessionId}
          </div>
        )}
      </ConfirmModal>
    </aside>
  );
};
