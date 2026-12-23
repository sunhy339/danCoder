import React, { useCallback, useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import {
  buildXtermTheme,
  readSystemClipboardText,
  registerTerminalUrlLinks,
  writeSystemClipboardText,
  type TermMode,
  type TerminalInstanceHandle,
} from "./terminalUtils";

interface TerminalInstanceProps {
  termId: string;
  workspaceRoot: string;
  active: boolean;
  onTitleChange?: (title: string) => void;
  onModeChange?: (mode: TermMode) => void;
  registerHandle?: (id: string, handle: TerminalInstanceHandle | null) => void;
}

export const TerminalInstance: React.FC<TerminalInstanceProps> = ({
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

    const linkDisposable = registerTerminalUrlLinks(term);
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

