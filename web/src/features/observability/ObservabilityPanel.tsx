import React, { useCallback, useEffect, useState } from "react";
import { Activity, AlertTriangle, RefreshCw } from "lucide-react";
import { useUIStore } from "../../stores/uiStore";

interface ObservabilitySummary {
  days: number;
  totals: {
    calls: number;
    promptTokens: number;
    completionTokens: number;
    cachedTokens: number;
    totalTokens: number;
    cacheHitRate: number;
    costUsd: number;
    avgTtftMs: number | null;
    p95TtftMs: number | null;
    avgDurationMs: number | null;
    toolCalls: number;
    toolErrors: number;
    toolSuccessRate: number | null;
    okRate: number;
  };
  today: {
    date: string;
    totalTokens: number;
    costUsd: number;
    calls: number;
    budgetUsd: number;
    budgetPct: number;
    budgetExceeded: boolean;
  };
  bySource: Array<{
    source: string;
    calls: number;
    totalTokens: number;
    cachedTokens: number;
    costUsd: number;
  }>;
  byModel: Array<{
    model: string;
    provider: string;
    calls: number;
    totalTokens: number;
    cachedTokens: number;
    cacheHitRate: number;
    costUsd: number;
    avgTtftMs: number | null;
  }>;
  recent: Array<{
    ts: number;
    source: string;
    model: string;
    nodeName?: string;
    totalTokens: number;
    costUsd: number;
    ttftMs?: number;
    durationMs?: number;
    ok?: boolean;
  }>;
}

const SOURCE_LABELS: Record<string, { label: string; badge: string }> = {
  chat: { label: "主对话", badge: "bg-[var(--dc-accent)] text-[var(--dc-accent-fg)]" },
  workflow: { label: "工作流", badge: "bg-blue-100 text-blue-800" },
  spatial: { label: "空间画布", badge: "bg-emerald-100 text-emerald-800" },
  subagent: { label: "子 Agent", badge: "bg-violet-100 text-violet-800" },
  aux: { label: "后台辅助", badge: "bg-zinc-200 text-[var(--dc-text-2)]" },
};

