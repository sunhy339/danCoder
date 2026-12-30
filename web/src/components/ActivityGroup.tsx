import React, { memo, useEffect, useMemo, useState } from "react";
import {
  BookmarkCheck,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Columns2,
  FileCode2,
  FilePenLine,
  FileText,
  Globe,
  ListChecks,
  Loader2,
  Search,
  Terminal,
  Wrench,
} from "lucide-react";
import { DiffView } from "./MarkdownView";
import { ToolDetail } from "./chat/ToolDetail";
import { DeferredOutput } from "./chat/DeferredOutput";
import { GenericToolCard, ShellToolCard, ThinkingProse } from "./chat/ActivityToolCards";
import { SubagentReportCard } from "./chat/SubagentReportCard";
import { isSubagentDispatchTool, SubagentDispatchGroup } from "./chat/SubagentDispatchGroup";
import {
  buildGroupSummary,
  computeToolErrorSeverity,
  countDiffLines,
  describeTool,
  fmtDuration,
  formatSubagentDisplayName,
  formatSubagentStep,
  parseSubagentReport,
  type ActivityTimelineItem,
  type ToolCategory,
} from "../lib/activityModel";
import type { AppState } from "../types";
import { disclosureMemory } from "../lib/virtualHeightCache";

export type { ActivityTimelineItem };

interface ActivityGroupProps {
  groupId?: string;
  items: ActivityTimelineItem[];
  defaultExpanded?: boolean;
  pendingApprovalCallIds?: Set<string>;
  subagents?: AppState["subagents"];
  sessionBusy?: boolean;
  onOpenDiffTab?: (relPath: string) => void;
  onOpenFileTab?: (relPath: string) => void;
  onOpenSubagent?: (id: string) => void;
}

const CategoryIcon: React.FC<{ category: ToolCategory; running?: boolean }> = ({ category, running }) => {
  if (running) return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--dc-brand)]" />;
  const cls = "h-3.5 w-3.5 shrink-0 text-[var(--dc-subtle)]";
  switch (category) {
    case "edit":
      return <FilePenLine className={cls} />;
    case "shell":
      return <Terminal className={cls} />;
    case "read":
      return <FileText className={cls} />;
    case "search":
      return <Search className={cls} />;
    case "memory":
      return <BookmarkCheck className="h-3.5 w-3.5 shrink-0 text-[var(--dc-ok)]" />;
    case "plan":
      return <ListChecks className={cls} />;
    case "web":
      return <Globe className={cls} />;
    case "subagent":
      return <Bot className={cls} />;
    default:
      return <Wrench className={cls} />;
  }
};

