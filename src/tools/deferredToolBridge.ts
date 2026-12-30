import { z } from "zod";
import type { ToolCall, ToolDefinition } from "../contracts/types.js";
import { resolveCanonicalToolName, tryRepairMalformedJson } from "../core/toolCallAdapter.js";

export const TOOL_SEARCH_NAME = "tool_search";
export const CALL_DEFERRED_TOOL_NAME = "call_deferred_tool";
export const CALL_DEFERRED_TOOL_ALIASES = ["invoke_deferred_tool"] as const;

const CALL_DEFERRED_NAMES = new Set<string>([
  CALL_DEFERRED_TOOL_NAME,
  ...CALL_DEFERRED_TOOL_ALIASES,
]);

export function isCallDeferredToolName(name: string): boolean {
  return CALL_DEFERRED_NAMES.has((name || "").trim());
}

/**
 * Formats discovered deferred tool schemas directly into the append-only `tool_search`
 * tool_result so top-level `payload.tools` stays 100% frozen across the session (zero KV-cache bust).
 */
export function formatDeferredToolSchemasForResult(tools: readonly ToolDefinition<any>[]): string {
  const blocks = tools.map((t) => {
    const modeTag = t.readOnly ? "read-only" : `mutating/${t.riskLevel}`;
    let schemaStr = "{}";
    try {
      schemaStr = JSON.stringify(t.jsonSchema ?? { type: "object", properties: {} });
    } catch {
      schemaStr = "{}";
    }
    return [
      `- ${t.name} [${modeTag}]: ${t.description}`,
      `  input_schema: ${schemaStr}`,
    ].join("\n");
  });

  return [
    `Found ${tools.length} deferred tool(s). Top-level tool schemas remain frozen to preserve prompt KV-cache hits.`,
    `Invoke any discovered tool via ${CALL_DEFERRED_TOOL_NAME}({ "name": "<tool_name>", "arguments": { ... } }):`,
    ...blocks,
  ].join("\n");
}

