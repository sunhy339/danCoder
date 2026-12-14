import type {
  AssistantStepResult,
  ChatMessage,
  LLMProvider,
  LLMRequestPayload,
  ProxyMode,
  StreamChunk,
  TokenUsage,
  ToolCall,
} from "../contracts/types.js";
import { closeProviderReader, providerFetch, ProviderLimitError } from "./providerFetch.js";

const MIN_LEARNED_CONTEXT_TOKENS = 4_000;
const MAX_LEARNED_CONTEXT_TOKENS = 2_000_000;

/**
 * Extracts a provider-reported context token ceiling from standard 400/413 overflow error messages
 * (e.g. OpenAI "maximum context length is 128000 tokens", Anthropic "215000 tokens > 200000 maximum",
 * Gemini "maximum number of tokens allowed (131072)"). Returns null when no trustworthy limit is present.
 */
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

export function isMaxOutputTokensFinish(finishReason?: string): boolean {
  if (!finishReason) return false;
  const norm = finishReason.trim().toLowerCase();
  return norm === "length" || norm === "max_tokens" || norm === "max_output_tokens";
}

export function isFallbackEligibleError(err: unknown): boolean {
  if (err instanceof ContextLengthExceededError) return false;
  if (err instanceof ProviderHTTPError) {
    if (err.status === 503 || err.status === 529 || err.status === 502) return true;
  }
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /(503|529|model_not_available|overloaded|service[_\s-]?unavailable|temporarily unavailable|当前模型暂时不可用)/i.test(
    msg,
  );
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

const MAX_RETRY_AFTER_MS = 30_000;

/**
 * Parses an HTTP Retry-After header (delta-seconds or HTTP-date) into bounded milliseconds.
 */
export function parseRetryAfterMs(headerValue: string | null, nowMs = Date.now()): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const sec = Number(trimmed);
    if (!Number.isFinite(sec) || sec < 0) return null;
    return Math.min(MAX_RETRY_AFTER_MS, Math.round(sec * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - nowMs;
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, delta));
  }
  return null;
}

/**
 * Shared provider HTTP fetch with exponential backoff, Retry-After support,
 * AbortSignal cancellation, and context-length overflow classification.
 */
export async function fetchWithProviderRetry(params: {
  endpoint: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  proxy?: { proxyMode?: ProxyMode; proxyUrl?: string };
  abortSignal?: AbortSignal;
  maxRetries?: number;
  baseRetryDelayMs?: number;
  overflowPattern?: RegExp;
}): Promise<Response> {
  const maxRetries = params.maxRetries ?? 3;
  const baseDelay = params.baseRetryDelayMs ?? 1000;
  const overflowRe =
    params.overflowPattern ??
    /context_length_exceeded|maximum context length|too many tokens|prompt is too long|request too large|request_too_large|exceeds the maximum/i;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (params.abortSignal?.aborted) {
      throw new Error("Aborted");
    }
    let retryAfterMs: number | null = null;
    try {
      const res = await providerFetch(
        params.endpoint,
        {
          method: "POST",
          headers: params.headers,
          body: JSON.stringify(params.body),
          signal: params.abortSignal,
        },
        params.proxy,
      );

      if (res.ok) return res;

      const errText = await res.text().catch(() => "");
      if (res.status === 413 || (res.status === 400 && overflowRe.test(errText))) {
        throw new ContextLengthExceededError(errText);
      }

      const retryable = res.status === 429 || res.status === 529 || (res.status >= 500 && res.status < 600);
      if (!retryable || attempt === maxRetries) {
        throw new ProviderHTTPError(res.status, errText.slice(0, 400));
      }
      retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
    } catch (err) {
      if (params.abortSignal?.aborted) throw err;
      if (err instanceof ProviderLimitError || err instanceof ContextLengthExceededError || err instanceof ProviderHTTPError) {
        throw err;
      }
      if (attempt === maxRetries) {
        throw formatNetworkFetchError(err, params.endpoint);
      }
    }

    const jitter = Math.floor(Math.random() * 250);
    const delay =
      retryAfterMs !== null ? retryAfterMs + jitter : Math.min(MAX_RETRY_AFTER_MS, baseDelay * Math.pow(2, attempt) + jitter);
    await sleep(delay, params.abortSignal);
  }

  throw new Error("Exhausted LLM retries.");
}

