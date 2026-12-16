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

/**
 * Dual-track Hook Engine:
 * 1) In-process TypeScript middleware callbacks
 * 2) Declarative external command hooks (stdin JSON, exit 0 allow / exit 2 block / JSON continue:false)
 */
export class HookEngine {
  private preToolMiddlewares: PreToolMiddleware[] = [];
  private postToolMiddlewares: PostToolMiddleware[] = [];
  private postToolFailureMiddlewares: PostToolFailureMiddleware[] = [];
  private stopMiddlewares: StopMiddleware[] = [];
  private sessionCommandRules: HookCommandRule[] = [];

  constructor(
    private readonly workspaceRoot: string,
    private readonly commandRules: HookCommandRule[] = [],
  ) {}

  /**
   * Registers a session-scoped command hook (e.g. from an activated Skill frontmatter).
   * Returns a disposer function; cleared automatically on `clearSessionCommandRules()`.
   */
  addSessionCommandRule(rule: HookCommandRule): () => void {
    const duplicate = this.sessionCommandRules.some(
      (r) =>
        r.event === rule.event &&
        (r.matcher ?? "") === (rule.matcher ?? "") &&
        r.command === rule.command &&
        (r.source ?? "") === (rule.source ?? ""),
    );
    if (!duplicate) {
      this.sessionCommandRules.push(rule);
    }
    return () => {
      const idx = this.sessionCommandRules.indexOf(rule);
      if (idx >= 0) this.sessionCommandRules.splice(idx, 1);
    };
  }

  clearSessionCommandRules(): void {
    this.sessionCommandRules.length = 0;
  }

  getSessionCommandRules(): readonly HookCommandRule[] {
    return this.sessionCommandRules;
  }

  registerPreTool(fn: PreToolMiddleware): () => void {
    this.preToolMiddlewares.push(fn);
    return () => {
      const idx = this.preToolMiddlewares.indexOf(fn);
      if (idx >= 0) this.preToolMiddlewares.splice(idx, 1);
    };
  }

  registerPostTool(fn: PostToolMiddleware): () => void {
    this.postToolMiddlewares.push(fn);
    return () => {
      const idx = this.postToolMiddlewares.indexOf(fn);
      if (idx >= 0) this.postToolMiddlewares.splice(idx, 1);
    };
  }

  registerPostToolFailure(fn: PostToolFailureMiddleware): () => void {
    this.postToolFailureMiddlewares.push(fn);
    return () => {
      const idx = this.postToolFailureMiddlewares.indexOf(fn);
      if (idx >= 0) this.postToolFailureMiddlewares.splice(idx, 1);
    };
  }

  registerStop(fn: StopMiddleware): () => void {
    this.stopMiddlewares.push(fn);
    return () => {
      const idx = this.stopMiddlewares.indexOf(fn);
      if (idx >= 0) this.stopMiddlewares.splice(idx, 1);
    };
  }

  getRules(): readonly HookCommandRule[] {
    return [...this.commandRules, ...this.sessionCommandRules];
  }

