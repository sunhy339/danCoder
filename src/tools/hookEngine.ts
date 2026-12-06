import { spawn } from "node:child_process";
import type { HookCommandRule, HookEventName } from "../contracts/types.js";

export interface PreToolHookResult {
  action: "allow" | "block";
  reason?: string;
  modifiedArgs?: Record<string, unknown>;
}

export interface PostToolHookResult {
  extraNotes?: string[];
}

export interface StopHookResult {
  block?: boolean;
  reason?: string;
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

export type StopMiddleware = (ctx: {
  finalText: string;
  aborted: boolean;
}) => Promise<StopHookResult | void> | StopHookResult | void;

/**
 * Dual-track Hook Engine:
 * 1) In-process TypeScript middleware callbacks
 * 2) Declarative external command hooks (Claude Code style: stdin JSON, exit 0 allow / exit 2 block)
 */
export class HookEngine {
  private preToolMiddlewares: PreToolMiddleware[] = [];
  private postToolMiddlewares: PostToolMiddleware[] = [];
  private stopMiddlewares: StopMiddleware[] = [];

  constructor(
    private readonly workspaceRoot: string,
    private readonly commandRules: HookCommandRule[] = [],
  ) {}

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

  registerStop(fn: StopMiddleware): () => void {
    this.stopMiddlewares.push(fn);
    return () => {
      const idx = this.stopMiddlewares.indexOf(fn);
      if (idx >= 0) this.stopMiddlewares.splice(idx, 1);
    };
  }

  getRules(): readonly HookCommandRule[] {
    return this.commandRules;
  }

  async runPreToolUse(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<PreToolHookResult> {
    let currentArgs = { ...args };

    for (const mw of this.preToolMiddlewares) {
      const res = await mw({ toolName, args: currentArgs });
      if (res.action === "block") return res;
      if (res.modifiedArgs) currentArgs = res.modifiedArgs;
    }

    for (const rule of this.matchingRules("PreToolUse", toolName)) {
      const exec = await this.runExternalHook(rule, {
        event: "PreToolUse",
        tool_name: toolName,
        tool_input: currentArgs,
      });
      if (exec.exitCode === 2) {
        return {
          action: "block",
          reason: exec.stderr.trim() || `Blocked by PreToolUse hook: ${rule.command}`,
        };
      }
      if (exec.exitCode === 0 && exec.stdout.trim()) {
        try {
          const parsed = JSON.parse(exec.stdout.trim()) as Record<string, unknown>;
          if (parsed.modifiedArgs && typeof parsed.modifiedArgs === "object") {
            currentArgs = parsed.modifiedArgs as Record<string, unknown>;
          }
        } catch {
          // Non-JSON stdout is ignored on exit 0
        }
      }
    }

    return { action: "allow", modifiedArgs: currentArgs };
  }

  async runPostToolUse(
    toolName: string,
    args: Record<string, unknown>,
    output: string,
    isError: boolean,
  ): Promise<PostToolHookResult> {
    const extraNotes: string[] = [];

    for (const mw of this.postToolMiddlewares) {
      const res = await mw({ toolName, args, output, isError });
      if (res?.extraNotes) extraNotes.push(...res.extraNotes);
    }

    for (const rule of this.matchingRules("PostToolUse", toolName)) {
      const exec = await this.runExternalHook(rule, {
        event: "PostToolUse",
        tool_name: toolName,
        tool_input: args,
        tool_output: output.slice(0, 4000),
        is_error: isError,
      });
      const note = (exec.stdout || exec.stderr).trim();
      if (note) {
        extraNotes.push(`[PostToolUse Hook]: ${note}`);
      }
    }

    return { extraNotes };
  }

  async runStop(finalText: string, aborted: boolean): Promise<StopHookResult> {
    for (const mw of this.stopMiddlewares) {
      const res = await mw({ finalText, aborted });
      if (res?.block) return res;
    }
    for (const rule of this.matchingRules("Stop")) {
      const exec = await this.runExternalHook(rule, {
        event: "Stop",
        final_text: finalText.slice(0, 4000),
        aborted,
      });
      if (exec.exitCode === 2) {
        return { block: true, reason: exec.stderr.trim() || "Blocked by Stop hook" };
      }
    }
    return { block: false };
  }

  async runSimpleEvent(
    event: "SessionStart" | "UserPromptSubmit" | "PreCompact" | "PostCompact",
    payload: Record<string, unknown>,
  ): Promise<string[]> {
    const notes: string[] = [];
    for (const rule of this.matchingRules(event)) {
      const exec = await this.runExternalHook(rule, { event, ...payload });
      const text = exec.stdout.trim();
      if (text) notes.push(text);
    }
    return notes;
  }

  private matchingRules(event: HookEventName, target?: string): HookCommandRule[] {
    return this.commandRules.filter((r) => {
      if (r.event !== event) return false;
      if (!r.matcher || !target) return true;
      try {
        return new RegExp(r.matcher).test(target);
      } catch {
        return r.matcher === target;
      }
    });
  }

  private runExternalHook(
    rule: HookCommandRule,
    payload: Record<string, unknown>,
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      const shell = process.platform === "win32" ? "powershell.exe" : "/bin/sh";
      const args =
        process.platform === "win32"
          ? ["-NoProfile", "-NonInteractive", "-Command", rule.command]
          : ["-c", rule.command];

      const child = spawn(shell, args, {
        cwd: this.workspaceRoot,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });

      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, rule.timeoutMs ?? 10000);

      child.stdout?.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
      child.stderr?.on("data", (d: Buffer) => (stderr += d.toString("utf8")));

      child.on("error", (err) => {
        clearTimeout(timer);
        resolve({ exitCode: 1, stdout, stderr: err.message });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ exitCode: code ?? 1, stdout, stderr });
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
