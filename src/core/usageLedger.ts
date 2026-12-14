import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { estimateUsageCostUsd } from "./costEstimator.js";

export type UsageSource = "chat" | "workflow" | "spatial" | "subagent" | "aux";

export interface UsageLedgerEntry {
  ts: number;
  source: UsageSource;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
  costUsd: number;
  ttftMs?: number;
  durationMs?: number;
  steps?: number;
  toolCalls?: number;
  toolErrors?: number;
  ok?: boolean;
  sessionId?: string;
  runId?: string;
  nodeId?: string;
  nodeName?: string;
  workspace?: string;
}

export interface UsageSourceBucket {
  source: UsageSource;
  calls: number;
  totalTokens: number;
  cachedTokens: number;
  costUsd: number;
}

export interface UsageModelBucket {
  model: string;
  provider: string;
  calls: number;
  totalTokens: number;
  cachedTokens: number;
  cacheHitRate: number;
  costUsd: number;
  avgTtftMs: number | null;
}

export interface UsageDailyPoint {
  date: string;
  label: string;
  totalTokens: number;
  cachedTokens: number;
  costUsd: number;
  calls: number;
}

export interface ObservabilitySummary {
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
  bySource: UsageSourceBucket[];
  byModel: UsageModelBucket[];
  daily: UsageDailyPoint[];
  recent: UsageLedgerEntry[];
}

export function getDefaultUsageLedgerPath(): string {
  return path.join(os.homedir(), ".dancoder", "usage-ledger.jsonl");
}

