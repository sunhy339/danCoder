import React, { useMemo, useState } from "react";
import { AlertCircle, Clock, EyeOff, Search, Wrench } from "lucide-react";
import type { TimelineItem } from "../types";
import { DiffView } from "./MarkdownView";
import { Badge } from "./ui/Badge";

interface TraceRow {
  id: string;
  lane: "input" | "model" | "tool";
  badge: string;
  summary: string;
  detail: string;
  argsJson?: string;
  diff?: string;
  durationMs?: number;
  isError?: boolean;
}

function fmtDur(ms?: number): string {
  if (!ms || ms <= 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function cleanUserText(raw: string): string {
  return raw
    .replace(/<attached_(?:directory|file)\b[\s\S]*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function summarizeToolArgs(toolName: string, args: Record<string, unknown>): string {
  const pathVal = args.path ?? args.file_path ?? args.filePath ?? args.target;
  if (typeof pathVal === "string" && pathVal) return `${toolName} ${pathVal}`;
  const cmd = args.command ?? args.cmd ?? args.query ?? args.pattern;
  if (typeof cmd === "string" && cmd) return `${toolName} ${cmd.slice(0, 72)}`;
  const keys = Object.keys(args);
  if (keys.length === 0) return toolName;
  return `${toolName} (${keys.slice(0, 3).join(", ")})`;
}

export const TraceView: React.FC<{
  timeline: TimelineItem[];
}> = ({ timeline }) => {
  const [sortByDuration, setSortByDuration] = useState(false);
  const [hideTools, setHideTools] = useState(false);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [query, setQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const allRows = useMemo<TraceRow[]>(() => {
    const out: TraceRow[] = [];
    for (const item of timeline) {
      if (item.kind === "user") {
        const clean = cleanUserText(item.text);
        out.push({
          id: item.id,
          lane: "input",
          badge: "输入",
          summary: clean.slice(0, 120),
          detail: item.text,
        });
      } else if (item.kind === "thinking") {
        const preview = item.text.replace(/\*\*/g, "").replace(/\s+/g, " ").trim().slice(0, 110);
        out.push({
          id: item.id,
          lane: "model",
          badge: "思考",
          summary: preview || "思考过程",
          detail: item.text,
          durationMs: item.durationMs,
        });
      } else if (item.kind === "tool") {
        const head = summarizeToolArgs(item.toolName, item.args || {});
        const outPreview = (item.output || "").replace(/\s+/g, " ").trim().slice(0, 90);
        out.push({
          id: item.id,
          lane: "tool",
          badge: "工具",
          summary: outPreview ? `${head} → ${outPreview}` : head,
          detail: item.output || "",
          argsJson: Object.keys(item.args || {}).length > 0 ? JSON.stringify(item.args, null, 2) : undefined,
          diff: item.diff,
          durationMs: item.durationMs,
          isError: item.status === "error",
        });
      } else if (item.kind === "assistant") {
        const preview = item.text.replace(/\s+/g, " ").trim().slice(0, 120);
        out.push({
          id: item.id,
          lane: "model",
          badge: "助手",
          summary: preview || "(空回复)",
          detail: item.text,
        });
      }
    }
    return out;
  }, [timeline]);

  const turnCount = useMemo(() => allRows.filter((r) => r.lane === "input").length, [allRows]);
  const toolRows = useMemo(() => allRows.filter((r) => r.lane === "tool"), [allRows]);
  const errCount = useMemo(() => toolRows.filter((r) => r.isError).length, [toolRows]);
  const totalMs = useMemo(
    () => allRows.reduce((acc, r) => acc + (r.durationMs ?? 0), 0),
    [allRows],
  );
  const maxStepMs = useMemo(
    () => allRows.reduce((m, r) => Math.max(m, r.durationMs ?? 0), 0),
    [allRows],
  );

  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = allRows.filter((r) => {
      if (hideTools && r.lane === "tool") return false;
      if (onlyErrors && !r.isError) return false;
      if (!q) return true;
      return (
        r.summary.toLowerCase().includes(q) ||
        r.detail.toLowerCase().includes(q) ||
        r.badge.includes(q)
      );
    });
    if (sortByDuration) {
      list = [...list].sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0));
    }
    return list;
  }, [allRows, hideTools, onlyErrors, query, sortByDuration]);

  const handleListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (visibleRows.length === 0) return;
    if (e.key === "Escape") {
      setExpandedId(null);
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const idx = expandedId ? visibleRows.findIndex((r) => r.id === expandedId) : -1;
    const nextIdx =
      e.key === "ArrowDown"
        ? Math.min(visibleRows.length - 1, idx + 1)
        : idx <= 0
          ? visibleRows.length - 1
          : idx - 1;
    const target = visibleRows[nextIdx];
    if (target) setExpandedId(target.id);
  };

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-white">
      {/* Trace Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFEFEF] px-5 py-2 text-[12px]">
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setSortByDuration((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 transition-colors cursor-pointer ${
              sortByDuration ? "bg-zinc-900 font-medium text-white" : "text-zinc-600 hover:bg-zinc-100"
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
            <span>按耗时</span>
          </button>
          <button
            type="button"
            aria-pressed={hideTools}
            onClick={() => setHideTools((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 transition-colors cursor-pointer ${
              hideTools ? "bg-zinc-900 font-medium text-white" : "text-zinc-600 hover:bg-zinc-100"
            }`}
          >
            {hideTools ? <EyeOff className="h-3.5 w-3.5" /> : <Wrench className="h-3.5 w-3.5" />}
            <span>{hideTools ? "已隐藏工具" : "隐藏工具"}</span>
          </button>
          <button
            type="button"
            aria-pressed={onlyErrors}
            onClick={() => setOnlyErrors((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 transition-colors cursor-pointer ${
              onlyErrors
                ? "bg-[var(--dc-er-soft)] font-medium text-[var(--dc-er-ink)] border border-[var(--dc-er-border)]"
                : "text-zinc-600 hover:bg-zinc-100"
            }`}
          >
            <AlertCircle className="h-3.5 w-3.5" />
            <span>仅看失败</span>
            {errCount > 0 && (
              <Badge tone="danger" pill className="ml-0.5">
                {errCount}
              </Badge>
            )}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <span className="font-mono text-[11.5px] text-zinc-400">
            {turnCount} 轮 · {allRows.length} 步 · {toolRows.length} 次调用
            {errCount > 0 ? ` · ${errCount} 失败` : ""}
            {totalMs > 0 ? ` · ${fmtDur(totalMs)}` : ""}
          </span>
          <div className="flex items-center gap-1.5 rounded-lg border border-zinc-200/90 bg-white px-2.5 py-1 focus-within:border-zinc-400">
            <Search className="h-3.5 w-3.5 text-zinc-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索轨迹"
              className="w-28 bg-transparent text-[12px] text-zinc-800 placeholder-zinc-400 outline-none"
            />
          </div>
        </div>
      </div>

      {/* 3-Lane Mini Swimlane Bar (输入 / 模型 / 工具) */}
      {allRows.length > 0 && (
        <div className="border-b border-[#EFEFEF] bg-[#FCFCFC] px-5 py-2.5 space-y-1">
          {(
            [
              { key: "input", label: "输入", barCls: "bg-blue-600" },
              { key: "model", label: "模型", barCls: "bg-zinc-600" },
              { key: "tool", label: "工具", barCls: "bg-zinc-400" },
            ] as const
          ).map((lane) => (
            <div key={lane.key} className="flex items-center gap-2.5">
              <span className="w-7 shrink-0 text-[10.5px] text-zinc-400">{lane.label}</span>
              <div className="flex h-2.5 flex-1 items-center gap-[2px] overflow-hidden rounded bg-zinc-100/80 px-1">
                {allRows.map((r) => {
                  const active = r.lane === lane.key;
                  const cls = !active
                    ? "bg-transparent"
                    : r.isError
                      ? "bg-rose-500"
                      : lane.barCls;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      title={`${r.badge}: ${r.summary}`}
                      onClick={() => setExpandedId(expandedId === r.id ? null : r.id)}
                      className={`h-2 flex-1 min-w-[3px] max-w-[28px] rounded-[2px] transition-opacity ${cls} ${
                        active ? "hover:opacity-75 cursor-pointer" : "pointer-events-none"
                      }`}
                    />
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Structured Trace Rows */}
      <div
        tabIndex={0}
        onKeyDown={handleListKeyDown}
        className="flex-1 overflow-y-auto px-5 py-3 outline-none"
      >
        {visibleRows.length === 0 ? (
          <div className="py-16 text-center text-[13px] text-zinc-400">没有匹配的轨迹步骤</div>
        ) : (
          <div className="divide-y divide-zinc-100">
            {visibleRows.map((row) => {
              const isExp = expandedId === row.id;
              const durRatio =
                maxStepMs > 0 && row.durationMs ? Math.max(4, Math.round((row.durationMs / maxStepMs) * 100)) : 0;
              const badgeTone = row.isError
                ? "danger"
                : row.lane === "input"
                  ? "brand"
                  : row.lane === "tool"
                    ? "info"
                    : "neutral";
              return (
                <div key={row.id} className="py-1">
                  <button
                    type="button"
                    onClick={() => setExpandedId(isExp ? null : row.id)}
                    className={`flex w-full items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-left transition-colors cursor-pointer ${
                      isExp ? "bg-[var(--dc-active)]" : "hover:bg-[var(--dc-hover)]"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Badge tone={badgeTone} className="w-11 justify-center">
                        {row.badge}
                      </Badge>
                      <span className="truncate font-mono text-[12.5px] text-[var(--dc-text)]">{row.summary}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {durRatio > 0 && (
                        <span
                          aria-hidden="true"
                          className="hidden h-1.5 w-14 overflow-hidden rounded-full bg-[var(--dc-surface-2)] sm:inline-block"
                        >
                          <span
                            className={`block h-full rounded-full ${
                              row.isError ? "bg-[var(--dc-er)]" : "bg-[var(--dc-brand)]"
                            }`}
                            style={{ width: `${durRatio}%` }}
                          />
                        </span>
                      )}
                      <span className="w-12 text-right font-mono text-[11.5px] text-[var(--dc-muted)] tabular-nums">
                        {fmtDur(row.durationMs)}
                      </span>
                    </div>
                  </button>

                  {isExp && (
                    <div className="ml-12 mt-1 mb-2 space-y-2 rounded-xl border border-zinc-200/80 bg-[#FAFAFA] p-3 text-[12px]">
                      {row.argsJson && (
                        <div>
                          <div className="mb-1 text-[11px] font-medium text-zinc-400">参数</div>
                          <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-white p-2 font-mono text-[11.5px] text-zinc-700 border border-zinc-200/70">
                            {row.argsJson}
                          </pre>
                        </div>
                      )}
                      {row.diff ? (
                        <DiffView diff={row.diff} maxLines={120} />
                      ) : row.detail ? (
                        <div>
                          <div className="mb-1 text-[11px] font-medium text-zinc-400">
                            {row.lane === "tool" ? "输出" : "完整内容"}
                          </div>
                          <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-white p-2 font-mono text-[11.5px] text-zinc-700 border border-zinc-200/70">
                            {row.detail}
                          </pre>
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
