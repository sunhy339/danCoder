import vm from "node:vm";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";

export const CODE_MODE_TOOL_NAME = "run_code_tools";

export const DEFAULT_MAX_SUBCALLS = 30;
export const HARD_MAX_SUBCALLS = 50;
export const DEFAULT_MAX_CONCURRENCY = 6;
export const DEFAULT_TIMEOUT_MS = 30_000;
export const HARD_MAX_TIMEOUT_MS = 60_000;
export const SYNC_SEGMENT_TIMEOUT_MS = 5_000;
export const MAX_SERIALIZED_RESULT_BYTES = 32_768;
export const MAX_LOG_ENTRIES = 100;
export const MAX_LOG_BYTES = 8_192;
export const MAX_CODE_BYTES = 32_768;

/**
 * Tools that must never be invoked from inside `run_code_tools`, even if marked readOnly.
 * Prevents recursion, interactive UI prompts, and plan/subagent orchestration side-effects.
 */
export const CODE_MODE_DISALLOWED_TOOLS = new Set([
  CODE_MODE_TOOL_NAME,
  "ask_user_question",
  "enter_plan_mode",
  "exit_plan_mode",
  "update_plan",
  "task_create",
  "task_update",
  "delegate_subagent",
  "send_subagent_message",
  "stop_subagent",
  // Prevent nested LLM amplification, session mutation, or data exfiltration from inside VM scripts
  "adversarial_review",
  "verify_work",
  "team_post_message",
  "team_task_board",
  "load_skill",
  "web_fetch",
  "web_search",
  "run_acp_agent",
  "run_acp_pipeline",
]);

export interface CodeModeToolInfo {
  name: string;
  description: string;
  deferred?: boolean;
  requiredArgs: string[];
}

export interface CodeModeSubcallResult {
  content: string;
  isError: boolean;
}

export interface CodeModeSubcallRecord {
  toolName: string;
  ok: boolean;
  durationMs: number;
  error?: string;
}

export interface CodeModeHostBridge {
  listReadOnlyTools: (query?: string) => CodeModeToolInfo[];
  executeReadOnlySubcall: (
    toolName: string,
    args: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ) => Promise<CodeModeSubcallResult>;
}

export interface CodeModeRunOptions {
  code: string;
  timeoutMs?: number;
  maxCalls?: number;
  maxConcurrency?: number;
  syncTimeoutMs?: number;
  abortSignal?: AbortSignal;
}

export interface CodeModeRunOutcome {
  ok: boolean;
  valueText: string;
  logs: string[];
  subcalls: CodeModeSubcallRecord[];
  durationMs: number;
  error?: string;
}

class AsyncSemaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  async acquire(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      throw new Error("CodeMode execution aborted.");
    }
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const idx = this.queue.indexOf(grant);
        if (idx >= 0) this.queue.splice(idx, 1);
        reject(new Error("CodeMode execution aborted."));
      };
      const grant = () => {
        signal?.removeEventListener("abort", onAbort);
        this.active += 1;
        resolve();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.queue.push(grant);
    });
  }

  release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }
}

function tryParseJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const first = trimmed[0];
  if (first !== "{" && first !== "[") return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

function safeJsonStringify(value: unknown, maxBytes: number): string {
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else if (value === undefined) {
    text = "";
  } else {
    try {
      text = JSON.stringify(value, null, 2);
    } catch {
      text = String(value);
    }
  }
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return text;
  }
  // Truncate cleanly by UTF-8 byte budget
  let sliceLen = Math.min(text.length, maxBytes);
  let clipped = text.slice(0, sliceLen);
  while (Buffer.byteLength(clipped, "utf8") > maxBytes && sliceLen > 0) {
    sliceLen = Math.floor(sliceLen * 0.9);
    clipped = text.slice(0, sliceLen);
  }
  return `${clipped}\n...(result truncated at ${maxBytes} bytes)`;
}

function formatLogLine(level: string, rawArgsJson: string): string {
  try {
    const parsed = JSON.parse(rawArgsJson);
    if (Array.isArray(parsed)) {
      const joined = parsed
        .map((item) => (typeof item === "string" ? item : JSON.stringify(item)))
        .join(" ");
      return level === "log" ? joined : `[${level}] ${joined}`;
    }
  } catch {
    // fallback below
  }
  return level === "log" ? rawArgsJson : `[${level}] ${rawArgsJson}`;
}

