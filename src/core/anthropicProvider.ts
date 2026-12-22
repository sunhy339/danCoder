import type {
  ChatMessage,
  LLMProvider,
  LLMRequestPayload,
  ProxyMode,
  StreamChunk,
} from "../contracts/types.js";
import {
  ContextLengthExceededError,
  ProviderHTTPError,
  fetchWithProviderRetry,
  readChunkWithIdleTimeout,
} from "./llmProvider.js";
import { closeProviderReader, providerFetch } from "./providerFetch.js";
import { buildAnthropicMediaBlocks } from "./mediaHelper.js";

interface AnthropicMessage {
  role: "user" | "assistant";
  content: Array<Record<string, unknown>>;
}

function toAnthropicMessages(messages: ChatMessage[]): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];

  for (const m of messages) {
    if (m.role === "system") continue;

    if (m.role === "assistant") {
      const blocks: Array<Record<string, unknown>> = [];
      if (m.content) blocks.push({ type: "text", text: m.content });
      for (const tc of m.toolCalls ?? []) {
        const safeInput =
          tc.arguments && typeof tc.arguments === "object" && "__parseError" in tc.arguments
            ? { _malformed: true }
            : tc.arguments;
        blocks.push({
          type: "tool_use",
          id: tc.id,
          name: tc.name,
          input: safeInput,
        });
      }
      if (blocks.length > 0) out.push({ role: "assistant", content: blocks });
    } else if (m.role === "tool") {
      const toolBlock = {
        type: "tool_result",
        tool_use_id: m.toolCallId ?? "unknown",
        content: m.content,
        is_error: Boolean(m.isError),
      };
      const prev = out[out.length - 1];
      if (prev && prev.role === "user") {
        prev.content.push(toolBlock);
      } else {
        out.push({ role: "user", content: [toolBlock] });
      }
    } else {
      const blocks: Array<Record<string, unknown>> = [{ type: "text", text: m.content }, ...buildAnthropicMediaBlocks(m.images ?? [])];
      const prev = out[out.length - 1];
      if (prev && prev.role === "user") {
        prev.content.push(...blocks);
      } else {
        out.push({ role: "user", content: blocks });
      }
    }
  }

  // Attach an ephemeral cache_control breakpoint on the last user/tool-result turn
  // so multi-step ReAct loops hit Anthropic's prompt cache across conversation history.
  for (let i = out.length - 1; i >= 0; i--) {
    const msg = out[i];
    if (msg.role !== "user") continue;
    if (Array.isArray(msg.content) && msg.content.length > 0) {
      const lastBlock = msg.content[msg.content.length - 1];
      if (lastBlock && typeof lastBlock === "object") {
        (lastBlock as Record<string, unknown>).cache_control = { type: "ephemeral" };
        break;
      }
    }
  }
  return out;
}

/**
 * Node: multi_protocol_remote_mcp (Anthropic Native Messages API Provider)
 * Supports explicit cache_control: { type: "ephemeral" } breakpoints on system prompt & tools,
 * native thinking_delta / input_json_delta SSE streaming, and cache_read_input_tokens tracking.
 */
export class AnthropicNativeProvider implements LLMProvider {
  readonly name = "anthropic";
  private readonly thinkingModeByModel = new Map<string, "adaptive" | "none">();

  constructor(
    private readonly options: {
      apiKey: string;
      baseUrl?: string;
      maxTokens?: number;
      proxyMode?: ProxyMode;
      proxyUrl?: string;
      maxRetries?: number;
      baseRetryDelayMs?: number;
      streamIdleTimeoutMs?: number;
    },
  ) {}

  async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
    const base = (this.options.baseUrl ?? "https://api.anthropic.com").replace(/\/+$/, "");
    const endpoint = base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;

