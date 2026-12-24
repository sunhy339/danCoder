import React, { useEffect, useState } from "react";
import { ExternalLink, Loader2, RefreshCw } from "lucide-react";
import type { AppState } from "../../types";
import { SettingsPageHeader } from "../../components/settings/SettingsPrimitives";
import { ObservabilityPanel } from "../observability/ObservabilityPanel";

interface UsageHistoryData {
  totalTokens: number;
  totalPromptTokens: number;
  totalCachedTokens: number;
  cacheHitRate: number;
  totalSessions: number;
  totalMessages: number;
  activeDays: number;
  streakDays: number;
  daily14: Array<{ date: string; label: string; totalTokens: number; cachedTokens: number; sessions: number }>;
}

function fmtCompactTokens(n: number): string {
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(2)} 亿`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export const UsageHistorySection: React.FC<{ state: AppState }> = ({ state }) => {
  const [history, setHistory] = useState<UsageHistoryData | null>(null);

  useEffect(() => {
    fetch("/api/usage/history")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) setHistory(d as UsageHistoryData);
      })
      .catch(() => {});
  }, []);

  const maxDayTokens = Math.max(1, ...(history?.daily14.map((d) => d.totalTokens) ?? [1]));

  return (
    <>
      <SettingsPageHeader
        title="Token 用量"
        description="汇总本机全部历史会话消耗、缓存命中率与当前会话上下文状态"
      />

      <div className="rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-5 space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="text-[12px] text-[var(--dc-muted)]">已归档会话汇总 Token</div>
            <div className="mt-1 font-mono text-[32px] font-bold tracking-tight text-[var(--dc-text)]">
              {history ? fmtCompactTokens(history.totalTokens) : "—"}
            </div>
            <div className="mt-1 text-[11px] text-[var(--dc-subtle)]">
              仅统计已保存会话摘要；下方账本含全部主/子代理调用与缓存读取明细
            </div>
          </div>
          <div className="flex flex-wrap gap-3 text-[12px]">
            <div className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3.5 py-2">
              <div className="text-[11px] text-[var(--dc-subtle)]">连续活跃</div>
              <div className="font-mono text-[15px] font-semibold text-[var(--dc-text)]">{history?.streakDays ?? 0} 天</div>
            </div>
            <div className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3.5 py-2">
              <div className="text-[11px] text-[var(--dc-subtle)]">历史会话</div>
              <div className="font-mono text-[15px] font-semibold text-[var(--dc-text)]">{history?.totalSessions ?? 0} 次</div>
            </div>
            <div className="rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3.5 py-2">
              <div className="text-[11px] text-[var(--dc-subtle)]">历史缓存命中</div>
              <div className="font-mono text-[15px] font-semibold text-emerald-700">{history?.cacheHitRate ?? 0}%</div>
            </div>
          </div>
        </div>

        {history && (
          <div>
            <div className="mb-2 flex items-center justify-between text-[11.5px] text-[var(--dc-subtle)]">
              <span>近 14 天 Token 消耗趋势</span>
              <span>峰值 {fmtCompactTokens(maxDayTokens)}</span>
            </div>
            <div className="flex h-32 items-end gap-1.5 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 pt-4 pb-2">
              {history.daily14.map((d) => {
                const pct = d.totalTokens > 0 ? Math.max(6, Math.round((d.totalTokens / maxDayTokens) * 100)) : 2;
                return (
                  <div
                    key={d.date}
                    className="group flex flex-1 flex-col items-center gap-1"
                    title={`${d.date}: ${d.totalTokens.toLocaleString()} tokens (${d.sessions} 会话)`}
                  >
                    <div className="flex h-20 w-full items-end justify-center">
                      <div
                        style={{ height: `${pct}%` }}
                        className={`w-full max-w-[20px] rounded-t-md transition-all ${
                          d.totalTokens > 0 ? "bg-zinc-800 group-hover:bg-blue-600" : "bg-[var(--dc-surface-2)]"
                        }`}
                      />
                    </div>
                    <span className="font-mono text-[9.5px] text-[var(--dc-subtle)]">{d.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <div>
        <div className="mb-2.5 text-[13px] font-semibold text-[var(--dc-text)]">当前会话实时统计</div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ["当前会话 Tokens", state.usage.totalTokens.toLocaleString()],
            ["缓存命中率", `${state.cacheHitRate}%`],
            ["当前上下文", state.contextTokens.toLocaleString()],
            ["参考费用", `$${state.estimatedCostUsd.toFixed(4)}`],
          ].map(([label, val]) => (
            <div key={label} className="rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-4">
              <div className="text-[11.5px] text-[var(--dc-subtle)]">{label}</div>
              <div className="mt-1 font-mono text-[17px] font-bold text-[var(--dc-text)]">{val}</div>
            </div>
          ))}
        </div>
      </div>

      <ObservabilityPanel />
    </>
  );
};

export const UpdateCheckCard: React.FC = () => {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{
    ok?: boolean;
    hasUpdate?: boolean;
    latestVersion?: string;
    releaseUrl?: string;
    message?: string;
    error?: string;
  } | null>(null);

  const checkUpdate = async () => {
    setChecking(true);
    try {
      const res = await fetch("/api/app/check-update");
      const data = await res.json();
      setResult(data);
    } catch (err) {
      setResult({ ok: false, error: (err as Error).message });
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[13.5px] font-semibold text-[var(--dc-text)]">应用更新与项目仓库</div>
          <div className="mt-0.5 text-[12px] text-[var(--dc-muted)]">检查 GitHub Releases 最新版本</div>
        </div>
        <div className="flex items-center gap-2">
          <a
            href="https://github.com/sunhy339/danCoder"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
          >
            <span>GitHub</span>
            <ExternalLink className="h-3 w-3" />
          </a>
          <button
            type="button"
            disabled={checking}
            onClick={() => void checkUpdate()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--dc-accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            <span>检查更新</span>
          </button>
        </div>
      </div>

      {result && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-[12px] ${
            result.error
              ? "border-rose-200 bg-rose-50 text-rose-700"
              : result.hasUpdate
                ? "border-blue-200 bg-blue-50 text-blue-700"
                : "border-emerald-200 bg-emerald-50 text-emerald-700"
          }`}
        >
          {result.error ? (
            result.error
          ) : result.hasUpdate ? (
            <span>
              发现新版本 <strong>v{result.latestVersion}</strong> —{" "}
              <a href={result.releaseUrl} target="_blank" rel="noreferrer" className="underline">
                前往下载安装包 ↗
              </a>
            </span>
          ) : (
            result.message || `当前已是最新版本 v${result.latestVersion}`
          )}
        </div>
      )}
    </div>
  );
};