/**
 * Executes an async JavaScript snippet inside a hardened Node `vm` realm.
 *
 * Isolation guarantees:
 * 1. `codeGeneration: { strings: false, wasm: false }` blocks `eval` and `new Function` in the VM realm.
 * 2. Host bridge functions are passed only into a trusted bootstrap closure and never exposed to user code.
 * 3. All values crossing host -> VM are serialized as JSON primitive strings so no host object,
 *    host prototype, host Promise, or host Error reference ever enters user scope.
 */
export async function executeCodeModeScript(
  bridge: CodeModeHostBridge,
  options: CodeModeRunOptions,
): Promise<CodeModeRunOutcome> {
  const startMs = Date.now();
  const code = options.code ?? "";
  if (!code.trim()) {
    return {
      ok: false,
      valueText: "",
      logs: [],
      subcalls: [],
      durationMs: 0,
      error: "CodeMode error: code must not be empty.",
    };
  }
  if (Buffer.byteLength(code, "utf8") > MAX_CODE_BYTES) {
    return {
      ok: false,
      valueText: "",
      logs: [],
      subcalls: [],
      durationMs: 0,
      error: `CodeMode error: script exceeds maximum allowed size (${MAX_CODE_BYTES} bytes).`,
    };
  }

  const maxCalls = Math.max(1, Math.min(options.maxCalls ?? DEFAULT_MAX_SUBCALLS, HARD_MAX_SUBCALLS));
  const maxConcurrency = Math.max(1, Math.min(options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY, 16));
  const timeoutMs = Math.max(500, Math.min(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, HARD_MAX_TIMEOUT_MS));
  const syncTimeoutMs = Math.max(200, Math.min(options.syncTimeoutMs ?? SYNC_SEGMENT_TIMEOUT_MS, timeoutMs));

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (options.abortSignal) {
    if (options.abortSignal.aborted) {
      return {
        ok: false,
        valueText: "",
        logs: [],
        subcalls: [],
        durationMs: 0,
        error: "Cancelled: CodeMode execution aborted before starting.",
      };
    }
    options.abortSignal.addEventListener("abort", onParentAbort, { once: true });
  }

  const semaphore = new AsyncSemaphore(maxConcurrency);
  const subcalls: CodeModeSubcallRecord[] = [];
  const logs: string[] = [];
  let logBytes = 0;
  let callCount = 0;
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const hostLog = (level: string, rawArgsJson: string): void => {
    if (logs.length >= MAX_LOG_ENTRIES || logBytes >= MAX_LOG_BYTES) return;
    const line = formatLogLine(level, rawArgsJson).slice(0, 1024);
    const bytes = Buffer.byteLength(line, "utf8");
    if (logBytes + bytes > MAX_LOG_BYTES) return;
    logs.push(line);
    logBytes += bytes;
  };

  const hostListTools = (query?: string): string => {
    try {
      const items = bridge.listReadOnlyTools(query);
      return JSON.stringify(items);
    } catch (err) {
      return JSON.stringify({ __bridgeError: (err as Error).message });
    }
  };

  const hostCallTool = async (toolName: string, rawArgsJson: string): Promise<string> => {
    const cleanName = String(toolName || "").trim();
    if (!cleanName) {
      return JSON.stringify({
        ok: false,
        isError: true,
        content: "CodeMode error: tool name must be a non-empty string.",
      });
    }
    if (CODE_MODE_DISALLOWED_TOOLS.has(cleanName)) {
      return JSON.stringify({
        ok: false,
        isError: true,
        content: `CodeMode policy: tool "${cleanName}" is not allowed inside run_code_tools.`,
      });
    }
    if (controller.signal.aborted) {
      return JSON.stringify({
        ok: false,
        isError: true,
        content: timedOut
          ? `CodeMode timeout: exceeded ${timeoutMs}ms limit.`
          : "CodeMode cancelled: execution aborted.",
      });
    }
    if (callCount >= maxCalls) {
      return JSON.stringify({
        ok: false,
        isError: true,
        content: `CodeMode budget exceeded: maximum ${maxCalls} tool calls per script execution.`,
      });
    }
    callCount += 1;

    let parsedArgs: Record<string, unknown> = {};
    if (rawArgsJson && rawArgsJson !== "undefined") {
      try {
        const val = JSON.parse(rawArgsJson);
        if (val && typeof val === "object" && !Array.isArray(val)) {
          parsedArgs = val as Record<string, unknown>;
        } else {
          return JSON.stringify({
            ok: false,
            isError: true,
            content: `CodeMode error: arguments for "${cleanName}" must be a plain JSON object.`,
          });
        }
      } catch (err) {
        return JSON.stringify({
          ok: false,
          isError: true,
          content: `CodeMode error: failed to serialize arguments for "${cleanName}": ${(err as Error).message}`,
        });
      }
    }

    const callStart = Date.now();
    try {
      await semaphore.acquire(controller.signal);
    } catch (err) {
      const msg = (err as Error).message;
      subcalls.push({ toolName: cleanName, ok: false, durationMs: Date.now() - callStart, error: msg });
      return JSON.stringify({ ok: false, isError: true, content: msg });
    }

    try {
      const res = await bridge.executeReadOnlySubcall(cleanName, parsedArgs, controller.signal);
      const durationMs = Date.now() - callStart;
      subcalls.push({
        toolName: cleanName,
        ok: !res.isError,
        durationMs,
        error: res.isError ? res.content.slice(0, 160) : undefined,
      });
      const maybeJson = !res.isError ? tryParseJson(res.content) : undefined;
      return JSON.stringify({
        ok: !res.isError,
        isError: res.isError,
        content: res.content,
        ...(maybeJson !== undefined ? { json: maybeJson } : {}),
      });
    } catch (err) {
      const msg = (err as Error).message;
      subcalls.push({ toolName: cleanName, ok: false, durationMs: Date.now() - callStart, error: msg });
      return JSON.stringify({ ok: false, isError: true, content: msg });
    } finally {
      semaphore.release();
    }
  };

  // Build sandbox context with code generation disabled at V8 realm level.
  // One-time bootstrap tuple is deleted on line 1 before any user code executes.
  const BOOTSTRAP_KEY = "__dc_bootstrap__";
  const sandbox: Record<string, unknown> = Object.create(null);
  sandbox[BOOTSTRAP_KEY] = [hostCallTool, hostListTools, hostLog];
  const context = vm.createContext(sandbox, {
    name: "dancoder-code-mode",
    codeGeneration: {
      strings: false,
      wasm: false,
    },
  });

  // Trusted VM-side wrapper: hides host callbacks inside closure, deletes bootstrap key immediately,
  // exchanges only JSON strings, and invokes __userMain() inside runInContext so top-level sync loops
  // are bounded by V8's `timeout`.
  const wrappedSource = `(function() {
  "use strict";
  const __boot = this.${BOOTSTRAP_KEY};
  delete this.${BOOTSTRAP_KEY};
  const __hostCallTool = __boot[0];
  const __hostListTools = __boot[1];
  const __hostLog = __boot[2];
  const callTool = async function callTool(name, args) {
    const argsJson = args === undefined ? "undefined" : JSON.stringify(args);
    const raw = await __hostCallTool(String(name), argsJson);
    const parsed = JSON.parse(raw);
    return parsed;
  };
  const listTools = function listTools(query) {
    const raw = __hostListTools(query === undefined ? undefined : String(query));
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && parsed.__bridgeError) {
      throw new Error(String(parsed.__bridgeError));
    }
    return parsed;
  };
  const __emitLog = function(level, items) {
    try {
      __hostLog(level, JSON.stringify(items));
    } catch {
      __hostLog(level, JSON.stringify(items.map((x) => String(x))));
    }
  };
  const console = Object.freeze({
    log: (...items) => __emitLog("log", items),
    info: (...items) => __emitLog("info", items),
    warn: (...items) => __emitLog("warn", items),
    error: (...items) => __emitLog("error", items),
  });
  const tools = new Proxy(Object.create(null), {
    get(_target, prop) {
      if (typeof prop !== "string" || prop === "then" || prop === "toJSON") return undefined;
      return (args) => callTool(prop, args === undefined ? {} : args);
    },
  });
  return (async function __userMain() {
${code}
  })();
}).call(globalThis)`;

  try {
    let script: vm.Script;
    try {
      const wrapperHeaderLines = wrappedSource.split("\n").findIndex((l) => l.includes("return (async () => {"));
      script = new vm.Script(wrappedSource, {
        filename: "dancoder-code-mode.js",
        lineOffset: wrapperHeaderLines > 0 ? -(wrapperHeaderLines + 1) : 0,
      });
    } catch (err) {
      return {
        ok: false,
        valueText: "",
        logs,
        subcalls,
        durationMs: Date.now() - startMs,
        error: `CodeMode SyntaxError: ${(err as Error).message}`,
      };
    }

    let vmPromise: Promise<unknown>;
    try {
      vmPromise = script.runInContext(context, { timeout: syncTimeoutMs }) as Promise<unknown>;
    } finally {
      delete sandbox[BOOTSTRAP_KEY];
    }

    // Wrap VM promise in host promise and prevent unhandled rejection if abort/timeout wins the race
    const runPromise = Promise.resolve(vmPromise);
    runPromise.catch(() => {});

    const abortPromise = new Promise<never>((_, reject) => {
      const onAbort = () => {
        reject(
          new Error(
            timedOut
              ? `CodeMode timeout: script exceeded ${timeoutMs}ms limit.`
              : "Cancelled: CodeMode execution aborted.",
          ),
        );
      };
      if (controller.signal.aborted) {
        onAbort();
      } else {
        controller.signal.addEventListener("abort", onAbort, { once: true });
      }
    });

    const result = await Promise.race([runPromise, abortPromise]);
    const valueText = safeJsonStringify(result, MAX_SERIALIZED_RESULT_BYTES);
    return {
      ok: true,
      valueText,
      logs,
      subcalls,
      durationMs: Date.now() - startMs,
    };
  } catch (err) {
    const rawMsg = (err as Error)?.message || String(err);
    const stackLines = ((err as Error)?.stack || "")
      .split(/\r?\n/)
      .filter((l) => l.includes("dancoder-code-mode.js"))
      .slice(0, 4);
    const detail = stackLines.length > 0 ? `${rawMsg}\n${stackLines.join("\n")}` : rawMsg;
    return {
      ok: false,
      valueText: "",
      logs,
      subcalls,
      durationMs: Date.now() - startMs,
      error: detail,
    };
  } finally {
    clearTimeout(timer);
    options.abortSignal?.removeEventListener("abort", onParentAbort);
  }
}

