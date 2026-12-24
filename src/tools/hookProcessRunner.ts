import { execFileSync, spawn } from "node:child_process";
import type { HookCommandRule, HookEventName } from "../contracts/types.js";

export interface PreToolHookResult {
  action: "allow" | "block";
  reason?: string;
  modifiedArgs?: Record<string, unknown>;
  /** Optional permission decision from PreToolUse hook (never bypasses static deny / catastrophic / plan rules). */
  permissionDecision?: "allow" | "ask" | "deny";
  permissionDecisionReason?: string;
  /** Optional contextual notes injected by PreToolUse hooks for the model. */
  additionalContexts?: string[];
}

export interface PostToolHookResult {
  extraNotes?: string[];
  /** Optional replacement output returned by a PostToolUse hook for MCP tools. */
  updatedMcpOutput?: string;
}

export interface StopHookResult {
  block?: boolean;
  reason?: string;
  /** All aggregated blocking reasons when multiple Stop hooks request continuation. */
  blockingReasons?: string[];
  /** Explicit stop override ({ continue: false }): halts turn even if another hook blocked. */
  preventContinuation?: boolean;
  stopReason?: string;
  /** Non-blocking hook failures or runtime warnings surfaced to user only (never injected to LLM). */
  warnings?: string[];
  /** Total wall-clock duration across all Stop hook checks. */
  durationMs?: number;
}

export interface StopHookOptions {
  stopHookActive?: boolean;
  sessionId?: string;
  permissionMode?: string;
  abortSignal?: AbortSignal;
}

export type PreToolMiddleware = (ctx: {
  toolName: string;
  args: Record<string, unknown>;
}) => Promise<PreToolHookResult> | PreToolHookResult;

export type PostToolMiddleware = (ctx: {
  toolName: string;
  args: Record<string, unknown>;
  output: string;
  isError: boolean;
}) => Promise<PostToolHookResult | void> | PostToolHookResult | void;

export type PostToolFailureMiddleware = (ctx: {
  toolName: string;
  args: Record<string, unknown>;
  errorMessage: string;
  isInterrupt: boolean;
}) => Promise<PostToolHookResult | void> | PostToolHookResult | void;

export type StopMiddleware = (ctx: {
  finalText: string;
  aborted: boolean;
  stopHookActive?: boolean;
  abortSignal?: AbortSignal;
}) => Promise<StopHookResult | void> | StopHookResult | void;

export interface HookCommandExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  aborted: boolean;
  durationMs: number;
}

export function matchHookRules(
  rules: readonly HookCommandRule[],
  event: HookEventName,
  target?: string,
): HookCommandRule[] {
  return rules.filter((r) => {
    if (r.event !== event) return false;
    if (!r.matcher || !target) return true;
    try {
      return new RegExp(r.matcher).test(target);
    } catch {
      return r.matcher === target;
    }
  });
}

export function runExternalHookCommand(
  workspaceRoot: string,
  rule: HookCommandRule,
  payload: Record<string, unknown>,
  abortSignal?: AbortSignal,
  onSettled?: () => void,
): Promise<HookCommandExecResult> {
  const startedAt = Date.now();
  if (abortSignal?.aborted) {
    return Promise.resolve({
      exitCode: 130,
      stdout: "",
      stderr: "Hook execution aborted.",
      aborted: true,
      durationMs: 0,
    });
  }

  return new Promise((resolve) => {
    const shell = process.platform === "win32" ? "powershell.exe" : "/bin/sh";
    // Preserve native child exit codes (e.g. exit 2 for blocking hooks) under Windows PowerShell 5.1 -Command
    const winCommand = `& { ${rule.command} }; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }`;
    const args =
      process.platform === "win32"
        ? ["-NoProfile", "-NonInteractive", "-Command", winCommand]
        : ["-c", rule.command];

    const child = spawn(shell, args, {
      cwd: workspaceRoot,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });

    const MAX_HOOK_STREAM_BYTES = 512 * 1024;
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let wasAborted = false;

    const killChild = () => {
      if (process.platform === "win32" && child.pid) {
        try { execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", timeout: 3000, windowsHide: true }); } catch { /* exited */ }
      } else if (child.pid) {
        try { process.kill(-child.pid, "SIGKILL"); return; } catch { /* fallback */ }
      }
      try { child.kill("SIGKILL"); } catch { try { child.kill(); } catch { /* ignore */ } }
    };

    const finish = (exitCode: number, errOverride?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      abortSignal?.removeEventListener("abort", onAbort);
      onSettled?.();
      resolve({ exitCode, stdout, stderr: errOverride ?? stderr, aborted: wasAborted, durationMs: Date.now() - startedAt });
    };

    const onAbort = () => {
      wasAborted = true;
      killChild();
      finish(130, stderr || "Hook execution aborted.");
    };
    abortSignal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      killChild();
      finish(124, stderr || `Hook timed out after ${rule.timeoutMs ?? 10000}ms`);
    }, rule.timeoutMs ?? 10000);

    child.stdout?.on("data", (d: Buffer) => {
      if (stdoutBytes >= MAX_HOOK_STREAM_BYTES) return;
      const take = Math.min(d.byteLength, MAX_HOOK_STREAM_BYTES - stdoutBytes);
      stdout += d.subarray(0, take).toString("utf8");
      stdoutBytes += take;
    });
    child.stderr?.on("data", (d: Buffer) => {
      if (stderrBytes >= MAX_HOOK_STREAM_BYTES) return;
      const take = Math.min(d.byteLength, MAX_HOOK_STREAM_BYTES - stderrBytes);
      stderr += d.subarray(0, take).toString("utf8");
      stderrBytes += take;
    });

    child.on("error", (err) => finish(1, err.message));
    child.on("close", (code) => finish(code ?? 1));

    child.stdin?.on("error", () => {
      // Ignore EPIPE / broken pipe when short-lived hook commands exit before reading stdin
    });
    try {
      child.stdin?.write(JSON.stringify(payload));
      child.stdin?.end();
    } catch {
      // ignore broken pipe
    }
  });
}
