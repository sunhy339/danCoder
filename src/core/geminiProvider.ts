import crypto from "node:crypto";
import type {
  ChatMessage,
  LLMProvider,
  LLMRequestPayload,
  LLMToolSchema,
  ProxyMode,
  StreamChunk,
} from "../contracts/types.js";
import { ContextLengthExceededError, ProviderHTTPError } from "./llmProvider.js";
import { proxyFetch } from "./proxyFetch.js";

export interface GeminiNativeProviderOptions {
  apiKey: string;
  baseUrl: string;
  proxyMode?: ProxyMode;
  proxyUrl?: string;
}

function sanitizeGeminiSchema(schema: unknown): unknown {
  if (!schema || typeof schema !== "object") return schema;
  if (Array.isArray(schema)) return schema.map(sanitizeGeminiSchema);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (k === "$schema" || k === "additionalProperties" || k === "default") continue;
    out[k] = sanitizeGeminiSchema(v);
  }
  return out;
}

function toGeminiContents(messages: ChatMessage[]): Array<Record<string, unknown>> {
  const contents: Array<Record<string, unknown>> = [];
  const callIdToName = new Map<string, string>();

  for (const m of messages) {
    if (m.role === "system") continue;

    if (m.role === "user") {
      const parts: Array<Record<string, unknown>> = [];
      if (m.content) parts.push({ text: m.content });
      if (m.images && m.images.length > 0) {
        for (const img of m.images) {
          parts.push({
            inlineData: {
              mimeType: img.mimeType,
              data: img.dataUrl.replace(/^data:[^;]+;base64,/, ""),
            },
          });
        }
      }
      if (parts.length > 0) {
        contents.push({ role: "user", parts });
      }
      continue;
    }

    if (m.role === "assistant") {
      const parts: Array<Record<string, unknown>> = [];
      if (m.content) parts.push({ text: m.content });
      if (m.toolCalls && m.toolCalls.length > 0) {
        for (const tc of m.toolCalls) {
          callIdToName.set(tc.id, tc.name);
          parts.push({
            functionCall: {
              name: tc.name,
              args: tc.arguments ?? {},
            },
          });
        }
      }
      if (parts.length > 0) {
        contents.push({ role: "model", parts });
      }
      continue;
    }

    if (m.role === "tool") {
      const fnName = m.toolName || (m.toolCallId ? callIdToName.get(m.toolCallId) : undefined) || "tool";
      const responsePart = {
        functionResponse: {
          name: fnName,
          response: { output: m.content },
        },
      };
      const prev = contents[contents.length - 1];
      if (prev && prev.role === "user" && Array.isArray(prev.parts)) {
        (prev.parts as Array<Record<string, unknown>>).push(responsePart);
      } else {
        contents.push({ role: "user", parts: [responsePart] });
      }
    }
  }

  return contents;
}

function toGeminiTools(tools: LLMToolSchema[]): Array<Record<string, unknown>> {
  if (tools.length === 0) return [];
  return [
    {
      functionDeclarations: tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: sanitizeGeminiSchema(t.parameters),
      })),
    },
  ];
}

/**
 * Native Google Gemini API (/v1beta/models/{model}:streamGenerateContent?alt=sse) provider.
 * Supports Gemini 2.5 / 3 native thought streaming, function calling, and multimodal inputs.
 */
export class GeminiNativeProvider implements LLMProvider {
  readonly name = "gemini";

  constructor(private readonly options: GeminiNativeProviderOptions) {}