export function formatCodeModeOutcome(outcome: CodeModeRunOutcome): string {
  const okCount = outcome.subcalls.filter((s) => s.ok).length;
  const errCount = outcome.subcalls.length - okCount;
  const header = `[code_mode] ${outcome.subcalls.length} sub-call(s) (${okCount} ok, ${errCount} err) in ${outcome.durationMs}ms`;

  const parts: string[] = [header];

  if (outcome.subcalls.length > 0) {
    const preview = outcome.subcalls
      .slice(0, 12)
      .map((s) => `- ${s.toolName} (${s.ok ? "ok" : "err"}, ${s.durationMs}ms${s.error ? `: ${s.error}` : ""})`);
    if (outcome.subcalls.length > 12) {
      preview.push(`- ... (${outcome.subcalls.length - 12} more sub-calls)`);
    }
    parts.push(`Sub-calls:\n${preview.join("\n")}`);
  }

  if (!outcome.ok) {
    parts.push(`Error:\n${outcome.error ?? "Unknown CodeMode error"}`);
  } else if (outcome.valueText) {
    parts.push(`Result:\n${outcome.valueText}`);
  } else {
    parts.push("Result: (undefined)");
  }

  if (outcome.logs.length > 0) {
    parts.push(`Console logs (${outcome.logs.length}):\n${outcome.logs.join("\n")}`);
  }

  return parts.join("\n\n");
}

