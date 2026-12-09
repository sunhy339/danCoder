import fs from "node:fs";
import path from "node:path";
import type { SessionRecord } from "../contracts/types.js";
import { estimateUsageCostUsd } from "../core/costEstimator.js";

export interface UsageInsightsReport {
  days: number;
  sessionCount: number;
  userTurns: number;
  assistantTurns: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalCachedTokens: number;
  cacheHitRatePct: number;
  estimatedTotalCostUsd: number;
  topTools: Array<{ name: string; count: number; errors: number }>;
  topModels: Array<{ model: string; sessions: number }>;
}

/**
 * Zero-LLM deterministic usage & trajectory insights analyzer (/insights).
 * Scans recent session JSONL files under sessionsRoot to compute token/cost,
 * cache efficiency, model breakdown, and tool call / error hotspots.
 */
export function computeUsageInsights(sessionsRoot: string, days = 7): UsageInsightsReport {
  const safeDays = Math.max(1, Math.min(90, Math.round(days) || 7));
  const cutoff = Date.now() - safeDays * 24 * 60 * 60 * 1000;

  let sessionCount = 0;
  let userTurns = 0;
  let assistantTurns = 0;
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalCachedTokens = 0;
  let estimatedTotalCostUsd = 0;

  const toolCounts = new Map<string, { count: number; errors: number }>();
  const modelCounts = new Map<string, number>();

  if (fs.existsSync(sessionsRoot)) {
    const entries = fs.readdirSync(sessionsRoot, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const jsonlPath = path.join(sessionsRoot, ent.name, "session.jsonl");
      if (!fs.existsSync(jsonlPath)) continue;

      let stat: fs.Stats;
      try {
        stat = fs.statSync(jsonlPath);
      } catch {
        continue;
      }
      if (stat.mtimeMs < cutoff) continue;

      let raw = "";
      try {
        raw = fs.readFileSync(jsonlPath, "utf8");
      } catch {
        continue;
      }

      let model = "unknown";
      let hasMessages = false;
      const callIdToTool = new Map<string, string>();
      let sessPrompt = 0;
      let sessCompletion = 0;
      let sessCached = 0;

      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        let rec: SessionRecord;
        try {
          rec = JSON.parse(line) as SessionRecord;
        } catch {
          continue;
        }
        if (rec.type === "meta") {
          if (rec.model) model = rec.model;
          continue;
        }
        if (rec.type !== "message") continue;
        hasMessages = true;

        if (rec.usage) {
          sessPrompt += rec.usage.promptTokens || 0;
          sessCompletion += rec.usage.completionTokens || 0;
          sessCached += rec.usage.cachedTokens || 0;
        }

        const msg = rec.message;
        if (msg.role === "user") {
          userTurns += 1;
        } else if (msg.role === "assistant") {
          assistantTurns += 1;
          if (Array.isArray(msg.toolCalls)) {
            for (const tc of msg.toolCalls) {
              const tName = tc.name || "unknown";
              if (tc.id) callIdToTool.set(tc.id, tName);
              const cur = toolCounts.get(tName) ?? { count: 0, errors: 0 };
              cur.count += 1;
              toolCounts.set(tName, cur);
            }
          }
        } else if (msg.role === "tool") {
          const isErr =
            typeof msg.content === "string" &&
            (/^\s*(?:Error|Failed|Tool error|Command failed|Exit code [1-9])/i.test(msg.content) ||
              msg.content.includes('"isError":true'));
          if (isErr && msg.toolCallId) {
            const tName = callIdToTool.get(msg.toolCallId);
            if (tName) {
              const cur = toolCounts.get(tName) ?? { count: 0, errors: 0 };
              cur.errors += 1;
              toolCounts.set(tName, cur);
            }
          }
        }
      }

      if (!hasMessages) continue;
      sessionCount += 1;
      modelCounts.set(model, (modelCounts.get(model) ?? 0) + 1);
      totalPromptTokens += sessPrompt;
      totalCompletionTokens += sessCompletion;
      totalCachedTokens += sessCached;
      estimatedTotalCostUsd += estimateUsageCostUsd(model, {
        promptTokens: sessPrompt,
        completionTokens: sessCompletion,
        cachedTokens: sessCached,
        totalTokens: sessPrompt + sessCompletion,
      });
    }
  }

  const cacheHitRatePct =
    totalPromptTokens > 0 ? Math.round((totalCachedTokens / totalPromptTokens) * 100) : 0;

  const topTools = Array.from(toolCounts.entries())
    .map(([name, v]) => ({ name, count: v.count, errors: v.errors }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  const topModels = Array.from(modelCounts.entries())
    .map(([model, sessions]) => ({ model, sessions }))
    .sort((a, b) => b.sessions - a.sessions)
    .slice(0, 5);

  return {
    days: safeDays,
    sessionCount,
    userTurns,
    assistantTurns,
    totalPromptTokens,
    totalCompletionTokens,
    totalCachedTokens,
    cacheHitRatePct,
    estimatedTotalCostUsd: Number(estimatedTotalCostUsd.toFixed(4)),
    topTools,
    topModels,
  };
}

export function formatInsightsMarkdown(report: UsageInsightsReport): string {
  const totalTokens = report.totalPromptTokens + report.totalCompletionTokens;
  const lines: string[] = [
    `### 📊 使用洞察报告（最近 ${report.days} 天）`,
    `- **统计概览**：会话 **${report.sessionCount}** 个 · 对话轮次 **${report.userTurns}** 轮 · 缓存命中率 **${report.cacheHitRatePct}%** · 预估费用 **$${report.estimatedTotalCostUsd.toFixed(4)}**`,
    `- **Token 消耗**：总计 ${totalTokens}（输入 ${report.totalPromptTokens} / 输出 ${report.totalCompletionTokens} / 缓存 ${report.totalCachedTokens}）`,
  ];
  if (report.topModels.length > 0) {
    lines.push(
      `- **常用模型**：${report.topModels.map((m) => `\`${m.model}\` (${m.sessions})`).join(" · ")}`,
    );
  }
  if (report.topTools.length > 0) {
    lines.push("", "**高频工具调用（Top 8）**：");
    for (const t of report.topTools) {
      const errTag = t.errors > 0 ? ` · 失败 ${t.errors}` : "";
      lines.push(`- \`${t.name}\` · ${t.count} 次${errTag}`);
    }
  }
  return lines.join("\n");
}
