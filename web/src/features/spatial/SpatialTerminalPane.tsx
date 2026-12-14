import React, { useEffect, useRef } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

interface SpatialTerminalPaneProps {
  termId: string;
  cwd?: string;
}

/**
 * On-demand mounted xterm.js PTY surface.
 * Mounted only when the window is on its Terminal tab so the infinite canvas
 * stays smooth at 60fps; backend PtyManager preserves scrollback across tab switches.
 */
export const SpatialTerminalPane: React.FC<SpatialTerminalPaneProps> = ({ termId, cwd }) => {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const term = new XTerm({
      cursorBlink: true,
      fontSize: 12,
      fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
      theme: {
        background: "#181716",
        foreground: "#e4e2df",
        cursor: "#e4e2df",
        selectionBackground: "rgba(228, 226, 223, 0.22)",
      },
      scrollback: 2500,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(host);
    try {
      fitAddon.fit();
    } catch {
      // ignore initial layout race
    }

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const cols = Math.max(40, term.cols || 80);
    const rows = Math.max(12, term.rows || 20);
    const cwdParam = cwd ? `&cwd=${encodeURIComponent(cwd)}` : "";
    const ws = new WebSocket(
      `${proto}//${window.location.host}/api/term/ws?id=${encodeURIComponent(termId)}&cols=${cols}&rows=${rows}${cwdParam}`,
    );

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { type?: string; data?: string; code?: number };
        if (msg.type === "data" && typeof msg.data === "string") {
          term.write(msg.data);
        } else if (msg.type === "exit") {
          term.writeln(`\r\n\x1b[90m[终端已退出 exit=${msg.code ?? 0}]\x1b[0m`);
        }
      } catch {
        // ignore
      }
    };

    const dataSub = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input", data }));
      }
    });

    const ro = new ResizeObserver(() => {
      try {
        fitAddon.fit();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
        }
      } catch {
        // ignore
      }
    });
    ro.observe(host);

    return () => {
      ro.disconnect();
      dataSub.dispose();
      try {
        ws.close();
      } catch {
        // ignore
      }
      term.dispose();
    };
  }, [termId, cwd]);

  return (
    <div
      ref={hostRef}
      className="nodrag nopan nowheel h-full w-full overflow-hidden bg-[var(--dc-term-bg)] p-2"
      onMouseDown={(e) => e.stopPropagation()}
    />
  );
};
