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
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

interface TerminalDrawerProps {
  workspaceRoot: string;
  termId?: string;
  embedded?: boolean;
  onClose: () => void;
}

type TermMode = "connecting" | "pty" | "pipe";

interface TerminalTabItem {
  id: string;
  label: string;
  title: string;
  mode: TermMode;
}

interface TerminalInstanceHandle {
  focus: () => void;
  pasteFromClipboard: () => void;
  clear: () => void;
  interrupt: () => void;
  reset: () => void;
  fit: () => void;
}

const URL_REGEX = /https?:\/\/[^\s"'<>()[\]{}]+/g;

async function readSystemClipboardText(): Promise<string> {
  const desktop = (window as unknown as {
    dancoderDesktop?: { readClipboardText?: () => Promise<string> };
  }).dancoderDesktop;
  if (desktop?.readClipboardText) {
    try {
      return (await desktop.readClipboardText()) || "";
    } catch {
      // fall through to navigator.clipboard
    }
  }
  try {
    return (await navigator.clipboard?.readText()) || "";
  } catch {
    return "";
  }
}

async function writeSystemClipboardText(text: string): Promise<void> {
  const desktop = (window as unknown as {
    dancoderDesktop?: { writeClipboardText?: (val: string) => Promise<boolean> };
  }).dancoderDesktop;
  if (desktop?.writeClipboardText) {
    try {
      await desktop.writeClipboardText(text);
      return;
    } catch {
      // fall through to navigator.clipboard
    }
  }
  try {
    await navigator.clipboard?.writeText(text);
  } catch {
    // ignore clipboard permission failure
  }
}

function buildXtermTheme(isDark: boolean) {
  return isDark
    ? {
        background: "#121215",
        foreground: "#e4e4e7",
        cursor: "#60a5fa",
        cursorAccent: "#121215",
        selectionBackground: "rgba(96,165,250,0.32)",
        black: "#27272a",
        red: "#f87171",
        green: "#4ade80",
        yellow: "#facc15",
        blue: "#60a5fa",
        magenta: "#c084fc",
        cyan: "#22d3ee",
        white: "#e4e4e7",
      }
    : {
        background: "#ffffff",
        foreground: "#18181b",
        cursor: "#18181b",
        cursorAccent: "#ffffff",
        selectionBackground: "rgba(37,99,235,0.18)",
        black: "#18181b",
        red: "#dc2626",
        green: "#16a34a",
        yellow: "#ca8a04",
        blue: "#2563eb",
        magenta: "#9333ea",
        cyan: "#0891b2",
        white: "#71717a",
      };
}

interface TerminalInstanceProps {
  termId: string;
  workspaceRoot: string;
  active: boolean;
  onTitleChange?: (title: string) => void;
  onModeChange?: (mode: TermMode) => void;
  registerHandle?: (id: string, handle: TerminalInstanceHandle | null) => void;
}

const TerminalInstance: React.FC<TerminalInstanceProps> = ({
  termId,
  workspaceRoot,
  active,
  onTitleChange,
  onModeChange,
  registerHandle,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const modeRef = useRef<TermMode>("connecting");
  const prevWorkspaceRef = useRef(workspaceRoot);
  const activeRef = useRef(active);
  activeRef.current = active;

  // Local line buffer state — ONLY used when mode === "pipe"
  const lineBufRef = useRef("");
  const cursorIdxRef = useRef(0);
  const histRef = useRef<string[]>([]);
  const histIdxRef = useRef(-1);

  const sendWs = useCallback(
    (payload: Record<string, unknown>) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(payload));
        return true;
      }
      if (payload.type === "input" && typeof payload.data === "string") {
        void fetch("/api/term/input", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: termId, data: payload.data }),
        }).catch(() => {});
        return true;
      }
      if (payload.type === "reset") {
        void fetch("/api/term/reset", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: termId }),
        }).catch(() => {});
        return true;
      }
      return false;
    },
    [termId],
  );

  const safeFit = useCallback(() => {
    const el = hostRef.current;
    const fit = fitRef.current;
    if (!el || !fit) return;
    // Never fit against a hidden (0x0) host, which would push a 2x1 SIGWINCH and garble TUIs
    if (el.clientWidth === 0 || el.clientHeight === 0) return;
    try {
      fit.fit();
    } catch {
      // ignore transient layout errors
    }
  }, []);

  const interruptShell = useCallback(() => {
    if (modeRef.current === "pty" || modeRef.current === "connecting") {
      sendWs({ type: "input", data: "\x03" });
      return;
    }
    void fetch("/api/term/interrupt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: termId }),
    }).catch(() => {});
  }, [sendWs, termId]);

  const resetShell = useCallback(() => {
    lineBufRef.current = "";
    cursorIdxRef.current = 0;
    termRef.current?.clear();
    sendWs({ type: "reset" });
    termRef.current?.focus();
  }, [sendWs]);

  useEffect(() => {
    registerHandle?.(termId, {
      focus: () => termRef.current?.focus(),
      pasteFromClipboard: () => {
        void readSystemClipboardText().then((text) => {
          if (!text) return;
          const term = termRef.current;
          if (!term) return;
          if (modeRef.current === "pipe") {
            const clean = text.replace(/\r?\n/g, " ");
            lineBufRef.current += clean;
            cursorIdxRef.current = lineBufRef.current.length;
            term.write(clean);
          } else {
            // Normalize CRLF -> CR for Windows ConPTY interactive TUI inputs
            const normalized = text.replace(/\r\n/g, "\r").replace(/\n/g, "\r");
            term.paste(normalized);
          }
          term.focus();
        });
      },
      clear: () => {
        termRef.current?.clear();
        termRef.current?.focus();
      },
      interrupt: interruptShell,
      reset: resetShell,
      fit: safeFit,
    });
    return () => registerHandle?.(termId, null);
  }, [termId, registerHandle, interruptShell, resetShell, safeFit]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => {
      safeFit();
      termRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [active, safeFit]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const isDark = document.documentElement.classList.contains("dark");
    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: "bar",
      convertEol: false,
      scrollback: 4000,
      fontSize: 13,
      lineHeight: 1.25,
      fontFamily: "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
      theme: buildXtermTheme(isDark),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    termRef.current = term;
    fitRef.current = fit;

    if (el.clientWidth > 0 && el.clientHeight > 0) {
      try {
        fit.fit();
      } catch {
        // ignore initial zero-size fit
      }
    }
    if (activeRef.current) {
      term.focus();
    }

    // Clickable http/https links inside terminal output
    const linkDisposable = term.registerLinkProvider({
      provideLinks(bufferLineNumber, callback) {
        const line = term.buffer.active.getLine(bufferLineNumber - 1);
        if (!line) {
          callback(undefined);
          return;
        }
        const text = line.translateToString(true);
        const links: Array<{
          range: { start: { x: number; y: number }; end: { x: number; y: number } };
          text: string;
          activate: () => void;
        }> = [];
        URL_REGEX.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = URL_REGEX.exec(text)) !== null) {
          const url = match[0].replace(/[.,;:!?]+$/, "");
          const startX = match.index + 1;
          const endX = match.index + url.length;
          links.push({
            range: {
              start: { x: startX, y: bufferLineNumber },
              end: { x: endX, y: bufferLineNumber },
            },
            text: url,
            activate: () => {
              window.open(url, "_blank", "noopener,noreferrer");
            },
          });
        }
        callback(links.length > 0 ? links : undefined);
      },
    });

    const titleDisposable = term.onTitleChange((title) => {
      const clean = title.trim();
      if (clean) onTitleChange?.(clean);
    });

    const pasteTextIntoTerminal = (text: string) => {
      if (!text) return;
      if (modeRef.current === "pipe") {
        const clean = text.replace(/\r?\n/g, " ");
        lineBufRef.current += clean;
        cursorIdxRef.current = lineBufRef.current.length;
        term.write(clean);
      } else {
        // Normalize CRLF -> CR so Windows ConPTY interactive TUI inputs receive clean paste
        const normalized = text.replace(/\r\n/g, "\r").replace(/\n/g, "\r");
        term.paste(normalized);
      }
      term.focus();
    };

    // Windows Terminal / PowerShell right-click behavior: copy selection if any, else paste
    const onContextMenu = (ev: MouseEvent) => {
      ev.preventDefault();
      if (term.hasSelection()) {
        const sel = term.getSelection();
        if (sel) {
          void writeSystemClipboardText(sel);
          term.clearSelection();
        }
      } else {
        void readSystemClipboardText().then(pasteTextIntoTerminal);
      }
      term.focus();
    };
    el.addEventListener("contextmenu", onContextMenu);

    // Standard copy/paste & shortcut handling (Ctrl+C copy when selected, Ctrl+V / Shift+Insert paste)
    term.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
      if (ev.type !== "keydown") return true;
      const mod = ev.ctrlKey || ev.metaKey;
      const key = ev.key.toLowerCase();

      if (mod && key === "c") {
        if (term.hasSelection() || ev.shiftKey) {
          const sel = term.getSelection();
          if (sel) {
            void writeSystemClipboardText(sel);
            term.clearSelection();
          }
          return false;
        }
        return true; // let xterm send \x03 (SIGINT)
      }

      if ((mod && key === "v") || (ev.shiftKey && ev.key === "Insert")) {
        ev.preventDefault();
        void readSystemClipboardText().then(pasteTextIntoTerminal);
        return false;
      }

      // Forward Shift+ArrowUp / Shift+ArrowDown CSI sequences to interactive TUIs (e.g. agy/Ink pagers)
      // instead of letting xterm swallow them for viewport scrollback
      if (ev.shiftKey && !mod && !ev.altKey && (ev.key === "ArrowUp" || ev.key === "ArrowDown")) {
        if (modeRef.current !== "pipe") {
          ev.preventDefault();
          sendWs({ type: "input", data: ev.key === "ArrowUp" ? "\x1b[1;2A" : "\x1b[1;2B" });
          return false;
        }
      }

      // Let global app shortcuts (Ctrl+` toggle terminal) bubble up
      if (mod && ev.key === "`") {
        return false;
      }

      return true;
    });

    const applyTermPrefs = (cfg?: { fontSize?: number; fontFamily?: string }) => {
      if (!cfg) return;
      if (typeof cfg.fontSize === "number" && Number.isFinite(cfg.fontSize)) {
        term.options.fontSize = cfg.fontSize;
      }
      if (typeof cfg.fontFamily === "string" && cfg.fontFamily.trim()) {
        term.options.fontFamily = cfg.fontFamily.trim();
      }
      safeFit();
    };

    fetch("/api/terminal/config")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { config?: { fontSize?: number; fontFamily?: string } } | null) => {
        applyTermPrefs(d?.config);
      })
      .catch(() => {});

    const onTermConfigEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<{ fontSize?: number; fontFamily?: string }>).detail;
      applyTermPrefs(detail);
    };
    window.addEventListener("dc-terminal-config-changed", onTermConfigEvent);

    const writePrompt = (t: Terminal) => {
      t.write("\r\n\x1b[34m$\x1b[0m ");
    };

    const redrawLine = (
      t: Terminal,
      prevLen: number,
      prevCursor: number,
      nextBuf: string,
      nextCursor: number,
    ) => {
      if (prevCursor > 0) t.write(`\x1b[${prevCursor}D`);
      t.write(" ".repeat(prevLen));
      if (prevLen > 0) t.write(`\x1b[${prevLen}D`);
      t.write(nextBuf);
      const back = nextBuf.length - nextCursor;
      if (back > 0) t.write(`\x1b[${back}D`);
    };

    const sendPipeLine = (cmd: string) => {
      const trimmed = cmd.trim();
      if (trimmed) {
        histRef.current = [trimmed, ...histRef.current.slice(0, 49)];
        histIdxRef.current = -1;
      }
      sendWs({ type: "input", data: `${cmd}\n` });
    };

    let disposed = false;
    let openedOnce = false;
    let sseFallback: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const startSseFallback = () => {
      if (disposed || sseFallback) return;
      modeRef.current = "pipe";
      onModeChange?.("pipe");
      const es = new EventSource(`/api/term/stream?id=${encodeURIComponent(termId)}`);
      sseFallback = es;
      es.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as { type?: string; chunk?: string; code?: number };
          if (msg.type === "data" && typeof msg.chunk === "string") {
            term.write(msg.chunk);
          } else if (msg.type === "exit") {
            term.write(`\r\n\x1b[90m[shell exited with code ${msg.code ?? 0}]\x1b[0m\r\n`);
          }
        } catch {
          // ignore
        }
      };
      es.onerror = () => {
        if (!disposed) {
          term.write("\r\n\x1b[31m[终端连接中断，请点击右上角菜单重启会话]\x1b[0m\r\n");
        }
      };
    };

    const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const initialCols = Math.max(20, term.cols || 80);
    const initialRows = Math.max(5, term.rows || 24);
    const wsUrl = `${wsProto}//${window.location.host}/api/term/ws?id=${encodeURIComponent(termId)}&cols=${initialCols}&rows=${initialRows}`;

    const connectWs = (attempt: number) => {
      if (disposed) return;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) {
          ws.close();
          return;
        }
        openedOnce = true;
        safeFit();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
        }
        if (activeRef.current) {
          term.focus();
        }
      };

      ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(String(e.data)) as {
            type?: string;
            mode?: "pty" | "pipe";
            data?: string;
            code?: number;
          };
          if (msg.type === "hello" && (msg.mode === "pty" || msg.mode === "pipe")) {
            modeRef.current = msg.mode;
            onModeChange?.(msg.mode);
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
            }
          } else if (msg.type === "data" && typeof msg.data === "string") {
            term.write(msg.data);
          } else if (msg.type === "exit") {
            term.write(`\r\n\x1b[90m[shell exited with code ${msg.code ?? 0}]\x1b[0m\r\n`);
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        if (openedOnce && wsRef.current === ws) {
          retryTimer = setTimeout(() => connectWs(0), 1000);
        }
      };

      ws.onerror = () => {
        if (disposed) return;
        try {
          ws.close();
        } catch {
          // ignore
        }
        if (!openedOnce && attempt < 2) {
          retryTimer = setTimeout(() => connectWs(attempt + 1), 600);
        } else if (!openedOnce) {
          startSseFallback();
        }
      };
    };

    connectWs(0);

    const onResizeDisposable = term.onResize(({ cols, rows }) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "resize", cols, rows }));
      }
    });

    const onDataDisposable = term.onData((data) => {
      // Native PTY / ConPTY mode (or while connecting): stream raw bytes straight to PTY
      if (modeRef.current !== "pipe") {
        sendWs({ type: "input", data });
        return;
      }

      // Fallback pipe mode: local line buffer
      if (data === "\x03") {
        lineBufRef.current = "";
        cursorIdxRef.current = 0;
        term.write("^C\r\n");
        interruptShell();
        return;
      }
      if (data === "\x0c") {
        term.clear();
        writePrompt(term);
        return;
      }
      if (data === "\r") {
        const cmd = lineBufRef.current;
        lineBufRef.current = "";
        cursorIdxRef.current = 0;
        term.write("\r\n");
        if (cmd.trim() === "clear" || cmd.trim() === "cls") {
          term.clear();
          writePrompt(term);
          return;
        }
        sendPipeLine(cmd);
        return;
      }
      if (data === "\x1b[D") {
        if (cursorIdxRef.current > 0) {
          cursorIdxRef.current -= 1;
          term.write("\x1b[D");
        }
        return;
      }
      if (data === "\x1b[C") {
        if (cursorIdxRef.current < lineBufRef.current.length) {
          cursorIdxRef.current += 1;
          term.write("\x1b[C");
        }
        return;
      }
      if (data === "\x7f" || data === "\b") {
        const cur = cursorIdxRef.current;
        if (cur > 0) {
          const prev = lineBufRef.current;
          const next = prev.slice(0, cur - 1) + prev.slice(cur);
          lineBufRef.current = next;
          cursorIdxRef.current = cur - 1;
          redrawLine(term, prev.length, cur, next, cur - 1);
        }
        return;
      }
      if (data === "\x1b[A") {
        const list = histRef.current;
        if (list.length === 0) return;
        const nextIdx = Math.min(histIdxRef.current + 1, list.length - 1);
        histIdxRef.current = nextIdx;
        const prev = lineBufRef.current;
        const prevCur = cursorIdxRef.current;
        const next = list[nextIdx];
        lineBufRef.current = next;
        cursorIdxRef.current = next.length;
        redrawLine(term, prev.length, prevCur, next, next.length);
        return;
      }
      if (data === "\x1b[B") {
        const prev = lineBufRef.current;
        const prevCur = cursorIdxRef.current;
        let next = "";
        if (histIdxRef.current <= 0) {
          histIdxRef.current = -1;
          next = "";
        } else {
          histIdxRef.current -= 1;
          next = histRef.current[histIdxRef.current];
        }
        lineBufRef.current = next;
        cursorIdxRef.current = next.length;
        redrawLine(term, prev.length, prevCur, next, next.length);
        return;
      }
      if (!data.startsWith("\x1b")) {
        const clean = data.replace(/\r?\n/g, " ");
        const prev = lineBufRef.current;
        const cur = cursorIdxRef.current;
        const next = prev.slice(0, cur) + clean + prev.slice(cur);
        lineBufRef.current = next;
        cursorIdxRef.current = cur + clean.length;
        if (cur === prev.length) {
          term.write(clean);
        } else {
          redrawLine(term, prev.length, cur, next, cur + clean.length);
        }
      }
    });

    const ro = new ResizeObserver(() => safeFit());
    ro.observe(el);

    const fitTimer = setTimeout(() => {
      safeFit();
      if (activeRef.current) term.focus();
    }, 50);

    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      el.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("dc-terminal-config-changed", onTermConfigEvent);
      clearTimeout(fitTimer);
      ro.disconnect();
      linkDisposable.dispose();
      titleDisposable.dispose();
      onResizeDisposable.dispose();
      onDataDisposable.dispose();
      try {
        wsRef.current?.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
      try {
        sseFallback?.close();
      } catch {
        // ignore
      }
      sseFallback = null;
      term.dispose();
    };
  }, [termId, sendWs, safeFit, interruptShell]);

  useEffect(() => {
    if (prevWorkspaceRef.current !== workspaceRoot) {
      prevWorkspaceRef.current = workspaceRoot;
      lineBufRef.current = "";
      cursorIdxRef.current = 0;
      termRef.current?.clear();
      sendWs({ type: "reset" });
    }
  }, [workspaceRoot, sendWs]);

  return (
    <div
      ref={hostRef}
      onMouseDown={() => {
        // Ensure xterm hidden textarea receives focus immediately on click/press (fixes lost focus after switching windows)
        setTimeout(() => {
          if (!termRef.current?.hasSelection()) {
            termRef.current?.focus();
          }
        }, 0);
      }}
      onClick={() => {
        if (!termRef.current?.hasSelection()) {
          termRef.current?.focus();
        }
      }}
      className={`h-full w-full flex-1 overflow-hidden px-3 py-2 bg-[var(--dc-surface)] cursor-text ${
        active ? "block" : "hidden"
      }`}
    />
  );
};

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
