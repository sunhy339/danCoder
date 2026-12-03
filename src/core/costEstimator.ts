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
  { match: /gpt-4o-mini/i, pricing: { inputPerMillion: 0.15, cachedInputPerMillion: 0.075, outputPerMillion: 0.6 } },
  { match: /gpt-4o|gpt-5|gpt-6/i, pricing: { inputPerMillion: 2.5, cachedInputPerMillion: 0.625, outputPerMillion: 10 } },
  { match: /gemini.*flash/i, pricing: { inputPerMillion: 0.15, cachedInputPerMillion: 0.0375, outputPerMillion: 0.6 } },
  { match: /gemini.*pro/i, pricing: { inputPerMillion: 1.25, cachedInputPerMillion: 0.31, outputPerMillion: 5 } },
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
