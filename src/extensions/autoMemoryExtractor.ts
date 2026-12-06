import type { ChatMessage, DanCoderConfig, LLMProvider, LLMRequestPayload } from "../contracts/types.js";
import type { MemoryStore } from "./memoryStore.js";

export interface ExtractedMemoryItem {
  topic: string;
  summary: string;
  content: string;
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
      const topic = String((item as Record<string, unknown>).topic ?? "").trim();
      const summary = String((item as Record<string, unknown>).summary ?? "").trim();
      const content = String((item as Record<string, unknown>).content ?? "").trim();
      if (topic && summary && content) {
        out.push({ topic: topic.slice(0, 60), summary: summary.slice(0, 160), content: content.slice(0, 2000) });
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
      await Promise.race([
        Promise.allSettled(batch),
        new Promise<void>((resolve) => setTimeout(resolve, remaining)),
      ]);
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
    if (visibleCount < minNew) {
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
        .filter((m) => m.role === "user" || m.role === "assistant")
        .slice(-24)
        .map((m) => `[${m.role.toUpperCase()}]: ${(m.content ?? "").slice(0, 600)}`)
        .join("\n\n");

      const req: LLMRequestPayload = {
        model: config.fastModel || config.model,
        reasoningEffort: "none",
        stablePrefix: [
          "You extract ONLY durable, reusable cross-session project facts or user preferences from a coding session.",
          "Save things like: build/test commands, environment quirks, architecture conventions, recurring pitfalls, or explicit user style preferences.",
          "NEVER save ephemeral task progress, temporary file diffs, secrets/API keys, or facts already listed in Existing MEMORY.md.",
          'Respond strictly with a JSON array of 0 to 3 objects: [{"topic":"short_snake_id","summary":"one-line index summary","content":"concise markdown notes"}]. Return [] if nothing durable is worth saving.',
        ].join("\n"),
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

      const savedTopics: string[] = [];
      for (const item of items) {
        const exists = memoryStore.readTopic(item.topic) !== null;
        memoryStore.writeTopic(item.topic, item.summary, item.content, exists);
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