  async runPreToolUse(
    toolName: string,
    args: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ): Promise<PreToolHookResult> {
    let currentArgs = { ...args };
    let argsModified = false;
    let permissionDecision: "allow" | "ask" | undefined;
    let permissionDecisionReason: string | undefined;
    const additionalContexts: string[] = [];

    const appendContexts = (val: unknown) => {
      if (typeof val === "string" && val.trim()) {
        additionalContexts.push(val.trim());
      } else if (Array.isArray(val)) {
        for (const item of val) {
          if (typeof item === "string" && item.trim()) additionalContexts.push(item.trim());
        }
      }
    };

    for (const mw of this.preToolMiddlewares) {
      if (abortSignal?.aborted) {
        return { action: "block", reason: "Aborted before PreToolUse hook." };
      }
      try {
        const res = await mw({ toolName, args: currentArgs });
        if (res.additionalContexts) appendContexts(res.additionalContexts);
        if (res.action === "block" || res.permissionDecision === "deny") {
          return {
            action: "block",
            reason: res.reason || res.permissionDecisionReason || "Blocked by PreToolUse hook",
            permissionDecision: "deny",
            permissionDecisionReason: res.permissionDecisionReason || res.reason,
            additionalContexts: additionalContexts.length > 0 ? additionalContexts : undefined,
          };
        }
        if (res.modifiedArgs) {
          currentArgs = res.modifiedArgs;
          argsModified = true;
        }
        if (res.permissionDecision === "ask") {
          permissionDecision = "ask";
          permissionDecisionReason = res.permissionDecisionReason || res.reason || permissionDecisionReason;
        } else if (res.permissionDecision === "allow" && permissionDecision !== "ask") {
          permissionDecision = "allow";
          permissionDecisionReason = res.permissionDecisionReason || permissionDecisionReason;
        }
      } catch {
        // Broken in-process PreToolUse middleware must not crash the entire tool batch
      }
    }

    for (const rule of this.matchingRules("PreToolUse", toolName)) {
      if (abortSignal?.aborted) {
        return { action: "block", reason: "Aborted before PreToolUse hook." };
      }
      const exec = await this.runExternalHook(
        rule,
        {
          event: "PreToolUse",
          tool_name: toolName,
          tool_input: currentArgs,
        },
        abortSignal,
      );
      if (exec.aborted) {
        return { action: "block", reason: "PreToolUse hook aborted." };
      }
      if (exec.exitCode === 2) {
        return {
          action: "block",
          reason: exec.stderr.trim() || `Blocked by PreToolUse hook: ${rule.command}`,
          permissionDecision: "deny",
          additionalContexts: additionalContexts.length > 0 ? additionalContexts : undefined,
        };
      }
      if (exec.exitCode === 0 && exec.stdout.trim()) {
        try {
          const parsed = JSON.parse(exec.stdout.trim()) as Record<string, unknown>;
          const specific =
            parsed.hookSpecificOutput && typeof parsed.hookSpecificOutput === "object"
              ? (parsed.hookSpecificOutput as Record<string, unknown>)
              : parsed;

          appendContexts(specific.additionalContext ?? parsed.additionalContext);

          const nextArgs = specific.updatedInput ?? parsed.updatedInput ?? parsed.modifiedArgs;
          if (nextArgs && typeof nextArgs === "object" && !Array.isArray(nextArgs)) {
            currentArgs = nextArgs as Record<string, unknown>;
            argsModified = true;
          }

          const rawPerm = specific.permissionDecision ?? parsed.permissionDecision;
          const rawReason =
            typeof specific.permissionDecisionReason === "string"
              ? specific.permissionDecisionReason
              : typeof parsed.permissionDecisionReason === "string"
                ? parsed.permissionDecisionReason
                : typeof parsed.reason === "string"
                  ? parsed.reason
                  : undefined;

          if (rawPerm === "deny") {
            return {
              action: "block",
              reason: rawReason?.trim() || `Denied by PreToolUse hook: ${rule.command}`,
              permissionDecision: "deny",
              permissionDecisionReason: rawReason?.trim(),
              additionalContexts: additionalContexts.length > 0 ? additionalContexts : undefined,
            };
          }
          if (rawPerm === "ask") {
            permissionDecision = "ask";
            permissionDecisionReason = rawReason?.trim() || permissionDecisionReason;
          } else if (rawPerm === "allow" && permissionDecision !== "ask") {
            permissionDecision = "allow";
            permissionDecisionReason = rawReason?.trim() || permissionDecisionReason;
          }
        } catch {
          // Non-JSON stdout is ignored on exit 0
        }
      }
    }

    return {
      action: "allow",
      modifiedArgs: argsModified ? currentArgs : undefined,
      permissionDecision,
      permissionDecisionReason,
      additionalContexts: additionalContexts.length > 0 ? additionalContexts : undefined,
    };
  }

