import React, { useEffect, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { FileDiff, Minimize2, Play, ScrollText, Terminal } from "lucide-react";
import { NodeDiffViewer } from "./NodeDiffViewer";

interface LiveNodeWindowProps {
  nodeId: string;
  name: string;
  agent: string;
  liveState: string;
  liveProgress?: string;
  outputPreview?: string;
  errorText?: string;
  durationMs?: number;
  worktreePath?: string;
  worktreeBranch?: string;
  contractOutcome?: "completed" | "stuck" | "error";
  stuckReason?: string;
  onCollapse: () => void;
  onQuickTest: (nodeId: string) => void;
}

type WindowTab = "output" | "terminal" | "diff";

function mapDotState(liveState: string): string {
  if (liveState === "running") return "running";
  if (liveState === "waiting_approval") return "waiting";
  if (liveState === "stuck") return "stuck";
  if (liveState === "done") return "done";
  if (liveState === "error") return "error";
  return "idle";
}

const EmbeddedNodeTerminal: React.FC<{ termId: string; cwd?: string }> = ({ termId, cwd }) => {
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
      scrollback: 2000,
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
          term.writeln(`\r\n\x1b[90m[终端进程已退出，exit=${msg.code ?? 0}]\x1b[0m`);
        }
      } catch {
        // ignore malformed frames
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
      className="h-full w-full overflow-hidden bg-[var(--dc-term-bg)] p-2"
      onMouseDown={(e) => e.stopPropagation()}
    />
  );
};

export const LiveNodeWindow: React.FC<LiveNodeWindowProps> = ({
  nodeId,
  name,
  agent,
  liveState,
  liveProgress,
  outputPreview,
  errorText,
  durationMs,
  worktreePath,
  worktreeBranch,
  contractOutcome,
  stuckReason,
  onCollapse,
  onQuickTest,
}) => {
  const [tab, setTab] = useState<WindowTab>("output");
  const effectiveState = contractOutcome === "stuck" ? "stuck" : liveState;

  return (
    <div className="nodrag nopan nowheel dc-pane-card flex h-[380px] w-[540px] flex-col overflow-hidden">
      {/* Quiet borderless header (Orca & TermCanvas style) */}
      <div
        className="dc-pane-header select-none"
        onDoubleClick={(e) => {
          e.stopPropagation();
          onCollapse();
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="dc-state-dot" data-state={mapDotState(effectiveState)} />
          <span className="truncate font-semibold text-[var(--dc-text)]">{name}</span>
          <span className="rounded bg-zinc-200/70 px-1.5 py-0.5 font-mono text-[9.5px] text-zinc-600">
            {agent}
          </span>
          {durationMs !== undefined && (
            <span className="font-mono text-[10px] text-zinc-400">{(durationMs / 1000).toFixed(1)}s</span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div className="dc-pill-tabs">
            <button
              type="button"
              className="dc-pill-tab"
              data-active={tab === "output"}
              onClick={() => setTab("output")}
            >
              <ScrollText className="h-3 w-3" /> 输出
            </button>
            <button
              type="button"
              className="dc-pill-tab"
              data-active={tab === "terminal"}
              onClick={() => setTab("terminal")}
            >
              <Terminal className="h-3 w-3" /> 终端
            </button>
            <button
              type="button"
              className="dc-pill-tab"
              data-active={tab === "diff"}
              onClick={() => setTab("diff")}
            >
              <FileDiff className="h-3 w-3" /> Diff
            </button>
          </div>
          <button
            type="button"
            onClick={() => onQuickTest(nodeId)}
            title="单独试跑此节点"
            className="rounded p-1 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 cursor-pointer"
          >
            <Play className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={onCollapse}
            title="收起为紧凑节点卡片"
            className="rounded p-1 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 cursor-pointer"
          >
            <Minimize2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Window Body */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {tab === "output" && (
          <div className="flex h-full flex-col overflow-auto p-3 font-mono text-[11.5px] leading-relaxed text-[var(--dc-text-2)]">
            {contractOutcome === "stuck" && (
              <div className="mb-2 rounded-lg border border-orange-200 bg-orange-50/80 px-2.5 py-1.5 font-sans text-[11px] text-orange-900">
                节点触发结构化卡住信号（<code>{stuckReason || "stuck"}</code>）— 可在「终端」或「Diff」中介入处理后再试跑。
              </div>
            )}
            {liveProgress && (
              <div className="mb-2 rounded-lg border border-blue-200/80 bg-blue-50/70 px-2.5 py-1.5 text-[11px] text-blue-800">
                {liveProgress}
              </div>
            )}
            {errorText && (
              <div className="mb-2 rounded-lg border border-rose-200 bg-rose-50/80 px-2.5 py-1.5 text-[11px] text-rose-800">
                {errorText}
              </div>
            )}
            {outputPreview ? (
              <pre className="whitespace-pre-wrap break-words font-mono text-[11px] text-zinc-800">
                {outputPreview}
              </pre>
            ) : (
              <div className="flex flex-1 items-center justify-center font-sans text-[12px] text-zinc-400">
                暂无运行输出 — 点击右上角 ▶ 试跑，或切换到「终端」直接交互操作
              </div>
            )}
          </div>
        )}

        {tab === "terminal" && <EmbeddedNodeTerminal termId={`wf_${nodeId}`} cwd={worktreePath} />}

        {tab === "diff" && (
          <NodeDiffViewer worktreePath={worktreePath} worktreeBranch={worktreeBranch} />
        )}
      </div>
    </div>
  );
};
