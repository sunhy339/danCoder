import React, { useEffect, useRef } from "react";
import { RotateCcw, Square, Terminal as TerminalIcon, Trash2, X } from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

interface TerminalDrawerProps {
  workspaceRoot: string;
  termId?: string;
  onClose: () => void;
}

export const TerminalDrawer: React.FC<TerminalDrawerProps> = ({ workspaceRoot, termId = "bottom", onClose }) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const lineBufRef = useRef("");
  const cursorIdxRef = useRef(0);
  const histRef = useRef<string[]>([]);
  const histIdxRef = useRef(-1);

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

  const sendLine = async (cmd: string) => {
    const trimmed = cmd.trim();
    if (trimmed) {
      histRef.current = [trimmed, ...histRef.current.slice(0, 49)];
      histIdxRef.current = -1;
    }
    await fetch("/api/term/input", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: termId, data: `${cmd}\n` }),
    });
  };

  const interruptShell = async () => {
    await fetch("/api/term/interrupt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: termId }),
    });
  };

  const resetShell = async () => {
    lineBufRef.current = "";
    cursorIdxRef.current = 0;
    termRef.current?.clear();
    await fetch("/api/term/reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: termId }),
    });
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
    setTimeout(() => {
      try {
        fit.fit();
      } catch {
        // ignore initial zero-size fit
      }
    }, 20);

    termRef.current = term;
    fitRef.current = fit;

    const es = new EventSource(`/api/term/stream?id=${encodeURIComponent(termId)}`);
    es.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data) as { type?: string; chunk?: string };
        if (msg.type === "data" && msg.chunk) {
          term.write(msg.chunk);
        }
      } catch {
        // ignore
      }
    };

    const onDataDisposable = term.onData((data) => {
      // Ctrl+C -> interrupt running command
      if (data === "\x03") {
        lineBufRef.current = "";
        cursorIdxRef.current = 0;
        term.write("^C\r\n");
        void interruptShell();
        return;
      }
      // Ctrl+L -> clear screen
      if (data === "\x0c") {
        term.clear();
        writePrompt(term);
        return;
      }
      // Enter -> submit line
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
        void sendLine(cmd);
        return;
      }
      // Left arrow
      if (data === "\x1b[D") {
        if (cursorIdxRef.current > 0) {
          cursorIdxRef.current -= 1;
          term.write("\x1b[D");
        }
        return;
      }
      // Right arrow
      if (data === "\x1b[C") {
        if (cursorIdxRef.current < lineBufRef.current.length) {
          cursorIdxRef.current += 1;
          term.write("\x1b[C");
        }
        return;
      }
      // Backspace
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
      // Up arrow (history previous)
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
      // Down arrow (history next)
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
      // Printable / pasted text (supports mid-line insert)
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

    return () => {
      ro.disconnect();
      onDataDisposable.dispose();
      es.close();
      term.dispose();
    };
  }, []);

  const runQuick = (cmd: string) => {
    const term = termRef.current;
    if (term) {
      term.write(`\r\n\x1b[34m$\x1b[0m ${cmd}\r\n`);
      term.focus();
    }
    void sendLine(cmd);
  };

  return (
    <div className="flex h-full flex-col border-t border-[#EAEAEA] bg-white">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[#EAEAEA] bg-[#FAFAFA] px-3">
        <div className="flex min-w-0 items-center gap-2 text-[12px] font-medium text-zinc-700">
          <TerminalIcon className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          <span className="shrink-0">交互终端 (xterm)</span>
          <span className="truncate font-mono text-[11px] text-zinc-400">{workspaceRoot}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {["git status", "npm test", "npm run typecheck"].map((q) => (
            <button
              key={q}
              onClick={() => runQuick(q)}
              className="rounded border border-zinc-200 bg-white px-2 py-0.5 font-mono text-[11px] text-zinc-600 hover:bg-zinc-100 cursor-pointer"
            >
              {q}
            </button>
          ))}
          <button
            onClick={() => void interruptShell()}
            title="中断当前运行 (Ctrl+C)"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-rose-600 cursor-pointer"
          >
            <Square className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => termRef.current?.clear()}
            title="清屏 (Ctrl+L)"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => void resetShell()}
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

      <div
        ref={hostRef}
        onClick={() => termRef.current?.focus()}
        className="flex-1 overflow-hidden p-2 bg-white cursor-text"
      />
    </div>
  );
};
