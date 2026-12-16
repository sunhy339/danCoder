import type { ChatMessage, DanCoderConfig, LLMProvider, LLMRequestPayload } from "../contracts/types.js";
import { VALID_MEMORY_TYPES, type MemoryStore, type MemoryTopicType } from "./memoryStore.js";

export interface ExtractedMemoryItem {
  topic: string;
  summary: string;
  content: string;
  type?: MemoryTopicType;
}

export interface AutoMemoryExtractResult {
  ran: boolean;
  reason?: "in_flight" | "below_threshold" | "manual_write_present" | "empty" | "error";
  savedTopics: string[];
}

export interface AutoMemoryExtractParams {
  sessionId: string;
  messages: readonly ChatMessage[];
  memoryStore: MemoryStore;
  provider: LLMProvider;
  config: Pick<DanCoderConfig, "model" | "fastModel">;
  minNewMessages?: number;
  abortSignal?: AbortSignal;
  onSaved?: (savedTopics: string[]) => void;
}

export const AUTO_MEMORY_MIN_NEW_MESSAGES = 6;
export const AUTO_MEMORY_FAST_TRIGGER_MESSAGES = 2;

const USER_CORRECTION_OR_PREF_RE =
  /(太慢了|太碎了|别这样|不要再|不要用|以后(?:都|请|改成|直接)|改成|一口气|不对|错了|搞错|记住|偏好|规范|习惯|wrong|instead|don't do|never do|always use|prefer|too slow)/i;

/**
 * Detects whether recent user messages contain an explicit correction or durable preference signal,
 * enabling immediate post-turn feedback memory extraction (instead of waiting for 6 messages).
 */
export function hasUserCorrectionOrPreferenceSignal(messages: readonly ChatMessage[]): boolean {
  for (const m of messages) {
    if (m.role !== "user") continue;
    const text = (m.content ?? "").trim();
    if (text && USER_CORRECTION_OR_PREF_RE.test(text)) {
      return true;
    }
  }
  return false;
}

/**
 * Detects a multi-step error -> resolution procedural trajectory (MemP style):
 * at least 1 failed tool call followed later in the slice by successful tool execution.
 */
export function hasProceduralResolutionTrajectory(messages: readonly ChatMessage[]): boolean {
  let sawError = false;
  let successesAfterError = 0;
  let totalToolResults = 0;
  for (const m of messages) {
    if (m.role !== "tool") continue;
    totalToolResults += 1;
    const content = m.content ?? "";
    const isErr =
      Boolean((m as { isError?: boolean }).isError) ||
      /^(?:Error|EXIT_CODE:\s*[1-9]|Blocked|Permission denied|InputValidationError|Tool execution threw)/i.test(
        content.trim(),
      );
    if (isErr) {
      sawError = true;
    } else if (sawError) {
      successesAfterError += 1;
    }
  }
  return sawError && successesAfterError >= 1 && totalToolResults >= 3;
}

/**
 * Checks whether the main agent already wrote memory via `memory_write` since `cursorIndex`.
 */
export function hasManualMemoryWriteSince(messages: readonly ChatMessage[], cursorIndex: number): boolean {
  const start = Math.max(0, Math.min(cursorIndex, messages.length));
  for (let i = start; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "assistant" && m.toolCalls?.some((tc) => tc.name === "memory_write")) {
      return true;
    }
  }
  return false;
}

/**
 * Parses a strict JSON array of extracted durable memories from LLM output (tolerates markdown fences).
 */
