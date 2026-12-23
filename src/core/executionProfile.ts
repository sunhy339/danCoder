import type { DanCoderConfig } from "../contracts/types.js";
import { detectModelFamily, isLoopbackBaseUrl, type ModelFamily } from "./promptAdapter.js";

export interface RuntimeExecutionProfile {
  family: ModelFamily;
  isLocalLoopback: boolean;
  isCompactMode: boolean;
  isZeroCostLocal: boolean;
  allowBackgroundSideCalls: boolean;
  subagentConcurrencyLimit: number;
  label: string;
}

export interface ExecutionProfileOptions {
  /** True when the user explicitly enabled Agent Team / Coordinator collaboration mode. */
  teamMode?: boolean;
  /** Optional model override (e.g. fallback model). */
  modelOverride?: string;
}

/**
 * Single Source of Truth for cross-cutting runtime execution capabilities.
 *
 * Every subsystem (prompt adaptation, ToolPipeline lean surface, SubagentRunner concurrency,
 * background title/suggestion guards, and cost estimation) reads from this profile rather than
 * maintaining ad-hoc `isLoopback` / `detectModelFamily` checks that drift out of sync.
 */
export function resolveExecutionProfile(
  config: Pick<DanCoderConfig, "model" | "baseUrl" | "maxConcurrentSubagents">,
  options?: ExecutionProfileOptions,
): RuntimeExecutionProfile {
  const activeModel = (options?.modelOverride || config.model || "").trim();
  const family = detectModelFamily(activeModel);
  const isLocalLoopback = isLoopbackBaseUrl(config.baseUrl);
  const isCompactMode = family === "compact-local";
  const isZeroCostLocal = isLocalLoopback || /\bollama\b/i.test(activeModel);
  const configuredConcurrency = Math.max(1, Math.min(16, config.maxConcurrentSubagents ?? 4));
  const subagentConcurrencyLimit =
    isLocalLoopback && !options?.teamMode ? 1 : configuredConcurrency;
  const allowBackgroundSideCalls = !isLocalLoopback;

  const modeTag = isLocalLoopback
    ? options?.teamMode
      ? "本地多槽"
      : "本地单槽"
    : "云端";
  const surfaceTag = isCompactMode ? "精简工具" : "全量工具";

  return {
    family,
    isLocalLoopback,
    isCompactMode,
    isZeroCostLocal,
    allowBackgroundSideCalls,
    subagentConcurrencyLimit,
    label: `${modeTag} · ${surfaceTag}`,
  };
}

export { isLoopbackBaseUrl };