  async runPostToolUse(
    toolName: string,
    args: Record<string, unknown>,
    output: string,
    isError: boolean,
    abortSignal?: AbortSignal,
  ): Promise<PostToolHookResult> {
    const extraNotes: string[] = [];
    let updatedMcpOutput: string | undefined;
    const isMcp = toolName.startsWith("mcp_") || toolName.startsWith("mcp__");

    for (const mw of this.postToolMiddlewares) {
      if (abortSignal?.aborted) break;
      try {
        const res = await mw({ toolName, args, output: updatedMcpOutput ?? output, isError });
        if (res?.extraNotes) extraNotes.push(...res.extraNotes);
        if (isMcp && typeof res?.updatedMcpOutput === "string") {
          updatedMcpOutput = res.updatedMcpOutput;
        }
      } catch {
        // Broken in-process PostToolUse middleware must not crash the tool batch
      }
    }

    for (const rule of this.matchingRules("PostToolUse", toolName)) {
      if (abortSignal?.aborted) break;
      const exec = await this.runExternalHook(
        rule,
        {
          event: "PostToolUse",
          tool_name: toolName,
          tool_input: args,
          tool_output: (updatedMcpOutput ?? output).slice(0, 4000),
          is_error: isError,
        },
        abortSignal,
      );
      if (exec.aborted) break;
      const trimmedOut = exec.stdout.trim();
      let handledStructured = false;
      if (trimmedOut.startsWith("{")) {
        try {
          const parsed = JSON.parse(trimmedOut) as Record<string, unknown>;
          const specific =
            parsed.hookSpecificOutput && typeof parsed.hookSpecificOutput === "object"
              ? (parsed.hookSpecificOutput as Record<string, unknown>)
              : parsed;
          const addCtx = specific.additionalContext ?? parsed.additionalContext;
          if (typeof addCtx === "string" && addCtx.trim()) {
            extraNotes.push(`[PostToolUse Hook]: ${addCtx.trim()}`);
            handledStructured = true;
          } else if (Array.isArray(addCtx)) {
            for (const item of addCtx) {
              if (typeof item === "string" && item.trim()) {
                extraNotes.push(`[PostToolUse Hook]: ${item.trim()}`);
                handledStructured = true;
              }
            }
          }
          if (parsed.decision === "block") {
            const reason =
              typeof parsed.reason === "string" && parsed.reason.trim()
                ? parsed.reason.trim()
                : `Flagged by PostToolUse hook: ${rule.command}`;
            extraNotes.push(`[PostToolUse Hook (block)]: ${reason}`);
            handledStructured = true;
          }
          const mcpReplacement = specific.updatedMCPToolOutput ?? parsed.updatedMCPToolOutput;
          if (isMcp && typeof mcpReplacement === "string") {
            updatedMcpOutput = mcpReplacement;
            handledStructured = true;
          }
        } catch {
          // Fall through to plain-text note handling
        }
      }
      if (!handledStructured) {
        const note = (exec.stdout || exec.stderr).trim();
        if (note) {
          extraNotes.push(`[PostToolUse Hook]: ${note}`);
        }
      }
    }

    return { extraNotes, updatedMcpOutput };
  }

  async runPostToolUseFailure(
    toolName: string,
    args: Record<string, unknown>,
    errorMessage: string,
    isInterrupt: boolean,
    abortSignal?: AbortSignal,
  ): Promise<PostToolHookResult> {
    const extraNotes: string[] = [];

    for (const mw of this.postToolFailureMiddlewares) {
      if (abortSignal?.aborted) break;
      try {
        const res = await mw({ toolName, args, errorMessage, isInterrupt });
        if (res?.extraNotes) extraNotes.push(...res.extraNotes);
      } catch {
        // Broken failure middleware must not crash the tool batch
      }
    }

    for (const rule of this.matchingRules("PostToolUseFailure", toolName)) {
      if (abortSignal?.aborted) break;
      const exec = await this.runExternalHook(
        rule,
        {
          event: "PostToolUseFailure",
          tool_name: toolName,
          tool_input: args,
          error: errorMessage.slice(0, 4000),
          is_interrupt: isInterrupt,
        },
        abortSignal,
      );
      if (exec.aborted) break;
      const note = (exec.stdout || exec.stderr).trim();
      if (note) {
        extraNotes.push(`[PostToolUseFailure Hook]: ${note}`);
      }
    }

    return { extraNotes };
  }

