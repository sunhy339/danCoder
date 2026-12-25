import React, { memo, useMemo, useState } from "react";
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
  computeToolErrorSeverity,
  fmtDuration,
  formatCompactTokens,
  formatSubagentDisplayName,
  formatSubagentRoleLabel,
  formatSubagentStep,
  parseSubagentReport,
  type ActivityTimelineItem,
} from "../../lib/activityModel";
import { unwrapDeferredToolItem } from "../../lib/activitySubagentFormat";
import type { AppState, TimelineItem } from "../../types";
import { disclosureMemory } from "../../lib/virtualHeightCache";

type ToolTimelineItem = Extract<TimelineItem, { kind: "tool" }>;
type LiveSubagent = NonNullable<AppState["subagents"]>[number];

export function isSubagentDispatchTool(item: ActivityTimelineItem): item is ToolTimelineItem {
  if (item.kind !== "tool") return false;
  const eff = (unwrapDeferredToolItem(item)?.toolName ?? item.toolName).toLowerCase();
  return eff === "delegate_subagent" || eff === "spawn_subagent" || eff === "check_subagent";
}

interface SubagentCardEntry {
  key: string;
  primaryItem: ToolTimelineItem;
  primaryIdx: number;
  effToolName: string;
  agentId: string;
  title: string;
  tag: string;
  subtitle: string;
  status: "running" | "completed" | "aborted" | "error";
  durationMs: number;
  traceCount?: number;
  tokens?: number;
  liveMatch?: LiveSubagent;
}

