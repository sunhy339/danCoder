import React, { useState } from "react";
import {
  Bell, CalendarClock, CheckCheck, ChevronDown, ChevronLeft, ChevronRight,
  Copy, Download, EyeOff, Folder, FolderOpen, MoreHorizontal, Pencil, Pin,
  PinOff, Plus, Search, Settings, Smartphone, SquarePen, Store, Trash2, Workflow, X,
} from "lucide-react";
import { SessionEngineBadge, WorkspaceBranchBadgeRow } from "./sidebar/WorkspaceGitBadges";
import type { AppNotification, SessionSummary, WorkspaceEntry } from "../types";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Hint } from "./ui/tooltip";
import { ConfirmModal } from "./ui/ConfirmModal";
import { StatusDot } from "./ui/Badge";
import { useUIStore } from "../stores/uiStore";

declare const __APP_VERSION__: string;
const SIDEBAR_VERSION = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.2.20";

export type MainView = "chat" | "schedules" | "mobile" | "connectors" | "workflows" | "settings";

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
  onNewSession: (workspacePath?: string) => void;
  onResumeSession: (id: string, workspacePath?: string) => void;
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
  const isMacElectron = isElectron && window.dancoderDesktop?.platform === "darwin";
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
  const unreadCount = notifications.filter((n) => !n.read).length;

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
      <div className={`flex h-11 items-center justify-between ${isMacElectron ? "pl-[76px] pr-3.5" : "px-3.5"} ${isElectron ? "electron-drag" : ""}`}>
        <button
          onClick={() => onSelectView("chat")}
          className={`text-[14px] font-bold tracking-tight text-[var(--dc-text)] cursor-pointer ${isElectron ? "electron-no-drag" : ""}`}
        >
          dan<span className="text-[var(--dc-brand)]">coder</span>
        </button>
        <div className={`flex items-center gap-0.5 ${isElectron ? "electron-no-drag" : ""}`}>
          <Popover open={showNotifPopover} onOpenChange={setShowNotifPopover}>
            <Hint label="通知中心">
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className={`relative flex h-7 w-7 items-center justify-center rounded-lg text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer outline-none ${
                    showNotifPopover ? "bg-[var(--dc-active)] text-[var(--dc-text)]" : ""
                  }`}
                >
                  <Bell className="h-3.5 w-3.5" />
                  {unreadCount > 0 && (
                    <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[var(--dc-brand)] ring-2 ring-[var(--dc-sidebar)]" />
                  )}
                </button>
              </PopoverTrigger>
            </Hint>

            <PopoverContent align="start" className="w-76 p-0 overflow-hidden">
              <div className="flex items-center justify-between border-b border-[var(--dc-border)] px-3.5 py-2.5">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--dc-text)]">
                  <span>通知</span>
                  {unreadCount > 0 && (
                    <span className="rounded-full bg-[var(--dc-brand-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--dc-brand-ink)]">
                      {unreadCount}
                    </span>
                  )}
                </div>
                <button
                  onClick={() => {
                    onMarkAllRead();
                  }}
                  disabled={unreadCount === 0}
                  className="inline-flex items-center gap-1 text-[12px] text-[var(--dc-brand)] hover:opacity-80 disabled:text-[var(--dc-subtle)] cursor-pointer"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  <span>全部已读</span>
                </button>
              </div>
              <div className="max-h-72 overflow-y-auto p-1.5">
                {notifications.length === 0 ? (
                  <div className="px-3 py-6 text-center text-[12px] text-[var(--dc-muted)]">暂无通知</div>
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
                        n.taskId ? "cursor-pointer hover:bg-[var(--dc-hover)]" : ""
                      } ${!n.read ? "bg-[var(--dc-brand-soft)]" : ""}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              n.level === "error"
                                ? "bg-[var(--dc-er)]"
                                : n.level === "success"
                                  ? "bg-[var(--dc-ok)]"
                                  : "bg-[var(--dc-brand)]"
                            }`}
                          />
                          <span className="truncate text-[12px] font-medium text-[var(--dc-text)]">{n.title}</span>
                        </div>
                        <span className="shrink-0 text-[11px] text-[var(--dc-muted)]">
                          {formatRelTime(n.createdAt)}
                        </span>
                      </div>
                      {n.body && (
                        <div className="mt-0.5 pl-3 text-[12px] text-[var(--dc-muted)] line-clamp-2">{n.body}</div>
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
              className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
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
          className="flex h-8 min-w-0 flex-1 items-center justify-between rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 text-[12px] text-[var(--dc-muted)] shadow-[var(--dc-shadow-sm)] hover:border-[var(--dc-border-strong)] hover:text-[var(--dc-text-2)] cursor-pointer"
        >
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
            <Search className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">搜索聊天</span>
          </span>
          <span className="ml-1 shrink-0 rounded-md bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--dc-muted)]">
            Ctrl+K
          </span>
        </button>

        <Hint label="新建对话">
          <button
            onClick={() => onNewSession()}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] text-[var(--dc-text-2)] shadow-[var(--dc-shadow-sm)] hover:border-[var(--dc-border-strong)] hover:text-[var(--dc-text)] cursor-pointer"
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
              ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-[var(--dc-shadow-sm)] ring-1 ring-[var(--dc-border)]"
              : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
          }`}
        >
          <CalendarClock className="h-4 w-4 text-[var(--dc-muted)]" />
          <span>定时任务</span>
        </button>
        <button
          onClick={() => onSelectView("mobile")}
          className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] transition-all cursor-pointer ${
            activeView === "mobile"
              ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-[var(--dc-shadow-sm)] ring-1 ring-[var(--dc-border)]"
              : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
          }`}
        >
          <Smartphone className="h-4 w-4 text-[var(--dc-muted)]" />
          <span>手机连接</span>
        </button>
        <button
          onClick={() => onSelectView("connectors")}
          className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] transition-all cursor-pointer ${
            activeView === "connectors"
              ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-[var(--dc-shadow-sm)] ring-1 ring-[var(--dc-border)]"
              : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
          }`}
        >
          <Store className="h-4 w-4 text-[var(--dc-muted)]" />
          <span>技能·连接器</span>
        </button>
        {useUIStore((s) => s.experimentalWorkflows) && (
          <button
            onClick={() => onSelectView("workflows")}
            className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] transition-all cursor-pointer ${activeView === "workflows" ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-[var(--dc-shadow-sm)] ring-1 ring-[var(--dc-border)]" : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"}`}
          >
            <Workflow className="h-4 w-4 text-[var(--dc-muted)]" />
            <span>节点编排</span>
          </button>
        )}
      </div>

      {/* Projects & Sessions */}
      <div className="flex-1 overflow-y-auto px-2">
        <div className="flex items-center justify-between px-2.5 pb-1.5">
          <span className="text-[11px] font-medium text-[var(--dc-muted)]">项目</span>
          <button
            onClick={onAddWorkspace}
            title="添加项目文件夹"
            className="rounded p-0.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {(() => {
          const totalSessions = workspaceList.reduce((acc, ws) => {
            const list = sameWorkspacePath(ws.path, workspaceRoot) ? sessions : (ws.sessions ?? []);
            return acc + list.length;
          }, 0);
          if (totalSessions < 5 && !sessionFilter) return null;
          return (
            <div className="mb-2 mx-1 flex items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2 py-1">
              <Search className="h-3 w-3 shrink-0 text-[var(--dc-subtle)]" />
              <input
                value={sessionFilter}
                onChange={(e) => setSessionFilter(e.target.value)}
                placeholder="筛选全部项目会话..."
                className="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--dc-text)] outline-none placeholder:text-[var(--dc-subtle)]"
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
          );
        })()}

        <div className="space-y-2">
          {workspaceList.map((ws) => {
            const isActiveWs = sameWorkspacePath(ws.path, workspaceRoot);
            const wsSessions = isActiveWs ? sessions : (ws.sessions ?? []);
            const q = sessionFilter.trim().toLowerCase();
            const filteredWsSessions = q
              ? wsSessions.filter(
                  (s) =>
                    s.preview.toLowerCase().includes(q) || ws.name.toLowerCase().includes(q),
                )
              : wsSessions;
            if (q && filteredWsSessions.length === 0 && !ws.name.toLowerCase().includes(q)) {
              return null;
            }
            const isFolded = Boolean(collapsedWs[ws.path]) && !q;
            const menuOpen = openMenuPath === ws.path;
            const sortedWsSessions = [...filteredWsSessions].sort((a, b) => {
              const ap = pinnedSessions.includes(a.sessionId) ? 1 : 0;
              const bp = pinnedSessions.includes(b.sessionId) ? 1 : 0;
              if (ap !== bp) return bp - ap;
              return b.createdAt - a.createdAt;
            });
            return (
              <div key={ws.path} className="space-y-0.5">
                <div
                  onClick={() => {
                    if (wsSessions.length > 0) {
                      setCollapsedWs((prev) => ({ ...prev, [ws.path]: !prev[ws.path] }));
                    } else if (!isActiveWs) {
                      onSwitchWorkspace(ws.path);
                    }
                  }}
                  className={`group relative flex items-center justify-between rounded-lg px-2 py-1.5 text-[13px] transition-all cursor-pointer ${
                    isActiveWs
                      ? "bg-[var(--dc-active)] font-semibold text-[var(--dc-text)]"
                      : "font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
                  }`}
                >
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    {isActiveWs ? (
                      <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--dc-text-2)]" />
                    ) : (
                      <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)]" />
                    )}
                    <span className="truncate" title={ws.path}>
                      {ws.name}
                    </span>
                    {ws.pinned && (
                      <Pin className="h-3 w-3 shrink-0 text-[var(--dc-muted)]" />
                    )}
                    {wsSessions.length > 0 && isFolded && (
                      <ChevronRight className="h-3 w-3 shrink-0 text-[var(--dc-muted)]" />
                    )}
                  </span>
                  <div
                    className="flex shrink-0 items-center gap-0.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {wsSessions.length > 0 && (
                      <span className={`font-mono text-[11px] tabular-nums text-[var(--dc-muted)] ${menuOpen ? "hidden" : "group-hover:hidden"}`}>
                        {wsSessions.length}
                      </span>
                    )}
                    <DropdownMenu
                      open={menuOpen}
                      onOpenChange={(open) => setOpenMenuPath(open ? ws.path : null)}
                    >
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          title="项目更多操作"
                          className={`rounded p-0.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer outline-none ${
                            menuOpen ? "inline-flex bg-[var(--dc-active)] text-[var(--dc-text)]" : "hidden group-hover:inline-flex"
                          }`}
                        >
                          <MoreHorizontal className="h-3.5 w-3.5" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" side="bottom" sideOffset={4} className="w-52">
                        <DropdownMenuItem onSelect={() => onNewSession(ws.path)}>
                          <SquarePen className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                          <span>新建对话</span>
                        </DropdownMenuItem>
                        {!isActiveWs && (
                          <DropdownMenuItem onSelect={() => onSwitchWorkspace(ws.path)}>
                            <FolderOpen className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                            <span>设为当前工作区</span>
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem onSelect={() => onPinWorkspace(ws.path)}>
                          {ws.pinned ? (
                            <>
                              <PinOff className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                              <span>取消置顶</span>
                            </>
                          ) : (
                            <>
                              <Pin className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                              <span>置顶</span>
                            </>
                          )}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => void openInExplorer(ws.path)}>
                          <FolderOpen className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                          <span>在文件资源管理器中打开</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => { navigator.clipboard?.writeText(ws.path); }}>
                          <Copy className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                          <span>复制路径</span>
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          onSelect={() => onRemoveWorkspace(ws.path)}
                          className="text-[var(--dc-er)] focus:bg-[var(--dc-er-soft)] focus:text-[var(--dc-er-ink)]"
                        >
                          <EyeOff className="h-3.5 w-3.5" />
                          <span>从侧边栏隐藏</span>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    <button
                      onClick={() => onNewSession(ws.path)}
                      title={`在 ${ws.name} 新建对话`}
                      className="hidden rounded p-0.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] group-hover:inline-flex cursor-pointer"
                    >
                      <SquarePen className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {!isFolded && <WorkspaceBranchBadgeRow gitBranch={ws.gitBranch} isWorktree={ws.isWorktree} />}
                {!isFolded && sortedWsSessions.length > 0 && (
                  <div className="space-y-0.5 pl-2">
                    {sortedWsSessions.map((s) => {
                        const isPinned = pinnedSessions.includes(s.sessionId);
                        const isActive = activeView === "chat" && isActiveWs && s.sessionId === activeSessionId;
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
                            key={`${ws.path}::${s.sessionId}`}
                            onClick={() => {
                              if (!isRenaming) onResumeSession(s.sessionId, ws.path);
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setOpenSessionMenuId(s.sessionId);
                            }}
                            className={`group relative flex w-full items-center justify-between gap-1.5 rounded-lg py-1.5 pl-3 pr-2 text-left transition-all cursor-pointer ${
                              isActive
                                ? "bg-[var(--dc-surface)] text-[var(--dc-text)] font-medium shadow-[var(--dc-shadow-sm)] ring-1 ring-[var(--dc-border)]"
                                : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
                            }`}
                          >
                            {isActive && (
                              <span className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-r-full bg-[var(--dc-brand)]" />
                            )}
                            {isRenaming ? (
                              <input
                                autoFocus
                                value={renameDraft}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                onBlur={submitRename}
                                onKeyDown={(e) => {
                                  if (e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
                                  if (e.key === "Enter") submitRename();
                                  if (e.key === "Escape") setRenamingSessionId(null);
                                }}
                                className="flex-1 min-w-0 rounded border border-[var(--dc-brand-border)] bg-[var(--dc-surface)] px-1.5 py-0.5 text-[12px] text-[var(--dc-text)] outline-none"
                              />
                            ) : (
                              <>
                                <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
                                  {needsAttention ? (
                                    <StatusDot tone="warning" pulse title="等待审批或回复" />
                                  ) : isRunning ? (
                                    <StatusDot tone="brand" pulse title="后台执行中" />
                                  ) : isPinned ? (
                                    <Pin className="h-3 w-3 shrink-0 text-[var(--dc-brand)]" />
                                  ) : null}
                                  <span className="truncate text-[13px]">{s.preview}</span>
                                </span>
                                <span className={`inline-flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-[var(--dc-muted)] ${isMenuOpen ? "hidden" : "group-hover:hidden"}`}>
                                  <SessionEngineBadge sessionId={s.sessionId} engine={s.engine} />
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
                                            ? "bg-[var(--dc-active)] text-[var(--dc-text)]"
                                            : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
                                        }`}
                                      >
                                        <MoreHorizontal className="h-3.5 w-3.5" />
                                      </button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" sideOffset={4} className="w-40">
                                      <DropdownMenuItem onSelect={() => togglePinSession(s.sessionId)}>
                                        {isPinned ? (
                                          <>
                                            <PinOff className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                                            <span>取消置顶</span>
                                          </>
                                        ) : (
                                          <>
                                            <Pin className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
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
                                        <Pencil className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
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
                                          <Download className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                                          <span>导出 Markdown</span>
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                          onSelect={() => {
                                            navigator.clipboard?.writeText(s.sessionId);
                                          }}
                                        >
                                          <Copy className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                                          <span>复制 ID</span>
                                        </DropdownMenuItem>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem
                                          onSelect={() => setPendingDeleteSession(s)}
                                          className="text-[var(--dc-er)] focus:bg-[var(--dc-er-soft)] focus:text-[var(--dc-er-ink)]"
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
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Footer Settings */}
      <div className="flex items-center justify-between border-t border-[var(--dc-border)] px-3 py-2.5">
        <button
          onClick={() => onSelectView("settings")}
          className={`inline-flex items-center gap-2 rounded-lg px-2.5 py-1 text-[13px] transition-all cursor-pointer ${
            activeView === "settings"
              ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-[var(--dc-shadow-sm)] ring-1 ring-[var(--dc-border)]"
              : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
          }`}
        >
          <Settings className="h-4 w-4 text-[var(--dc-muted)]" />
          <span>设置</span>
        </button>
        <span className="rounded-md bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--dc-muted)]">
          v{SIDEBAR_VERSION}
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
        <p className="text-[13px] leading-relaxed text-[var(--dc-text-2)]">
          删除后将永久移除该会话的历史对话记录，无法恢复：
        </p>
        {pendingDeleteSession && (
          <div className="mt-3 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-2 text-[12px] text-[var(--dc-text)] break-words">
            {pendingDeleteSession.preview || pendingDeleteSession.sessionId}
          </div>
        )}
      </ConfirmModal>
    </aside>
  );
};
