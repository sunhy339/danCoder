import React, { useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  Folder,
  FolderOpen,
  GitCompare,
  Map as MapIcon,
  MessageSquare,
  Plus,
  Search,
  Shield,
  Sparkles,
} from "lucide-react";
import type { FileEntry, SessionSummary } from "../types";

interface SidebarProps {
  workspaceRoot: string;
  activeSessionId: string;
  sessions: SessionSummary[];
  onNewSession: () => void;
  onResumeSession: (id: string) => void;
  onQuickCommand: (cmd: string) => void;
  onPreviewFile: (relPath: string) => void;
  onAttachFile: (relPath: string) => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  workspaceRoot,
  activeSessionId,
  sessions,
  onNewSession,
  onResumeSession,
  onQuickCommand,
  onPreviewFile,
  onAttachFile,
}) => {
  const [tab, setTab] = useState<"sessions" | "files">("sessions");
  const [search, setSearch] = useState("");
  const [treeMap, setTreeMap] = useState<Record<string, FileEntry[]>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const loadDir = async (dir: string) => {
    try {
      const res = await fetch(`/api/files?dir=${encodeURIComponent(dir)}`);
      const data = (await res.json()) as { entries?: FileEntry[] };
      setTreeMap((prev) => ({ ...prev, [dir]: data.entries ?? [] }));
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (tab === "files" && !treeMap[""]) {
      void loadDir("");
    }
  }, [tab]);

  const toggleDir = (relPath: string) => {
    const next = !expanded[relPath];
    setExpanded((prev) => ({ ...prev, [relPath]: next }));
    if (next && !treeMap[relPath]) {
      void loadDir(relPath);
    }
  };

  const renderTree = (dir: string, depth = 0): React.ReactNode => {
    const entries = treeMap[dir] ?? [];
    return entries.map((ent) => {
      const isOpen = Boolean(expanded[ent.path]);
      return (
        <div key={ent.path}>
          <div
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            className="group flex items-center justify-between rounded-md py-1 pr-1.5 text-[12.5px] text-zinc-300 hover:bg-zinc-800/70 cursor-pointer"
            onClick={() => (ent.isDir ? toggleDir(ent.path) : onPreviewFile(ent.path))}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {ent.isDir ? (
                <>
                  {isOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  )}
                  {isOpen ? (
                    <FolderOpen className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                  ) : (
                    <Folder className="h-3.5 w-3.5 shrink-0 text-sky-400/80" />
                  )}
                </>
              ) : (
                <>
                  <span className="w-3.5 shrink-0" />
                  <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                </>
              )}
              <span className="truncate">{ent.name}</span>
            </div>
            <button
              title={`Attach @${ent.path}`}
              onClick={(e) => {
                e.stopPropagation();
                onAttachFile(ent.isDir ? `${ent.path}/` : ent.path);
              }}
              className="hidden rounded bg-zinc-700/80 px-1.5 py-0.5 font-mono text-[10px] text-sky-300 hover:bg-sky-600 hover:text-white group-hover:inline-block cursor-pointer"
            >
              @
            </button>
          </div>
          {ent.isDir && isOpen && renderTree(ent.path, depth + 1)}
        </div>
      );
    });
  };

  const filteredSessions = sessions.filter(
    (s) => !search.trim() || s.preview.toLowerCase().includes(search.toLowerCase()),
  );

  const wsName = workspaceRoot.split(/[\\/]/).filter(Boolean).pop() || workspaceRoot;

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-zinc-800/80 bg-zinc-950/90">
      {/* Workspace header */}
      <div className="flex items-center justify-between border-b border-zinc-800/80 px-3 py-2.5">
        <div className="min-w-0">
          <div className="truncate text-[12.5px] font-semibold text-zinc-100" title={workspaceRoot}>
            {wsName}
          </div>
          <div className="truncate font-mono text-[10.5px] text-zinc-500" title={workspaceRoot}>
            {workspaceRoot}
          </div>
        </div>
        <button
          onClick={onNewSession}
          title="New Session"
          className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-2 py-1 text-[11.5px] font-medium text-white hover:bg-sky-500 transition-colors cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" /> New
        </button>
      </div>

      {/* Tab switcher */}
      <div className="grid grid-cols-2 gap-1 border-b border-zinc-800/80 p-2">
        <button
          onClick={() => setTab("sessions")}
          className={`inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 text-[12px] font-medium transition-colors cursor-pointer ${
            tab === "sessions"
              ? "bg-zinc-800 text-zinc-100 shadow-sm"
              : "text-zinc-400 hover:text-zinc-200"
          }`}
        >
          <MessageSquare className="h-3.5 w-3.5" /> Sessions
        </button>
        <button
          onClick={() => setTab("files")}
          className={`inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 text-[12px] font-medium transition-colors cursor-pointer ${
            tab === "files"
              ? "bg-zinc-800 text-zinc-100 shadow-sm"
              : "text-zinc-400 hover:text-zinc-200"
          }`}
        >
          <Folder className="h-3.5 w-3.5" /> Files
        </button>
      </div>

      {/* Body */}
      {tab === "sessions" ? (
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="p-2">
            <div className="flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/70 px-2 py-1">
              <Search className="h-3.5 w-3.5 text-zinc-500" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search sessions..."
                className="w-full bg-transparent text-[12px] text-zinc-200 placeholder-zinc-500 outline-none"
              />
            </div>
          </div>
          <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-1">
            {filteredSessions.length === 0 ? (
              <div className="px-2 py-6 text-center text-[12px] text-zinc-500">
                No saved sessions yet
              </div>
            ) : (
              filteredSessions.map((s) => {
                const active = s.sessionId === activeSessionId;
                return (
                  <button
                    key={s.sessionId}
                    onClick={() => onResumeSession(s.sessionId)}
                    className={`w-full rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer ${
                      active
                        ? "border-sky-500/40 bg-sky-500/10 text-zinc-100"
                        : "border-transparent hover:border-zinc-800 hover:bg-zinc-900/70 text-zinc-300"
                    }`}
                  >
                    <div className="truncate text-[12.5px] font-medium">{s.preview}</div>
                    <div className="mt-1 flex items-center justify-between font-mono text-[10.5px] text-zinc-500">
                      <span>{s.messageCount} msgs</span>
                      <span>{new Date(s.createdAt).toLocaleTimeString()}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-1.5">{renderTree("")}</div>
      )}

      {/* Quick tools footer */}
      <div className="grid grid-cols-2 gap-1.5 border-t border-zinc-800/80 p-2.5">
        <button
          onClick={() => onQuickCommand("/diff")}
          className="inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/80 py-1.5 text-[11.5px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 cursor-pointer"
        >
          <GitCompare className="h-3.5 w-3.5 text-emerald-400" /> Git Diff
        </button>
        <button
          onClick={() => onQuickCommand("/repomap")}
          className="inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/80 py-1.5 text-[11.5px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 cursor-pointer"
        >
          <MapIcon className="h-3.5 w-3.5 text-sky-400" /> RepoMap
        </button>
        <button
          onClick={() => onQuickCommand("/compact")}
          className="inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/80 py-1.5 text-[11.5px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 cursor-pointer"
        >
          <Sparkles className="h-3.5 w-3.5 text-amber-400" /> Compact
        </button>
        <button
          onClick={() => onQuickCommand("/permissions")}
          className="inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/80 py-1.5 text-[11.5px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 cursor-pointer"
        >
          <Shield className="h-3.5 w-3.5 text-purple-400" /> Perms
        </button>
      </div>
    </aside>
  );
};
