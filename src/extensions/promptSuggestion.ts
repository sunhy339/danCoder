import type { LLMProvider, LLMRequestPayload } from "../contracts/types.js";

export interface PromptSuggestionRequest {
  provider: LLMProvider;
  /** Exact main-turn payload so provider KV-cache prefix stays warm. */
  basePayload: LLMRequestPayload;
  abortSignal: AbortSignal;
  /** Skip suggestion if the last turn missed too much cache to avoid cold-cache cost spikes. */
  lastTurnUncachedTokens?: number;
}

const MAX_PARENT_UNCACHED_TOKENS = 12_000;
const SUGGESTION_TIMEOUT_MS = 12_000;

const NEXT_STEP_INSTRUCTION = [
  "[NEXT-INPUT SUGGESTION]",
  "Predict the single short message the user is most likely to type next, matching the user's language and tone.",
  "Examples: after fixing a bug -> '跑一下测试' / 'run the tests'; after completing a slice -> '提交这次改动' / '继续做下一项'; after offering clear options -> the most likely pick.",
  "Rules:",
  "- Output ONLY 2-16 words (one short phrase), no quotes, no explanation, no punctuation padding.",
  "- Never output praise ('谢谢', 'looks good'), AI-voice ('我来...', 'Let me...'), questions, or unsolicited new ideas.",
  "- If the last turn ended with an error, ambiguity, or no obvious next user input, reply with an empty string.",
].join("\n");

const SUPPRESSED_EXACT = new Set([
  "",
  "none",
  "null",
  "n/a",
  "silence",
  "silent",
  "nothing",
  "无",
  "没有",
  "跳过",
  "好的",
  "谢谢",
  "ok",
  "okay",
  "thanks",
  "thank you",
  "looks good",
  "lgtm",
]);

const AI_VOICE_PREFIX = /^(?:let me|i(?:'ll| will| can| should)|here(?:'s| is)|sure,|certainly,|我来|我可以|接下来我|建议你|你可以)/i;

export function sanitizePromptSuggestion(raw: string): string | null {
  const firstLine = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return null;

  const cleaned = firstLine
    .replace(/^[-*•>\s]+/, "")
    .replace(/^["'`「『“‘]+|["'`」』”’]+$/g, "")
    .trim();

  if (!cleaned || cleaned.length < 2 || cleaned.length > 80) return null;
  if (SUPPRESSED_EXACT.has(cleaned.toLowerCase())) return null;
  if (AI_VOICE_PREFIX.test(cleaned)) return null;
  if (/[?？]$/.test(cleaned)) return null;
  // Suppress multi-sentence paragraphs
  if (/[。.!！].+[。.!！]/.test(cleaned)) return null;

  return cleaned;
}

export function shouldSkipSuggestionForCache(lastTurnUncachedTokens?: number): boolean {
  return typeof lastTurnUncachedTokens === "number" && lastTurnUncachedTokens > MAX_PARENT_UNCACHED_TOKENS;
}

/**
 * Generates a lightweight, cache-friendly next-input suggestion by piggybacking
 * on the main conversation's exact prompt-cache prefix (system, tools, model, messages).
 * Never executes tools and fails silently on abort, timeout, or cold cache.
 */
export async function generatePromptSuggestion(req: PromptSuggestionRequest): Promise<string | null> {
  if (req.abortSignal.aborted) return null;
  if (shouldSkipSuggestionForCache(req.lastTurnUncachedTokens)) return null;
  if (req.basePayload.messages.length < 2) return null;

  const localController = new AbortController();
  const onParentAbort = () => localController.abort();
  req.abortSignal.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => localController.abort(), SUGGESTION_TIMEOUT_MS);

  try {
    let raw = "";
    const stream = req.provider.stream({
      ...req.basePayload,
      messages: [
        ...req.basePayload.messages,
        {
          role: "user",
          content: NEXT_STEP_INSTRUCTION,
        },
      ],
      abortSignal: localController.signal,
    });

    for await (const chunk of stream) {
      if (localController.signal.aborted) return null;
      if (chunk.type === "text_delta") {
        raw += chunk.delta;
        if (raw.length > 160) {
          localController.abort();
          break;
        }
      } else if (chunk.type === "tool_call_delta") {
        // Side suggestion must never invoke tools
        localController.abort();
        return null;
      }
    }

    return sanitizePromptSuggestion(raw);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    req.abortSignal.removeEventListener("abort", onParentAbort);
  }
}
