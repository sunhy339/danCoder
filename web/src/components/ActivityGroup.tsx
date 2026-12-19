import React, { memo, useEffect, useMemo, useState } from "react";
import { numberedCodeLines, outputPreview } from "../lib/outputPreview";
import { ToolDetail } from './chat/ToolDetail';
import { DeferredOutput } from "./chat/DeferredOutput";
import {
  BookmarkCheck,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Columns2,
  Copy,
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
import { DiffView, JsonCodeCard } from "./MarkdownView";
import { hljs } from "../lib/hljsCore";
import {
  buildGroupSummary,
  computeToolErrorSeverity,
  countDiffLines,
  describeTool,
  detectShellLabel,
  fmtDuration,
  formatSubagentDisplayName,
  formatSubagentStep,
  parseShellOutput,
  type ActivityTimelineItem,
  type ToolCategory,
  type ToolErrorSeverity,
} from "../lib/activityModel";
import type { AppState } from "../types";
import { disclosureMemory } from "../lib/virtualHeightCache";

export type { ActivityTimelineItem };

function inferHljsLang(filePath?: string): string | undefined {
  if (!filePath) return undefined;
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    js: "javascript",
    jsx: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    json: "json",
    py: "python",
    css: "css",
    scss: "scss",
    html: "xml",
    htm: "xml",
    md: "markdown",
    sh: "bash",
    ps1: "powershell",
    yaml: "yaml",
    yml: "yaml",
    go: "go",
    rs: "rust",
  };
  return map[ext];
}

function highlightCodeLine(code: string, lang?: string): string {
  if (!lang || !code) return "";
  try {
    return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
  } catch {
    return "";
  }
}