/**
 * Reads the next chunk from a ReadableStreamDefaultReader guarded by an idle timeout watchdog.
 */
export async function readChunkWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleTimeoutMs: number,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (idleTimeoutMs <= 0) return reader.read();
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void reader.cancel().catch(() => {});
          reject(new Error(`LLM stream idle timeout after ${Math.round(idleTimeoutMs / 1000)}s without data`));
        }, idleTimeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

type OpenAIContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

interface OpenAIMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | OpenAIContentPart[] | null;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

export function serializeToolCallArgumentsForHistory(tc: ToolCall): string {
  const argsObj = tc.arguments as Record<string, unknown> | undefined;
  if (argsObj && typeof argsObj === "object" && "__parseError" in argsObj) {
    return '{"_malformed":true}';
  }
  if (typeof tc.rawArguments === "string" && tc.rawArguments.trim().length > 0) {
    try {
      const parsed = JSON.parse(tc.rawArguments);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return tc.rawArguments;
      }
    } catch {
      // Fall back to sanitized structured arguments so strict upstream gateways never receive broken JSON.
    }
  }
  try {
    return JSON.stringify(tc.arguments ?? {});
  } catch {
    return "{}";
  }
}

export function toOpenAIMessages(stablePrefix: string, messages: ChatMessage[]): OpenAIMessage[] {
  const out: OpenAIMessage[] = [{ role: "system", content: stablePrefix }];
  for (const m of messages) {
    if (m.role === "assistant") {
      const msg: OpenAIMessage = {
        role: "assistant",
        content: m.content || null,
      };
      if (m.toolCalls && m.toolCalls.length > 0) {
        msg.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: serializeToolCallArgumentsForHistory(tc),
          },
        }));
      }
      out.push(msg);
    } else if (m.role === "tool") {
      out.push({
        role: "tool",
        tool_call_id: m.toolCallId ?? "unknown",
        content: m.content,
      });
    } else if (m.role === "user" && m.images && m.images.length > 0) {
      const parts: OpenAIContentPart[] = [{ type: "text", text: m.content }];
      for (const img of m.images) {
        parts.push({ type: "image_url", image_url: { url: img.dataUrl } });
      }
      out.push({ role: "user", content: parts });
    } else {
      out.push({ role: m.role, content: m.content });
    }
  }
  return out;
}

/**
 * Node: core_transform_decide
 * Thin OpenAI-compatible SSE streaming provider with retry/backoff & overflow detection.
 * Hot-swappable via the LLMProvider interface.
 */
export class OpenAICompatProvider implements LLMProvider {
  readonly name = "openai-compat";

  constructor(
    private readonly options: {
      apiKey: string;
      baseUrl: string;
      azureMode?: boolean;
      apiVersion?: string;
      extraHeaders?: Record<string, string>;
      proxyMode?: ProxyMode;
      proxyUrl?: string;
      maxRetries?: number;
      baseRetryDelayMs?: number;
      streamIdleTimeoutMs?: number;
    },
  ) {}

