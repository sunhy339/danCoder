import React, { useEffect, useState } from "react";
import {
  Activity,
  CheckCircle2,
  Circle,
  Cpu,
  FileDiff,
  GitBranch,
  History,
  Loader2,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Terminal,
  Zap,
} from "lucide-react";
import type { AppState, GitChange } from "../types";

interface InspectorProps {
  state: AppState;
  onRefresh: () => void;
  onQuickCommand: (cmd: string) => void;
  onInspectDiff: (relPath: string) => void;
}

function fmtK(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n || 0);
}

export const Inspector: React.FC<InspectorProps> = ({
  state,
  onRefresh,
  onQuickCommand,
  onInspectDiff,
}) => {
  const [tab, setTab] = useState<"telemetry" | "changes" | "ecosystem">("telemetry");
  const [gitChanges, setGitChanges] = useState<GitChange[]>([]);

  const loadGitChanges = async () => {
    try {
      const res = await fetch("/api/git-changes");
      const data = (await res.json()) as { files?: GitChange[] };
      setGitChanges(data.files ?? []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadGitChanges();
  }, [state.checkpoints.length, state.usage.totalTokens]);

  const pct = Math.min(100, Math.round((state.contextTokens / Math.max(1, state.maxContextTokens)) * 100));
  const compactPct = Math.round((state.compactThresholdRatio || 0.8) * 100);
  const barColor =
    pct >= compactPct
      ? "bg-rose-500"
      : pct >= 65
        ? "bg-amber-400"
        : "bg-gradient-to-r from-emerald-400 to-sky-400";

  return (
    <aside className="flex h-full w-80 shrink-0 flex-col border-l border-zinc-800/80 bg-zinc-950/90">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-zinc-800/80 px-3 py-2.5">
        <div className="flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wider text-zinc-400">
          <Activity className="h-3.5 w-3.5 text-sky-400" />
          Harness Inspector
        </div>
        <button
          onClick={() => {
            onRefresh();
            void loadGitChanges();
          }}
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"
          title="Refresh Inspector"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Tabs */}
      <div className="grid grid-cols-3 gap-1 border-b border-zinc-800/80 p-2">
        {[
          { id: "telemetry", label: "Telemetry" },
          { id: "changes", label: `Changes (${gitChanges.length})` },
          { id: "ecosystem", label: "Ecosystem" },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id as typeof tab)}
            className={`rounded-md py-1.5 text-[11.5px] font-medium transition-colors cursor-pointer ${
              tab === t.id
                ? "bg-zinc-800 text-zinc-100 shadow-sm"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {tab === "telemetry" && (
          <>
            {/* Context Budget Gauge */}
            <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/60 p-3">
              <div className="mb-2 flex items-center justify-between text-[12px]">
                <span className="font-medium text-zinc-300">Context Window</span>
                <span className="font-mono font-semibold text-zinc-100">{pct}%</span>
              </div>
              <div className="relative h-2.5 overflow-hidden rounded-full border border-zinc-800 bg-zinc-950">
                <div
                  className={`h-full transition-all duration-300 ${barColor}`}
                  style={{ width: `${pct}%` }}
                />
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-zinc-400/50"
                  style={{ left: "65%" }}
                  title="65% Micro-Compaction"
                />
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-amber-400/80"
                  style={{ left: `${compactPct}%` }}
                  title={`${compactPct}% Auto-Compaction`}
                />
              </div>
              <div className="mt-1.5 flex justify-between font-mono text-[10.5px] text-zinc-500">
                <span>{fmtK(state.contextTokens)} used</span>
                <span>65% micro · {compactPct}% full</span>
                <span>{fmtK(state.maxContextTokens)}</span>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-2">
                  <div className="text-[10.5px] text-zinc-500">Prompt Cache Hit</div>
                  <div className="mt-0.5 font-mono text-[14px] font-bold text-emerald-400">
                    {state.cacheHitRate}%
                  </div>
                </div>
                <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-2">
                  <div className="text-[10.5px] text-zinc-500">Est. Session Cost</div>
                  <div className="mt-0.5 font-mono text-[14px] font-bold text-sky-400">
                    ${state.estimatedCostUsd.toFixed(4)}
                  </div>
                </div>
                <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-2">
                  <div className="text-[10.5px] text-zinc-500">Prompt / Cached</div>
                  <div className="mt-0.5 font-mono text-[12px] text-zinc-200">
                    {fmtK(state.usage.promptTokens)} / {fmtK(state.usage.cachedTokens ?? 0)}
                  </div>
                </div>
                <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-2">
                  <div className="text-[10.5px] text-zinc-500">Completion</div>
                  <div className="mt-0.5 font-mono text-[12px] text-zinc-200">
                    {fmtK(state.usage.completionTokens)}
                  </div>
                </div>
              </div>

              <button
                onClick={() => onQuickCommand("/compact")}
                className="mt-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-800/70 py-1.5 text-[12px] font-medium text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                <Zap className="h-3.5 w-3.5 text-amber-400" /> Compact Context Now
              </button>
            </div>

            {/* Active Plan */}
            <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/60 p-3">
              <div className="mb-2 flex items-center justify-between text-[12px] font-medium text-zinc-300">
                <span>Live Plan</span>
                <span className="font-mono text-[11px] text-zinc-500">
                  {state.plan ? `${state.plan.steps.filter((s) => s.status === "done").length}/${state.plan.steps.length}` : "idle"}
                </span>
              </div>
              {state.plan && state.plan.steps.length > 0 ? (
                <div className="space-y-1.5">
                  <div className="text-[12px] font-semibold text-zinc-100">{state.plan.goal}</div>
                  {state.plan.steps.map((s) => (
                    <div key={s.id} className="flex items-start gap-2 text-[12px]">
                      {s.status === "done" ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      ) : s.status === "in_progress" ? (
                        <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-amber-400" />
                      ) : (
                        <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-600" />
                      )}
                      <span
                        className={
                          s.status === "done"
                            ? "text-zinc-500 line-through"
                            : s.status === "in_progress"
                              ? "font-medium text-amber-200"
                              : "text-zinc-300"
                        }
                      >
                        {s.title}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-[12px] text-zinc-500">No active plan. Use /plan to decompose a task.</div>
              )}
            </div>
          </>
        )}

        {tab === "changes" && (
          <>
            {/* Git Modified Files */}
            <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/60 p-3">
              <div className="mb-2 flex items-center justify-between text-[12px] font-medium text-zinc-300">
                <span className="inline-flex items-center gap-1.5">
                  <GitBranch className="h-3.5 w-3.5 text-emerald-400" /> Modified Files
                </span>
                <button
                  onClick={() => onInspectDiff("")}
                  className="text-[11px] text-sky-400 hover:underline cursor-pointer"
                >
                  Full Diff
                </button>
              </div>
              {gitChanges.length === 0 ? (
                <div className="text-[12px] text-zinc-500">Working tree clean.</div>
              ) : (
                <div className="space-y-1">
                  {gitChanges.map((f) => (
                    <button
                      key={f.path}
                      onClick={() => onInspectDiff(f.path)}
                      className="flex w-full items-center justify-between rounded-md border border-zinc-800/70 bg-zinc-950/70 px-2.5 py-1.5 text-left text-[12px] hover:border-sky-500/40 cursor-pointer"
                    >
                      <span className="inline-flex min-w-0 items-center gap-1.5">
                        <FileDiff className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                        <span className="truncate font-mono text-zinc-200">{f.path}</span>
                      </span>
                      <span
                        className={`ml-2 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                          f.status.includes("?") || f.status.includes("A")
                            ? "bg-emerald-500/15 text-emerald-400"
                            : f.status.includes("D")
                              ? "bg-rose-500/15 text-rose-400"
                              : "bg-amber-500/15 text-amber-400"
                        }`}
                      >
                        {f.status}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Rewind Time Machine */}
            <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/60 p-3">
              <div className="mb-2 flex items-center justify-between text-[12px] font-medium text-zinc-300">
                <span className="inline-flex items-center gap-1.5">
                  <History className="h-3.5 w-3.5 text-amber-400" /> Rewind Checkpoints
                </span>
                <span className="font-mono text-[11px] text-zinc-500">{state.checkpoints.length}</span>
              </div>
              {state.checkpoints.length === 0 ? (
                <div className="text-[12px] text-zinc-500">Checkpoints are recorded automatically per turn.</div>
              ) : (
                <div className="space-y-1.5">
                  {[...state.checkpoints].reverse().slice(0, 10).map((cp) => (
                    <div
                      key={cp.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800/80 bg-zinc-950/70 px-2.5 py-2"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[12px] text-zinc-200" title={cp.promptPreview}>
                          <span className="font-mono text-zinc-500">T{cp.turnIndex}</span> {cp.promptPreview}
                        </div>
                        <div className="font-mono text-[10.5px] text-zinc-500">
                          {Object.keys(cp.files || {}).length} file(s) backed up
                        </div>
                      </div>
                      <button
                        onClick={() => onQuickCommand(`/rewind ${cp.id}`)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-300 hover:bg-amber-500/20 cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" /> Rewind
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {tab === "ecosystem" && (
          <>
            {/* Mini-Cordis Visual Plugin Manager */}
            <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/60 p-3">
              <div className="mb-2.5 flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-zinc-200">
                  <Puzzle className="h-3.5 w-3.5 text-purple-400" /> Mini-Cordis Plugins
                </span>
                <div className="flex gap-1">
                  <button
                    onClick={() => onQuickCommand("/plugins reload")}
                    className="rounded border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-200 hover:bg-zinc-700 cursor-pointer"
                  >
                    Reload
                  </button>
                  <button
                    onClick={() => {
                      const name = window.prompt("New plugin name (e.g. sql-guard):");
                      if (name?.trim()) onQuickCommand(`/plugins scaffold ${name.trim()}`);
                    }}
                    className="inline-flex items-center gap-0.5 rounded bg-purple-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-purple-500 cursor-pointer"
                  >
                    <Plus className="h-3 w-3" /> New
                  </button>
                </div>
              </div>
              {state.plugins.length === 0 ? (
                <div className="text-[12px] text-zinc-500">
                  No plugins yet. Click "+ New" to scaffold a hot-reloadable Mini-Cordis plugin.
                </div>
              ) : (
                <div className="space-y-2">
                  {state.plugins.map((p) => (
                    <div
                      key={p.name}
                      className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-[12.5px] font-semibold text-zinc-100">
                            {p.name}
                            {p.version ? <span className="ml-1 font-mono text-[10.5px] text-zinc-500">v{p.version}</span> : null}
                          </div>
                          <div className="font-mono text-[10.5px] text-zinc-500">
                            {p.scope} · {p.toolCount} tools · {p.commandCount} cmds
                          </div>
                        </div>
                        <button
                          onClick={() =>
                            onQuickCommand(p.enabled ? `/plugins disable ${p.name}` : `/plugins enable ${p.name}`)
                          }
                          className={`rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold cursor-pointer ${
                            p.enabled
                              ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
                              : "bg-zinc-800 text-zinc-400 border border-zinc-700"
                          }`}
                        >
                          {p.enabled ? "ON" : "OFF"}
                        </button>
                      </div>
                      {p.error && (
                        <div className="mt-1.5 rounded bg-rose-500/10 px-2 py-1 font-mono text-[11px] text-rose-400">
                          {p.error}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* LSP & MCP */}
            <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/60 p-3">
              <div className="mb-1.5 inline-flex items-center gap-1.5 text-[12px] font-medium text-zinc-200">
                <Cpu className="h-3.5 w-3.5 text-sky-400" /> LSP &amp; MCP Runtime
              </div>
              <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-zinc-400">
                {state.lspSummary}
                {"\n\n"}
                {state.mcpSummary}
              </pre>
            </div>

            {/* Background Tasks & Subagents */}
            <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/60 p-3">
              <div className="mb-1.5 inline-flex items-center gap-1.5 text-[12px] font-medium text-zinc-200">
                <Terminal className="h-3.5 w-3.5 text-emerald-400" /> Tasks &amp; Subagents
              </div>
              <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-zinc-400">
                {state.tasksSummary}
                {"\n\n"}
                {state.subagentsSummary}
              </pre>
            </div>
          </>
        )}
      </div>
    </aside>
  );
};
