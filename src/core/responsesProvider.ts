import type {
  ChatMessage,
  LLMProvider,
  LLMRequestPayload,
  LLMToolSchema,
  ProxyMode,
  StreamChunk,
} from "../contracts/types.js";
import {
  ProviderHTTPError,
  fetchWithProviderRetry,
  readChunkWithIdleTimeout,
} from "./llmProvider.js";
import { closeProviderReader, providerFetch } from "./providerFetch.js";

export interface OpenAIResponsesProviderOptions {
  apiKey: string;
  baseUrl: string;
  proxyMode?: ProxyMode;
  proxyUrl?: string;
  maxRetries?: number;
  baseRetryDelayMs?: number;
  streamIdleTimeoutMs?: number;
}

function toResponsesInput(messages: ChatMessage[]): Array<Record<string, unknown>> {
  const items: Array<Record<string, unknown>> = [];

  for (const m of messages) {
    if (m.role === "system") continue;

    if (m.role === "user") {
      if (m.images && m.images.length > 0) {
        const content: Array<Record<string, unknown>> = [];
        if (m.content) {
          content.push({ type: "input_text", text: m.content });
        }
        for (const img of m.images) {
          content.push({
            type: "input_image",
            image_url: img.dataUrl,
          });
        }
        items.push({ role: "user", content });
      } else {
        items.push({ role: "user", content: m.content });
      }
      continue;
    }

    if (m.role === "assistant") {
      if (m.content) {
        items.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: m.content }],
        });
      }
      if (m.toolCalls && m.toolCalls.length > 0) {
        for (const tc of m.toolCalls) {
          const safeArgs =
            tc.arguments && typeof tc.arguments === "object" && "__parseError" in tc.arguments
              ? { _malformed: true }
              : tc.arguments ?? {};
          items.push({
            type: "function_call",
            call_id: tc.id,
            name: tc.name,
            arguments: JSON.stringify(safeArgs),
          });
        }
      }
      continue;
    }

    if (m.role === "tool") {
      items.push({
        type: "function_call_output",
        call_id: m.toolCallId ?? "unknown",
        output: m.content,
      });
    }
  }

  return items;
}