  async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
    const cleanBase = this.options.baseUrl.replace(/\/+$/, "");
    let endpoint = cleanBase.endsWith("/chat/completions") ? cleanBase : `${cleanBase}/chat/completions`;
    if (this.options.azureMode && !endpoint.includes("api-version=")) {
      const ver = this.options.apiVersion || "2024-10-21";
      endpoint += `${endpoint.includes("?") ? "&" : "?"}api-version=${encodeURIComponent(ver)}`;
    }
    const body: Record<string, unknown> = {
      model: payload.model,
      stream: true,
      stream_options: { include_usage: true },
      messages: toOpenAIMessages(payload.stablePrefix, payload.messages),
    };
    if (payload.reasoningEffort && payload.reasoningEffort !== "none") {
      // OpenAI-compatible gateways accept low/medium/high/xhigh; map "max" to "xhigh"
      body.reasoning_effort = payload.reasoningEffort === "max" ? "xhigh" : payload.reasoningEffort;
    }
    if (payload.promptCacheKey) {
      body.prompt_cache_key = payload.promptCacheKey;
    }
    if (payload.tools.length > 0) {
      body.tools = payload.tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
      body.tool_choice = "auto";
    }

    const response = await this.fetchWithRetry(endpoint, body, payload.abortSignal);
    if (!response.body) {
      throw new Error("LLM provider returned an empty response body.");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    const idleTimeoutMs = this.options.streamIdleTimeoutMs ?? 90_000;
    let buffer = "";
    let finishReason = "stop";
    let activeToolIndex: number | null = null;
    const closedToolIndices = new Set<number>();

    const processLine = (line: string): StreamChunk[] | "DONE" => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(":")) return [];
      if (!trimmed.startsWith("data:")) return [];