export function parseExtractedMemories(raw: string): ExtractedMemoryItem[] {
  const trimmed = (raw || "").trim();
  if (!trimmed) return [];
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = unfenced.indexOf("[");
  const end = unfenced.lastIndexOf("]");
  if (start === -1 || end <= start) return [];
  try {
    const parsed = JSON.parse(unfenced.slice(start, end + 1));
    if (!Array.isArray(parsed)) return [];
    const out: ExtractedMemoryItem[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const topic = String(obj.topic ?? "").trim();
      const summary = String(obj.summary ?? "").trim();
      const content = String(obj.content ?? "").trim();
      const rawType = String(obj.type ?? "").trim().toLowerCase() as MemoryTopicType;
      const type = VALID_MEMORY_TYPES.includes(rawType) ? rawType : undefined;
      if (topic && summary && content) {
        out.push({
          topic: topic.slice(0, 60),
          summary: summary.slice(0, 160),
          content: content.slice(0, 2000),
          ...(type ? { type } : {}),
        });
      }
      if (out.length >= 3) break;
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Background post-turn durable memory extractor:
 * - Mutually exclusive with explicit `memory_write` calls by the main agent
 * - Throttled by message cursor (`AUTO_MEMORY_MIN_NEW_MESSAGES`) and in-flight mutex
 * - Uses `fastModel` with zero tool overhead to save durable project facts & debugging lessons
 */
export class AutoMemoryExtractor {
  private inFlight = false;
  private pendingParams: AutoMemoryExtractParams | null = null;
  private inFlightPromises = new Set<Promise<unknown>>();
  private lastCursorBySession = new Map<string, number>();

  resetSession(sessionId: string): void {
    this.lastCursorBySession.delete(sessionId);
    if (this.pendingParams?.sessionId === sessionId) {
      this.pendingParams = null;
    }
  }

  private trackPromise<T>(p: Promise<T>): Promise<T> {
    this.inFlightPromises.add(p);
    void p.finally(() => {
      this.inFlightPromises.delete(p);
    });
    return p;
  }

  /**
   * Waits for any active (and coalesced trailing) background extraction runs to settle,
   * bounded by `timeoutMs` so graceful shutdown never hangs indefinitely.
   */
  async drainPending(timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    while (this.inFlightPromises.size > 0) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const batch = Array.from(this.inFlightPromises);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.allSettled(batch),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, remaining);
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }
  }

  extractIfEligible(params: AutoMemoryExtractParams): Promise<AutoMemoryExtractResult> {
    if (this.inFlight) {
      // Trailing coalesce: remember the latest eligible trigger instead of dropping it
      this.pendingParams = params;
      return Promise.resolve({ ran: false, reason: "in_flight", savedTopics: [] });
    }
    return this.trackPromise(this.runExtraction(params));
  }

  private async runExtraction(params: AutoMemoryExtractParams): Promise<AutoMemoryExtractResult> {
    const { sessionId, messages, memoryStore, provider, config, abortSignal, onSaved } = params;
    const minNew = params.minNewMessages ?? AUTO_MEMORY_MIN_NEW_MESSAGES;
    const prevCursor = this.lastCursorBySession.get(sessionId) ?? 0;
    const effectiveCursor = prevCursor > messages.length ? 0 : prevCursor;
    const slice = messages.slice(effectiveCursor);

    const visibleCount = slice.filter((m) => m.role === "user" || m.role === "assistant").length;
    const hasCorrection = hasUserCorrectionOrPreferenceSignal(slice);
    const hasProcedural = hasProceduralResolutionTrajectory(slice);
    const effectiveMin =
      params.minNewMessages !== undefined
        ? params.minNewMessages
        : hasCorrection || hasProcedural
          ? AUTO_MEMORY_FAST_TRIGGER_MESSAGES
          : minNew;

    if (visibleCount < effectiveMin) {
      return { ran: false, reason: "below_threshold", savedTopics: [] };
    }

    if (hasManualMemoryWriteSince(messages, effectiveCursor)) {
      this.lastCursorBySession.set(sessionId, messages.length);
      return { ran: false, reason: "manual_write_present", savedTopics: [] };
    }

    this.inFlight = true;
    try {
      const existingIndex = memoryStore.readIndex() || "(empty)";
      const transcript = slice
        .filter((m) => m.role === "user" || m.role === "assistant" || (hasProcedural && m.role === "tool"))
        .slice(-28)
        .map((m) => {
          const prefix = m.role === "tool" ? `[TOOL:${m.toolName ?? "tool"}]` : `[${m.role.toUpperCase()}]`;
          return `${prefix}: ${(m.content ?? "").slice(0, m.role === "tool" ? 260 : 600)}`;
        })
        .join("\n\n");

      const proceduralHint = hasProcedural
        ? "A multi-step error->fix trajectory was detected: if a reusable debugging/build playbook emerged, distill a `procedural` memory (topic starting with `procedural_`) with Trigger, Steps, Verification, and Pitfall."
        : "";
      const feedbackHint = hasCorrection
        ? "A user correction or preference signal was detected: capture the durable rule as a `feedback` memory (topic starting with `feedback_`)."
        : "";

      const req: LLMRequestPayload = {
        model: config.fastModel || config.model,
        reasoningEffort: "none",
        stablePrefix: [
          "You extract ONLY durable, reusable cross-session memories from a coding session.",
          "Supported types: `user` (role/habits), `feedback` (user corrections & workflow preferences), `project` (architecture/conventions/facts), `reference` (external links/resources), `procedural` (reusable multi-step troubleshooting/build playbooks).",
          feedbackHint,
          proceduralHint,
          "NEVER save ephemeral task progress, temporary file diffs, secrets/API keys, or facts already listed in Existing MEMORY.md.",
          'Respond strictly with a JSON array of 0 to 3 objects: [{"type":"feedback|project|procedural|user|reference","topic":"short_snake_id","summary":"one-line index summary","content":"concise markdown notes"}]. Return [] if nothing durable is worth saving.',
        ]
          .filter(Boolean)
          .join("\n"),
        messages: [
          {
            role: "user",
            content: `Existing MEMORY.md:\n${existingIndex.slice(0, 2000)}\n\nRecent conversation:\n${transcript}`,
          },
        ],
        tools: [],
        abortSignal,
      };

      let raw = "";
      for await (const chunk of provider.stream(req)) {
        if (chunk.type === "text_delta") raw += chunk.delta;
      }

      this.lastCursorBySession.set(sessionId, messages.length);
      const items = parseExtractedMemories(raw);
      if (items.length === 0) {
        return { ran: true, reason: "empty", savedTopics: [] };
      }

      const scrubSecrets = (s: string) =>
        s
          .replace(/\b(?:sk|pk|rk|ghp|gho|glpat|xox[baprs])-[A-Za-z0-9_-]{12,}\b/g, "[REDACTED_KEY]")
          .replace(/\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi, "Bearer [REDACTED_TOKEN]")
          .replace(/((?:api[_-]?key|secret|token|password)\s*[:=]\s*["']?)([^\s"']{10,})(["']?)/gi, "$1[REDACTED]$3");

      const savedTopics: string[] = [];
      for (const item of items) {
        const cleanSummary = scrubSecrets(item.summary);
        const cleanContent = scrubSecrets(item.content);
        const existing = memoryStore.readTopic(item.topic);
        if (existing && existing.includes(cleanContent.slice(0, 80))) {
          continue;
        }
        memoryStore.writeTopic(item.topic, cleanSummary, cleanContent, existing !== null, item.type);
        savedTopics.push(item.topic);
      }
      if (savedTopics.length > 0 && onSaved) {
        try {
          onSaved(savedTopics);
        } catch {
          // Never let UI notification errors abort extraction cleanup
        }
      }
      return { ran: true, savedTopics };
    } catch {
      return { ran: false, reason: "error", savedTopics: [] };
    } finally {
      this.inFlight = false;
      const queued = this.pendingParams;
      if (queued) {
        this.pendingParams = null;
        void this.extractIfEligible(queued);
      }
    }
  }
}
