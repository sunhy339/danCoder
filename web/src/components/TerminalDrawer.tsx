import React, { useEffect, useRef, useState } from "react";
import { RotateCcw, Square, Terminal as TerminalIcon, Trash2, X } from "lucide-react";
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

export const TerminalDrawer: React.FC<TerminalDrawerProps> = ({
  workspaceRoot,
  termId = "bottom",
  embedded = false,
  onClose,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const modeRef = useRef<TermMode>("connecting");
  const prevWorkspaceRef = useRef(workspaceRoot);
  const [mode, setMode] = useState<TermMode>("connecting");

  // Local line buffer state — ONLY used when mode === "pipe"
  const lineBufRef = useRef("");
  const cursorIdxRef = useRef(0);
  const histRef = useRef<string[]>([]);
  const histIdxRef = useRef(-1);

  const sendWs = (payload: Record<string, unknown>) => {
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
  };

  const writePrompt = (term: Terminal) => {
    term.write("\r\n\x1b[34m$\x1b[0m ");
  };

  const redrawLine = (term: Terminal, prevLen: number, prevCursor: number, nextBuf: string, nextCursor: number) => {
    if (prevCursor > 0) term.write(`\x1b[${prevCursor}D`);
    term.write(" ".repeat(prevLen));
    if (prevLen > 0) term.write(`\x1b[${prevLen}D`);
    term.write(nextBuf);
    const back = nextBuf.length - nextCursor;
    if (back > 0) term.write(`\x1b[${back}D`);
  };

  const sendPipeLine = (cmd: string) => {
    const trimmed = cmd.trim();
    if (trimmed) {
      histRef.current = [trimmed, ...histRef.current.slice(0, 49)];
      histIdxRef.current = -1;
    }
    sendWs({ type: "input", data: `${cmd}\n` });
  };

  const interruptShell = async () => {
    if (modeRef.current === "pty") {
      sendWs({ type: "input", data: "\x03" });
      return;
    }
    await fetch("/api/term/interrupt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: termId }),
    });
  };

  const resetShell = () => {
    lineBufRef.current = "";
    cursorIdxRef.current = 0;
    termRef.current?.clear();
    sendWs({ type: "reset" });
  };

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const isDark = document.documentElement.classList.contains("dark");
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12.5,
      lineHeight: 1.35,
      fontFamily: "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
      theme: isDark
        ? {
            background: "#121215",
            foreground: "#e4e4e7",
            cursor: "#60a5fa",
            selectionBackground: "rgba(96,165,250,0.3)",
          }
        : {
            background: "#ffffff",
            foreground: "#18181b",
            cursor: "#2563eb",
            selectionBackground: "rgba(37,99,235,0.18)",
            black: "#18181b",
            red: "#dc2626",
            green: "#16a34a",
            yellow: "#ca8a04",
            blue: "#2563eb",
            magenta: "#9333ea",
            cyan: "#0891b2",
            white: "#71717a",
          },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    try {
      fit.fit();
    } catch {
      // ignore initial zero-size fit
    }

    termRef.current = term;
    fitRef.current = fit;

    const applyTermPrefs = (cfg?: { fontSize?: number; fontFamily?: string }) => {
      if (!cfg) return;
      if (typeof cfg.fontSize === "number" && Number.isFinite(cfg.fontSize)) {
        term.options.fontSize = cfg.fontSize;
      }
      if (typeof cfg.fontFamily === "string" && cfg.fontFamily.trim()) {
        term.options.fontFamily = cfg.fontFamily.trim();
      }
      try {
        fit.fit();
      } catch {
        // ignore
      }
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

    let disposed = false;
    let openedOnce = false;
    let sseFallback: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const startSseFallback = () => {
      if (disposed || sseFallback) return;
      modeRef.current = "pipe";
      setMode("pipe");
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
          term.write("\r\n\x1b[31m[终端连接中断，请点击右上角重置按钮重试]\x1b[0m\r\n");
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
        try {
          fit.fit();
        } catch {
          // ignore
        }
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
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
            setMode(msg.mode);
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

      ws.onerror = () => {
        if (disposed) return;
        try {
          ws.close();
        } catch {
          // ignore
        }
        if (!openedOnce && attempt < 1) {
          retryTimer = setTimeout(() => connectWs(attempt + 1), 600);
        } else if (!openedOnce) {
          // Automatically fall back to HTTP/SSE transport if WebSocket is blocked by proxy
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
      // Native PTY / ConPTY mode: stream every raw byte straight to the PTY
      if (modeRef.current === "pty") {
        sendWs({ type: "input", data });
        return;
      }

      // Fallback pipe mode: local line buffer
      if (data === "\x03") {
        lineBufRef.current = "";
        cursorIdxRef.current = 0;
        term.write("^C\r\n");
        void interruptShell();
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

    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {
        // ignore
      }
    });
    ro.observe(el);

    const fitTimer = setTimeout(() => {
      try {
        fit.fit();
      } catch {
        // ignore
      }
    }, 30);

    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener("dc-terminal-config-changed", onTermConfigEvent);
      clearTimeout(fitTimer);
      ro.disconnect();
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
  }, [termId]);

  useEffect(() => {
    if (prevWorkspaceRef.current !== workspaceRoot) {
      prevWorkspaceRef.current = workspaceRoot;
      lineBufRef.current = "";
      cursorIdxRef.current = 0;
      termRef.current?.clear();
      sendWs({ type: "reset" });
    }
  }, [workspaceRoot]);

  return (
    <div className={`flex h-full flex-col bg-white ${embedded ? "" : "border-t border-[#EAEAEA]"}`}>
      {!embedded && (
        <div className="flex h-8 shrink-0 items-center justify-between border-b border-[#EAEAEA] bg-[#FAFAFA] px-3">
          <div className="flex min-w-0 items-center gap-2 text-[12px] text-zinc-600">
            <TerminalIcon className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
            <span className="shrink-0 font-medium text-zinc-700">终端</span>
            <span className="truncate font-mono text-[11px] text-zinc-400">{workspaceRoot}</span>
            {mode === "pipe" && (
              <span className="shrink-0 font-mono text-[10px] text-zinc-400">(Pipe)</span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              onClick={() => void interruptShell()}
              title="中断当前运行 (Ctrl+C)"
              className="rounded p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-rose-600 cursor-pointer"
            >
              <Square className="h-3 w-3" />
            </button>
            <button
              onClick={() => termRef.current?.clear()}
              title="清屏 (Ctrl+L)"
              className="rounded p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={resetShell}
              title="重启 Shell 会话"
              className="rounded p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={onClose}
              title="关闭终端"
              className="rounded p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      <div
        ref={hostRef}
        onClick={() => termRef.current?.focus()}
        className="flex-1 overflow-hidden p-2.5 bg-white cursor-text"
      />
    </div>
  );
};