      const dataStr = trimmed.slice(5).trim();
      if (dataStr === "[DONE]") {
        return "DONE";
      }

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(dataStr) as Record<string, unknown>;
      } catch {
        return [];
      }

      const chunks: StreamChunk[] = [];
      const usageObj = parsed.usage as Record<string, unknown> | undefined;
      if (usageObj) {
        const promptDetails = usageObj.prompt_tokens_details as
          | Record<string, unknown>
          | undefined;
        chunks.push({
          type: "usage",
          usage: {
            promptTokens: Number(usageObj.prompt_tokens ?? 0),
            completionTokens: Number(usageObj.completion_tokens ?? 0),
            totalTokens: Number(usageObj.total_tokens ?? 0),
            cachedTokens: Number(promptDetails?.cached_tokens ?? 0),
          },
        });
      }

      const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
      const choice = choices?.[0];
      if (!choice) return chunks;

      if (typeof choice.finish_reason === "string" && choice.finish_reason) {
        finishReason = choice.finish_reason;
        if (
          (finishReason === "tool_calls" || finishReason === "stop") &&
          activeToolIndex !== null &&
          !closedToolIndices.has(activeToolIndex)
        ) {
          closedToolIndices.add(activeToolIndex);
          chunks.push({ type: "tool_call_done", index: activeToolIndex });
          activeToolIndex = null;
        }
      }

      const delta = choice.delta as Record<string, unknown> | undefined;
      if (!delta) return chunks;

      const reasoningChunk =
        (typeof delta.reasoning_content === "string" && delta.reasoning_content) ||
        (typeof delta.reasoning === "string" && delta.reasoning) ||
        (typeof delta.thinking === "string" && delta.thinking) ||
        "";
      if (reasoningChunk) {
        chunks.push({ type: "thinking_delta", delta: reasoningChunk });
      }
      if (typeof delta.content === "string" && delta.content) {
        chunks.push({ type: "text_delta", delta: delta.content });
      }

      const toolCalls = delta.tool_calls as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(toolCalls)) {
        for (const tc of toolCalls) {
          const fn = tc.function as Record<string, unknown> | undefined;
          const idx = Number(tc.index ?? 0);
          if (
            activeToolIndex !== null &&
            idx !== activeToolIndex &&
            !closedToolIndices.has(activeToolIndex)
          ) {
            closedToolIndices.add(activeToolIndex);
            chunks.push({ type: "tool_call_done", index: activeToolIndex });
          }
          activeToolIndex = idx;
          chunks.push({
            type: "tool_call_delta",
            index: idx,
            id: typeof tc.id === "string" ? tc.id : undefined,
            name: typeof fn?.name === "string" ? fn.name : undefined,
            argumentsDelta: typeof fn?.arguments === "string" ? fn.arguments : undefined,
          });
        }
      }
      return chunks;
    };

    try {
      while (true) {
        if (payload.abortSignal?.aborted) break;
        const { done, value } = await readChunkWithIdleTimeout(reader, idleTimeoutMs);
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          const res = processLine(line);
          if (res === "DONE") {
            if (activeToolIndex !== null && !closedToolIndices.has(activeToolIndex)) {
              closedToolIndices.add(activeToolIndex);
              yield { type: "tool_call_done", index: activeToolIndex };
              activeToolIndex = null;
            }
            yield { type: "done", finishReason };
            return;
          }
          for (const ch of res) yield ch;
        }
      }
      // Flush any trailing line left in buffer without a final newline
      const tail = (buffer + decoder.decode()).trim();
      if (tail) {
        const res = processLine(tail);
        if (res !== "DONE") {
          for (const ch of res) yield ch;
        }
      }
      if (activeToolIndex !== null && !closedToolIndices.has(activeToolIndex)) {
        closedToolIndices.add(activeToolIndex);
        yield { type: "tool_call_done", index: activeToolIndex };
      }
      yield { type: "done", finishReason };
    } finally {
      closeProviderReader(reader);
    }
  }

  async listModels(): Promise<string[]> {
    const endpoint = `${this.options.baseUrl.replace(/\/+$/, "")}/models`;
    const res = await providerFetch(
      endpoint,
      { method: "GET", headers: { Authorization: `Bearer ${this.options.apiKey}`, ...(this.options.extraHeaders ?? {}) }, signal: AbortSignal.timeout(8000) },
      { proxyMode: this.options.proxyMode, proxyUrl: this.options.proxyUrl },
    );
    if (!res.ok) {
      throw new ProviderHTTPError(res.status, await res.text().catch(() => ""));
    }
    const json = (await res.json()) as { data?: Array<{ id?: string }> };
    const ids = (json.data ?? [])
      .map((m) => m.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    return [...new Set(ids)].sort();
  }

  private async fetchWithRetry(
    endpoint: string,
    body: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ): Promise<Response> {
    const authHeaders: Record<string, string> = this.options.azureMode
      ? { "api-key": this.options.apiKey }
      : { Authorization: `Bearer ${this.options.apiKey}` };
    return fetchWithProviderRetry({
      endpoint,
      headers: { "Content-Type": "application/json", ...authHeaders, ...(this.options.extraHeaders ?? {}) },
      body,
      proxy: { proxyMode: this.options.proxyMode, proxyUrl: this.options.proxyUrl },
      abortSignal,
      maxRetries: this.options.maxRetries ?? 3,
      baseRetryDelayMs: this.options.baseRetryDelayMs ?? 1000,
    });
  }
}

