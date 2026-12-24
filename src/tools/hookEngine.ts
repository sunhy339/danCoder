import type { HookCommandRule, HookEventName } from "../contracts/types.js";
import {
  matchHookRules,
  runExternalHookCommand,
  type PostToolFailureMiddleware,
  type PostToolHookResult,
  type PostToolMiddleware,
  type PreToolHookResult,
  type PreToolMiddleware,
  type StopHookOptions,
  type StopHookResult,
  type StopMiddleware,
} from "./hookProcessRunner.js";

export type {
  PostToolFailureMiddleware,
  PostToolHookResult,
  PostToolMiddleware,
  PreToolHookResult,
  PreToolMiddleware,
  StopHookOptions,
  StopHookResult,
  StopMiddleware,
};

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
    return matchHookRules([...this.commandRules, ...this.sessionCommandRules], event, target);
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
  ) {
    return runExternalHookCommand(
      this.workspaceRoot,
      rule,
      payload,
      abortSignal,
      () => this.removeOneShotRuleIfNeeded(rule),
    );
  }
}
