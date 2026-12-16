import fs from "node:fs";
import path from "node:path";
import type { AgentController } from "../input/agentController.js";
import { createSandboxBackend } from "../tools/sandbox.js";

/**
 * Extracts a JSON value from plain JSON text or markdown ```json ... ``` blocks.
 */
export function extractJsonFromText(raw: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: "Empty response." };

  const candidates: string[] = [trimmed];
  const fenceMatch = /```(?:json)?\s*\r?\n([\s\S]*?)```/i.exec(trimmed);
  if (fenceMatch) candidates.unshift(fenceMatch[1].trim());

  const firstObj = trimmed.indexOf("{");
  const lastObj = trimmed.lastIndexOf("}");
  if (firstObj >= 0 && lastObj > firstObj) {
    candidates.push(trimmed.slice(firstObj, lastObj + 1));
  }
  const firstArr = trimmed.indexOf("[");
  const lastArr = trimmed.lastIndexOf("]");
  if (firstArr >= 0 && lastArr > firstArr) {
    candidates.push(trimmed.slice(firstArr, lastArr + 1));
  }

  let lastErr = "Unable to parse JSON.";
  for (const c of candidates) {
    try {
      return { ok: true, value: JSON.parse(c) };
    } catch (err) {
      lastErr = (err as Error).message;
    }
  }
  return { ok: false, error: lastErr };
}

/**
 * Lightweight zero-dependency JSON Schema validator (type, required, properties, items, enum).
 */
export function validateAgainstJsonSchema(
  value: unknown,
  schema: Record<string, unknown>,
  loc = "$",
): string[] {
  const errors: string[] = [];

  if (Array.isArray(schema.enum)) {
    if (!schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) {
      errors.push(`${loc}: value must be one of ${JSON.stringify(schema.enum)}`);
    }
  }

  const expectedType = schema.type;
  if (typeof expectedType === "string") {
    const actualType =
      value === null
        ? "null"
        : Array.isArray(value)
          ? "array"
          : typeof value === "number" && Number.isInteger(value)
            ? "integer"
            : typeof value;

    const typeMatch =
      expectedType === actualType || (expectedType === "number" && actualType === "integer");
    if (!typeMatch) {
      errors.push(`${loc}: expected ${expectedType}, got ${actualType}`);
      return errors;
    }
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (typeof reqKey === "string" && !(reqKey in obj)) {
          errors.push(`${loc}.${reqKey}: missing required property`);
        }
      }
    }
    if (schema.properties && typeof schema.properties === "object") {
      const props = schema.properties as Record<string, Record<string, unknown>>;
      for (const [k, propSchema] of Object.entries(props)) {
        if (k in obj && propSchema && typeof propSchema === "object") {
          errors.push(...validateAgainstJsonSchema(obj[k], propSchema, `${loc}.${k}`));
        }
      }
    }
  } else if (Array.isArray(value) && schema.items && typeof schema.items === "object") {
    const itemSchema = schema.items as Record<string, unknown>;
    value.forEach((item, idx) => {
      errors.push(...validateAgainstJsonSchema(item, itemSchema, `${loc}[${idx}]`));
    });
  }

  return errors;
}

export interface WatchOptions {
  command: string;
  watchDir?: string;
  maxFixes?: number;
  debounceMs?: number;
  abortSignal?: AbortSignal;
  onLog?: (line: string) => void;
}

/**
 * Node: headless_schema_watch (Watch & Auto-Fix Loop)
 * Watches workspace files with debounce, runs the check command, and delegates failures
 * to AgentController with a strict max-fixes circuit breaker.
 */
export async function runWatchLoop(
  controller: AgentController,
  options: WatchOptions,
): Promise<{ fixAttempts: number; lastExitCode: number }> {
  const log = options.onLog ?? ((msg: string) => process.stderr.write(`${msg}\n`));
  const maxFixes = options.maxFixes ?? 3;
  const debounceMs = options.debounceMs ?? 800;
  const watchTarget = path.resolve(controller.config.workspaceRoot, options.watchDir ?? ".");
  const sandbox = createSandboxBackend(controller.config);

  let fixAttempts = 0;
  let lastExitCode = 0;
  let busy = false;
  let timer: NodeJS.Timeout | null = null;

  await controller.start();

  const runCheckAndFix = async (trigger: string) => {
    if (busy || options.abortSignal?.aborted) return;
    busy = true;
    try {
      log(`[watch] Running "${options.command}" (${trigger})...`);
      const res = await sandbox.exec(options.command, {
        cwd: controller.config.workspaceRoot,
        timeoutMs: controller.config.toolTimeoutMs,
        abortSignal: options.abortSignal,
      });
      lastExitCode = res.exitCode;

      if (res.exitCode === 0) {
        fixAttempts = 0;
        log(`[watch] PASS (exit 0). Watching for changes...`);
        return;
      }

      if (fixAttempts >= maxFixes) {
        log(
          `[watch] FAIL (exit ${res.exitCode}), but reached max auto-fix limit (${maxFixes}). Waiting for manual edit...`,
        );
        return;
      }

      fixAttempts += 1;
      const errSnippet = `${res.stdout}\n${res.stderr}`.trim().slice(-3500);
      log(`[watch] FAIL (exit ${res.exitCode}). Triggering Agent auto-fix #${fixAttempts}/${maxFixes}...`);
      const fixPrompt = [
        `Watch command \`${options.command}\` failed with exit code ${res.exitCode}.`,
        "Diagnose the root cause and fix the code so the command passes. Keep edits minimal and verify by re-running the command.",
        "Failure output:",
        "```",
        errSnippet,
        "```",
      ].join("\n\n");
      await controller.submitInput(fixPrompt);
    } finally {
      busy = false;
    }
  };

  // Run initial check immediately
  await runCheckAndFix("initial");

  if (options.abortSignal?.aborted) {
    sandbox.dispose?.();
    return { fixAttempts, lastExitCode };
  }

  return new Promise((resolve) => {
    const ignored = /(^|[\\/])(node_modules|\.git|dist|\.arch|\.dancoder)([\\/]|$)/i;
    let watcher: fs.FSWatcher | null = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      try {
        watcher?.close();
      } catch {
        // ignore
      }
      sandbox.dispose?.();
      resolve({ fixAttempts, lastExitCode });
    };

    options.abortSignal?.addEventListener("abort", cleanup, { once: true });

    try {
      watcher = fs.watch(watchTarget, { recursive: true }, (_eventType, filename) => {
        if (!filename || ignored.test(String(filename))) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          void runCheckAndFix(`changed: ${filename}`);
        }, debounceMs);
      });
      log(`[watch] Watching ${watchTarget} (Ctrl+C to stop, max-fixes=${maxFixes})...`);
    } catch (err) {
      log(`[watch] fs.watch failed: ${(err as Error).message}`);
      cleanup();
    }
  });
}