function toResponsesTools(tools: LLMToolSchema[]): Array<Record<string, unknown>> {
  return tools.map((t) => ({
    type: "function",
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));
}

/**
 * Native OpenAI Responses API (/v1/responses) streaming provider.
 * Supports GPT-5 / GPT-6 / Codex / o3 / o4 reasoning summaries and native function_call events.
 */
export class OpenAIResponsesProvider implements LLMProvider {
  readonly name = "openai-responses";

  constructor(private readonly options: OpenAIResponsesProviderOptions) {}

  async listModels(): Promise<string[]> {
    const base = this.options.baseUrl.replace(/\/+$/, "").replace(/\/responses$/, "");
    const res = await providerFetch(
      `${base}/models`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${this.options.apiKey}` },
        signal: AbortSignal.timeout(8000),
      },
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

  async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
    const cleanBase = this.options.baseUrl.replace(/\/+$/, "");
    const endpoint = cleanBase.endsWith("/responses") ? cleanBase : `${cleanBase}/responses`;

    const body: Record<string, unknown> = {
      model: payload.model,
      instructions: payload.stablePrefix,
      input: toResponsesInput(payload.messages),
      stream: true,
    };

    if (payload.tools.length > 0) {
      body.tools = toResponsesTools(payload.tools);
    }

    if (payload.reasoningEffort && payload.reasoningEffort !== "none") {
      // OpenAI Responses API supports low/medium/high/xhigh; map "max" to "xhigh" gracefully
      const effort = payload.reasoningEffort === "max" ? "xhigh" : payload.reasoningEffort;
      body.reasoning = {
        effort,
        summary: "auto",
      };
    }

    if (payload.promptCacheKey) {
      body.prompt_cache_key = payload.promptCacheKey;
    }

    const res = await fetchWithProviderRetry({
      endpoint,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.options.apiKey}`,
      },
      body,
      proxy: { proxyMode: this.options.proxyMode, proxyUrl: this.options.proxyUrl },
      abortSignal: payload.abortSignal,
      maxRetries: this.options.maxRetries ?? 3,
      baseRetryDelayMs: this.options.baseRetryDelayMs ?? 1000,
    });

    if (!res.body) {
      throw new Error("OpenAI Responses API returned an empty response body.");
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    const idleTimeoutMs = this.options.streamIdleTimeoutMs ?? 90_000;
    let buffer = "";
    let currentEventType = "";
    let nextCallIdx = 0;
    const itemIdToIndex = new Map<string, number>();
    const closedToolIndices = new Set<number>();

    const processLine = (rawLine: string): StreamChunk[] | { doneReason: string } => {
      const line = rawLine.trim();
      if (!line) {
        currentEventType = "";
        return [];
      }
      if (line.startsWith("event:")) {
        currentEventType = line.slice(6).trim();
        return [];
      }
      if (!line.startsWith("data:")) return [];
      const dataStr = line.slice(5).trim();
      if (dataStr === "[DONE]") {
        return { doneReason: "stop" };
      }

      let parsed: Record<string, any>;
      try {
        parsed = JSON.parse(dataStr);
      } catch {
        return [];
      }

      const evType = String(parsed.type || currentEventType || "");
      const chunks: StreamChunk[] = [];

      if (evType === "response.output_text.delta" && typeof parsed.delta === "string") {
        chunks.push({ type: "text_delta", delta: parsed.delta });
        return chunks;
      }

      if (
        (evType === "response.reasoning_summary_text.delta" ||
          evType === "response.reasoning_text.delta") &&
        typeof parsed.delta === "string"
      ) {
        chunks.push({ type: "thinking_delta", delta: parsed.delta });
        return chunks;
      }

      if (evType === "response.output_item.added" && parsed.item?.type === "function_call") {
        const itemId = String(parsed.item.id || parsed.item.call_id || `fc_${nextCallIdx}`);
        const callId = String(parsed.item.call_id || parsed.item.id || itemId);
        const idx = nextCallIdx++;
        itemIdToIndex.set(itemId, idx);
        chunks.push({
          type: "tool_call_delta",
          index: idx,
          id: callId,
          name: parsed.item.name,
          argumentsDelta: typeof parsed.item.arguments === "string" ? parsed.item.arguments : "",
        });
        return chunks;
      }

      if (evType === "response.function_call_arguments.delta" && typeof parsed.delta === "string") {
        const itemId = String(parsed.item_id || "");
        let idx = itemIdToIndex.get(itemId);
        if (idx === undefined) {
          idx = nextCallIdx++;
          itemIdToIndex.set(itemId, idx);
        }
        chunks.push({
          type: "tool_call_delta",
          index: idx,
          argumentsDelta: parsed.delta,
        });
        return chunks;
      }

      if (
        evType === "response.function_call_arguments.done" ||
        (evType === "response.output_item.done" && parsed.item?.type === "function_call")
      ) {
        const itemId = String(parsed.item_id || parsed.item?.id || parsed.item?.call_id || "");
        const idx = itemIdToIndex.get(itemId);
        if (idx !== undefined && !closedToolIndices.has(idx)) {
          closedToolIndices.add(idx);
          chunks.push({ type: "tool_call_done", index: idx });
        }
        return chunks;
      }

      if (evType === "response.completed" || evType === "response.done") {
        const usage = parsed.response?.usage;
        if (usage) {
          const promptTokens = Number(usage.input_tokens ?? 0);
          const completionTokens = Number(usage.output_tokens ?? 0);
          const cachedTokens = Number(usage.input_tokens_details?.cached_tokens ?? 0);
          chunks.push({
            type: "usage",
            usage: {
              promptTokens,
              completionTokens,
              totalTokens: Number(usage.total_tokens ?? promptTokens + completionTokens),
              cachedTokens,
            },
          });
        }
        const status = parsed.response?.status;
        const incompleteReason = parsed.response?.incomplete_details?.reason;
        const doneReason =
          status === "incomplete" && incompleteReason === "max_output_tokens"
            ? "max_tokens"
            : (status ?? "stop");
        chunks.push({ type: "done", finishReason: doneReason });
        return chunks;
      }

      if (evType === "error" || evType === "response.failed") {
        const errMsg =
          parsed.error?.message ||
          parsed.response?.error?.message ||
          "Responses API stream failed";
        throw new ProviderHTTPError(500, String(errMsg));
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

        for (const rawLine of lines) {
          const resChunks = processLine(rawLine);
          if (!Array.isArray(resChunks)) {
            yield { type: "done", finishReason: resChunks.doneReason };
            return;
          }
          for (const ch of resChunks) {
            yield ch;
            if (ch.type === "done") return;
          }
        }
      }
      const tail = (buffer + decoder.decode()).trim();
      if (tail) {
        const resChunks = processLine(tail);
        if (Array.isArray(resChunks)) {
          for (const ch of resChunks) {
            yield ch;
            if (ch.type === "done") return;
          }
        }
      }
      yield { type: "done", finishReason: "stop" };
    } finally {
      closeProviderReader(reader);
    }
  }
}
