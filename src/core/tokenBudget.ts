export const DEFAULT_BUDGET_COMPLETION_RATIO = 0.9;
export const DEFAULT_DIMINISHING_DELTA_TOKENS = 500;
export const DEFAULT_MIN_DIMINISHING_CONTINUATIONS = 3;

export interface TurnBudgetTracker {
  continuationCount: number;
  lastDeltaTokens: number;
  lastObservedTokens: number;
  startedAt: number;
}

export function createTurnBudgetTracker(): TurnBudgetTracker {
  return {
    continuationCount: 0,
    lastDeltaTokens: 0,
    lastObservedTokens: 0,
    startedAt: Date.now(),
  };
}

export interface TurnBudgetContinueDecision {
  action: "continue";
  nudgeMessage: string;
  continuationCount: number;
  pct: number;
  usedTokens: number;
  budget: number;
}

export interface TurnBudgetStopSummary {
  continuationCount: number;
  pct: number;
  usedTokens: number;
  budget: number;
  diminishingReturns: boolean;
  durationMs: number;
}

export interface TurnBudgetStopDecision {
  action: "stop";
  summary: TurnBudgetStopSummary | null;
}

export type TurnBudgetDecision = TurnBudgetContinueDecision | TurnBudgetStopDecision;

/**
 * Evaluates whether an active turn with an explicit output-token budget should continue
 * working or stop cleanly—including a diminishing-returns circuit breaker that halts
 * continuation once two consecutive continuation steps produce fewer than `diminishingDeltaTokens`.
 */
export function evaluateTurnTokenBudget(
  tracker: TurnBudgetTracker,
  options: {
    budget?: number | null;
    usedTokens: number;
    isSubagent?: boolean;
    completionRatio?: number;
    diminishingDeltaTokens?: number;
    minDiminishingContinuations?: number;
  },
): TurnBudgetDecision {
  const budget = options.budget ?? null;
  if (options.isSubagent || budget === null || !Number.isFinite(budget) || budget <= 0) {
    return { action: "stop", summary: null };
  }

  const completionRatio = options.completionRatio ?? DEFAULT_BUDGET_COMPLETION_RATIO;
  const diminishingDelta = options.diminishingDeltaTokens ?? DEFAULT_DIMINISHING_DELTA_TOKENS;
  const minContinuations =
    options.minDiminishingContinuations ?? DEFAULT_MIN_DIMINISHING_CONTINUATIONS;

  const usedTokens = Math.max(0, options.usedTokens);
  const pct = Math.min(100, Math.round((usedTokens / budget) * 100));
  const deltaSinceLastCheck = Math.max(0, usedTokens - tracker.lastObservedTokens);

  const isDiminishing =
    tracker.continuationCount >= minContinuations &&
    deltaSinceLastCheck < diminishingDelta &&
    tracker.lastDeltaTokens < diminishingDelta;

  if (!isDiminishing && usedTokens < budget * completionRatio) {
    tracker.continuationCount += 1;
    tracker.lastDeltaTokens = deltaSinceLastCheck;
    tracker.lastObservedTokens = usedTokens;
    const remaining = Math.max(0, budget - usedTokens);
    return {
      action: "continue",
      nudgeMessage: `Task token budget progress: ${usedTokens.toLocaleString()} / ${budget.toLocaleString()} tokens (${pct}%, ~${remaining.toLocaleString()} remaining). Continue deepening implementation, edge-case coverage, and verification if meaningful work remains.`,
      continuationCount: tracker.continuationCount,
      pct,
      usedTokens,
      budget,
    };
  }

  if (isDiminishing || tracker.continuationCount > 0) {
    return {
      action: "stop",
      summary: {
        continuationCount: tracker.continuationCount,
        pct,
        usedTokens,
        budget,
        diminishingReturns: isDiminishing,
        durationMs: Date.now() - tracker.startedAt,
      },
    };
  }

  return { action: "stop", summary: null };
}