function formatNetworkFetchError(err: unknown, endpoint: string): Error {
  if (!(err instanceof Error)) return new Error(String(err));
  const msg = err.message || "";
  if (!/^fetch failed$/i.test(msg.trim())) return err;
  let host = endpoint;
  try {
    host = new URL(endpoint).host || endpoint;
  } catch {
    // keep raw endpoint
  }
  const cause = (err as { cause?: unknown }).cause;
  const parts: string[] = [];
  if (cause && typeof cause === "object") {
    const c = cause as { code?: unknown; errno?: unknown; message?: unknown };
    if (typeof c.code === "string" && c.code.trim()) parts.push(c.code.trim());
    if (typeof c.message === "string" && c.message.trim() && c.message.trim() !== c.code) {
      parts.push(c.message.trim());
    }
  } else if (typeof cause === "string" && cause.trim()) {
    parts.push(cause.trim());
  }
  const detail = parts.length > 0 ? `: ${parts.join(" - ")}` : "";
  const wrapped = new Error(`网络请求失败 (${host})${detail}`);
  (wrapped as { cause?: unknown }).cause = cause;
  return wrapped;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Aborted"));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function parseAccumulatedToolCall(entry: { id: string; name: string; rawArgs: string }): ToolCall {
  let parsedArgs: Record<string, unknown> = {};
  if (entry.rawArgs.trim()) {
    try {
      const parsed = JSON.parse(entry.rawArgs);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        parsedArgs = parsed as Record<string, unknown>;
      } else {
        parsedArgs = { __raw: entry.rawArgs, __parseError: "Arguments must be a JSON object." };
      }
    } catch (e) {
      parsedArgs = {
        __raw: entry.rawArgs,
        __parseError: `Invalid JSON arguments: ${(e as Error).message}`,
      };
    }
  }
  return {
    id: entry.id,
    name: entry.name,
    arguments: parsedArgs,
    rawArguments: entry.rawArgs,
  };
}

/**
 * Collects StreamChunks into a structured AssistantStepResult, forwarding deltas via callbacks.
 * When a provider emits `tool_call_done`, invokes `onToolCallReady` immediately so safe read-only
 * tools can start executing concurrently before the rest of the LLM response finishes streaming.
 */
export async function collectAssistantStep(
  stream: AsyncIterable<StreamChunk>,
  callbacks: {
    onThinking?: (delta: string) => void;
    onText?: (delta: string) => void;
    onToolCallReady?: (call: ToolCall) => void;
  },
  abortSignal?: AbortSignal,
): Promise<AssistantStepResult> {
  let text = "";
  let thinking = "";
  let finishReason = "stop";
  let usage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };

  const toolAcc = new Map<number, { id: string; name: string; rawArgs: string }>();
  const finalizedCalls = new Map<number, ToolCall>();

  const finalizeIndex = (index: number, notify: boolean): void => {
    if (finalizedCalls.has(index)) return;
    const entry = toolAcc.get(index);
    if (!entry || !entry.name) return;
    const call = parseAccumulatedToolCall(entry);
    finalizedCalls.set(index, call);
    if (notify) {
      callbacks.onToolCallReady?.(call);
    }
  };

  let aborted = false;
  try {
    for await (const chunk of stream) {
      if (abortSignal?.aborted) {
        aborted = true;
        break;
      }
      switch (chunk.type) {
        case "thinking_delta":
          thinking += chunk.delta;
          callbacks.onThinking?.(chunk.delta);
          break;
        case "text_delta":
          text += chunk.delta;
          callbacks.onText?.(chunk.delta);
          break;
        case "tool_call_delta": {
          const entry = toolAcc.get(chunk.index) ?? {
            id: `call_${chunk.index}_${Date.now()}`,
            name: "",
            rawArgs: "",
          };
          if (chunk.id) entry.id = chunk.id;
          if (chunk.name) entry.name += chunk.name;
          if (chunk.argumentsDelta) entry.rawArgs += chunk.argumentsDelta;
          toolAcc.set(chunk.index, entry);
          break;
        }
        case "tool_call_done":
          finalizeIndex(chunk.index, true);
          break;
        case "usage":
          usage = chunk.usage;
          break;
        case "done":
          finishReason = chunk.finishReason;
          break;
      }
    }
  } catch (err) {
    if (abortSignal?.aborted || (err instanceof Error && err.name === "AbortError")) {
      aborted = true;
    } else {
      throw err;
    }
  }

  const toolCalls: ToolCall[] = [];
  for (const [idx] of [...toolAcc.entries()].sort((a, b) => a[0] - b[0])) {
    if (!finalizedCalls.has(idx)) {
      finalizeIndex(idx, false);
    }
    const call = finalizedCalls.get(idx);
    if (call) toolCalls.push(call);
  }

  return { text, thinking, toolCalls, usage, finishReason, aborted };
}
