import React, { memo, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  XCircle,
} from "lucide-react";
import { ToolDetail } from "./ToolDetail";
import { SubagentReportCard } from "./SubagentReportCard";
import {
  fmtDuration,
  formatCompactTokens,
  type ActivityTimelineItem,
} from "../../lib/activityModel";
import {
  buildSubagentEntries,
  isSubagentDispatchTool,
} from "../../lib/subagentDispatchModel";
import type { AppState } from "../../types";
import { disclosureMemory } from "../../lib/virtualHeightCache";

export { isSubagentDispatchTool };

interface SubagentDispatchGroupProps {
  groupId: string;
  items: ActivityTimelineItem[];
  subagents?: AppState["subagents"];
  sessionBusy?: boolean;
  onOpenSubagent?: (id: string) => void;
}

export const SubagentDispatchGroup: React.FC<SubagentDispatchGroupProps> = memo(
  ({ groupId, items, subagents, sessionBusy, onOpenSubagent }) => {
    const [nowMs, setNowMs] = useState(() => Date.now());
    const { entries, hasDelegate } = useMemo(
      () => buildSubagentEntries(items, subagents, nowMs, { sessionBusy }),
      [items, subagents, nowMs, sessionBusy],
    );

    const memKey = `subgrp:${groupId}`;
    const savedOpen = disclosureMemory.get(memKey);
    const [groupOpen, setGroupOpen] = useState(savedOpen !== undefined ? savedOpen : true);
    const [openResultKeys, setOpenResultKeys] = useState<Record<string, boolean>>(() => {
      const initial: Record<string, boolean> = {};
      for (const entry of entries) {
        const saved = disclosureMemory.get(`subres:${groupId}:${entry.key}`);
        if (saved !== undefined) initial[entry.key] = saved;
      }
      return initial;
    });

    const anyRunning = entries.some((e) => e.status === "running");

    useEffect(() => {
      if (!anyRunning) return;
      const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
      return () => window.clearInterval(timer);
    }, [anyRunning]);

    if (entries.length === 0) return null;

    const anyError = entries.some((e) => e.status === "error");
    const anyAborted = entries.some((e) => e.status === "aborted");

    const toggleGroup = () => {
      setGroupOpen((prev) => {
        const next = !prev;
        disclosureMemory.set(memKey, next);
        return next;
      });
    };

    const toggleResult = (key: string) => {
      setOpenResultKeys((prev) => {
        const nextVal = !prev[key];
        disclosureMemory.set(`subres:${groupId}:${key}`, nextVal);
        return { ...prev, [key]: nextVal };
      });
    };

    const headerLabel = hasDelegate
      ? `派遣了 ${entries.length} 个子代理`
      : `等待 ${entries.length} 个子代理`;

    const headerPill = anyRunning
      ? {
          cls: "bg-[var(--dc-info-soft)] text-[var(--dc-info-ink)]",
          icon: <Loader2 className="h-3 w-3 animate-spin" />,
          text: "进行中",
        }
      : anyError
        ? {
            cls: "bg-[var(--dc-er-soft)] text-[var(--dc-er-ink)]",
            icon: <XCircle className="h-3 w-3" />,
            text: "失败",
          }
        : anyAborted
          ? {
              cls: "bg-[var(--dc-wn-soft)] text-[var(--dc-wn-ink)]",
              icon: <AlertTriangle className="h-3 w-3" />,
              text: "已中止",
            }
          : {
              cls: "bg-[var(--dc-ok-soft)] text-[var(--dc-ok-ink)]",
              icon: <Check className="h-3 w-3" />,
              text: "完成",
            };

    return (
      <div className="my-2">
        {/* Clean collapsible header matching modern agent dispatch style */}
        <button
          type="button"
          onClick={toggleGroup}
          className="group inline-flex items-center gap-2 rounded-md py-0.5 text-[12.5px] text-[var(--dc-muted)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
        >
          <Bot className="h-3.5 w-3.5 shrink-0 text-[var(--dc-subtle)]" />
          <span>{headerLabel}</span>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${headerPill.cls}`}
          >
            {headerPill.icon}
            <span>{headerPill.text}</span>
          </span>
          {groupOpen ? (
            <ChevronDown className="h-3.5 w-3.5 text-[var(--dc-subtle)] group-hover:text-[var(--dc-text-2)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-[var(--dc-subtle)] group-hover:text-[var(--dc-text-2)]" />
          )}
        </button>

        {groupOpen && (
          <div className="mt-1.5 overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] divide-y divide-[var(--dc-border)]">
            {entries.map((entry) => {
              const isResultOpen = Boolean(openResultKeys[entry.key]);
              const badgeStyle =
                entry.status === "running"
                  ? "bg-[var(--dc-info-soft)] text-[var(--dc-info)]"
                  : entry.status === "error"
                    ? "bg-[var(--dc-er-soft)] text-[var(--dc-er)]"
                    : entry.status === "aborted"
                      ? "bg-[var(--dc-wn-soft)] text-[var(--dc-wn)]"
                      : "bg-[var(--dc-ok-soft)] text-[var(--dc-ok)]";

              const metaParts: string[] = [];
              if (typeof entry.traceCount === "number" && entry.traceCount > 0) {
                metaParts.push(`${entry.traceCount} 次调用`);
              } else if (entry.tokens && entry.tokens > 0) {
                metaParts.push(`${formatCompactTokens(entry.tokens)} tokens`);
              }
              const durStr =
                entry.status === "running" && entry.durationMs === 0
                  ? "运行中"
                  : fmtDuration(entry.durationMs);
              if (durStr) metaParts.push(durStr);

              const severity = entry.status === "error" ? "blocking" : "none";

              return (
                <div key={entry.key} className="px-3.5 py-2.5">
                  <div className="flex items-center justify-between gap-3">
                    {/* Left: Soft square icon badge + two-line title/summary */}
                    <div
                      role="button"
                      tabIndex={0}
                      aria-expanded={isResultOpen}
                      onClick={() => toggleResult(entry.key)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          toggleResult(entry.key);
                        }
                      }}
                      className="flex min-w-0 flex-1 items-center gap-3 rounded-lg cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--dc-brand-border)]"
                    >
                      <div
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${badgeStyle}`}
                      >
                        {entry.status === "running" ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Bot className="h-4 w-4" />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="truncate text-[13px] font-semibold text-[var(--dc-text)]">
                            {entry.title}
                          </span>
                          {entry.tag && (
                            <span className="shrink-0 font-mono text-[11.5px] text-[var(--dc-subtle)]">
                              {entry.tag}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate text-[12px] text-[var(--dc-muted)]">
                          {entry.subtitle}
                        </div>
                      </div>
                    </div>

                    {/* Right: Stats + 查看结果 pill + 打开运行记录 + chevron */}
                    <div className="flex shrink-0 items-center gap-2">
                      {metaParts.length > 0 && (
                        <span className="hidden sm:inline font-mono text-[11.5px] tabular-nums text-[var(--dc-muted)]">
                          {metaParts.join(" · ")}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => toggleResult(entry.key)}
                        className={`rounded-md border px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer ${
                          isResultOpen
                            ? "border-[var(--dc-border-strong)] bg-[var(--dc-active)] text-[var(--dc-text)]"
                            : "border-[var(--dc-border)] bg-[var(--dc-bg)] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
                        }`}
                      >
                        {isResultOpen ? "收起结果" : "查看结果"}
                      </button>
                      {entry.agentId && onOpenSubagent && (
                        <button
                          type="button"
                          onClick={() => onOpenSubagent(entry.agentId)}
                          className="rounded-md px-1.5 py-1 text-[11.5px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
                        >
                          打开运行记录
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => toggleResult(entry.key)}
                        aria-label={isResultOpen ? "收起详情" : "展开详情"}
                        className="rounded p-1 text-[var(--dc-subtle)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text-2)] transition-colors cursor-pointer"
                      >
                        {isResultOpen ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Expanded inline result */}
                  {isResultOpen && (
                    <div className="mt-2.5 border-t border-[var(--dc-border)] pt-2.5">
                      <ToolDetail item={entry.primaryItem} key={entry.primaryItem.detailUrl}>
                        {(resolved) =>
                          resolved.status === "running" && !resolved.output ? (
                            <div className="flex items-center gap-2 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-code-bg)] px-3 py-2 text-[12px] text-[var(--dc-muted)]">
                              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--dc-brand)]" />
                              <span className="truncate">{entry.subtitle}</span>
                            </div>
                          ) : (
                            <SubagentReportCard
                              output={resolved.output || ""}
                              isError={resolved.status === "error"}
                              severity={severity}
                              durationMs={entry.durationMs}
                              args={entry.delegateArgs ?? resolved.args ?? {}}
                              statusOverride={entry.status}
                            />
                          )
                        }
                      </ToolDetail>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  },
);
SubagentDispatchGroup.displayName = "SubagentDispatchGroup";
