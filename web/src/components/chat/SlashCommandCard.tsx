import React, { useMemo, useState } from "react";
import {
  ArrowRight,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Coins,
  Command,
  Cpu,
  ExternalLink,
  FileCode2,
  Layers,
  List,
  Minimize2,
  PanelRightOpen,
  Play,
  Terminal,
  Workflow,
  XCircle,
} from "lucide-react";
import { MarkdownView } from "../MarkdownView";
import {
  AGENT_BADGE_COLORS,
  fmtNum,
  hasMarkdownFormatting,
  HELP_GROUPS,
  parseBtwCard,
  parseContextSummary,
  parseGoalCard,
  parseHarnessList,
  parseHelpList,
  parseInsightsCard,
  parseLoopListCard,
  parseWorkflowDeliveryReport,
  parseWorkflowList,
} from "./slashCommandParsers";
import { SlashCommandOpsCards } from "./SlashCommandOpsCards";

export interface SlashCommandCardProps {
  text: string;
  onPrefillComposer: (text: string) => void;
  onQuickCommand: (cmd: string) => void;
  onOpenWorkflowPane?: () => void;
  onOpenWorkflowStudio?: () => void;
  onOpenDiffTab?: (relPath: string) => void;
}


export const SlashCommandCard: React.FC<SlashCommandCardProps> = ({
  text,
  onPrefillComposer,
  onQuickCommand,
  onOpenWorkflowPane,
  onOpenWorkflowStudio,
  onOpenDiffTab,
}) => {
  const [wfTraceOpen, setWfTraceOpen] = useState(false);
  const wfDelivery = useMemo(() => parseWorkflowDeliveryReport(text), [text]);
  const workflows = useMemo(() => parseWorkflowList(text), [text]);
  const harnesses = useMemo(() => parseHarnessList(text), [text]);
  const contextStats = useMemo(() => parseContextSummary(text), [text]);
  const helpItems = useMemo(() => parseHelpList(text), [text]);
  const btwCard = useMemo(() => parseBtwCard(text), [text]);
  const goalCard = useMemo(() => parseGoalCard(text), [text]);
  const insightsCard = useMemo(() => parseInsightsCard(text), [text]);
  const loopCard = useMemo(() => parseLoopListCard(text), [text]);


  if (insightsCard || loopCard || btwCard || goalCard) {
    return (
      <SlashCommandOpsCards
        insightsCard={insightsCard}
        loopCard={loopCard}
        btwCard={btwCard}
        goalCard={goalCard}
        onQuickCommand={onQuickCommand}
      />
    );
  }

  if (wfDelivery) {
    return (
      <div className="overflow-hidden rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[0_1px_3px_rgba(0,0,0,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)]/70 px-3.5 py-2">
          <button
            type="button"
            onClick={() => setWfTraceOpen((v) => !v)}
            className="inline-flex min-w-0 items-center gap-2 text-left cursor-pointer"
          >
            {wfDelivery.ok ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0 text-rose-600" />
            )}
            <span className="truncate text-[12.5px] font-semibold text-[var(--dc-text)]">
              工作流「{wfDelivery.workflowName}」{wfDelivery.ok ? "已完成" : "含失败节点"}
            </span>
            <span className="shrink-0 font-mono text-[11px] text-[var(--dc-muted)]">
              {wfDelivery.nodes.length} 节点 · {(wfDelivery.durationMs / 1000).toFixed(1)}s
            </span>
            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-zinc-200 bg-white px-1.5 py-0.5 text-[10.5px] text-zinc-600 hover:bg-zinc-50">
              {wfTraceOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              <span>{wfTraceOpen ? "收起过程" : "查看各节点过程"}</span>
            </span>
          </button>
          {onOpenWorkflowPane && (
            <button
              type="button"
              onClick={onOpenWorkflowPane}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-0.5 text-[11px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
            >
              <PanelRightOpen className="h-3 w-3" />
              <span>侧栏追踪</span>
            </button>
          )}
        </div>

        {wfTraceOpen && (
          <div className="space-y-1.5 border-b border-[var(--dc-border)] bg-zinc-50/70 px-3.5 py-2.5">
            {wfDelivery.nodes.map((n, idx) => (
              <div key={`${n.nodeId}_${idx}`} className="rounded-lg border border-zinc-200/80 bg-white px-2.5 py-1.5">
                <div className="flex items-center justify-between gap-2 text-[11.5px]">
                  <span className="font-medium text-zinc-800">
                    {n.status === "done" ? "✅" : n.status === "error" ? "❌" : "⏭️"} {n.name}
                    <span className="ml-1.5 font-mono text-[10px] text-zinc-400">{n.agent}</span>
                  </span>
                  <span className="font-mono text-[10px] text-zinc-400">{(n.durationMs / 1000).toFixed(1)}s</span>
                </div>
                {n.progressLogs && n.progressLogs.length > 0 && (
                  <div className="mt-1 space-y-0.5 border-t border-zinc-100 pt-1 font-mono text-[10px] text-zinc-500">
                    {n.progressLogs.map((ln, i) => (
                      <div key={i} className="truncate">
                        • {ln}
                      </div>
                    ))}
                  </div>
                )}
                {n.error && <div className="mt-1 text-[11px] text-rose-600">{n.error}</div>}
              </div>
            ))}
          </div>
        )}

        <div className="px-4 py-3 text-[13px] text-[var(--dc-text)]">
          <MarkdownView content={wfDelivery.bodyMarkdown || "(无最终文本输出)"} />
        </div>

        {wfDelivery.changedFiles.length > 0 && (
          <div className="border-t border-[var(--dc-border)] bg-zinc-50/60 px-4 py-2.5">
            <div className="mb-1.5 text-[11px] font-semibold text-zinc-600">
              本次工作流改动文件（{wfDelivery.changedFiles.length} 个，点击查看 Diff）
            </div>
            <div className="flex flex-wrap gap-1.5">
              {wfDelivery.changedFiles.map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => onOpenDiffTab?.(f)}
                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 font-mono text-[11px] text-zinc-700 hover:border-blue-300 hover:bg-blue-50/50 hover:text-blue-700 cursor-pointer"
                >
                  <FileCode2 className="h-3 w-3 text-blue-600" />
                  <span>{f}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  // 1. /wf & /workflow interactive workflow selector card
  if (workflows) {
    return (
      <div className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)]/70 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
              <Workflow className="h-3.5 w-3.5" />
            </div>
            <span className="text-[13px] font-semibold text-[var(--dc-text)]">可用多节点工作流</span>
            <span className="rounded-full bg-zinc-200/70 px-1.5 py-0.5 text-[11px] font-medium text-zinc-600">
              {workflows.length} 个模板
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {onOpenWorkflowPane && (
              <button
                type="button"
                onClick={onOpenWorkflowPane}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] transition-colors hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
              >
                <PanelRightOpen className="h-3.5 w-3.5 text-indigo-500" />
                <span>右侧栏打开</span>
              </button>
            )}
            {onOpenWorkflowStudio && (
              <button
                type="button"
                onClick={onOpenWorkflowStudio}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] transition-colors hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
              >
                <ExternalLink className="h-3 w-3 text-zinc-400" />
                <span>编排画布</span>
              </button>
            )}
          </div>
        </div>

        <div className="divide-y divide-[var(--dc-border)]">
          {workflows.map((wf) => (
            <div
              key={wf.id}
              className="group flex flex-col gap-2 px-3.5 py-3 transition-colors hover:bg-[var(--dc-surface-2)]/50"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[13px] font-semibold text-[var(--dc-text)]">{wf.name}</span>
                    <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-500">
                      {wf.id}
                    </code>
                  </div>
                  {wf.description && (
                    <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--dc-muted)]">{wf.description}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onPrefillComposer(`/wf ${wf.id} `)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11.5px] font-medium text-white shadow-xs transition-colors hover:bg-indigo-700 cursor-pointer"
                  title={`填入 /wf ${wf.id} 并输入任务目标`}
                >
                  <Play className="h-3 w-3 fill-current" />
                  <span>使用模板</span>
                </button>
              </div>

              {wf.steps.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  {wf.steps.map((step, idx) => (
                    <React.Fragment key={`${wf.id}-s-${idx}`}>
                      <span
                        className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${
                          (step.agent && AGENT_BADGE_COLORS[step.agent]) ||
                          "border-zinc-200/80 bg-zinc-50 text-zinc-600"
                        }`}
                      >
                        <span>{step.label}</span>
                        {step.agent && step.agent !== "dancoder" && (
                          <span className="opacity-70">· {step.agent}</span>
                        )}
                      </span>
                      {idx < wf.steps.length - 1 && (
                        <ArrowRight className="h-3 w-3 shrink-0 text-zinc-300" />
                      )}
                    </React.Fragment>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--dc-border)] bg-[var(--dc-surface-2)]/40 px-3.5 py-2 text-[11.5px] text-[var(--dc-muted)]">
          <span>
            点击「使用模板」自动填入命令，或直接输入{" "}
            <code className="rounded bg-zinc-200/60 px-1 py-0.5 font-mono text-[11px] text-zinc-700">
              /wf &lt;id&gt; &lt;任务目标&gt;
            </code>
          </span>
        </div>
      </div>
    );
  }

  // 2. /acp external Harness status grid card
  if (harnesses) {
    const readyCount = harnesses.filter((h) => h.available).length;
    return (
      <div className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)]/70 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
              <Cpu className="h-3.5 w-3.5" />
            </div>
            <span className="text-[13px] font-semibold text-[var(--dc-text)]">ACP 外部 Harness 清单</span>
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
              {readyCount}/{harnesses.length} 可用
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onPrefillComposer("/acp pipe gemini -> claude-code -> codex :: ")}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] transition-colors hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
              title="填入跨 Harness 串行接力命令"
            >
              <Layers className="h-3.5 w-3.5 text-amber-500" />
              <span>串行接力</span>
            </button>
            {onOpenWorkflowStudio && (
              <button
                type="button"
                onClick={onOpenWorkflowStudio}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] transition-colors hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
              >
                <ExternalLink className="h-3 w-3 text-zinc-400" />
                <span>编排画布</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 p-3 sm:grid-cols-2">
          {harnesses.map((h) => (
            <div
              key={h.id}
              className="flex flex-col justify-between gap-2 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)]/40 p-2.5 transition-colors hover:border-zinc-300 hover:bg-[var(--dc-surface-2)]/80"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <Bot className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    <span className="truncate text-[12.5px] font-semibold text-[var(--dc-text)]">{h.name}</span>
                  </div>
                  <div className="mt-1 flex items-center gap-1.5">
                    <code className="rounded bg-zinc-200/60 px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-600">
                      {h.id}
                    </code>
                    {h.available ? (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700">
                        <CheckCircle2 className="h-3 w-3" />
                        可用
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-zinc-100 px-1.5 py-0.5 text-[10.5px] font-medium text-zinc-500">
                        <XCircle className="h-3 w-3" />
                        未就绪
                      </span>
                    )}
                  </div>
                </div>
                {h.available && (
                  <button
                    type="button"
                    onClick={() => onPrefillComposer(`/acp run ${h.id} `)}
                    className="shrink-0 rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
                  >
                    调用
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1 truncate font-mono text-[10.5px] text-[var(--dc-muted)]" title={h.command}>
                <Terminal className="h-3 w-3 shrink-0 opacity-60" />
                <span className="truncate">{h.command}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 3. /cost & /context visual budget card
  if (contextStats) {
    const pct = Math.min(100, Math.max(0, contextStats.pct));
    const cacheRate =
      contextStats.promptTokens > 0
        ? Math.round((contextStats.cachedTokens / contextStats.promptTokens) * 100)
        : 0;
    const barColor =
      pct >= 80 ? "bg-rose-500" : pct >= 60 ? "bg-amber-500" : "bg-indigo-500";

    return (
      <div className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)]/70 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-amber-50 text-amber-600">
              <Coins className="h-3.5 w-3.5" />
            </div>
            <span className="text-[13px] font-semibold text-[var(--dc-text)]">上下文与费用概览</span>
            {contextStats.model && (
              <code className="rounded bg-zinc-200/70 px-1.5 py-0.5 font-mono text-[11px] text-zinc-600">
                {contextStats.model}
              </code>
            )}
          </div>
          <button
            type="button"
            onClick={() => onQuickCommand("/compact")}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] transition-colors hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            <Minimize2 className="h-3 w-3 text-indigo-500" />
            <span>立即压缩</span>
          </button>
        </div>

        <div className="space-y-3 p-3.5">
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[12px]">
              <span className="font-medium text-[var(--dc-text-2)]">上下文窗口占用</span>
              <span className="font-mono text-[11.5px] text-[var(--dc-muted)] tabular-nums">
                {fmtNum(contextStats.estimatedTokens)} / {fmtNum(contextStats.maxTokens)} ({pct}%)
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-100">
              <div
                className={`h-full rounded-full transition-all ${barColor}`}
                style={{ width: `${Math.max(2, pct)}%` }}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg bg-[var(--dc-surface-2)]/70 px-2.5 py-2">
              <div className="text-[10.5px] text-[var(--dc-muted)]">累计输入</div>
              <div className="mt-0.5 font-mono text-[13px] font-semibold text-[var(--dc-text)] tabular-nums">
                {fmtNum(contextStats.promptTokens)}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--dc-surface-2)]/70 px-2.5 py-2">
              <div className="text-[10.5px] text-[var(--dc-muted)]">累计输出</div>
              <div className="mt-0.5 font-mono text-[13px] font-semibold text-[var(--dc-text)] tabular-nums">
                {fmtNum(contextStats.completionTokens)}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--dc-surface-2)]/70 px-2.5 py-2">
              <div className="text-[10.5px] text-[var(--dc-muted)]">缓存命中</div>
              <div className="mt-0.5 font-mono text-[13px] font-semibold text-emerald-600 tabular-nums">
                {fmtNum(contextStats.cachedTokens)} ({cacheRate}%)
              </div>
            </div>
            <div className="rounded-lg bg-[var(--dc-surface-2)]/70 px-2.5 py-2">
              <div className="text-[10.5px] text-[var(--dc-muted)]">预估费用</div>
              <div className="mt-0.5 font-mono text-[13px] font-semibold text-[var(--dc-text)] tabular-nums">
                ${contextStats.costUsd ?? "0.0000"}
              </div>
            </div>
          </div>

          {(contextStats.mode || contextStats.effort || contextStats.sandbox) && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--dc-muted)]">
              {contextStats.mode && (
                <span className="rounded-md bg-zinc-100 px-2 py-0.5">权限：{contextStats.mode}</span>
              )}
              {contextStats.effort && (
                <span className="rounded-md bg-zinc-100 px-2 py-0.5">推理强度：{contextStats.effort}</span>
              )}
              {contextStats.sandbox && (
                <span className="rounded-md bg-zinc-100 px-2 py-0.5">沙箱：{contextStats.sandbox}</span>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  // 4. /help grouped interactive command card
  if (helpItems) {
    const grouped = HELP_GROUPS.map((g) => ({
      title: g.title,
      items: helpItems.filter((it) => {
        const head = it.cmd.split(/\s+/)[0];
        return g.prefixes.includes(head);
      }),
    })).filter((g) => g.items.length > 0);

    const used = new Set(grouped.flatMap((g) => g.items.map((i) => i.cmd)));
    const rest = helpItems.filter((i) => !used.has(i.cmd));
    if (rest.length > 0) grouped.push({ title: "其他快捷语法", items: rest });

    return (
      <div className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="flex items-center justify-between border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)]/70 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-zinc-100 text-zinc-600">
              <Command className="h-3.5 w-3.5" />
            </div>
            <span className="text-[13px] font-semibold text-[var(--dc-text)]">可用快捷命令</span>
            <span className="text-[11.5px] text-[var(--dc-muted)]">点击任意命令直接填入输入框</span>
          </div>
        </div>
        <div className="space-y-3 p-3.5">
          {grouped.map((g) => (
            <div key={g.title}>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--dc-muted)]">
                {g.title}
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {g.items.map((it) => {
                  const baseCmd = it.cmd.split(/\s+/)[0];
                  const isSlash = baseCmd.startsWith("/");
                  return (
                    <button
                      key={it.cmd}
                      type="button"
                      onClick={() => onPrefillComposer(isSlash ? `${baseCmd} ` : baseCmd)}
                      className="flex items-start gap-2 rounded-lg border border-transparent bg-[var(--dc-surface-2)]/50 px-2.5 py-1.5 text-left transition-colors hover:border-indigo-200 hover:bg-indigo-50/40 cursor-pointer"
                    >
                      <code className="shrink-0 rounded bg-white px-1.5 py-0.5 font-mono text-[11px] font-semibold text-indigo-700 shadow-[0_0_0_1px_rgba(0,0,0,0.06)]">
                        {baseCmd}
                      </code>
                      <span className="line-clamp-2 text-[11.5px] leading-snug text-[var(--dc-text-2)]">
                        {it.desc}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 5. Fallback: render Markdown-formatted slash outputs cleanly via MarkdownView instead of raw <pre>
  if (hasMarkdownFormatting(text)) {
    return (
      <div className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-4 py-3 text-[13px] text-[var(--dc-text)] shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
        <MarkdownView content={text} />
      </div>
    );
  }

  // 6. Plain monospace terminal output (e.g. /repomap, raw tool logs)
  return (
    <div className="rounded-lg bg-zinc-50/90 px-3.5 py-2.5 text-[12px] text-zinc-600">
      <pre className="whitespace-pre-wrap break-words font-mono leading-relaxed">{text}</pre>
    </div>
  );
};
