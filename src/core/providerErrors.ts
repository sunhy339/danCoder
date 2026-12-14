import { ProviderLimitError } from "./providerFetch.js";

const MIN_LEARNED_CONTEXT_TOKENS = 4_000;
const MAX_LEARNED_CONTEXT_TOKENS = 2_000_000;

export function parseProviderContextLimit(errorMessage: string): number | null {
  if (!errorMessage) return null;
  const patterns: RegExp[] = [
    /maximum context length(?:\s+is|\s*:|\s+of)?\s*([\d,]+)\s*tokens?/i,
    /max(?:imum)?\s+(?:input\s+|prompt\s+)?context\s*(?:window|length|size|tokens?)(?:\s+is|\s*:|\s+of)?\s*([\d,]+)/i,
    /tokens?\s*>\s*([\d,]+)\s*maximum/i,
    /exceeds?\s+(?:the\s+)?max(?:imum)?(?:\s+number\s+of)?\s*(?:input\s+|prompt\s+|context\s+)?tokens?(?:\s+allowed)?\s*\(?([\d,]+)\)?/i,
    /(?:context|token)\s+limit(?:\s+is|\s+of|\s*:)?\s*([\d,]+)\s*tokens?/i,
  ];
  for (const re of patterns) {
    const match = errorMessage.match(re);
    if (!match?.[1]) continue;
    const parsed = Number.parseInt(match[1].replace(/,/g, ""), 10);
    if (
      Number.isFinite(parsed) &&
      parsed >= MIN_LEARNED_CONTEXT_TOKENS &&
      parsed <= MAX_LEARNED_CONTEXT_TOKENS
    ) {
      return parsed;
    }
  }
  return null;
}

export class ContextLengthExceededError extends Error {
  readonly reportedContextLimit?: number;

  constructor(message: string) {
    super(message);
    this.name = "ContextLengthExceededError";
    const parsed = parseProviderContextLimit(message);
    if (parsed !== null) {
      this.reportedContextLimit = parsed;
    }
  }
}

export class ProviderHTTPError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(`HTTP ${status}: ${message}`);
    this.name = "ProviderHTTPError";
  }
}

export function isMaxOutputTokensFinish(finishReason?: string): boolean {
  if (!finishReason) return false;
  const norm = finishReason.trim().toLowerCase();
  return norm === "length" || norm === "max_tokens" || norm === "max_output_tokens";
}

/**
 * Returns true for transient mid-stream stalls and network drops where
 * re-attempting the same LLM step after a brief backoff is safe.
 * Note: HTTP 429/5xx are already retried by `fetchWithProviderRetry` at the transport
 * layer, so by the time a `ProviderHTTPError` reaches `ReActLoop`, it should go
 * straight to `fallbackModel` rather than retrying the primary model again.
 */
export function isRetryableStreamError(err: unknown): boolean {
  if (err instanceof ContextLengthExceededError) return false;
  if (err instanceof ProviderHTTPError) return false;
  if (err instanceof ProviderLimitError) {
    return /timeout|无响应|超时/i.test(err.message);
  }
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (/^aborted$/i.test(msg.trim()) || (err instanceof Error && err.name === "AbortError")) {
    return false;
  }
  return /(idle timeout|stream idle|无响应|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EPIPE|socket hang up|premature close|terminated|fetch failed|network error)/i.test(
    msg,
  );
}

/**
 * Returns true when an error should fail over to the user's configured `fallbackModel`
 * (covers 429/5xx, provider timeouts, stream stalls, and transient network resets).
 */
export function isFallbackEligibleError(err: unknown): boolean {
  if (err instanceof ContextLengthExceededError) return false;
  if (err instanceof ProviderLimitError) return true;
  if (err instanceof ProviderHTTPError) {
    return (
      err.status === 429 ||
      err.status === 500 ||
      err.status === 502 ||
      err.status === 503 ||
      err.status === 504 ||
      err.status === 529
    );
  }
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /(429|500|502|503|504|529|idle timeout|无响应|model_not_available|overloaded|service[_\s-]?unavailable|temporarily unavailable|当前模型暂时不可用|ECONNRESET|ETIMEDOUT|socket hang up)/i.test(
    msg,
  );
}
