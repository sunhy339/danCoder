import React from "react";
import { BarChart3, List, MessageCircle, Pause, Play, Repeat, Square, Target, Terminal } from "lucide-react";
import { MarkdownView } from "../MarkdownView";
import {
  fmtNum,
  type ParsedBtwCard,
  type ParsedGoalCard,
  type ParsedInsightsCard,
  type ParsedLoopListCard,
} from "./slashCommandParsers";

export interface SlashCommandOpsCardsProps {
  insightsCard: ParsedInsightsCard | null;
  loopCard: ParsedLoopListCard | null;
  btwCard: ParsedBtwCard | null;
  goalCard: ParsedGoalCard | null;
  onQuickCommand: (cmd: string) => void;
}

export const SlashCommandOpsCards: React.FC<SlashCommandOpsCardsProps> = ({
  insightsCard,
  loopCard,
  btwCard,
  goalCard,
  onQuickCommand,
}) => {
  // 0c. /insights usage analytics dashboard card
  if (insightsCard) {
    const maxToolCount = Math.max(1, ...insightsCard.tools.map((t) => t.count));
    return (
      <div className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)]/70 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-sky-50 text-sky-600">
              <BarChart3 className="h-3.5 w-3.5" />
            </div>
            <span className="text-[13px] font-semibold text-[var(--dc-text)]">
              使用洞察报告（最近 {insightsCard.days} 天）
            </span>
          </div>
          <div className="flex items-center gap-1">
            {[7, 30].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => onQuickCommand(`/insights ${d}`)}
                className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                  insightsCard.days === d
                    ? "bg-sky-600 text-white"
                    : "border border-[var(--dc-border)] bg-[var(--dc-surface)] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
                }`}
              >
                {d}天
              </button>
            ))}
          </div>
        </div>
        <div className="space-y-3 p-3.5">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg bg-[var(--dc-surface-2)]/70 px-2.5 py-2">
              <div className="text-[10.5px] text-[var(--dc-muted)]">会话 / 轮次</div>
              <div className="mt-0.5 font-mono text-[13px] font-semibold text-[var(--dc-text)] tabular-nums">
                {insightsCard.sessions} / {insightsCard.turns}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--dc-surface-2)]/70 px-2.5 py-2">
              <div className="text-[10.5px] text-[var(--dc-muted)]">总 Token</div>
              <div className="mt-0.5 font-mono text-[13px] font-semibold text-[var(--dc-text)] tabular-nums">
                {fmtNum(insightsCard.totalTokens)}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--dc-surface-2)]/70 px-2.5 py-2">
              <div className="text-[10.5px] text-[var(--dc-muted)]">缓存命中率</div>
              <div className="mt-0.5 font-mono text-[13px] font-semibold text-emerald-600 tabular-nums">
                {insightsCard.cacheRate}%
              </div>
            </div>
            <div className="rounded-lg bg-[var(--dc-surface-2)]/70 px-2.5 py-2">
              <div className="text-[10.5px] text-[var(--dc-muted)]">预估费用</div>
              <div className="mt-0.5 font-mono text-[13px] font-semibold text-[var(--dc-text)] tabular-nums">
                ${insightsCard.costUsd}
              </div>
            </div>
          </div>

          {insightsCard.tools.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-[var(--dc-muted)]">高频工具调用</div>
              {insightsCard.tools.map((t) => {
                const widthPct = Math.max(6, Math.round((t.count / maxToolCount) * 100));
                return (
                  <div key={t.name} className="flex items-center gap-2 text-[11.5px]">
                    <code className="w-32 shrink-0 truncate font-mono text-zinc-700" title={t.name}>
                      {t.name}
                    </code>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-zinc-100">
                      <div className="h-full rounded-full bg-sky-500/80" style={{ width: `${widthPct}%` }} />
                    </div>
                    <span className="w-16 shrink-0 text-right font-mono text-[11px] text-zinc-500 tabular-nums">
                      {t.count}次{t.errors > 0 ? ` (${t.errors}错)` : ""}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {insightsCard.models.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--dc-border)] pt-2 text-[11px] text-[var(--dc-muted)]">
              <span>常用模型：</span>
              {insightsCard.models.map((m) => (
                <span key={m} className="rounded-md bg-zinc-100 px-1.5 py-0.5 font-mono text-zinc-600">
                  {m}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  // 0d. /loop active session timers card
  if (loopCard) {
    return (
      <div className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)]/70 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-violet-50 text-violet-600">
              <Repeat className="h-3.5 w-3.5" />
            </div>
            <span className="text-[13px] font-semibold text-[var(--dc-text)]">
              会话定时轮询（{loopCard.jobs.length} 个运行中）
            </span>
          </div>
          <button
            type="button"
            onClick={() => onQuickCommand("/loop stop all")}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11.5px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
          >
            <Square className="h-3 w-3" />
            <span>停止全部</span>
          </button>
        </div>
        <div className="divide-y divide-[var(--dc-border)]">
          {loopCard.jobs.map((j) => (
            <div key={j.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <code className="rounded bg-violet-50 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-violet-700">
                    每 {j.interval}
                  </code>
                  <span className="truncate text-[12.5px] font-medium text-[var(--dc-text)]">{j.command}</span>
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--dc-muted)]">
                  ID: {j.id} · 已执行 {j.runs} 次
                </div>
              </div>
              <button
                type="button"
                onClick={() => onQuickCommand(`/loop stop ${j.id}`)}
                className="shrink-0 rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 cursor-pointer"
              >
                停止
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 0a. /btw side-question ephemeral card
  if (btwCard) {
    return (
      <div className="overflow-hidden rounded-xl border border-indigo-200/70 bg-indigo-50/30 shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
        <div className="flex items-center justify-between gap-2 border-b border-indigo-100/80 bg-indigo-50/60 px-3.5 py-2">
          <div className="flex items-center gap-1.5">
            <MessageCircle className="h-3.5 w-3.5 text-indigo-600" />
            <span className="text-[12px] font-semibold text-indigo-900">旁路快问 · /btw</span>
          </div>
          <span className="rounded-full bg-white/80 px-2 py-0.5 text-[10.5px] font-medium text-indigo-600">
            不写入主上下文
          </span>
        </div>
        <div className="space-y-2 px-3.5 py-2.5">
          <div className="rounded-lg bg-white/75 px-2.5 py-1.5 text-[12px] font-medium text-zinc-700">
            {btwCard.question}
          </div>
          <div className="text-[13px] text-[var(--dc-text)]">
            <MarkdownView content={btwCard.answer} />
          </div>
        </div>
      </div>
    );
  }

  // 0b. /goal autonomous loop status card
  if (goalCard) {
    const pct =
      goalCard.maxIterations > 0
        ? Math.min(100, Math.round((goalCard.iteration / goalCard.maxIterations) * 100))
        : 0;
    const barColor = goalCard.isCompleted
      ? "bg-emerald-500"
      : goalCard.isRunning
        ? "bg-indigo-500"
        : "bg-amber-500";
    return (
      <div className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)]/70 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
              <Target className="h-3.5 w-3.5" />
            </div>
            <span className="text-[13px] font-semibold text-[var(--dc-text)]">长任务 Goal</span>
            <code className="rounded bg-zinc-200/70 px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-600">
              {goalCard.id}
            </code>
            <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-700 shadow-[0_0_0_1px_rgba(0,0,0,0.06)]">
              {goalCard.statusLabel}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {goalCard.isRunning ? (
              <>
                <button
                  type="button"
                  onClick={() => onQuickCommand("/goal pause")}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11.5px] font-medium text-amber-800 hover:bg-amber-100 cursor-pointer"
                >
                  <Pause className="h-3 w-3" />
                  <span>暂停</span>
                </button>
                <button
                  type="button"
                  onClick={() => onQuickCommand("/goal stop")}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11.5px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
                >
                  <Square className="h-3 w-3" />
                  <span>停止</span>
                </button>
              </>
            ) : (
              !goalCard.isCompleted && (
                <button
                  type="button"
                  onClick={() => onQuickCommand(`/goal resume ${goalCard.id}`)}
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-indigo-700 cursor-pointer"
                >
                  <Play className="h-3 w-3 fill-current" />
                  <span>继续推进</span>
                </button>
              )
            )}
            <button
              type="button"
              onClick={() => onQuickCommand("/goal list")}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2 py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
            >
              <List className="h-3 w-3" />
              <span>历史</span>
            </button>
          </div>
        </div>

        <div className="space-y-2.5 p-3.5">
          <div className="text-[13px] font-medium leading-relaxed text-[var(--dc-text)]">{goalCard.goal}</div>
          <div>
            <div className="mb-1 flex items-center justify-between text-[11.5px] text-[var(--dc-muted)]">
              <span>
                迭代进度：第 <strong className="text-[var(--dc-text)]">{goalCard.iteration}</strong> /{" "}
                {goalCard.maxIterations} 轮
              </span>
              <span className="font-mono tabular-nums">费用：{goalCard.costText}</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-100">
              <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${Math.max(4, pct)}%` }} />
            </div>
          </div>
          {goalCard.verifyCommand && (
            <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--dc-muted)]">
              <Terminal className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
              <span>验收门禁：</span>
              <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-700">
                {goalCard.verifyCommand}
              </code>
            </div>
          )}
          {goalCard.note && (
            <div className="rounded-lg bg-amber-50/70 px-2.5 py-1.5 text-[12px] text-amber-800">{goalCard.note}</div>
          )}
          {goalCard.recentLogs.length > 0 && (
            <div className="space-y-1 border-t border-[var(--dc-border)] pt-2">
              {goalCard.recentLogs.map((log, i) => (
                <div key={i} className="truncate text-[11.5px] text-[var(--dc-text-2)]">
                  {log}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  // 0. Clean 3-Layer Workflow Delivery Card (collapsible trace + pure Markdown answer + clickable changed files)
  return null;
};