    const tools = payload.tools.map((t, idx) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
      ...(idx === payload.tools.length - 1 ? { cache_control: { type: "ephemeral" } } : {}),
    }));

    const thinkingBudgets: Record<string, number> = {
      low: 2048,
      medium: 6144,
      high: 16384,
      xhigh: 24576,
      max: 32768,
    };
    const thinkingBudget =
      payload.reasoningEffort && payload.reasoningEffort !== "none"
        ? thinkingBudgets[payload.reasoningEffort]
        : undefined;

    const baseMaxTokens = this.options.maxTokens ?? 8192;
    const maxTokens = thinkingBudget ? Math.max(baseMaxTokens, thinkingBudget + 4096) : baseMaxTokens;

    const body: Record<string, unknown> = {
      model: payload.model,
      max_tokens: maxTokens,
      stream: true,
      system: [
        {
          type: "text",
          text: payload.stablePrefix,
          cache_control: { type: "ephemeral" },
        },
      ],
      messages: toAnthropicMessages(payload.messages),
    };
    const effortMap: Record<string, "low" | "medium" | "high" | "max"> = {
      low: "low",
      medium: "medium",
      high: "high",
      xhigh: "max",
      max: "max",
    };
    const learnedMode = this.thinkingModeByModel.get(payload.model);
    if (thinkingBudget && learnedMode !== "none") {
      if (learnedMode === "adaptive") {
        body.thinking = { type: "adaptive" };
        body.output_config = { effort: effortMap[payload.reasoningEffort ?? "high"] ?? "high" };
      } else {
        body.thinking = { type: "enabled", budget_tokens: thinkingBudget };
      }
    }
    if (tools.length > 0) {
      body.tools = tools;
    }

    let res: Response;
    try {
      res = await this.fetchWithRetry(endpoint, body, payload.abortSignal);
    } catch (err) {
      if (err instanceof ProviderHTTPError && err.status === 400 && body.thinking) {
        if (learnedMode !== "adaptive") {
          const adaptiveBody = {
            ...body,
            thinking: { type: "adaptive" },
            output_config: { effort: effortMap[payload.reasoningEffort ?? "high"] ?? "high" },
          };
          try {
            res = await this.fetchWithRetry(endpoint, adaptiveBody, payload.abortSignal);
            this.thinkingModeByModel.set(payload.model, "adaptive");
          } catch (adaptiveErr) {
            if (adaptiveErr instanceof ProviderHTTPError && adaptiveErr.status === 400) {
              const plainBody = { ...body };
              delete plainBody.thinking;
              delete plainBody.output_config;
              res = await this.fetchWithRetry(endpoint, plainBody, payload.abortSignal);
              this.thinkingModeByModel.set(payload.model, "none");
            } else {
              throw adaptiveErr;
            }
          }
        } else {
          const plainBody = { ...body };
          delete plainBody.thinking;
          delete plainBody.output_config;
          res = await this.fetchWithRetry(endpoint, plainBody, payload.abortSignal);
          this.thinkingModeByModel.set(payload.model, "none");
        }
      } else {
        throw err;
      }
    }
    if (!res.body) throw new Error("Anthropic API returned an empty body.");

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    const idleTimeoutMs = this.options.streamIdleTimeoutMs ?? 90_000;
    let buffer = "";
    let promptTokens = 0;
    let completionTokens = 0;
    let cachedTokens = 0;
    let finishReason = "stop";
    let toolCallIndex = -1;
    let activeToolBlockIndex: number | null = null;

    const processLine = (line: string): StreamChunk[] | "STOP" => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) return [];
      const dataStr = trimmed.slice(5).trim();
      if (!dataStr || dataStr === "[DONE]") return [];

      let ev: Record<string, unknown>;
      try {
        ev = JSON.parse(dataStr) as Record<string, unknown>;
      } catch {
        return [];
      }

      if (ev.type === "error") {
        const errObj = ev.error as Record<string, unknown> | undefined;
        const errType = String(errObj?.type ?? "");
        const errMsg = String(errObj?.message ?? JSON.stringify(errObj ?? ev));
        if (/prompt is too long|context_length|maximum context|request_too_large/i.test(errMsg)) {
          throw new ContextLengthExceededError(errMsg);
        }
        if (errType === "overloaded_error" || /overloaded/i.test(errMsg)) {
          throw new ProviderHTTPError(529, errMsg);
        }
        if (errType === "rate_limit_error") {
          throw new ProviderHTTPError(429, errMsg);
        }
        throw new ProviderHTTPError(500, errMsg);
      }

      const chunks: StreamChunk[] = [];
      if (ev.type === "message_start") {
        const msg = ev.message as Record<string, unknown> | undefined;
        const u = msg?.usage as Record<string, unknown> | undefined;
        if (u) {
          promptTokens =
            Number(u.input_tokens ?? 0) +
            Number(u.cache_creation_input_tokens ?? 0) +
            Number(u.cache_read_input_tokens ?? 0);
          cachedTokens = Number(u.cache_read_input_tokens ?? 0);
        }
      } else if (ev.type === "content_block_start") {
        const block = ev.content_block as Record<string, unknown> | undefined;
        if (block?.type === "tool_use") {
          toolCallIndex += 1;
          activeToolBlockIndex = toolCallIndex;
          chunks.push({
            type: "tool_call_delta",
            index: toolCallIndex,
            id: String(block.id ?? `call_${toolCallIndex}`),
            name: String(block.name ?? ""),
          });
        }
      } else if (ev.type === "content_block_stop") {
        if (activeToolBlockIndex !== null) {
          chunks.push({ type: "tool_call_done", index: activeToolBlockIndex });
          activeToolBlockIndex = null;
        }
      } else if (ev.type === "content_block_delta") {
        const delta = ev.delta as Record<string, unknown> | undefined;
        if (delta?.type === "text_delta" && typeof delta.text === "string") {
          chunks.push({ type: "text_delta", delta: delta.text });
        } else if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
          chunks.push({ type: "thinking_delta", delta: delta.thinking });
        } else if (
          delta?.type === "input_json_delta" &&
          typeof delta.partial_json === "string"
        ) {
          chunks.push({
            type: "tool_call_delta",
            index: Math.max(0, toolCallIndex),
            argumentsDelta: delta.partial_json,
          });
        }
      } else if (ev.type === "message_delta") {
        const delta = ev.delta as Record<string, unknown> | undefined;
        if (typeof delta?.stop_reason === "string") {
          if (delta.stop_reason === "tool_use") finishReason = "tool_calls";
          else if (delta.stop_reason === "max_tokens") finishReason = "max_tokens";
          else finishReason = "stop";
        }
        const u = ev.usage as Record<string, unknown> | undefined;
        if (u) {
          completionTokens = Number(u.output_tokens ?? completionTokens);
        }
      } else if (ev.type === "message_stop") {
        return "STOP";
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
          const out = processLine(line);
          if (out === "STOP") {
            if (activeToolBlockIndex !== null) {
              yield { type: "tool_call_done", index: activeToolBlockIndex };
              activeToolBlockIndex = null;
            }
            yield {
              type: "usage",
              usage: {
                promptTokens,
                completionTokens,
                totalTokens: promptTokens + completionTokens,
                cachedTokens,
              },
            };
            yield { type: "done", finishReason };
            return;
          }
          for (const ch of out) yield ch;
        }
      }
      const tail = (buffer + decoder.decode()).trim();
      if (tail) {
        const out = processLine(tail);
        if (out !== "STOP") {
          for (const ch of out) yield ch;
        }
      }
      if (activeToolBlockIndex !== null) {
        yield { type: "tool_call_done", index: activeToolBlockIndex };
      }
      yield {
        type: "usage",
        usage: {
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
          cachedTokens,
        },
      };
      yield { type: "done", finishReason };
    } finally {
      closeProviderReader(reader);
    }
  }

  private async fetchWithRetry(
    endpoint: string,
    body: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ): Promise<Response> {
    return fetchWithProviderRetry({
      endpoint,
      headers: {
        "Content-Type": "application/json",
        "x-api-key": this.options.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body,
      proxy: { proxyMode: this.options.proxyMode, proxyUrl: this.options.proxyUrl },
      abortSignal,
      maxRetries: this.options.maxRetries ?? 3,
      baseRetryDelayMs: this.options.baseRetryDelayMs ?? 600,
    });
  }

  async listModels(): Promise<string[]> {
    const fallback = [
      "claude-sonnet-4-20250514",
      "claude-opus-4-20250514",
      "claude-3-7-sonnet-20250219",
      "claude-3-5-haiku-20241022",
    ];
    try {
      const base = (this.options.baseUrl ?? "https://api.anthropic.com").replace(/\/+$/, "");
      const endpoint = base.endsWith("/v1") ? `${base}/models` : `${base}/v1/models`;
      const res = await providerFetch(
        endpoint,
        {
          headers: {
            "x-api-key": this.options.apiKey,
            "anthropic-version": "2023-06-01",
          },
          signal: AbortSignal.timeout(8000),
        },
        { proxyMode: this.options.proxyMode, proxyUrl: this.options.proxyUrl },
      );
      if (!res.ok) {
        void res.body?.cancel().catch(() => {});
        return fallback;
      }
      const json = (await res.json()) as { data?: Array<{ id?: string }> };
      const ids = (json.data ?? [])
        .map((m) => m.id)
        .filter((id): id is string => Boolean(id));
      return ids.length > 0 ? ids : fallback;
    } catch {
      return fallback;
    }
  }
}
