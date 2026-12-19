import { Worker } from "node:worker_threads";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import { CODE_MODE_WORKER_SOURCE } from "./codeModeWorkerSource.js";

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
  "call_deferred_tool",
  "invoke_deferred_tool",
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

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return text;
  }
  let sliceLen = Math.min(text.length, maxBytes);
  let clipped = text.slice(0, sliceLen);
  while (Buffer.byteLength(clipped, "utf8") > maxBytes && sliceLen > 0) {
    sliceLen = Math.floor(sliceLen * 0.9);
    clipped = text.slice(0, sliceLen);
  }
  return `${clipped}\n...(result truncated at ${maxBytes} bytes)`;
}

function formatWorkerError(message: string, stack?: string): string {
  const stackLines = (stack || "")
    .split(/\r?\n/)
    .filter((l) => l.includes("dancoder-code-mode.js"))
    .slice(0, 4);
  return stackLines.length > 0 ? `${message}\n${stackLines.join("\n")}` : message;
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
 * Executes an async JavaScript snippet inside an isolated `worker_threads` Worker + V8 `vm` realm.
 *
 * Isolation guarantees:
 * 1. Separate OS thread with empty `env: {}` and memory limits; `worker.terminate()` immediately kills
 *    both synchronous and async infinite loops without freezing the host event loop.
 * 2. `codeGeneration: { strings: false, wasm: false }` blocks `eval` and `new Function` in the VM realm.
 * 3. ZERO host functions, ZERO host objects, and ZERO host Promises enter the VM realm — all traffic
 *    crosses structured `MessagePort` messages as plain JSON strings.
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

  let catalogJson = "[]";
  let catalogError = "";
  try {
    catalogJson = JSON.stringify(bridge.listReadOnlyTools());
  } catch (err) {
    catalogError = (err as Error).message || String(err);
  }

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

  const worker = new Worker(CODE_MODE_WORKER_SOURCE, {
    eval: true,
    env: {},
    resourceLimits: {
      maxOldGenerationSizeMb: 128,
      maxYoungGenerationSizeMb: 32,
      codeRangeSizeMb: 16,
    },
    workerData: {
      code,
      syncTimeoutMs,
      catalogJson,
      catalogError,
    },
  });

  const terminateWorker = () => {
    void worker.terminate().catch(() => {});
  };

  try {
    const outcome = await new Promise<CodeModeRunOutcome>((resolve) => {
      let settled = false;
      const fail = (error: string) =>
        finish({ ok: false, valueText: "", logs, subcalls, durationMs: Date.now() - startMs, error });
      const finish = (res: CodeModeRunOutcome) => {
        if (settled) return;
        settled = true;
        terminateWorker();
        resolve(res);
      };

      const onAbort = () =>
        fail(timedOut ? `CodeMode timeout: script exceeded ${timeoutMs}ms limit.` : "Cancelled: CodeMode execution aborted.");
      if (controller.signal.aborted) {
        onAbort();
        return;
      }
      controller.signal.addEventListener("abort", onAbort, { once: true });

      worker.on("message", (msg: unknown) => {
        if (settled || !msg || typeof msg !== "object") return;
        const ev = msg as Record<string, unknown>;
        if (ev.type === "log") {
          hostLog(String(ev.level ?? "log"), String(ev.argsJson ?? "[]"));
          return;
        }
        if (ev.type === "call") {
          const id = Number(ev.id);
          void hostCallTool(String(ev.name ?? ""), String(ev.argsJson ?? "undefined")).then((resultJson) => {
            if (!settled) {
              try {
                worker.postMessage({ type: "call_result", id, resultJson });
              } catch {
                // worker already terminated
              }
            }
          });
          return;
        }
        if (ev.type === "syntax_error") return fail(`CodeMode SyntaxError: ${String(ev.message ?? "Syntax error")}`);
        if (ev.type === "error") return fail(formatWorkerError(String(ev.message ?? "CodeMode error"), String(ev.stack ?? "")));
        if (ev.type === "done") {
          if (ev.ok) {
            let valueText = "";
            try {
              const parsed = JSON.parse(String(ev.payload ?? "{}")) as { kind?: string; value?: string };
              if (parsed.kind === "string" && typeof parsed.value === "string") {
                valueText = truncateUtf8Bytes(parsed.value, MAX_SERIALIZED_RESULT_BYTES);
              }
            } catch {
              valueText = "";
            }
            finish({ ok: true, valueText, logs, subcalls, durationMs: Date.now() - startMs });
          } else {
            let msgText = "Unknown CodeMode error";
            let stackText = "";
            try {
              const parsed = JSON.parse(String(ev.payload ?? "{}")) as { message?: string; stack?: string };
              msgText = parsed.message || msgText;
              stackText = parsed.stack || "";
            } catch {
              msgText = String(ev.payload ?? msgText);
            }
            fail(formatWorkerError(msgText, stackText));
          }
        }
      });

      worker.on("error", (err) => fail(formatWorkerError(err?.message || String(err), err?.stack)));
      worker.on("exit", (exitCode) => {
        if (!settled) {
          fail(
            timedOut
              ? `CodeMode timeout: script exceeded ${timeoutMs}ms limit.`
              : controller.signal.aborted
                ? "Cancelled: CodeMode execution aborted."
                : `CodeMode worker exited unexpectedly (code ${exitCode}).`,
          );
        }
      });
    });
    return outcome;
  } finally {
    clearTimeout(timer);
    options.abortSignal?.removeEventListener("abort", onParentAbort);
    terminateWorker();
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