const ShellToolCard: React.FC<{
  command: string;
  output: string;
  isError: boolean;
  severity: ToolErrorSeverity;
  running: boolean;
  durationMs?: number;
  args: Record<string, unknown>;
}> = ({ command, output, isError, severity, running, durationMs }) => {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const { cleanOutput, exitCode, note } = useMemo(() => parseShellOutput(output, isError), [output, isError]);
  const { preview, hiddenCount } = useMemo(() => outputPreview(cleanOutput, 10), [cleanOutput]);
  const isLong = hiddenCount > 0;
  const visibleOutput = expanded ? cleanOutput : preview;
  const shellLabel = detectShellLabel(command);

  const badgeTone = !isError
    ? exitCode === 0
      ? "bg-[var(--dc-ok-soft)] text-[var(--dc-ok-ink)]"
      : "bg-[var(--dc-surface)] text-[var(--dc-muted)]"
    : severity === "recovered"
      ? "bg-[var(--dc-wn-soft)] text-[var(--dc-wn-ink)]"
      : "bg-[var(--dc-er-soft)] text-[var(--dc-er-ink)]";

  return (
    <div className="overflow-hidden rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)]">
      <div className="flex items-center justify-between border-b border-[var(--dc-border)] px-3 py-1.5 text-[12px] text-[var(--dc-muted)]">
        <span className="inline-flex items-center gap-1.5 font-mono">
          <Terminal className="h-3.5 w-3.5 text-[var(--dc-subtle)]" />
          <span>{shellLabel}</span>
        </span>
        <div className="flex items-center gap-2">
          {!running && (
            <span className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-medium ${badgeTone}`}>
              退出码 {exitCode}
              {!isError && note ? ` · ${note}` : ""}
              {isError && severity === "recovered" ? " · 已恢复" : ""}
            </span>
          )}
          {durationMs ? <span className="font-mono text-[11px] text-[var(--dc-subtle)]">{fmtDuration(durationMs)}</span> : null}
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(cleanOutput || command);
              setCopied(true);
              setTimeout(() => setCopied(false), 1400);
            }}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            {copied ? <Check className="h-3 w-3 text-[var(--dc-ok)]" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? "已复制" : "复制"}</span>
          </button>
        </div>
      </div>
      <div className="bg-[var(--dc-surface)] px-3 py-2.5 font-mono text-[12px] leading-[1.6]">
        {command && (
          <div className="mb-2 flex items-start gap-1.5 text-[var(--dc-text)] whitespace-pre-wrap break-words">
            <span className="select-none font-semibold text-[var(--dc-subtle)]">$</span>
            <span className="min-w-0 flex-1">{command}</span>
          </div>
        )}
        {visibleOutput ? (
          <pre className="max-h-72 overflow-auto border-t border-[var(--dc-border)] pt-2 whitespace-pre-wrap break-words text-[var(--dc-text-2)]">
            {visibleOutput}
          </pre>
        ) : running ? (
          <div className="flex items-center gap-1.5 text-[var(--dc-brand)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>命令执行中...</span>
          </div>
        ) : (
          <div className="border-t border-[var(--dc-border)] pt-2 text-[var(--dc-subtle)]">(无输出)</div>
        )}
      </div>
      {isLong && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="w-full border-t border-[var(--dc-border)] bg-[var(--dc-surface-2)] py-1.5 text-center text-[12px] font-medium text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
        >
          {expanded ? "收起输出" : `展开其余 ${hiddenCount} 行`}
        </button>
      )}
    </div>
  );
};

const GenericToolCard: React.FC<{
  output: string;
  isError: boolean;
  severity: ToolErrorSeverity;
  args: Record<string, unknown>;
  filePath?: string;
}> = ({ output, isError, severity, args, filePath }) => {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const { preview, hiddenCount } = useMemo(() => outputPreview(output || "", 14, true), [output]);
  const isLong = hiddenCount > 0;
  const visible = expanded ? output || "" : preview;
  const lang = !isError ? inferHljsLang(filePath) : undefined;
  const lines = useMemo(() => lang ? numberedCodeLines(visible) : null, [lang, visible]);

  const nonPathArgKeys = Object.keys(args).filter(
    (k) => !["path", "file_path", "filePath", "target_file"].includes(k),
  );
  const showArgsCard = nonPathArgKeys.length > 0 || (!filePath && Object.keys(args).length > 0);

  const borderCls =
    severity === "blocking"
      ? "border-[var(--dc-er-border)]"
      : severity === "recovered"
        ? "border-[var(--dc-wn-border)]"
        : "border-[var(--dc-border)]";

  return (
    <div className="space-y-1.5">
      {showArgsCard && <JsonCodeCard title="工具输入" data={args} defaultOpen={false} />}
      <div className={`overflow-hidden rounded-lg border bg-[var(--dc-surface)] ${borderCls}`}>
        <div className="flex items-center justify-between border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-1.5 text-[12px] text-[var(--dc-muted)]">
          <span
            className={
              severity === "blocking"
                ? "font-medium text-[var(--dc-er-ink)]"
                : severity === "recovered"
                  ? "font-medium text-[var(--dc-wn-ink)]"
                  : ""
            }
          >
            {severity === "blocking"
              ? "工具报错"
              : severity === "recovered"
                ? "中间报错（后续已恢复）"
                : filePath
                  ? `输出 · ${filePath}`
                  : "输出"}
          </span>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(output || "");
              setCopied(true);
              setTimeout(() => setCopied(false), 1400);
            }}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            {copied ? <Check className="h-3 w-3 text-[var(--dc-ok)]" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? "已复制" : "复制"}</span>
          </button>
        </div>
        {lines ? (
          <div className="max-h-72 overflow-auto py-2 font-mono text-[12px] leading-[1.6]">
            {lines.map((line, idx) => {
              if (idx === 0 && /^File:\s+/i.test(line)) {
                return (
                  <div key={idx} className="px-3 pb-1 text-[11px] text-[var(--dc-subtle)]">
                    {line}
                  </div>
                );
              }
              const m = /^\s*(\d+):\s?(.*)$/.exec(line);
              if (m) {
                const html = highlightCodeLine(m[2], lang);
                return (
                  <div key={idx} className="flex px-2 hover:bg-[var(--dc-hover)]">
                    <span className="mr-3 w-9 shrink-0 select-none text-right text-[11px] tabular-nums text-[var(--dc-subtle)]">
                      {m[1]}
                    </span>
                    {html ? (
                      <span
                        className="whitespace-pre-wrap break-all text-[var(--dc-text)] hljs"
                        dangerouslySetInnerHTML={{ __html: html }}
                      />
                    ) : (
                      <span className="whitespace-pre-wrap break-all text-[var(--dc-text)]">{m[2]}</span>
                    )}
                  </div>
                );
              }
              const html = highlightCodeLine(line, lang);
              return (
                <div key={idx} className="px-3">
                  {html ? (
                    <span className="whitespace-pre-wrap break-all hljs" dangerouslySetInnerHTML={{ __html: html }} />
                  ) : (
                    <span className="whitespace-pre-wrap break-all text-[var(--dc-text-2)]">{line}</span>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[12px] leading-[1.6] text-[var(--dc-text-2)]">
            {visible || "(无输出)"}
          </pre>
        )}
        {isLong && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="w-full border-t border-[var(--dc-border)] bg-[var(--dc-surface-2)] py-1.5 text-center text-[12px] font-medium text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            {expanded ? "收起输出" : `展开其余 ${hiddenCount} 行`}
          </button>
        )}
      </div>
    </div>
  );
};

const ThinkingProse: React.FC<{ raw: string }> = ({ raw }) => {
  const cleaned = (raw || "")
    .replace(/\*\*(\S[^\n*]*?)\*\*(?=\*\*)/g, "**$1**\n\n")
    .trim();
  if (!cleaned) {
    return <div className="text-[12px] text-[var(--dc-subtle)]">(无推理正文)</div>;
  }
  const paragraphs = cleaned.split(/\n{2,}/);
  return (
    <div className="space-y-2 text-[13px] leading-[1.68] text-[var(--dc-muted)]">
      {paragraphs.map((para, idx) => {
        const trimmed = para.trim();
        const headingMatch = /^\*\*([^\n*]+)\*\*$/.exec(trimmed);
        if (headingMatch) {
          return (
            <div key={idx} className="text-[13px] font-medium text-[var(--dc-text-2)]">
              {headingMatch[1]}
            </div>
          );
        }
        const parts = trimmed.split(/(\*\*[^*\n]+\*\*)/g);
        return (
          <p key={idx} className="whitespace-pre-wrap">
            {parts.map((part, pIdx) => {
              const m = /^\*\*([^*\n]+)\*\*$/.exec(part);
              if (m) {
                return (
                  <span key={pIdx} className="font-medium text-[var(--dc-text-2)]">
                    {m[1]}
                  </span>
                );
              }
              return <React.Fragment key={pIdx}>{part}</React.Fragment>;
            })}
          </p>
        );
      })}
    </div>
  );
};

interface ActivityGroupProps {
  groupId?: string;
  items: ActivityTimelineItem[];
  defaultExpanded?: boolean;
  pendingApprovalCallIds?: Set<string>;
  subagents?: AppState["subagents"];
  onOpenDiffTab?: (relPath: string) => void;
  onOpenFileTab?: (relPath: string) => void;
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
  onOpenDiffTab,
  onOpenFileTab,
}) => {
  const effectiveGroupId = groupId || (items[0] ? `grp-${items[0].id}` : "");
  const rememberedGroupOpen = effectiveGroupId ? disclosureMemory.get(`grp:${effectiveGroupId}`) : undefined;
  const { title, totalMs, running, hasBlockingError } = useMemo(() => buildGroupSummary(items), [items]);
  const hasWaitingApproval = items.some(
    (it) => it.kind === "tool" && it.status === "running" && Boolean(pendingApprovalCallIds?.has(it.callId)),
  );
  const hasActivelyRunning = items.some(
    (it) =>
      (it.kind === "thinking" && Boolean(it.streaming)) ||
      (it.kind === "tool" && it.status === "running" && !pendingApprovalCallIds?.has(it.callId)),
  );
  const [groupOpen, setGroupOpen] = useState(
    rememberedGroupOpen !== undefined ? rememberedGroupOpen : defaultExpanded || running,
  );
  const [openRowIds, setOpenRowIds] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    for (const it of items) {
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
      for (const it of items) allOpen[it.id] = true;
      setOpenRowIds(allOpen);
    } else if (!running && !userToggledRef.current) {
      setOpenRowIds({});
      setGroupOpen(false);
    }
  }, [defaultExpanded, items.length]);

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

  // Single standalone thinking item: ultra-clean disclosure
  if (items.length === 1 && items[0].kind === "thinking") {
    const only = items[0];
    return (
      <div className="my-1.5">
        <button
          onClick={toggleGroup}
          className="group inline-flex items-center gap-1.5 py-0.5 text-[13px] text-[var(--dc-muted)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
        >
          {only.streaming && <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--dc-brand)]" />}
          <span>{only.streaming ? "思考中..." : "已思考"}</span>
          {durationText && <span className="font-mono text-[12px] text-[var(--dc-subtle)]">{durationText}</span>}
          {groupOpen ? (
            <ChevronDown className="h-3.5 w-3.5 text-[var(--dc-subtle)] group-hover:text-[var(--dc-text-2)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-[var(--dc-subtle)] group-hover:text-[var(--dc-text-2)]" />
          )}
        </button>
        {groupOpen && (
          <div className="mt-2 border-l border-[var(--dc-border)] pl-3">
            <ThinkingProse raw={only.text} />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="my-1">
      {/* Summary Header */}
      <button
        onClick={toggleGroup}
        className="group inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-[13px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
      >
        {hasActivelyRunning ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--dc-brand)]" />
        ) : hasWaitingApproval ? (
          <span className="h-2 w-2 rounded-full bg-[var(--dc-wn)]" />
        ) : hasBlockingError ? (
          <span className="h-2 w-2 rounded-full bg-[var(--dc-er)]" />
        ) : null}
        <span>{title}</span>
        {durationText && <span className="font-mono text-[12px] text-[var(--dc-subtle)]">{durationText}</span>}
        {groupOpen ? (
          <ChevronDown className="h-3.5 w-3.5 text-[var(--dc-subtle)] group-hover:text-[var(--dc-text-2)]" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 text-[var(--dc-subtle)] group-hover:text-[var(--dc-text-2)]" />
        )}
      </button>

      {/* Expanded Step List with Subtle Vertical Guide Line */}
      {groupOpen && (
        <div className="relative mt-1 ml-2.5 space-y-0.5 pl-4 before:absolute before:left-[2px] before:top-2.5 before:bottom-2.5 before:w-[1px] before:bg-[var(--dc-border)]">
          {items.map((item, itemIdx) => {
            const isRowOpen = Boolean(openRowIds[item.id]);

            if (item.kind === "thinking") {
              return (
                <div key={item.id} className="relative">
                  <span className="pointer-events-none absolute -left-[15px] top-[9px] flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--dc-bg)]">
                    {item.streaming ? (
                      <Loader2 className="h-3 w-3 animate-spin text-[var(--dc-brand)]" />
                    ) : (
                      <Circle className="h-2 w-2 text-[var(--dc-border-strong)] fill-[var(--dc-bg)]" />
                    )}
                  </span>
                  <button
                    onClick={() => toggleRow(item.id)}
                    className="group flex w-full items-center justify-between gap-2 rounded-lg px-1.5 py-1 text-left text-[13px] text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <span>{item.streaming ? "思考中..." : "已思考"}</span>
                      <ChevronRight
                        className={`h-3.5 w-3.5 text-[var(--dc-subtle)] transition-transform ${isRowOpen ? "rotate-90" : ""}`}
                      />
                    </span>
                    {item.durationMs ? (
                      <span className="shrink-0 font-mono text-[12px] text-[var(--dc-subtle)]">
                        {fmtDuration(item.durationMs)}
                      </span>
                    ) : null}
                  </button>
                  {isRowOpen && (
                    <div className="mt-1.5 mb-2 border-l border-[var(--dc-border)] pl-3">
                      <ThinkingProse raw={item.text} />
                    </div>
                  )}
                </div>
              );
            }

            const info = describeTool(item);
            const severity = computeToolErrorSeverity(items, itemIdx);
            const diffStats = item.diffStats ?? countDiffLines(item.diff);
            const isAwaitingApproval =
              item.status === "running" && Boolean(pendingApprovalCallIds?.has(item.callId));
            const dur = isAwaitingApproval
              ? "等待确认"
              : item.status === "running"
                ? "运行中"
                : fmtDuration(item.durationMs ?? 0);

            const labelTone =
              severity === "recovered" ? "text-[var(--dc-muted)]" : "text-[var(--dc-text)]";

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
                <div
                  onClick={() => toggleRow(item.id)}
                  className="group flex w-full items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-[13px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] transition-colors cursor-pointer"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="-ml-[17px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--dc-bg)]">
                      {isAwaitingApproval ? (
                        <span className="h-2 w-2 rounded-full bg-[var(--dc-wn)]" />
                      ) : (
                        <CategoryIcon category={info.category} running={item.status === "running"} />
                      )}
                    </span>
                    <span className={`truncate ${labelTone}`}>{info.label}</span>
                    {severity === "recovered" && (
                      <span className="shrink-0 rounded bg-[var(--dc-wn-soft)] px-1.5 py-0.5 text-[11px] text-[var(--dc-wn-ink)]">
                        已重试恢复
                      </span>
                    )}
                    {severity === "blocking" && (
                      <span className="shrink-0 rounded bg-[var(--dc-er-soft)] px-1.5 py-0.5 text-[11px] text-[var(--dc-er-ink)]">
                        失败
                      </span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-2 text-[12px]">
                    {diffStats && (
                      <span className="inline-flex min-w-[78px] justify-end gap-1.5 font-mono text-[12px] tabular-nums">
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
                        className="rounded p-0.5 text-[var(--dc-subtle)] hover:bg-[var(--dc-active)] hover:text-[var(--dc-text)] cursor-pointer"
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
                    {info.metaRight && <span className="min-w-[60px] text-right text-[var(--dc-subtle)]">{info.metaRight}</span>}
                    {dur && info.category !== "plan" && (
                      <span className={`min-w-[44px] text-right font-mono text-[12px] tabular-nums ${durTone}`}>
                        {dur}
                      </span>
                    )}
                    <ChevronRight
                      className={`h-3.5 w-3.5 text-[var(--dc-subtle)] transition-transform ${isRowOpen ? "rotate-90" : ""}`}
                    />
                  </div>
                </div>

                {isRowOpen && (
                  <div className="mt-1 mb-2 ml-2">
                    <ToolDetail item={item} key={item.detailUrl}>{item => item.diff ? (
                      <DeferredOutput text={item.diff} diff>
                        <DiffView diff={item.diff} filePath={info.filePath} maxLines={Infinity} />
                      </DeferredOutput>
                    ) : info.category === "plan" && Array.isArray(item.args?.steps) ? (
                      <div className="rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3.5 py-2.5 space-y-1.5">
                        {(item.args.steps as Array<{ id?: string; title?: string; status?: string }>).map((st, sIdx) => (
                          <div key={st.id || sIdx} className="flex items-start gap-2 text-[13px]">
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
                        command={(typeof item.args?.command === "string" && item.args.command) ||
                          (typeof item.args?.cmd === "string" && item.args.cmd) || ""}
                        output={item.output || ""}
                        isError={item.status === "error"}
                        severity={severity}
                        running={item.status === "running"}
                        durationMs={item.durationMs}
                        args={item.args || {}}
                      />
                    ) : item.status === "running" && !item.output ? (
                      <div className="flex items-center gap-2 rounded-lg border border-[var(--dc-brand-border)] bg-[var(--dc-brand-soft)] px-3.5 py-2 text-[12px] text-[var(--dc-brand-ink)]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                        <span className="truncate">
                          {info.category === "subagent"
                            ? (() => {
                                const targetId = typeof item.args?.agent_id === "string" ? item.args.agent_id : "";
                                const matched =
                                  (targetId && subagents?.find((s) => s.id === targetId)) ||
                                  subagents?.find((s) => s.status === "running");
                                if (!matched) {
                                  return "子 Agent 正在独立思考并执行任务中，可在右上角「活动」面板查看实时轨迹...";
                                }
                                const title = formatSubagentDisplayName(matched.role, matched.task, matched.id);
                                const stepInfo =
                                  typeof matched.traceCount === "number" && matched.traceCount > 0
                                    ? `第 ${matched.traceCount} 步`
                                    : "运行中";
                                const stepText = formatSubagentStep(matched.lastStep);
                                return stepText
                                  ? `子代理「${title}」${stepInfo} · ${stepText}`
                                  : `子代理「${title}」${stepInfo}，可在右上角「活动」面板查看完整轨迹...`;
                              })()
                            : "正在执行中，请稍候..."}
                        </span>
                      </div>
                    ) : (
                      <GenericToolCard
                        output={item.output || ""}
                        isError={item.status === "error"}
                        severity={severity}
                        args={item.args || {}}
                        filePath={info.filePath}
                      />
                    )}</ToolDetail>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});
ActivityGroup.displayName = "ActivityGroup";