  async listModels(): Promise<string[]> {
    const base = (this.options.baseUrl || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
    const res = await proxyFetch(
      `${base}/models?key=${encodeURIComponent(this.options.apiKey)}`,
      {
        method: "GET",
        signal: AbortSignal.timeout(8000),
      },
      { proxyMode: this.options.proxyMode, proxyUrl: this.options.proxyUrl },
    );
    if (!res.ok) {
      throw new ProviderHTTPError(res.status, await res.text().catch(() => ""));
    }
    const json = (await res.json()) as { models?: Array<{ name?: string }> };
    const ids = (json.models ?? [])
      .map((m) => (m.name || "").replace(/^models\//, ""))
      .filter((id) => id.length > 0);
    return [...new Set(ids)].sort();
  }

  async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
    const base = (this.options.baseUrl || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
    const modelPath = payload.model.startsWith("models/") ? payload.model : `models/${payload.model}`;
    const sep = base.includes("?") ? "&" : "?";
    const endpoint = `${base}/${modelPath}:streamGenerateContent${sep}alt=sse&key=${encodeURIComponent(this.options.apiKey)}`;

    const generationConfig: Record<string, unknown> = {};
    if (payload.reasoningEffort && payload.reasoningEffort !== "none") {
      const budgetMap: Record<string, number> = { low: 2048, medium: 8192, high: 24576 };
      generationConfig.thinkingConfig = {
        includeThoughts: true,
        thinkingBudget: budgetMap[payload.reasoningEffort] ?? 8192,
      };
    }

    const body: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: payload.stablePrefix }] },
      contents: toGeminiContents(payload.messages),
      generationConfig,
    };

    const geminiTools = toGeminiTools(payload.tools);
    if (geminiTools.length > 0) {
      body.tools = geminiTools;
    }

    const res = await proxyFetch(
      endpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: payload.abortSignal,
      },
      { proxyMode: this.options.proxyMode, proxyUrl: this.options.proxyUrl },
    );

    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => "");
      if (
        res.status === 413 ||
        (res.status === 400 &&
          /context_length_exceeded|maximum context length|too many tokens|exceeds the maximum/i.test(errText))
      ) {
        throw new ContextLengthExceededError(errText);
      }
      throw new ProviderHTTPError(res.status, errText.slice(0, 400));
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let callIdx = 0;
    let finishReason = "stop";

    try {
      while (true) {
        if (payload.abortSignal?.aborted) break;
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const dataStr = line.slice(5).trim();
          if (!dataStr || dataStr === "[DONE]") continue;

          let parsed: Record<string, any>;
          try {
            parsed = JSON.parse(dataStr);
          } catch {
            continue;
          }

          if (parsed.usageMetadata) {
            const promptTokens = Number(parsed.usageMetadata.promptTokenCount ?? 0);
            const completionTokens = Number(parsed.usageMetadata.candidatesTokenCount ?? 0);
            const cachedTokens = Number(parsed.usageMetadata.cachedContentTokenCount ?? 0);
            yield {
              type: "usage",
              usage: {
                promptTokens,
                completionTokens,
                totalTokens: Number(parsed.usageMetadata.totalTokenCount ?? promptTokens + completionTokens),
                cachedTokens,
              },
            };
          }

          const candFinish = parsed.candidates?.[0]?.finishReason;
          if (typeof candFinish === "string" && candFinish) {
            if (candFinish === "MAX_TOKENS") finishReason = "max_tokens";
            else if (candFinish === "STOP") finishReason = "stop";
          }

          const parts = parsed.candidates?.[0]?.content?.parts;
          if (Array.isArray(parts)) {
            for (const part of parts) {
              if (part.thought && typeof part.text === "string") {
                yield { type: "thinking_delta", delta: part.text };
              } else if (typeof part.text === "string" && part.text.length > 0) {
                yield { type: "text_delta", delta: part.text };
              }
              if (part.functionCall && typeof part.functionCall.name === "string") {
                const id = `gemini_call_${crypto.randomBytes(4).toString("hex")}`;
                const thisIdx = callIdx++;
                yield {
                  type: "tool_call_delta",
                  index: thisIdx,
                  id,
                  name: part.functionCall.name,
                  argumentsDelta: JSON.stringify(part.functionCall.args ?? {}),
                };
                yield { type: "tool_call_done", index: thisIdx };
              }
            }
          }
        }
      }
      yield { type: "done", finishReason };
    } finally {
      reader.releaseLock();
    }
  }
}
