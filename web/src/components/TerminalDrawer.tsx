import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ClipboardPaste,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Square,
  SquareTerminal,
  Trash2,
  X,
} from "lucide-react";
import { TerminalInstance } from "./terminal/TerminalInstance";
import type { TermMode, TerminalDrawerProps, TerminalInstanceHandle, TerminalTabItem } from "./terminal/terminalUtils";

export const TerminalDrawer: React.FC<TerminalDrawerProps> = ({
  workspaceRoot,
  termId = "bottom",
  embedded = false,
  onClose,
}) => {
  const nextCounterRef = useRef(2);
  const handlesRef = useRef(new Map<string, TerminalInstanceHandle>());
  const [tabs, setTabs] = useState<TerminalTabItem[]>([
    { id: termId, label: "终端 1", title: "", mode: "connecting" },
  ]);
  const [activeTabId, setActiveTabId] = useState<string>(termId);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const registerHandle = useCallback((id: string, handle: TerminalInstanceHandle | null) => {
    if (handle) {
      handlesRef.current.set(id, handle);
    } else {
      handlesRef.current.delete(id);
    }
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  const addTab = () => {
    const idx = nextCounterRef.current++;
    const newId = `${termId}-${idx}`;
    setTabs((prev) => [...prev, { id: newId, label: `终端 ${idx}`, title: "", mode: "connecting" }]);
    setActiveTabId(newId);
  };

  const closeTab = (id: string) => {
    void fetch("/api/term/dispose", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    }).catch(() => {});

    setTabs((prev) => {
      const next = prev.filter((t) => t.id !== id);
      if (next.length === 0) {
        onClose();
        return prev;
      }
      if (activeTabId === id) {
        setActiveTabId(next[next.length - 1].id);
      }
      return next;
    });
  };

  const updateTabTitle = useCallback((id: string, title: string) => {
    setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, title } : t)));
  }, []);

  const updateTabMode = useCallback((id: string, mode: TermMode) => {
    setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, mode } : t)));
  }, []);

  if (embedded) {
    return (
      <div className="flex h-full flex-col bg-[var(--dc-surface)]">
        <TerminalInstance
          termId={termId}
          workspaceRoot={workspaceRoot}
          active
          registerHandle={registerHandle}
        />
      </div>
    );
  }

  const activeHandle = () => handlesRef.current.get(activeTabId);

  return (
    <div className="flex h-full flex-col border-t border-[var(--dc-border)] bg-[var(--dc-surface)]">
      {/* cc-haha style clean multi-tab header */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)]/70 px-2">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto no-scrollbar">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            const displayTitle = tab.title || tab.label;
            return (
              <div
                key={tab.id}
                onClick={() => setActiveTabId(tab.id)}
                title={tab.title || `${tab.label} · ${workspaceRoot}`}
                className={`group flex h-7 max-w-[210px] shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[12px] transition-colors cursor-pointer select-none ${
                  isActive
                    ? "border-[var(--dc-border-strong)] bg-[var(--dc-surface)] text-[var(--dc-text)] shadow-2xs"
                    : "border-transparent bg-transparent text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
                }`}
              >
                <SquareTerminal className="h-3.5 w-3.5 shrink-0 opacity-75" />
                <span className="truncate font-medium">{displayTitle}</span>
                {tab.mode === "pipe" && (
                  <span className="shrink-0 font-mono text-[10px] text-[var(--dc-muted)]">(Pipe)</span>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id);
                  }}
                  title="关闭标签页"
                  className="ml-0.5 rounded-full p-0.5 text-[var(--dc-muted)] opacity-70 hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] hover:opacity-100 cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={addTab}
            title="新建终端标签页"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="relative ml-2 flex shrink-0 items-center gap-0.5" ref={menuRef}>
          <button
            type="button"
            onClick={() => activeHandle()?.pasteFromClipboard()}
            title="从剪贴板粘贴到当前终端 (Ctrl+V / 右键)"
            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
          >
            <ClipboardPaste className="h-3.5 w-3.5" />
            <span>粘贴</span>
          </button>
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            title="终端操作"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>

          {menuOpen && (
            <div className="absolute right-0 top-8 z-50 w-44 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-1 shadow-lg">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  activeHandle()?.interrupt();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--dc-text)] hover:bg-[var(--dc-hover)] cursor-pointer"
              >
                <Square className="h-3.5 w-3.5 text-rose-500" />
                <span>中断运行 (Ctrl+C)</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  activeHandle()?.clear();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--dc-text)] hover:bg-[var(--dc-hover)] cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                <span>清空屏幕</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  activeHandle()?.reset();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--dc-text)] hover:bg-[var(--dc-hover)] cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                <span>重启当前会话</span>
              </button>
              <div className="my-1 h-px bg-[var(--dc-border)]" />
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onClose();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
                <span>隐藏终端面板</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Keep all tab instances mounted so switching tabs preserves running PTY sessions */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {tabs.map((tab) => (
          <TerminalInstance
            key={tab.id}
            termId={tab.id}
            workspaceRoot={workspaceRoot}
            active={tab.id === activeTabId}
            onTitleChange={(t) => updateTabTitle(tab.id, t)}
            onModeChange={(m) => updateTabMode(tab.id, m)}
            registerHandle={registerHandle}
          />
        ))}
      </div>
    </div>
  );
};
