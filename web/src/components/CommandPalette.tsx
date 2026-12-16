import React, { useEffect, useState } from "react";
import { CornerDownLeft, MessageSquare, Search } from "lucide-react";
import type { SessionSummary } from "../types";

export interface CommandPaletteProps {
  sessions: SessionSummary[];
  onClose: () => void;
  onResumeSession: (id: string) => void;
  onOpenFile?: (relPath: string) => void;
  onQuickCommand: (cmd: string) => void;
  onNavigate: (view: "chat" | "connectors" | "settings") => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  sessions,
  onClose,
  onResumeSession,
  onOpenFile,
  onQuickCommand,
  onNavigate,
}) => {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const [fileHits, setFileHits] = useState<Array<{ path: string; isDir: boolean }>>([]);
  const q = query.toLowerCase();

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setFileHits([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      fetch(`/api/search-files?q=${encodeURIComponent(trimmed)}`)
        .then((r) => (r.ok ? r.json() : { items: [] }))
        .then((d: { items?: Array<{ path: string; isDir: boolean }> }) => {
          if (!cancelled) {
            setFileHits((d.items ?? []).filter((x) => !x.isDir).slice(0, 6));
          }
        })
        .catch(() => {
          if (!cancelled) setFileHits([]);
        });
    }, 100);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query]);

  const fmtTime = (ts: number) => {
    const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (sec < 60) return "刚刚";
    const m = Math.floor(sec / 60);
    if (m < 60) return `${m}分钟前`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}小时前`;
    return `${Math.floor(h / 24)}天前`;
  };

  const matchedSessions = sessions.filter((s) => !q || s.preview.toLowerCase().includes(q)).slice(0, 8);
  const actions = [
    { label: "打开设置中心", sub: "Provider、API Key、上下文、沙箱与权限", run: () => onNavigate("settings") },
    { label: "打开技能 · 连接器 · 插件中心", sub: "SKILL.md / Mini-Cordis / LSP / MCP", run: () => onNavigate("connectors") },
    { label: "立即压缩上下文 (/compact)", sub: "写入非破坏性摘要锚点", run: () => onQuickCommand("/compact") },
    { label: "查看工作区 Git Diff (/diff)", sub: "彩色行级改动审查", run: () => onQuickCommand("/diff") },
    { label: "生成代码库 RepoMap (/repomap)", sub: "跨文件引用中心度索引", run: () => onQuickCommand("/repomap") },
  ].filter((a) => !q || a.label.toLowerCase().includes(q) || a.sub.toLowerCase().includes(q));

  const flatItems: Array<{ key: string; run: () => void }> = [
    ...fileHits.map((f) => ({ key: `f:${f.path}`, run: () => onOpenFile?.(f.path) })),
    ...matchedSessions.map((s) => ({ key: `s:${s.sessionId}`, run: () => onResumeSession(s.sessionId) })),
    ...actions.map((a) => ({ key: `a:${a.label}`, run: a.run })),
  ];

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown" && flatItems.length > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % flatItems.length);
    } else if (e.key === "ArrowUp" && flatItems.length > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i - 1 + flatItems.length) % flatItems.length);
    } else if (e.key === "Enter" && flatItems[activeIdx]) {
      e.preventDefault();
      flatItems[activeIdx].run();
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/25 pt-[13vh] backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="dc-pop w-full max-w-xl overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="p-3 pb-2">
          <div className="flex items-center gap-2.5 rounded-xl border border-zinc-400 bg-white px-3.5 py-2.5 shadow-2xs">
            <Search className="h-4 w-4 shrink-0 text-zinc-400" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索工作区文件、近期会话或快捷命令..."
              className="flex-1 bg-transparent text-[14px] text-zinc-900 placeholder-zinc-400 outline-none"
            />
            <button
              onClick={onClose}
              className="rounded-md border border-zinc-200 bg-[#FAFAFA] px-1.5 py-0.5 font-mono text-[11px] text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            >
              esc
            </button>
          </div>
        </div>

        <div className="max-h-80 overflow-y-auto px-2 pb-2 space-y-2">
          {fileHits.length > 0 && (
            <div>
              <div className="px-2.5 py-1 text-[11.5px] font-medium text-zinc-400">工作区文件</div>
              {fileHits.map((f, idx) => {
                const isAct = activeIdx === idx;
                return (
                  <button
                    key={f.path}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => {
                      onOpenFile?.(f.path);
                      onClose();
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px] transition-colors cursor-pointer ${
                      isAct ? "bg-zinc-100 font-medium text-zinc-900" : "text-zinc-700 hover:bg-zinc-50"
                    }`}
                  >
                    <span className="truncate font-mono">{f.path}</span>
                    <span className="shrink-0 text-[11px] text-zinc-400">打开文件</span>
                  </button>
                );
              })}
            </div>
          )}

          {matchedSessions.length > 0 && (
            <div>
              <div className="px-2.5 py-1 text-[11.5px] font-medium text-zinc-400">近期会话</div>
              {matchedSessions.map((s, idx) => {
                const flatIndex = fileHits.length + idx;
                const isAct = activeIdx === flatIndex;
                return (
                  <button
                    key={s.sessionId}
                    onMouseEnter={() => setActiveIdx(flatIndex)}
                    onClick={() => {
                      onResumeSession(s.sessionId);
                      onClose();
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-[13px] transition-colors cursor-pointer ${
                      isAct ? "bg-[#F4F4F5] text-zinc-900 font-medium" : "text-zinc-700 hover:bg-[#FAFAFA]"
                    }`}
                  >
                    <span className="inline-flex min-w-0 items-center gap-2.5">
                      <MessageSquare className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                      <span className="truncate">{s.preview}</span>
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-2 text-[11.5px] text-zinc-400">
                      <span>{fmtTime(s.createdAt)}</span>
                      {isAct && (
                        <span className="rounded border border-zinc-200 bg-white p-0.5 text-zinc-500">
                          <CornerDownLeft className="h-3 w-3" />
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {actions.length > 0 && (
            <div>
              <div className="px-2.5 py-1 text-[11.5px] font-medium text-zinc-400">快捷操作</div>
              {actions.map((a, idx) => {
                const flatIndex = fileHits.length + matchedSessions.length + idx;
                const isAct = activeIdx === flatIndex;
                return (
                  <button
                    key={a.label}
                    onMouseEnter={() => setActiveIdx(flatIndex)}
                    onClick={() => {
                      a.run();
                      onClose();
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-[13px] transition-colors cursor-pointer ${
                      isAct ? "bg-[#F4F4F5] text-zinc-900 font-medium" : "text-zinc-700 hover:bg-[#FAFAFA]"
                    }`}
                  >
                    <span className="truncate">{a.label}</span>
                    <span className="inline-flex shrink-0 items-center gap-2 text-[11.5px] text-zinc-400">
                      <span>{a.sub}</span>
                      {isAct && (
                        <span className="rounded border border-zinc-200 bg-white p-0.5 text-zinc-500">
                          <CornerDownLeft className="h-3 w-3" />
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {flatItems.length === 0 && (
            <div className="py-8 text-center text-[12.5px] text-zinc-400">没有匹配的会话或命令</div>
          )}
        </div>

        <div className="flex items-center gap-4 border-t border-zinc-100 bg-[#FAFAFA] px-4 py-2 text-[11px] text-zinc-400">
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-zinc-200 bg-white px-1 py-0.5 font-mono text-[10px] text-zinc-500">↑</kbd>
            <kbd className="rounded border border-zinc-200 bg-white px-1 py-0.5 font-mono text-[10px] text-zinc-500">↓</kbd>
            <span>导航</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-zinc-200 bg-white px-1 py-0.5 font-mono text-[10px] text-zinc-500">↵</kbd>
            <span>选择</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-zinc-200 bg-white px-1 py-0.5 font-mono text-[10px] text-zinc-500">esc</kbd>
            <span>关闭</span>
          </span>
        </div>
      </div>
    </div>
  );
};