export const ActivityGroup: React.FC<ActivityGroupProps> = memo(({
  groupId,
  items,
  defaultExpanded = false,
  pendingApprovalCallIds,
  subagents,
  sessionBusy,
  onOpenDiffTab,
  onOpenFileTab,
  onOpenSubagent,
}) => {
  const { regularItems, subagentItems } = useMemo(() => {
    const regular: ActivityTimelineItem[] = [];
    const sub: ActivityTimelineItem[] = [];
    for (const it of items) {
      if (isSubagentDispatchTool(it)) sub.push(it);
      else regular.push(it);
    }
    return { regularItems: regular, subagentItems: sub };
  }, [items]);

  const effectiveGroupId = groupId || (items[0] ? `grp-${items[0].id}` : "");
  const rememberedGroupOpen = effectiveGroupId ? disclosureMemory.get(`grp:${effectiveGroupId}`) : undefined;
  const { title, totalMs, running, hasBlockingError } = useMemo(
    () => buildGroupSummary(regularItems),
    [regularItems],
  );
  const hasWaitingApproval = regularItems.some(
    (it) => it.kind === "tool" && it.status === "running" && Boolean(pendingApprovalCallIds?.has(it.callId)),
  );
  const hasActivelyRunning = regularItems.some(
    (it) =>
      (it.kind === "thinking" && Boolean(it.streaming)) ||
      (it.kind === "tool" && it.status === "running" && !pendingApprovalCallIds?.has(it.callId)),
  );
  const [groupOpen, setGroupOpen] = useState(
    rememberedGroupOpen !== undefined ? rememberedGroupOpen : defaultExpanded || running,
  );
  const [openRowIds, setOpenRowIds] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    for (const it of regularItems) {
      const saved = disclosureMemory.get(`row:${it.id}`);
      if (saved !== undefined) initial[it.id] = saved;
    }
    return initial;
  });
  const wasRunningRef = React.useRef(running);
  const userToggledRef = React.useRef(rememberedGroupOpen !== undefined);

  useEffect(() => {
    if (defaultExpanded) {
      setGroupOpen(true);
      const allOpen: Record<string, boolean> = {};
      for (const it of regularItems) allOpen[it.id] = true;
      setOpenRowIds(allOpen);
    } else if (!running && !userToggledRef.current) {
      setGroupOpen(false);
    }
  }, [defaultExpanded, running, regularItems]);

  useEffect(() => {
    if (running) {
      wasRunningRef.current = true;
      if (!userToggledRef.current) setGroupOpen(true);
    } else if (wasRunningRef.current && !defaultExpanded) {
      wasRunningRef.current = false;
      if (!userToggledRef.current) setGroupOpen(false);
    }
  }, [running, defaultExpanded]);

  const toggleGroup = () => {
    userToggledRef.current = true;
    setGroupOpen((o) => {
      const next = !o;
      if (effectiveGroupId) disclosureMemory.set(`grp:${effectiveGroupId}`, next);
      return next;
    });
  };

  const toggleRow = (id: string) => {
    setOpenRowIds((prev) => {
      const nextVal = !prev[id];
      disclosureMemory.set(`row:${id}`, nextVal);
      return { ...prev, [id]: nextVal };
    });
  };

  const durationText = fmtDuration(totalMs);

  // Pure subagent dispatch group: render directly as sleek dispatch card(s)
  if (regularItems.length === 0 && subagentItems.length > 0) {
    return (
      <SubagentDispatchGroup
        groupId={effectiveGroupId}
        items={subagentItems}
        subagents={subagents}
        sessionBusy={sessionBusy}
        onOpenSubagent={onOpenSubagent}
      />
    );
  }

  // Single standalone thinking block: calm cc-haha inline disclosure
  if (regularItems.length === 1 && regularItems[0].kind === "thinking") {
    const only = regularItems[0];
    return (
      <>
        <div className="my-1.5">
          <button
            onClick={toggleGroup}
            className="group inline-flex items-center gap-1 py-0.5 text-[12.5px] text-[var(--dc-muted)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
          >
            {only.streaming && <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--dc-brand)]" />}
            <span>{only.streaming ? "思考中..." : "已思考"}</span>
            {durationText && <span className="ml-0.5 font-mono text-[11.5px] tabular-nums text-[var(--dc-subtle)]">{durationText}</span>}
            {groupOpen ? (
              <ChevronDown className="h-3.5 w-3.5 text-[var(--dc-subtle)] group-hover:text-[var(--dc-text-2)]" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 text-[var(--dc-subtle)] group-hover:text-[var(--dc-text-2)]" />
            )}
          </button>
          {groupOpen && (
            <div className="mt-2 ml-0.5 border-l-2 border-[var(--dc-border)] pl-3.5">
              <ThinkingProse raw={only.text} />
            </div>
          )}
        </div>
        {subagentItems.length > 0 && (
          <SubagentDispatchGroup
            groupId={effectiveGroupId}
            items={subagentItems}
            subagents={subagents}
            sessionBusy={sessionBusy}
            onOpenSubagent={onOpenSubagent}
          />
        )}
      </>
    );
  }

  return (
    <>
    <div className="my-1.5">
      {/* Calm cc-haha Group Summary Header */}
      <button
        onClick={toggleGroup}
        className="group inline-flex items-center gap-1.5 rounded-md py-1 text-[12.5px] text-[var(--dc-muted)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
      >
        {hasActivelyRunning ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--dc-brand)]" />
        ) : hasWaitingApproval ? (
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--dc-wn)]" />
        ) : hasBlockingError ? (
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--dc-er)]" />
        ) : null}
        <span>{title}</span>
        {durationText && <span className="font-mono text-[11.5px] tabular-nums text-[var(--dc-subtle)]">{durationText}</span>}
        {groupOpen ? (
          <ChevronDown className="h-3.5 w-3.5 text-[var(--dc-subtle)] group-hover:text-[var(--dc-text-2)]" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 text-[var(--dc-subtle)] group-hover:text-[var(--dc-text-2)]" />
        )}
      </button>

      {/* Expanded Step List — Whisper-thin vertical hairline aligned dead-center through icon column (cc-haha style) */}
      {groupOpen && (
        <div className="relative mt-1 space-y-0.5 pl-6 before:pointer-events-none before:absolute before:left-[9px] before:top-3 before:bottom-3 before:w-px before:bg-[var(--dc-border)]">
          {regularItems.map((item, itemIdx) => {
            const isRowOpen = Boolean(openRowIds[item.id]);

            if (item.kind === "thinking") {
              return (
                <div key={item.id} className="relative py-0.5">
                  <span className="pointer-events-none absolute -left-[22px] top-[7px] flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--dc-bg)]">
                    {item.streaming ? (
                      <Loader2 className="h-3 w-3 animate-spin text-[var(--dc-brand)]" />
                    ) : (
                      <span className="h-[7px] w-[7px] rounded-full border border-[var(--dc-border-strong)] bg-[var(--dc-bg)]" />
                    )}
                  </span>
                  <button
                    onClick={() => toggleRow(item.id)}
                    className="group inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12.5px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
                  >
                    <span>{item.streaming ? "思考中..." : "已思考"}</span>
                    {isRowOpen ? (
                      <ChevronDown className="h-3 w-3 text-[var(--dc-subtle)]" />
                    ) : (
                      <ChevronRight className="h-3 w-3 text-[var(--dc-subtle)]" />
                    )}
                    {item.durationMs ? (
                      <span className="ml-1 font-mono text-[11px] tabular-nums text-[var(--dc-subtle)]">
                        {fmtDuration(item.durationMs)}
                      </span>
                    ) : null}
                  </button>
                  {isRowOpen && (
                    <div className="mt-1.5 mb-2 ml-1.5 border-l-2 border-[var(--dc-border)] pl-3.5">
                      <ThinkingProse raw={item.text} />
                    </div>
                  )}
                </div>
              );
            }

            const info = describeTool(item);
            const severity = computeToolErrorSeverity(regularItems, itemIdx);
            const diffStats = item.diffStats ?? countDiffLines(item.diff);
            const isAwaitingApproval =
              item.status === "running" && Boolean(pendingApprovalCallIds?.has(item.callId));
            const dur = isAwaitingApproval
              ? "等待确认"
              : item.status === "running"
                ? "运行中"
                : fmtDuration(item.durationMs ?? 0);

            const durTone =
              severity === "recovered"
                ? "text-[var(--dc-wn)]"
                : isAwaitingApproval
                  ? "text-[var(--dc-wn)] font-sans font-medium"
                  : item.status === "running"
                    ? "text-[var(--dc-brand)]"
                    : "text-[var(--dc-subtle)]";

            return (
              <div key={item.id} className="relative">
                <span className="pointer-events-none absolute -left-[23px] top-[5px] flex h-4 w-4 items-center justify-center rounded-full bg-[var(--dc-bg)]">
                  {isAwaitingApproval ? (
                    <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--dc-wn)]" />
                  ) : (
                    <CategoryIcon category={info.category} running={item.status === "running"} />
                  )}
                </span>
                <div
                  onClick={() => toggleRow(item.id)}
                  className="group flex w-full items-center justify-between gap-3 rounded-md px-2 py-1 text-[12.5px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] transition-colors cursor-pointer"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {info.verb && info.target ? (
                      <span className={`truncate ${severity === "recovered" ? "text-[var(--dc-muted)]" : "text-[var(--dc-text-2)]"}`}>
                        <span>{info.verb}</span>
                        <span className="ml-1.5 font-mono text-[12px] text-[var(--dc-text)]">{info.target}</span>
                      </span>
                    ) : (
                      <span className={`truncate ${severity === "recovered" ? "text-[var(--dc-muted)]" : "text-[var(--dc-text)]"}`}>
                        {info.label}
                      </span>
                    )}
                    {severity === "recovered" && (
                      <span className="shrink-0 rounded bg-[var(--dc-wn-soft)] px-1.5 py-0.5 text-[10.5px] text-[var(--dc-wn-ink)]">
                        已恢复
                      </span>
                    )}
                    {severity === "blocking" && info.metaRight !== "已中止" && (
                      <span className="shrink-0 rounded bg-[var(--dc-er-soft)] px-1.5 py-0.5 text-[10.5px] text-[var(--dc-er-ink)]">
                        失败
                      </span>
                    )}
                    {info.metaRight === "已中止" && (
                      <span className="shrink-0 rounded bg-[var(--dc-wn-soft)] px-1.5 py-0.5 text-[10.5px] text-[var(--dc-wn-ink)]">
                        已中止
                      </span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-2.5 text-[11.5px]">
                    {diffStats && (
                      <span className="inline-flex min-w-[64px] justify-end gap-1.5 font-mono tabular-nums">
                        <span className="text-[var(--dc-ok)]">+{diffStats.added}</span>
                        <span className="text-[var(--dc-er)]">-{diffStats.removed}</span>
                      </span>
                    )}
                    {info.filePath && info.category === "edit" && onOpenDiffTab && (
                      <button
                        title="在右侧工作台查看 Diff"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenDiffTab(info.filePath!);
                        }}
                        className="rounded p-0.5 text-[var(--dc-subtle)] opacity-0 group-hover:opacity-100 hover:bg-[var(--dc-active)] hover:text-[var(--dc-text)] cursor-pointer"
                      >
                        <Columns2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {info.filePath && info.category === "read" && onOpenFileTab && (
                      <button
                        title="在右侧工作台打开文件"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenFileTab(info.filePath!);
                        }}
                        className="rounded p-0.5 text-[var(--dc-subtle)] opacity-0 group-hover:opacity-100 hover:bg-[var(--dc-active)] hover:text-[var(--dc-text)] cursor-pointer"
                      >
                        <FileCode2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {info.metaRight && info.metaRight !== "已中止" && (
                      <span className="min-w-[52px] text-right tabular-nums text-[var(--dc-muted)]">
                        {info.metaRight}
                      </span>
                    )}
                    {dur && info.category !== "plan" && (
                      <span className={`min-w-[44px] text-right font-mono tabular-nums ${durTone}`}>
                        {dur}
                      </span>
                    )}
                    {isRowOpen ? (
                      <ChevronDown className="h-3.5 w-3.5 text-[var(--dc-subtle)]" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 text-[var(--dc-subtle)]" />
                    )}
                  </div>
                </div>

                {isRowOpen && (
                  <div className="mt-1.5 mb-2.5 ml-1">
                    <ToolDetail item={item} key={item.detailUrl}>
                      {(resolved) =>
                        resolved.diff ? (
                          <DeferredOutput text={resolved.diff} diff>
                            <DiffView diff={resolved.diff} filePath={info.filePath} maxLines={Infinity} />
                          </DeferredOutput>
                        ) : info.category === "plan" && Array.isArray(resolved.args?.steps) ? (
                          <div className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-code-bg)] px-3.5 py-2.5 space-y-1.5">
                            {(resolved.args.steps as Array<{ id?: string; title?: string; status?: string }>).map((st, sIdx) => (
                              <div key={st.id || sIdx} className="flex items-start gap-2 text-[12.5px]">
                                {st.status === "done" ? (
                                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--dc-ok)]" />
                                ) : st.status === "in_progress" ? (
                                  running ? (
                                    <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[var(--dc-brand)]" />
                                  ) : (
                                    <span className="mt-1.5 ml-0.5 h-2.5 w-2.5 shrink-0 rounded-full bg-[var(--dc-brand)] ring-2 ring-[var(--dc-brand-soft)]" />
                                  )
                                ) : (
                                  <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--dc-border-strong)]" />
                                )}
                                <span className={st.status === "done" ? "text-[var(--dc-subtle)] line-through" : "text-[var(--dc-text-2)]"}>
                                  {st.title || String(st)}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : info.category === "shell" ? (
                          <ShellToolCard
                            command={
                              (typeof resolved.args?.command === "string" && resolved.args.command) ||
                              (typeof resolved.args?.cmd === "string" && resolved.args.cmd) ||
                              ""
                            }
                            output={resolved.output || ""}
                            isError={resolved.status === "error"}
                            severity={severity}
                            running={resolved.status === "running"}
                            durationMs={resolved.durationMs}
                            args={resolved.args || {}}
                          />
                        ) : resolved.status === "running" && !resolved.output ? (
                          <div className="flex items-center gap-2 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-code-bg)] px-3.5 py-2 text-[12px] text-[var(--dc-muted)]">
                            <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0 text-[var(--dc-brand)]" />
                            <span className="truncate">
                              {info.category === "subagent"
                                ? (() => {
                                    const targetId = typeof resolved.args?.agent_id === "string" ? resolved.args.agent_id : "";
                                    const matched =
                                      (targetId && subagents?.find((s) => s.id === targetId)) ||
                                      subagents?.find((s) => s.status === "running");
                                    if (!matched) {
                                      return "子代理正在执行任务中，可在顶部「团队」面板查看进度...";
                                    }
                                    const subTitle = formatSubagentDisplayName(matched.role, matched.task, matched.id);
                                    const stepInfo =
                                      typeof matched.traceCount === "number" && matched.traceCount > 0
                                        ? `第 ${matched.traceCount} 步`
                                        : "运行中";
                                    const stepText = formatSubagentStep(matched.lastStep);
                                    return stepText
                                      ? `子代理「${subTitle}」${stepInfo} · ${stepText}`
                                      : `子代理「${subTitle}」${stepInfo}...`;
                                  })()
                                : "正在执行中..."}
                            </span>
                          </div>
                        ) : info.category === "subagent" &&
                          (resolved.toolName === "delegate_subagent" ||
                            resolved.toolName === "spawn_subagent" ||
                            Boolean(parseSubagentReport(resolved.output))) ? (
                          <SubagentReportCard
                            output={resolved.output || ""}
                            isError={resolved.status === "error"}
                            severity={severity}
                            durationMs={resolved.durationMs}
                            args={resolved.args || {}}
                          />
                        ) : (
                          <GenericToolCard
                            category={info.category}
                            output={resolved.output || ""}
                            isError={resolved.status === "error"}
                            severity={severity}
                            args={resolved.args || {}}
                            filePath={info.filePath}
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
    {subagentItems.length > 0 && (
      <SubagentDispatchGroup
        groupId={effectiveGroupId}
        items={subagentItems}
        subagents={subagents}
        sessionBusy={sessionBusy}
        onOpenSubagent={onOpenSubagent}
      />
    )}
    </>
  );
});
ActivityGroup.displayName = "ActivityGroup";
