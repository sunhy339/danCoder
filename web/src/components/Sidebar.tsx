import React, { useEffect, useRef, useState } from "react";
import {
  Blocks,
  ChevronLeft,
  Copy,
  Folder,
  FolderOpen,
  GitBranch,
  MoreHorizontal,
  Plus,
  Search,
  Settings,
  SquarePen,
  Store,
} from "lucide-react";
import { toast } from "sonner";
import type { SessionSummary } from "../types";

export type MainView = "chat" | "connectors" | "settings";

interface SidebarProps {
  workspaceRoot: string;
  activeSessionId: string;
  sessions: SessionSummary[];
  activeView: MainView;
  onSelectView: (v: MainView) => void;
  onNewSession: () => void;
  onResumeSession: (id: string) => void;
  onOpenCommandPalette: () => void;
  onCollapse: () => void;
  onOpenFilesTab: () => void;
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

export const Sidebar: React.FC<SidebarProps> = ({
  workspaceRoot,
  activeSessionId,
  sessions,
  activeView,
  onSelectView,
  onNewSession,
  onResumeSession,
  onOpenCommandPalette,
  onCollapse,
  onOpenFilesTab,
}) => {
  const wsName = workspaceRoot.split(/[\\/]/).filter(Boolean).pop() || workspaceRoot;
  const [showProjMenu, setShowProjMenu] = useState(false);
  const projMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showProjMenu) return;
    const onDown = (e: MouseEvent) => {
      if (projMenuRef.current && !projMenuRef.current.contains(e.target as Node)) {
        setShowProjMenu(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [showProjMenu]);

  const openInExplorer = async () => {
    setShowProjMenu(false);
    try {
      await fetch("/api/open-explorer", { method: "POST" });
    } catch {
      toast.error("打开资源管理器失败");
    }
  };

  return (
    <aside className="flex h-full w-full flex-col bg-[#F7F7F8] select-none">
      {/* Brand Row */}
      <div className="flex h-11 items-center justify-between px-3.5">
        <button
          onClick={() => onSelectView("chat")}
          className="text-[15px] font-bold tracking-tight text-blue-600 cursor-pointer"
        >
          dancoder
        </button>
        <button
          onClick={onCollapse}
          className="rounded-md p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
          title="收起侧边栏"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
      </div>

      {/* Search + New Chat */}
      <div className="flex items-center gap-1.5 px-3 pb-2.5">
        <button
          onClick={onOpenCommandPalette}
          className="flex flex-1 items-center justify-between rounded-lg border border-zinc-200/90 bg-white px-2.5 py-1.5 text-[12.5px] text-zinc-400 hover:border-zinc-300 transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5">
            <Search className="h-3.5 w-3.5" />
            <span>搜索聊天</span>
          </span>
          <span className="rounded border border-zinc-200 bg-zinc-50 px-1 py-0.5 font-mono text-[10px] text-zinc-400">
            Ctrl+K
          </span>
        </button>
        <button
          onClick={onNewSession}
          title="新建对话"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-200/90 bg-white text-zinc-600 hover:border-zinc-300 hover:text-zinc-900 transition-colors cursor-pointer"
        >
          <Plus className="h-4 w-4" />
        </button>
      </div>

      {/* Primary Nav */}
      <div className="space-y-0.5 px-2 pb-3">
        <button
          onClick={() => onSelectView("connectors")}
          className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] transition-colors cursor-pointer ${
            activeView === "connectors"
              ? "bg-zinc-200/80 font-medium text-zinc-900"
              : "text-zinc-600 hover:bg-zinc-200/50 hover:text-zinc-900"
          }`}
        >
          <Store className="h-4 w-4 text-zinc-500" />
          <span>技能 · 连接器 · 插件</span>
        </button>
        <button
          onClick={onOpenFilesTab}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] text-zinc-600 hover:bg-zinc-200/50 hover:text-zinc-900 transition-colors cursor-pointer"
        >
          <Blocks className="h-4 w-4 text-zinc-500" />
          <span>工作区文件与 Diff</span>
        </button>
      </div>

      {/* Projects & Sessions */}
      <div className="flex-1 overflow-y-auto px-2">
        <div className="px-2.5 pb-1.5 text-[11px] font-medium text-zinc-400">项目</div>

        <div className="group relative mb-1 flex items-center justify-between px-2.5 py-1 text-[12.5px] font-medium text-zinc-700">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <Folder className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            <span className="truncate" title={workspaceRoot}>
              {wsName}
            </span>
          </span>
          <div className="flex shrink-0 items-center gap-0.5" ref={projMenuRef}>
            <span className="font-mono text-[11px] text-zinc-400 group-hover:hidden">{sessions.length}</span>
            <button
              onClick={() => setShowProjMenu((v) => !v)}
              title="项目更多操作"
              className="hidden rounded p-0.5 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-800 group-hover:inline-flex cursor-pointer"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={onNewSession}
              title="在此项目新建对话"
              className="hidden rounded p-0.5 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-800 group-hover:inline-flex cursor-pointer"
            >
              <SquarePen className="h-3.5 w-3.5" />
            </button>

            {showProjMenu && (
              <div className="absolute right-0 top-7 z-40 w-52 rounded-2xl border border-zinc-200/90 bg-white p-1.5 shadow-xl text-[12.5px] font-normal">
                <button
                  onClick={() => {
                    setShowProjMenu(false);
                    onNewSession();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                >
                  <SquarePen className="h-3.5 w-3.5 text-zinc-500" />
                  <span>新建对话</span>
                </button>
                <button
                  onClick={() => void openInExplorer()}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-zinc-500" />
                  <span>在文件资源管理器中打开</span>
                </button>
                <button
                  onClick={() => {
                    setShowProjMenu(false);
                    navigator.clipboard?.writeText(workspaceRoot);
                    toast.success("已复制工作区路径");
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                >
                  <Copy className="h-3.5 w-3.5 text-zinc-500" />
                  <span>复制项目路径</span>
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="space-y-0.5">
          {sessions.length === 0 ? (
            <div className="px-3 py-3 text-[12px] text-zinc-400">暂无历史会话，开始新对话吧</div>
          ) : (
            sessions.map((s) => {
              const isActive = activeView === "chat" && s.sessionId === activeSessionId;
              return (
                <button
                  key={s.sessionId}
                  onClick={() => onResumeSession(s.sessionId)}
                  className={`group relative flex w-full items-center justify-between gap-2 rounded-lg py-1.5 pl-3 pr-2.5 text-left transition-colors cursor-pointer ${
                    isActive
                      ? "bg-zinc-200/75 text-zinc-900 font-medium"
                      : "text-zinc-600 hover:bg-zinc-200/45 hover:text-zinc-900"
                  }`}
                >
                  {isActive && (
                    <span className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full bg-blue-600" />
                  )}
                  <span className="truncate text-[12.5px]">{s.preview}</span>
                  <span className="shrink-0 text-[11px] text-zinc-400">
                    {formatRelTime(s.createdAt)}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Footer Settings */}
      <div className="flex items-center justify-between border-t border-[#EAEAEA] px-3 py-2.5">
        <button
          onClick={() => onSelectView("settings")}
          className={`inline-flex items-center gap-2 rounded-lg px-2 py-1 text-[13px] transition-colors cursor-pointer ${
            activeView === "settings"
              ? "bg-zinc-200/80 font-medium text-zinc-900"
              : "text-zinc-600 hover:bg-zinc-200/50 hover:text-zinc-900"
          }`}
        >
          <Settings className="h-4 w-4 text-zinc-500" />
          <span>设置</span>
        </button>
        <span className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-400">
          <GitBranch className="h-3 w-3" /> v0.1.0
        </span>
      </div>
    </aside>
  );
};