export function searchDeferredTools(
  registry: ReadonlyMap<string, ToolDefinition<any>>,
  query: string,
  limit: number,
  isVisible: (tool: ToolDefinition<any>) => boolean,
  isDeferred: (tool: ToolDefinition<any>) => boolean = (t) => Boolean(t.deferred),
): ToolDefinition<any>[] {
  const tokens = query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const scored: Array<{ tool: ToolDefinition<any>; score: number }> = [];

  for (const tool of registry.values()) {
    if (!isDeferred(tool) || !isVisible(tool)) continue;
    const hay = `${tool.name} ${tool.description}`.toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (tool.name.toLowerCase().includes(tok)) score += 3;
      else if (hay.includes(tok)) score += 1;
    }
    if (score > 0 || query.trim() === "*") {
      scored.push({ tool, score: Math.max(1, score) });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
  return scored.slice(0, limit).map((s) => s.tool);
}

export function createToolSearchToolDefinition(deps: {
  searchDeferred: (query: string, limit: number) => ToolDefinition<any>[];
  listVisibleDeferredNames: () => string[];
}): ToolDefinition<{ query: string; limit?: number }> {
  return {
    name: TOOL_SEARCH_NAME,
    description:
      `Search deferred/MCP tools by keyword and return their full JSON input schemas (invoke matched tools via ${CALL_DEFERRED_TOOL_NAME} without breaking prompt KV cache).`,
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({
      query: z.string().min(1),
      limit: z.number().int().positive().max(15).optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords to search deferred tool names and descriptions (use '*' to list)" },
        limit: { type: "integer", description: "Max tools to return (default 8, max 15)" },
      },
      required: ["query"],
    },
    execute: async (args) => {
      const matched = deps.searchDeferred(args.query, args.limit ?? 8);
      if (matched.length === 0) {
        const available = deps.listVisibleDeferredNames();
        return {
          output:
            available.length === 0
              ? "No deferred tools are available in the current mode."
              : `No deferred tools matched "${args.query}". Available deferred tools: ${available.slice(0, 25).join(", ")}`,
        };
      }
      return { output: formatDeferredToolSchemasForResult(matched) };
    },
  };
}

export function createCallDeferredToolDefinition(): ToolDefinition<{
  name: string;
  arguments?: Record<string, unknown> | string;
}> {
  return {
    name: CALL_DEFERRED_TOOL_NAME,
    aliases: [...CALL_DEFERRED_TOOL_ALIASES],
    description:
      `Invoke a deferred/MCP tool discovered via ${TOOL_SEARCH_NAME} by passing its exact tool name and arguments object. Runs through the full permission, hook, and schema-validation pipeline while keeping top-level tool schemas frozen for KV-cache stability.`,
    readOnly: false,
    riskLevel: "moderate",
    schema: z.object({
      name: z.string().min(1),
      arguments: z.union([z.record(z.unknown()), z.string()]).optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Exact deferred tool name returned by tool_search" },
        arguments: {
          type: "object",
          description: "JSON arguments object matching the deferred tool's input_schema",
        },
      },
      required: ["name"],
    },
    execute: async () => ({
      output: `${CALL_DEFERRED_TOOL_NAME} must be dispatched through ToolPipeline.`,
      isError: true,
    }),
  };
}

export type UnwrapDeferredResult =
  | { ok: true; unwrapped: ToolCall }
  | { ok: false; error: string };

/**
 * Unwraps a `call_deferred_tool` invocation into its target ToolCall so the pipeline runs
 * full Lookup, PlanMode/Coordinator guards, Zod validation, Hooks, PermissionGate, and OutputGuard
 * identically to a direct call.
 */
export function unwrapDeferredToolCall(call: ToolCall): UnwrapDeferredResult {
  let wrapperArgs: Record<string, unknown> = call.arguments ?? {};
  if (typeof wrapperArgs.__parseError === "string") {
    const repaired =
      typeof call.rawArguments === "string"
        ? tryRepairMalformedJson(call.rawArguments)
        : null;
    if (!repaired) {
      return {
        ok: false,
        error: `InputValidationError: ${CALL_DEFERRED_TOOL_NAME} received malformed JSON (${wrapperArgs.__parseError}). Retry with a valid JSON object: {"name":"<tool_name>","arguments":{...}}.`,
      };
    }
    wrapperArgs = repaired;
  }

  const rawName = wrapperArgs.name ?? wrapperArgs.tool ?? wrapperArgs.tool_name ?? wrapperArgs.toolName;
  const targetName = typeof rawName === "string" ? rawName.trim() : "";
  if (!targetName) {
    return {
      ok: false,
      error: `InputValidationError: ${CALL_DEFERRED_TOOL_NAME} requires a non-empty string "name" field. Call ${TOOL_SEARCH_NAME} first to discover deferred tool names and schemas.`,
    };
  }
  if (isCallDeferredToolName(targetName)) {
    return {
      ok: false,
      error: `InputValidationError: ${CALL_DEFERRED_TOOL_NAME} cannot recursively invoke itself.`,
    };
  }

  const rawArgs =
    wrapperArgs.arguments ?? wrapperArgs.args ?? wrapperArgs.input ?? wrapperArgs.params;

  let targetArgs: Record<string, unknown> = {};
  let rawTargetArgsStr: string | undefined;

  if (rawArgs === undefined || rawArgs === null) {
    targetArgs = {};
  } else if (typeof rawArgs === "string") {
    const trimmed = rawArgs.trim();
    rawTargetArgsStr = rawArgs;
    if (!trimmed) {
      targetArgs = {};
    } else {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          targetArgs = parsed as Record<string, unknown>;
        } else {
          return {
            ok: false,
            error: `InputValidationError: ${CALL_DEFERRED_TOOL_NAME} "arguments" must decode to a JSON object.`,
          };
        }
      } catch (err) {
        const repaired = tryRepairMalformedJson(trimmed);
        if (!repaired) {
          return {
            ok: false,
            error: `InputValidationError: ${CALL_DEFERRED_TOOL_NAME} "arguments" string is invalid JSON (${(err as Error).message}).`,
          };
        }
        targetArgs = repaired;
      }
    }
  } else if (typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
    targetArgs = rawArgs as Record<string, unknown>;
  } else {
    return {
      ok: false,
      error: `InputValidationError: ${CALL_DEFERRED_TOOL_NAME} "arguments" must be a JSON object.`,
    };
  }

  return {
    ok: true,
    unwrapped: {
      id: call.id,
      name: targetName,
      arguments: targetArgs,
      rawArguments: rawTargetArgsStr,
    },
  };
}

/**
 * Resolves the underlying target ToolCall for batch partitioning & speculative streaming
 * without mutating the original call object.
 */
export function resolveEffectiveSchedulingCall(
  call: ToolCall,
  registry: ReadonlyMap<string, Pick<ToolDefinition<any>, "readOnly"> & { aliases?: readonly string[] }>,
): { effectiveCall: ToolCall; canonicalName: string } {
  let effectiveCall = call;
  if (isCallDeferredToolName(call.name)) {
    const unwrapped = unwrapDeferredToolCall(call);
    if (unwrapped.ok) {
      effectiveCall = unwrapped.unwrapped;
    }
  }
  const direct = registry.get(effectiveCall.name);
  if (direct) {
    return { effectiveCall, canonicalName: effectiveCall.name };
  }
  for (const [key, def] of registry.entries()) {
    if (def.aliases?.includes(effectiveCall.name)) {
      return { effectiveCall, canonicalName: key };
    }
  }
  return { effectiveCall, canonicalName: resolveCanonicalToolName(effectiveCall.name) };
}