export function createCodeModeTool(bridge: CodeModeHostBridge): ToolDefinition<{
  code: string;
  timeout_ms?: number;
  max_calls?: number;
}> {
  return {
    name: CODE_MODE_TOOL_NAME,
    description:
      "Execute an async JavaScript snippet in a read-only sandbox to batch, filter, and aggregate multiple read-only tool or MCP calls in a single turn. " +
      "Globals: `await callTool(name, args)` (or `await tools.<name>(args)` -> `{ ok, content, isError, json? }`), `listTools(query?)`, `console.log(...)`. Use `return` to output compact results.",
    readOnly: true,
    riskLevel: "safe",
    deferred: true,
    schema: z.object({
      code: z.string().min(1),
      timeout_ms: z.number().int().min(500).max(HARD_MAX_TIMEOUT_MS).optional(),
      max_calls: z.number().int().min(1).max(HARD_MAX_SUBCALLS).optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        code: {
          type: "string",
          description:
            "Async JavaScript function body (top-level `await` and `return` supported). Only read-only tools are callable via `callTool(name, args)` or `tools.<name>(args)`.",
        },
        timeout_ms: {
          type: "integer",
          description: `Optional execution timeout in ms (default ${DEFAULT_TIMEOUT_MS}, max ${HARD_MAX_TIMEOUT_MS}).`,
        },
        max_calls: {
          type: "integer",
          description: `Optional max tool sub-calls (default ${DEFAULT_MAX_SUBCALLS}, max ${HARD_MAX_SUBCALLS}).`,
        },
      },
      required: ["code"],
    },
    execute: async (args, ctx) => {
      const outcome = await executeCodeModeScript(bridge, {
        code: args.code,
        timeoutMs: args.timeout_ms,
        maxCalls: args.max_calls,
        abortSignal: ctx.abortSignal,
      });
      return {
        output: formatCodeModeOutcome(outcome),
        isError: !outcome.ok,
      };
    },
  };
}
