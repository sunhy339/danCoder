import type { ToolCall } from "../contracts/types.js";
import { resolveCanonicalToolName, tryRepairMalformedJson } from "./toolCallAdapter.js";

export interface TextToolCallRescueResult {
  toolCalls: ToolCall[];
  cleanedText: string;
}

function parseSingleToolObject(
  obj: Record<string, unknown>,
  knownToolNames: ReadonlySet<string>,
  idx: number,
): ToolCall | null {
  const fnNested =
    obj.function && typeof obj.function === "object" && !Array.isArray(obj.function)
      ? (obj.function as Record<string, unknown>)
      : undefined;
  const rawName =
    typeof obj.name === "string"
      ? obj.name
      : typeof fnNested?.name === "string"
        ? fnNested.name
        : typeof obj.tool === "string"
          ? obj.tool
          : "";
  if (!rawName.trim()) return null;

  const canonical = resolveCanonicalToolName(rawName);
  const resolvedName = knownToolNames.has(rawName.trim())
    ? rawName.trim()
    : knownToolNames.has(canonical)
      ? canonical
      : null;
  if (!resolvedName) return null;

  const rawArgs = obj.arguments ?? fnNested?.arguments ?? obj.parameters ?? obj.input ?? {};
  let argsObj: Record<string, unknown> = {};
  let rawArguments = "{}";
  if (typeof rawArgs === "string") {
    rawArguments = rawArgs;
    const repaired = tryRepairMalformedJson(rawArgs);
    argsObj = repaired ?? { __raw: rawArgs, __parseError: "Invalid JSON arguments in text tool_call." };
  } else if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
    argsObj = rawArgs as Record<string, unknown>;
    try {
      rawArguments = JSON.stringify(argsObj);
    } catch {
      rawArguments = "{}";
    }
  }

  return {
    id: `call_text_rescue_${idx}_${Date.now()}`,
    name: resolvedName,
    arguments: argsObj,
    rawArguments,
  };
}

function extractCallsFromPayload(
  payload: string,
  knownToolNames: ReadonlySet<string>,
  startIdx: number,
): ToolCall[] {
  const trimmed = payload.trim();
  if (!trimmed) return [];

  // Handle JSON array payloads (e.g., Mistral `[TOOL_CALLS][{...}, {...}]`)
  if (trimmed.startsWith("[")) {
    try {
      const cleaned = trimmed.replace(/,\s*([}\]])/g, "$1");
      const arr = JSON.parse(cleaned);
      if (Array.isArray(arr)) {
        const calls: ToolCall[] = [];
        for (const item of arr) {
          if (item && typeof item === "object" && !Array.isArray(item)) {
            const parsed = parseSingleToolObject(item as Record<string, unknown>, knownToolNames, startIdx + calls.length);
            if (parsed) calls.push(parsed);
          }
        }
        return calls;
      }
    } catch {
      // fall through to single-object repair
    }
  }

  const repaired = tryRepairMalformedJson(trimmed);
  if (!repaired) return [];
  const parsed = parseSingleToolObject(repaired, knownToolNames, startIdx);
  return parsed ? [parsed] : [];
}

/**
 * Deterministic strict-allowlist fallback for local/open-weight models that emit
 * text-embedded tool calls (e.g. `<tool_call>{...}</tool_call>`, `<function_call>...</function_call>`,
 * `[TOOL_CALLS][...]`, or fenced ```tool_call blocks) into `message.content` instead of
 * native OpenAI `delta.tool_calls`.
 *
 * Only runs when native `toolCalls` is empty AND every rescued call matches a known
 * registered tool name (preventing false triggers on prose or documentation examples).
 */
export function rescueTextEmbeddedToolCalls(
  text: string,
  knownToolNames: ReadonlySet<string>,
): TextToolCallRescueResult {
  if (!text || knownToolNames.size === 0) {
    return { toolCalls: [], cleanedText: text };
  }

  const patterns: RegExp[] = [
    /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi,
    /<function_call>\s*([\s\S]*?)\s*<\/function_call>/gi,
    /```(?:tool_call|function_call)\s*\r?\n([\s\S]*?)\r?\n```/gi,
    /\[TOOL_CALLS\]\s*(\[[\s\S]*?\])/g,
  ];

  const toolCalls: ToolCall[] = [];
  let cleaned = text;

  for (const re of patterns) {
    cleaned = cleaned.replace(re, (fullMatch, inner: string) => {
      const rescued = extractCallsFromPayload(inner, knownToolNames, toolCalls.length);
      if (rescued.length === 0) return fullMatch;
      toolCalls.push(...rescued);
      return "";
    });
  }

  return {
    toolCalls,
    cleanedText: toolCalls.length > 0 ? cleaned.trim() : text,
  };
}
