import type { TokenUsage } from "../contracts/types.js";

interface ModelPricing {
  /** USD per 1M uncached input tokens */
  inputPerMillion: number;
  /** USD per 1M cached input tokens */
  cachedInputPerMillion: number;
  /** USD per 1M output tokens */
  outputPerMillion: number;
}

const PRICING_TABLE: Array<{ match: RegExp; pricing: ModelPricing }> = [
  { match: /claude.*opus/i, pricing: { inputPerMillion: 15, cachedInputPerMillion: 1.5, outputPerMillion: 75 } },
  { match: /claude.*sonnet/i, pricing: { inputPerMillion: 3, cachedInputPerMillion: 0.3, outputPerMillion: 15 } },
  { match: /claude.*haiku/i, pricing: { inputPerMillion: 0.8, cachedInputPerMillion: 0.08, outputPerMillion: 4 } },
  { match: /deepseek/i, pricing: { inputPerMillion: 0.27, cachedInputPerMillion: 0.07, outputPerMillion: 1.1 } },
  { match: /gpt-4o-mini|o4-mini/i, pricing: { inputPerMillion: 0.15, cachedInputPerMillion: 0.075, outputPerMillion: 0.6 } },
  { match: /gpt-4o|gpt-5|gpt-6|\bo3\b/i, pricing: { inputPerMillion: 2.5, cachedInputPerMillion: 0.625, outputPerMillion: 10 } },
  { match: /gemini.*flash/i, pricing: { inputPerMillion: 0.15, cachedInputPerMillion: 0.0375, outputPerMillion: 0.6 } },
  { match: /gemini.*pro/i, pricing: { inputPerMillion: 1.25, cachedInputPerMillion: 0.31, outputPerMillion: 5 } },
  { match: /minimax/i, pricing: { inputPerMillion: 0.3, cachedInputPerMillion: 0.08, outputPerMillion: 1.2 } },
  { match: /qwen/i, pricing: { inputPerMillion: 0.4, cachedInputPerMillion: 0.1, outputPerMillion: 1.2 } },
  { match: /glm/i, pricing: { inputPerMillion: 0.5, cachedInputPerMillion: 0.12, outputPerMillion: 2.0 } },
  { match: /kimi|moonshot/i, pricing: { inputPerMillion: 0.6, cachedInputPerMillion: 0.15, outputPerMillion: 2.5 } },
];

const DEFAULT_PRICING: ModelPricing = {
  inputPerMillion: 2.0,
  cachedInputPerMillion: 0.5,
  outputPerMillion: 8.0,
};

/**
 * Node: native_os_sandbox_tui_pro (Cost Estimator)
 * Estimates session USD spend accounting for Prompt Cache read discounts.
 */
export function estimateUsageCostUsd(model: string, usage: TokenUsage): number {
  const entry = PRICING_TABLE.find((p) => p.match.test(model));
  const rate = entry?.pricing ?? DEFAULT_PRICING;

  const cached = Math.min(usage.promptTokens, usage.cachedTokens ?? 0);
  const uncached = Math.max(0, usage.promptTokens - cached);

  const cost =
    (uncached / 1_000_000) * rate.inputPerMillion +
    (cached / 1_000_000) * rate.cachedInputPerMillion +
    (usage.completionTokens / 1_000_000) * rate.outputPerMillion;

  return cost;
}

export function hasKnownModelPricing(model: string): boolean {
  if (!model || !model.trim()) return false;
  return PRICING_TABLE.some((p) => p.match.test(model));
}

export function formatEstimatedPlanCost(
  model: string,
  estimatedTokens: number,
): { known: boolean; estimatedUsd: number | null; display: string } {
  if (!hasKnownModelPricing(model)) {
    return { known: false, estimatedUsd: null, display: "费用未知" };
  }
  const usd = estimateTokensCostUsd(model, estimatedTokens);
  return {
    known: true,
    estimatedUsd: Number(usd.toFixed(4)),
    display: usd < 0.01 ? "约 <$0.01" : `约 $${usd.toFixed(2)}`,
  };
}

/**
 * Blended cost estimate when only totalTokens is tracked (e.g. subagent summaries).
 * Assumes a conservative 75% input / 25% output mix.
 */
export function estimateTokensCostUsd(model: string, totalTokens: number): number {
  if (!Number.isFinite(totalTokens) || totalTokens <= 0) return 0;
  const promptTokens = Math.round(totalTokens * 0.75);
  const completionTokens = Math.max(0, totalTokens - promptTokens);
  return estimateUsageCostUsd(model, {
    promptTokens,
    completionTokens,
    totalTokens,
  });
}
