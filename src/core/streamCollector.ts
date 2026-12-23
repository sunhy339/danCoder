import type {
  AssistantStepResult,
  StreamChunk,
  TokenUsage,
  ToolCall,
} from "../contracts/types.js";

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
    onToolCallReady?: (call: ToolCall) => void; onToolCallDelta?: () => void;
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
          toolAcc.set(chunk.index, entry); callbacks.onToolCallDelta?.();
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
