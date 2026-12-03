import React, { useRef, useState } from "react";
import { Loader2, Terminal, Trash2, X } from "lucide-react";

interface TerminalEntry {
  id: number;
  cmd: string;
  output: string;
  ts: string;
}

export const TerminalDrawer: React.FC<{
  workspaceRoot: string;
  onClose: () => void;
}> = ({ workspaceRoot, onClose }) => {
  const [cmd, setCmd] = useState("");
  const [running, setRunning] = useState(false);
  const [entries, setEntries] = useState<TerminalEntry[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const seq = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  const runCmd = async (raw?: string) => {
    const text = (raw ?? cmd).trim();
    if (!text || running) return;
    if (!raw) setCmd("");
    setHistory((prev) => [text, ...prev.slice(0, 39)]);
    setHistIdx(-1);
    setRunning(true);
    try {
      const res = await fetch("/api/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: text.startsWith("!") ? text : `!${text}` }),
      });
      const data = (await res.json()) as { output?: string; error?: string };
      setEntries((prev) => [
        ...prev,
        {
          id: ++seq.current,
          cmd: text,
          output: data.output || data.error || "(no output)",
          ts: new Date().toLocaleTimeString(),
        },
      ]);
      setTimeout(() => {
        if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }, 20);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex h-full flex-col border-t border-[#EAEAEA] bg-[#FAFAFA]">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[#EAEAEA] px-3">
        <div className="flex items-center gap-2 text-[12px] font-medium text-zinc-700">
          <Terminal className="h-3.5 w-3.5 text-zinc-500" />
          <span>内置终端</span>
          <span className="truncate font-mono text-[11px] text-zinc-400">{workspaceRoot}</span>
        </div>
        <div className="flex items-center gap-1.5">
          {["git status", "npm test", "npm run typecheck"].map((q) => (
            <button
              key={q}
              onClick={() => void runCmd(q)}
              className="rounded border border-zinc-200 bg-white px-2 py-0.5 font-mono text-[11px] text-zinc-600 hover:bg-zinc-100 cursor-pointer"
            >
              {q}
            </button>
          ))}
          <button
            onClick={() => setEntries([])}
            title="清屏"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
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

      <div ref={scrollRef} className="flex-1 overflow-y-auto p-3 font-mono text-[12px] space-y-2.5">
        {entries.length === 0 ? (
          <div className="text-zinc-400">
            在下方输入 Shell 命令直接于当前沙箱执行（不消耗 LLM Token），支持 ↑/↓ 翻阅历史。
          </div>
        ) : (
          entries.map((e) => (
            <div key={e.id} className="space-y-1">
              <div className="flex items-center justify-between text-zinc-800">
                <span className="font-semibold">
                  <span className="text-blue-600">$</span> {e.cmd}
                </span>
                <span className="text-[10.5px] text-zinc-400">{e.ts}</span>
              </div>
              <pre className="whitespace-pre-wrap break-words rounded-lg border border-zinc-200/80 bg-white p-2.5 text-zinc-700">
                {e.output}
              </pre>
            </div>
          ))
        )}
      </div>

      <div className="flex items-center gap-2 border-t border-[#EAEAEA] bg-white px-3 py-1.5 font-mono text-[12.5px]">
        <span className="font-bold text-blue-600">$</span>
        <input
          value={cmd}
          onChange={(e) => setCmd(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void runCmd();
            } else if (e.key === "ArrowUp" && history.length > 0) {
              e.preventDefault();
              const next = Math.min(histIdx + 1, history.length - 1);
              setHistIdx(next);
              setCmd(history[next]);
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              if (histIdx <= 0) {
                setHistIdx(-1);
                setCmd("");
              } else {
                const next = histIdx - 1;
                setHistIdx(next);
                setCmd(history[next]);
              }
            }
          }}
          placeholder="输入命令并回车执行（例如 git status / npm test）..."
          className="flex-1 bg-transparent text-zinc-800 placeholder-zinc-400 outline-none"
        />
        {running && <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />}
      </div>
    </div>
  );
};