function fmtTok(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function fmtMs(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "—";
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}

export const ObservabilityPanel: React.FC = () => {
  const experimentalWorkflows = useUIStore((s) => s.experimentalWorkflows);
  const [days, setDays] = useState<7 | 14 | 30>(14);
  const [data, setData] = useState<ObservabilitySummary | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback((d: number) => {
    setLoading(true);
    fetch(`/api/observability/summary?days=${d}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (json) setData(json as ObservabilitySummary);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load(days);
  }, [days, load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--dc-text)]">
          <Activity className="h-4 w-4 text-[var(--dc-text-2)]" />
          <span>
            {experimentalWorkflows
              ? "全链路可观测性监控（主对话 · 工作流 · 空间画布）"
              : "全链路可观测性监控（主对话 · 子代理）"}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {([7, 14, 30] as const).map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setDays(d)}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                days === d
                  ? "bg-[var(--dc-accent)] text-[var(--dc-accent-fg)]"
                  : "border border-[var(--dc-border)] bg-[var(--dc-surface)] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
              }`}
            >
              近 {d} 天
            </button>
          ))}
          <button
            type="button"
            onClick={() => load(days)}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            刷新
          </button>
        </div>
      </div>

      {data && (
        <>
          {/* Today Budget Banner */}
          <div
            className={`rounded-2xl border p-4 ${
              data.today.budgetExceeded
                ? "border-red-200 bg-red-50/60"
                : "border-[var(--dc-border)] bg-[var(--dc-surface-2)]"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
              <div className="flex items-center gap-2 font-medium text-[var(--dc-text)]">
                {data.today.budgetExceeded && <AlertTriangle className="h-4 w-4 text-red-600" />}
                <span>今日消耗 ({data.today.date})</span>
                <span className="font-mono text-[var(--dc-muted)]">
                  {data.today.calls} 次调用 · {fmtTok(data.today.totalTokens)} tokens
                </span>
              </div>
              <div className="font-mono font-semibold text-[var(--dc-text)]">
                ${data.today.costUsd.toFixed(4)}
                {data.today.budgetUsd > 0 && (
                  <span className="ml-1.5 text-[11px] font-normal text-[var(--dc-muted)]">
                    / 预算 ${data.today.budgetUsd.toFixed(2)} ({data.today.budgetPct}%)
                  </span>
                )}
              </div>
            </div>
            {data.today.budgetUsd > 0 && (
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200">
                <div
                  style={{ width: `${Math.min(100, data.today.budgetPct)}%` }}
                  className={`h-full rounded-full transition-all ${
                    data.today.budgetExceeded
                      ? "bg-red-500"
                      : data.today.budgetPct >= 80
                        ? "bg-amber-500"
                        : "bg-emerald-600"
                  }`}
                />
              </div>
            )}
          </div>

          {/* Core KPI Grid */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {[
              ["账本总 Token", fmtTok(data.totals.totalTokens), `${data.totals.calls} 次调用`],
              ["预估总费用", `$${data.totals.costUsd.toFixed(4)}`, `缓存命中 ${data.totals.cacheHitRate}%`],
              ["平均首字 TTFT", fmtMs(data.totals.avgTtftMs), `P95 ${fmtMs(data.totals.p95TtftMs)}`],
              ["平均调用耗时", fmtMs(data.totals.avgDurationMs), `请求成功率 ${data.totals.okRate}%`],
              [
                "工具成功率",
                data.totals.toolSuccessRate !== null ? `${data.totals.toolSuccessRate}%` : "—",
                `${data.totals.toolCalls} 次工具 (${data.totals.toolErrors} 错)`,
              ],
            ].map(([label, val, sub]) => (
              <div key={label} className="rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-3.5">
                <div className="text-[11px] text-[var(--dc-subtle)]">{label}</div>
                <div className="mt-1 font-mono text-[16px] font-bold text-[var(--dc-text)]">{val}</div>
                <div className="mt-0.5 text-[10.5px] text-[var(--dc-muted)]">{sub}</div>
              </div>
            ))}
          </div>

          {/* By Source Breakdown */}
          {data.bySource.length > 0 && (
            <div className="rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-4">
              <div className="mb-2.5 text-[12px] font-semibold text-[var(--dc-text)]">按执行来源分布</div>
              <div className="flex flex-wrap gap-2.5">
                {data.bySource.map((s) => {
                  const meta = SOURCE_LABELS[s.source] ?? { label: s.source, badge: "bg-[var(--dc-surface-2)] text-[var(--dc-text-2)]" };
                  return (
                    <div
                      key={s.source}
                      className="flex items-center gap-2 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-2 text-[11.5px]"
                    >
                      <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${meta.badge}`}>
                        {meta.label}
                      </span>
                      <span className="font-mono font-semibold text-[var(--dc-text)]">{fmtTok(s.totalTokens)}</span>
                      <span className="font-mono text-[var(--dc-muted)]">${s.costUsd.toFixed(4)}</span>
                      <span className="text-[10.5px] text-[var(--dc-subtle)]">({s.calls}次)</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* By Model Table */}
          {data.byModel.length > 0 && (
            <div className="overflow-hidden rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)]">
              <div className="border-b border-[var(--dc-border)] px-4 py-2.5 text-[12px] font-semibold text-[var(--dc-text)]">
                按模型消耗与延迟排行
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11.5px]">
                  <thead className="bg-[var(--dc-surface-2)] text-[10.5px] text-[var(--dc-subtle)]">
                    <tr>
                      <th className="px-4 py-2 font-medium">模型</th>
                      <th className="px-3 py-2 font-medium">调用</th>
                      <th className="px-3 py-2 font-medium">总 Token</th>
                      <th className="px-3 py-2 font-medium">缓存命中</th>
                      <th className="px-3 py-2 font-medium">平均 TTFT</th>
                      <th className="px-4 py-2 text-right font-medium">费用</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--dc-border)] font-mono">
                    {data.byModel.map((m) => (
                      <tr key={`${m.provider}-${m.model}`} className="hover:bg-[var(--dc-hover)]">
                        <td className="px-4 py-2 font-sans font-medium text-[var(--dc-text)]">
                          {m.model}
                          <span className="ml-1.5 text-[10px] text-[var(--dc-subtle)]">{m.provider}</span>
                        </td>
                        <td className="px-3 py-2 text-[var(--dc-text-2)]">{m.calls}</td>
                        <td className="px-3 py-2 text-[var(--dc-text)]">{fmtTok(m.totalTokens)}</td>
                        <td className="px-3 py-2 text-emerald-700">{m.cacheHitRate}%</td>
                        <td className="px-3 py-2 text-[var(--dc-text-2)]">{fmtMs(m.avgTtftMs)}</td>
                        <td className="px-4 py-2 text-right text-[var(--dc-text)]">${m.costUsd.toFixed(4)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Recent Calls Table */}
          {data.recent.length > 0 && (
            <div className="overflow-hidden rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)]">
              <div className="border-b border-[var(--dc-border)] px-4 py-2.5 text-[12px] font-semibold text-[var(--dc-text)]">
                最近调用明细（最新 15 条）
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-[var(--dc-surface-2)] text-[10px] text-[var(--dc-subtle)]">
                    <tr>
                      <th className="px-4 py-2 font-medium">时间</th>
                      <th className="px-3 py-2 font-medium">来源</th>
                      <th className="px-3 py-2 font-medium">模型 / 节点</th>
                      <th className="px-3 py-2 font-medium">Token</th>
                      <th className="px-3 py-2 font-medium">TTFT</th>
                      <th className="px-3 py-2 font-medium">耗时</th>
                      <th className="px-4 py-2 text-right font-medium">费用</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--dc-border)] font-mono">
                    {data.recent.slice(0, 15).map((r, idx) => {
                      const meta = SOURCE_LABELS[r.source] ?? { label: r.source, badge: "bg-[var(--dc-surface-2)] text-[var(--dc-text-2)]" };
                      return (
                        <tr key={`${r.ts}-${idx}`} className="hover:bg-[var(--dc-hover)]">
                          <td className="px-4 py-1.5 text-[var(--dc-subtle)]">
                            {new Date(r.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                          </td>
                          <td className="px-3 py-1.5 font-sans">
                            <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${meta.badge}`}>
                              {meta.label}
                            </span>
                          </td>
                          <td className="px-3 py-1.5 font-sans text-[var(--dc-text)]">
                            {r.nodeName ? `${r.nodeName} · ` : ""}
                            <span className="font-mono text-[var(--dc-muted)]">{r.model}</span>
                          </td>
                          <td className="px-3 py-1.5 text-[var(--dc-text)]">{fmtTok(r.totalTokens)}</td>
                          <td className="px-3 py-1.5 text-[var(--dc-text-2)]">{fmtMs(r.ttftMs)}</td>
                          <td className="px-3 py-1.5 text-[var(--dc-text-2)]">{fmtMs(r.durationMs)}</td>
                          <td className="px-4 py-1.5 text-right text-[var(--dc-text)]">${r.costUsd.toFixed(4)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {data.totals.calls === 0 && (
            <div className="rounded-2xl border border-dashed border-[var(--dc-border)] bg-[var(--dc-surface)] p-6 text-center text-[12px] text-[var(--dc-subtle)]">
              {experimentalWorkflows
                ? "账本暂无记录，发起任意对话、工作流或空间画布任务后将实时采集 Token、TTFT 与费用数据。"
                : "账本暂无记录，发起任意对话或子代理任务后将实时采集 Token、TTFT 与费用数据。"}
            </div>
          )}
        </>
      )}
    </div>
  );
};