function toDayKey(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

let dirEnsured = false;

/**
 * Appends a single LLM/agent usage entry to the persistent JSONL ledger asynchronously.
 * Non-fatal: never throws or blocks the caller.
 */
export function recordUsageEntry(
  input: Omit<UsageLedgerEntry, "ts" | "costUsd" | "cachedTokens" | "totalTokens"> & {
    ts?: number;
    cachedTokens?: number;
    totalTokens?: number;
    costUsd?: number;
  },
  ledgerPath = getDefaultUsageLedgerPath(),
): void {
  try {
    const promptTokens = Math.max(0, Math.round(input.promptTokens || 0));
    const completionTokens = Math.max(0, Math.round(input.completionTokens || 0));
    const cachedTokens = Math.max(0, Math.round(input.cachedTokens || 0));
    const totalTokens = Math.max(
      promptTokens + completionTokens,
      Math.round(input.totalTokens || 0),
    );
    const model = (input.model || "unknown").trim();
    const costUsd =
      typeof input.costUsd === "number" && Number.isFinite(input.costUsd)
        ? Number(input.costUsd.toFixed(6))
        : Number(
            estimateUsageCostUsd(model, {
              promptTokens,
              completionTokens,
              totalTokens,
              cachedTokens,
            }).toFixed(6),
          );

    const entry: UsageLedgerEntry = {
      ts: input.ts ?? Date.now(),
      source: input.source,
      provider: (input.provider || "default").trim(),
      model,
      promptTokens,
      completionTokens,
      cachedTokens,
      totalTokens,
      costUsd,
      ...(typeof input.ttftMs === "number" && Number.isFinite(input.ttftMs) ? { ttftMs: Math.round(input.ttftMs) } : {}),
      ...(typeof input.durationMs === "number" && Number.isFinite(input.durationMs) ? { durationMs: Math.round(input.durationMs) } : {}),
      ...(typeof input.steps === "number" ? { steps: input.steps } : {}),
      ...(typeof input.toolCalls === "number" ? { toolCalls: input.toolCalls } : {}),
      ...(typeof input.toolErrors === "number" ? { toolErrors: input.toolErrors } : {}),
      ...(typeof input.ok === "boolean" ? { ok: input.ok } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.runId ? { runId: input.runId } : {}),
      ...(input.nodeId ? { nodeId: input.nodeId } : {}),
      ...(input.nodeName ? { nodeName: input.nodeName } : {}),
      ...(input.workspace ? { workspace: input.workspace } : {}),
    };

    const line = `${JSON.stringify(entry)}\n`;
    if (ledgerPath === getDefaultUsageLedgerPath() && dirEnsured) {
      void fs.promises.appendFile(ledgerPath, line, "utf8").catch(() => {});
    } else {
      void fs.promises
        .mkdir(path.dirname(ledgerPath), { recursive: true })
        .then(() => {
          if (ledgerPath === getDefaultUsageLedgerPath()) dirEnsured = true;
          return fs.promises.appendFile(ledgerPath, line, "utf8");
        })
        .catch(() => {});
    }
  } catch {
    // non-fatal observability write
  }
}

export function queryUsageSummary(opts?: {
  days?: number;
  dailyBudgetUsd?: number;
  ledgerPath?: string;
}): ObservabilitySummary {
  const days = Math.max(1, Math.min(90, Math.floor(opts?.days ?? 14)));
  const ledgerPath = opts?.ledgerPath ?? getDefaultUsageLedgerPath();
  const dailyBudgetUsd = Math.max(0, opts?.dailyBudgetUsd ?? 0);
  const now = Date.now();
  const cutoffTs = now - days * 86_400_000;
  const todayKey = toDayKey(now);

  const entries: UsageLedgerEntry[] = [];
  if (fs.existsSync(ledgerPath)) {
    try {
      const raw = fs.readFileSync(ledgerPath, "utf8");
      const lines = raw.split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as UsageLedgerEntry;
          if (typeof parsed?.ts === "number" && parsed.ts >= cutoffTs) {
            entries.push(parsed);
          }
        } catch {
          // ignore malformed line
        }
      }
    } catch {
      // ignore read failure
    }
  }

  let promptTokens = 0;
  let completionTokens = 0;
  let cachedTokens = 0;
  let totalTokens = 0;
  let costUsd = 0;
  let toolCalls = 0;
  let toolErrors = 0;
  let okCount = 0;
  const ttfts: number[] = [];
  const durations: number[] = [];

  const sourceMap = new Map<UsageSource, UsageSourceBucket>();
  const modelMap = new Map<
    string,
    { model: string; provider: string; calls: number; promptTokens: number; totalTokens: number; cachedTokens: number; costUsd: number; ttftSum: number; ttftCount: number }
  >();

  // Pre-seed daily buckets for continuous N-day chart
  const dailyMap = new Map<string, UsageDailyPoint>();
  for (let i = days - 1; i >= 0; i--) {
    const key = toDayKey(now - i * 86_400_000);
    dailyMap.set(key, {
      date: key,
      label: key.slice(5),
      totalTokens: 0,
      cachedTokens: 0,
      costUsd: 0,
      calls: 0,
    });
  }

  let todayTokens = 0;
  let todayCost = 0;
  let todayCalls = 0;

  for (const e of entries) {
    promptTokens += e.promptTokens || 0;
    completionTokens += e.completionTokens || 0;
    cachedTokens += e.cachedTokens || 0;
    totalTokens += e.totalTokens || 0;
    costUsd += e.costUsd || 0;
    toolCalls += e.toolCalls || 0;
    toolErrors += e.toolErrors || 0;
    if (e.ok !== false) okCount += 1;
    if (typeof e.ttftMs === "number" && e.ttftMs > 0) ttfts.push(e.ttftMs);
    if (typeof e.durationMs === "number" && e.durationMs > 0) durations.push(e.durationMs);

    const src = e.source || "chat";
    const sb = sourceMap.get(src) ?? { source: src, calls: 0, totalTokens: 0, cachedTokens: 0, costUsd: 0 };
    sb.calls += 1;
    sb.totalTokens += e.totalTokens || 0;
    sb.cachedTokens += e.cachedTokens || 0;
    sb.costUsd += e.costUsd || 0;
    sourceMap.set(src, sb);

    const mKey = `${e.provider || "default"}::${e.model || "unknown"}`;
    const mb = modelMap.get(mKey) ?? {
      model: e.model || "unknown",
      provider: e.provider || "default",
      calls: 0,
      promptTokens: 0,
      totalTokens: 0,
      cachedTokens: 0,
      costUsd: 0,
      ttftSum: 0,
      ttftCount: 0,
    };
    mb.calls += 1;
    mb.promptTokens += e.promptTokens || 0;
    mb.totalTokens += e.totalTokens || 0;
    mb.cachedTokens += e.cachedTokens || 0;
    mb.costUsd += e.costUsd || 0;
    if (typeof e.ttftMs === "number" && e.ttftMs > 0) {
      mb.ttftSum += e.ttftMs;
      mb.ttftCount += 1;
    }
    modelMap.set(mKey, mb);

    const dayKey = toDayKey(e.ts);
    const dp = dailyMap.get(dayKey);
    if (dp) {
      dp.totalTokens += e.totalTokens || 0;
      dp.cachedTokens += e.cachedTokens || 0;
      dp.costUsd += e.costUsd || 0;
      dp.calls += 1;
    }
    if (dayKey === todayKey) {
      todayTokens += e.totalTokens || 0;
      todayCost += e.costUsd || 0;
      todayCalls += 1;
    }
  }

  ttfts.sort((a, b) => a - b);
  const avgTtftMs = ttfts.length > 0 ? Math.round(ttfts.reduce((s, v) => s + v, 0) / ttfts.length) : null;
  const p95TtftMs = ttfts.length > 0 ? ttfts[Math.min(ttfts.length - 1, Math.floor(ttfts.length * 0.95))] : null;
  const avgDurationMs =
    durations.length > 0 ? Math.round(durations.reduce((s, v) => s + v, 0) / durations.length) : null;

  const bySource = [...sourceMap.values()].sort((a, b) => b.totalTokens - a.totalTokens);
  const byModel: UsageModelBucket[] = [...modelMap.values()]
    .map((m) => ({
      model: m.model,
      provider: m.provider,
      calls: m.calls,
      totalTokens: m.totalTokens,
      cachedTokens: m.cachedTokens,
      cacheHitRate: m.promptTokens > 0 ? Math.round((m.cachedTokens / m.promptTokens) * 100) : 0,
      costUsd: Number(m.costUsd.toFixed(6)),
      avgTtftMs: m.ttftCount > 0 ? Math.round(m.ttftSum / m.ttftCount) : null,
    }))
    .sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens)
    .slice(0, 12);

  const budgetPct = dailyBudgetUsd > 0 ? Math.min(999, Math.round((todayCost / dailyBudgetUsd) * 100)) : 0;

  return {
    days,
    totals: {
      calls: entries.length,
      promptTokens,
      completionTokens,
      cachedTokens,
      totalTokens,
      cacheHitRate: promptTokens > 0 ? Math.round((cachedTokens / promptTokens) * 100) : 0,
      costUsd: Number(costUsd.toFixed(6)),
      avgTtftMs,
      p95TtftMs,
      avgDurationMs,
      toolCalls,
      toolErrors,
      toolSuccessRate: toolCalls > 0 ? Math.round(((toolCalls - toolErrors) / toolCalls) * 100) : null,
      okRate: entries.length > 0 ? Math.round((okCount / entries.length) * 100) : 100,
    },
    today: {
      date: todayKey,
      totalTokens: todayTokens,
      costUsd: Number(todayCost.toFixed(6)),
      calls: todayCalls,
      budgetUsd: dailyBudgetUsd,
      budgetPct,
      budgetExceeded: dailyBudgetUsd > 0 && todayCost >= dailyBudgetUsd,
    },
    bySource,
    byModel,
    daily: [...dailyMap.values()].map((d) => ({ ...d, costUsd: Number(d.costUsd.toFixed(6)) })),
    recent: entries.slice(-25).reverse(),
  };
}