function extractAgentId(item: ToolTimelineItem, parsedId?: string): string {
  if (parsedId) return parsedId;
  const args = item.args ?? {};
  for (const k of ["agent_id", "agentId", "name", "id"]) {
    const v = args[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  const out = item.output ?? "";
  const m =
    /agent_id["']?\s*[:=]\s*["']?([a-zA-Z0-9_.-]+)/i.exec(out) ||
    /\(#([a-zA-Z0-9_.-]+)\)/.exec(out);
  return m?.[1]?.trim() ?? "";
}

function extractOneLineSummary(raw?: string): string {
  if (!raw) return "";
  const lines = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/^#+\s*/, "").replace(/^[-*]\s*/, "").replace(/\*\*/g, "").trim())
    .filter((l) => l && !l.startsWith("```") && !l.startsWith("[Subagent"));
  return lines[0] ?? "";
}

function buildSubagentEntries(
  items: readonly ActivityTimelineItem[],
  subagents?: AppState["subagents"],
): { entries: SubagentCardEntry[]; hasDelegate: boolean } {
  const byAgent = new Map<string, SubagentCardEntry>();
  const ordered: SubagentCardEntry[] = [];
  let hasDelegate = false;

  for (let i = 0; i < items.length; i += 1) {
    const raw = items[i];
    if (!isSubagentDispatchTool(raw)) continue;
    const item = unwrapDeferredToolItem(raw) ?? raw;
    const effToolName = item.toolName.toLowerCase();
    if (effToolName === "delegate_subagent" || effToolName === "spawn_subagent") {
      hasDelegate = true;
    }

    const parsed = parseSubagentReport(item.output);
    const agentId = extractAgentId(item, parsed?.agentId);
    const liveMatch = agentId
      ? subagents?.find((s) => s.id === agentId || s.id.toLowerCase() === agentId.toLowerCase())
      : undefined;

    const rawRole =
      parsed?.role ||
      (typeof item.args?.role === "string" ? item.args.role : "") ||
      liveMatch?.role ||
      "";
    const rawTask =
      (typeof item.args?.task === "string" ? item.args.task : "") ||
      (typeof item.args?.prompt === "string" ? item.args.prompt : "") ||
      liveMatch?.task ||
      "";

    const roleLabel = formatSubagentRoleLabel(rawRole);
    const displayName = formatSubagentDisplayName(rawRole, rawTask, agentId);
    const title =
      agentId && rawRole && displayName.toLowerCase() !== roleLabel.toLowerCase()
        ? `${roleLabel} · ${displayName}`
        : displayName || roleLabel || "子代理";

    const tag =
      parsed?.model ||
      (rawRole && rawRole.toLowerCase() !== title.toLowerCase() ? rawRole : "") ||
      (agentId ? `#${agentId}` : "");

    const liveStatus = liveMatch?.status?.toLowerCase();
    let status: SubagentCardEntry["status"] = "completed";
    if (item.status === "running" || liveStatus === "running" || liveStatus === "queued") {
      status = "running";
    } else if (parsed?.status === "aborted" || liveStatus === "aborted" || liveStatus === "stopped") {
      status = "aborted";
    } else if (
      parsed?.status === "error" ||
      liveStatus === "error" ||
      liveStatus === "failed" ||
      (item.status === "error" && computeToolErrorSeverity(items, i) === "blocking")
    ) {
      status = "error";
    }

    const liveStep = formatSubagentStep(liveMatch?.lastStep);
    const reportLine = extractOneLineSummary(parsed?.body ?? (item.output && !item.output.startsWith("{") ? item.output : ""));
    const taskLine = rawTask.replace(/\s+/g, " ").trim();
    const subtitle =
      status === "running"
        ? liveStep || taskLine || "正在执行委派任务..."
        : reportLine || liveStep || taskLine || "任务执行完成";

    const liveDurationMs =
      liveMatch && liveMatch.startedAt
        ? Math.max(0, (liveMatch.finishedAt ?? Date.now()) - liveMatch.startedAt)
        : 0;
    const durationMs = Math.max(item.durationMs ?? 0, liveDurationMs);
    const traceCount = liveMatch?.traceCount;
    const tokens = parsed?.tokens ?? liveMatch?.tokens;

    const dedupeKey = agentId ? `agent:${agentId.toLowerCase()}` : `item:${item.id}`;
    const existing = byAgent.get(dedupeKey);
    if (existing) {
      existing.primaryItem = item;
      existing.primaryIdx = i;
      existing.status = status;
      existing.durationMs = Math.max(existing.durationMs, durationMs);
      if (subtitle) existing.subtitle = subtitle;
      if (tag && !existing.tag) existing.tag = tag;
      if (typeof traceCount === "number" && traceCount > 0) existing.traceCount = traceCount;
      if (typeof tokens === "number" && tokens > 0) existing.tokens = tokens;
      if (liveMatch) existing.liveMatch = liveMatch;
    } else {
      const entry: SubagentCardEntry = {
        key: dedupeKey,
        primaryItem: item,
        primaryIdx: i,
        effToolName,
        agentId,
        title,
        tag,
        subtitle,
        status,
        durationMs,
        traceCount,
        tokens,
        liveMatch,
      };
      byAgent.set(dedupeKey, entry);
      ordered.push(entry);
    }
  }

  return { entries: ordered, hasDelegate };
}

interface SubagentDispatchGroupProps {
  groupId: string;
  items: ActivityTimelineItem[];
  subagents?: AppState["subagents"];
  onOpenSubagent?: (id: string) => void;
}

export const SubagentDispatchGroup: React.FC<SubagentDispatchGroupProps> = memo(
  ({ groupId, items, subagents, onOpenSubagent }) => {
    const { entries, hasDelegate } = useMemo(
      () => buildSubagentEntries(items, subagents),
      [items, subagents],
    );

    const memKey = `subgrp:${groupId}`;
    const savedOpen = disclosureMemory.get(memKey);
    const [groupOpen, setGroupOpen] = useState(savedOpen !== undefined ? savedOpen : true);
    const [openResultKeys, setOpenResultKeys] = useState<Record<string, boolean>>({});

    if (entries.length === 0) return null;

    const anyRunning = entries.some((e) => e.status === "running");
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
      setOpenResultKeys((prev) => ({ ...prev, [key]: !prev[key] }));
    };

    const headerLabel = hasDelegate
      ? `派遣了 ${entries.length} 个子代理`
      : `等待 ${entries.length} 个子代理`;

    const headerPill = anyRunning
      ? {
          cls: "bg-sky-500/10 text-sky-600 dark:text-sky-400",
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
                  ? "bg-sky-500/10 text-sky-600 dark:text-sky-400"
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
              const durStr = entry.status === "running" && entry.durationMs === 0
                ? "运行中"
                : fmtDuration(entry.durationMs);
              if (durStr) metaParts.push(durStr);

              const severity = computeToolErrorSeverity(items, entry.primaryIdx);

              return (
                <div key={entry.key} className="px-3.5 py-2.5">
                  <div className="flex items-center justify-between gap-3">
                    {/* Left: Soft square icon badge + two-line title/summary */}
                    <div
                      onClick={() => toggleResult(entry.key)}
                      className="flex min-w-0 flex-1 items-center gap-3 cursor-pointer"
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
                              args={resolved.args || {}}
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