  /**
   * Runs all registered Stop middlewares and external Stop command hooks, aggregating
   * blocking reasons and respecting explicit `continue: false` (`preventContinuation`) overrides,
   * AbortSignal cancellation, and non-blocking error reporting without throwing.
   */
  async runStop(
    finalText: string,
    aborted: boolean,
    options?: StopHookOptions,
  ): Promise<StopHookResult> {
    const startedAt = Date.now();
    const abortSignal = options?.abortSignal;
    const blockingReasons: string[] = [];
    const warnings: string[] = [];
    let preventContinuation = false;
    let stopReason: string | undefined;

    for (const mw of this.stopMiddlewares) {
      if (abortSignal?.aborted) {
        return {
          block: false,
          preventContinuation: true,
          warnings,
          durationMs: Date.now() - startedAt,
        };
      }
      try {
        const res = await mw({
          finalText,
          aborted,
          stopHookActive: options?.stopHookActive,
          abortSignal,
        });
        if (!res) continue;
        if (res.warnings && res.warnings.length > 0) {
          warnings.push(...res.warnings);
        }
        if (res.preventContinuation) {
          preventContinuation = true;
          stopReason ??= res.stopReason || "Stop hook prevented continuation";
        }
        if (res.block) {
          if (res.blockingReasons && res.blockingReasons.length > 0) {
            blockingReasons.push(...res.blockingReasons);
          } else {
            blockingReasons.push(res.reason?.trim() || "Blocked by Stop hook");
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        warnings.push(`Stop middleware failed: ${msg}`);
      }
    }

    for (const rule of this.matchingRules("Stop")) {
      if (abortSignal?.aborted) {
        return {
          block: false,
          preventContinuation: true,
          warnings,
          durationMs: Date.now() - startedAt,
        };
      }
      const exec = await this.runExternalHook(
        rule,
        {
          event: "Stop",
          final_text: finalText.slice(0, 4000),
          aborted,
          stop_hook_active: Boolean(options?.stopHookActive),
          session_id: options?.sessionId,
          permission_mode: options?.permissionMode,
        },
        abortSignal,
      );
      if (exec.aborted) {
        return {
          block: false,
          preventContinuation: true,
          warnings,
          durationMs: Date.now() - startedAt,
        };
      }

      let parsedBlockHandled = false;
      const trimmedStdout = exec.stdout.trim();
      if (trimmedStdout.startsWith("{")) {
        try {
          const parsed = JSON.parse(trimmedStdout) as Record<string, unknown>;
          if (parsed.continue === false) {
            preventContinuation = true;
            const customReason =
              typeof parsed.stopReason === "string" && parsed.stopReason.trim()
                ? parsed.stopReason.trim()
                : typeof parsed.reason === "string" && parsed.reason.trim()
                  ? parsed.reason.trim()
                  : "Stop hook prevented continuation";
            stopReason ??= customReason;
          }
          if (parsed.decision === "block") {
            const reason =
              typeof parsed.reason === "string" && parsed.reason.trim()
                ? parsed.reason.trim()
                : exec.stderr.trim() || `Blocked by Stop hook: ${rule.command}`;
            blockingReasons.push(reason);
            parsedBlockHandled = true;
          }
        } catch {
          // Non-JSON stdout is ignored unless exitCode signals an error
        }
      }

      if (exec.exitCode === 2) {
        if (!parsedBlockHandled) {
          blockingReasons.push(exec.stderr.trim() || `Blocked by Stop hook: ${rule.command}`);
        }
      } else if (exec.exitCode !== 0 && !preventContinuation && !parsedBlockHandled) {
        const detail = (exec.stderr || exec.stdout || `exit code ${exec.exitCode}`).trim().slice(0, 240);
        warnings.push(`Stop hook "${rule.command}" failed (${exec.durationMs}ms): ${detail}`);
      }
    }

    const durationMs = Date.now() - startedAt;
    if (preventContinuation) {
      return {
        block: false,
        preventContinuation: true,
        stopReason,
        warnings,
        durationMs,
      };
    }
    if (blockingReasons.length > 0) {
      return {
        block: true,
        reason: blockingReasons.join("\n"),
        blockingReasons,
        preventContinuation: false,
        warnings,
        durationMs,
      };
    }
    return {
      block: false,
      preventContinuation: false,
      warnings,
      durationMs,
    };
  }

  async runSimpleEvent(
    event: "SessionStart" | "UserPromptSubmit" | "PreCompact" | "PostCompact" | "SubagentStart" | "SubagentStop",
    payload: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ): Promise<string[]> {
    const notes: string[] = [];
    for (const rule of this.matchingRules(event)) {
      if (abortSignal?.aborted) break;
      const exec = await this.runExternalHook(rule, { event, ...payload }, abortSignal);
      if (exec.aborted) break;
      const text = exec.stdout.trim();
      if (text) notes.push(text);
    }
    return notes;
  }

  private matchingRules(event: HookEventName, target?: string): HookCommandRule[] {
    return [...this.commandRules, ...this.sessionCommandRules].filter((r) => {
      if (r.event !== event) return false;
      if (!r.matcher || !target) return true;
      try {
        return new RegExp(r.matcher).test(target);
      } catch {
        return r.matcher === target;
      }
    });
  }

  private removeOneShotRuleIfNeeded(rule: HookCommandRule): void {
    if (!rule.once) return;
    const idx = this.sessionCommandRules.indexOf(rule);
    if (idx >= 0) {
      this.sessionCommandRules.splice(idx, 1);
    }
  }

  private runExternalHook(
    rule: HookCommandRule,
    payload: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ): Promise<{ exitCode: number; stdout: string; stderr: string; aborted: boolean; durationMs: number }> {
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
        cwd: this.workspaceRoot,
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
        this.removeOneShotRuleIfNeeded(rule);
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
}
