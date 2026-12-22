import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type {
  CommandDecision,
  CommandExecutionRequest,
  CommandExecutionResult,
  SandboxBackend,
  ToolDefinition,
} from "../contracts/types.js";
import type { PermissionGate } from "./permissionGate.js";
import { getSensitiveTargetMutationBlockReason, isCatastrophicCommand, LocalGuardedSandbox } from "./sandbox.js";
import { getHardBlockedShellReason } from "./securityPolicies.js";

export interface CommandExecutionPolicyOptions {
  workspaceRoot?: string;
  allowedRoots?: string[];
  permissionGate?: PermissionGate;
  sandbox?: SandboxBackend;
  maxTimeoutMs?: number;
}

export interface CommandExecutionPolicy {
  authorize(request: CommandExecutionRequest): Promise<CommandDecision>;
  execute(request: CommandExecutionRequest): Promise<CommandExecutionResult>;
}

const SYNTHETIC_RUN_SHELL_TOOL: ToolDefinition<{ command: string; cwd?: string }> = {
  name: "run_shell",
  description: "Unified guarded shell execution policy",
  readOnly: false,
  riskLevel: "high",
  schema: z.object({ command: z.string().min(1), cwd: z.string().optional() }),
  jsonSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
  execute: async () => ({ output: "" }),
};

function resolveRealOrAbs(targetPath: string): string {
  const abs = path.resolve(targetPath);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

function isInsideRoot(targetReal: string, rootReal: string): boolean {
  const normTarget = process.platform === "win32" ? targetReal.toLowerCase() : targetReal;
  const normRoot = process.platform === "win32" ? rootReal.toLowerCase() : rootReal;
  const rel = path.relative(normRoot, normTarget);
  if (rel === "") return true;
  if (path.isAbsolute(rel)) return false;
  return rel !== ".." && !rel.startsWith(`..${path.sep}`);
}

function checkCwdBoundary(
  cwd: string,
  workspaceRoot?: string,
  allowedRoots?: string[],
): { ok: true; resolvedCwd: string } | { ok: false; reason: string } {
  const rawCwd = (cwd || "").trim();
  if (!rawCwd) return { ok: false, reason: "Missing command working directory (cwd)." };
  const resolvedCwd = resolveRealOrAbs(rawCwd);
  const roots = [
    ...(workspaceRoot ? [workspaceRoot] : []),
    ...(allowedRoots ?? []),
  ]
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => resolveRealOrAbs(r));

  if (roots.length === 0) {
    return { ok: true, resolvedCwd };
  }
  if (roots.some((root) => isInsideRoot(resolvedCwd, root))) {
    return { ok: true, resolvedCwd };
  }
  return {
    ok: false,
    reason: `Blocked cwd "${rawCwd}" (resolved: "${resolvedCwd}") outside allowed workspace/worktree roots.`,
  };
}

/**
 * Unified Command Execution Policy (deep module):
 * Enforces identical cwd/symlink boundary checks, catastrophic/hard-block rules,
 * PermissionGate / approval checks, timeout capping, abort propagation, and sandboxed
 * execution across Builtin Tools, Workflows, ACP Loop verification, and Verifiers.
 */
export function createCommandExecutionPolicy(
  options: CommandExecutionPolicyOptions = {},
): CommandExecutionPolicy {
  const sandbox: SandboxBackend = options.sandbox ?? new LocalGuardedSandbox();
  const maxTimeoutMs = Math.max(1_000, Math.min(options.maxTimeoutMs ?? 600_000, 600_000));

  async function authorize(request: CommandExecutionRequest): Promise<CommandDecision> {
    const command = (request.command || "").trim();
    if (!command) {
      return { decision: "deny", source: "validation", reason: "Empty shell command." };
    }

    const cwdCheck = checkCwdBoundary(request.cwd, options.workspaceRoot, options.allowedRoots);
    if (!cwdCheck.ok) {
      return { decision: "deny", source: "cwd_boundary", reason: cwdCheck.reason };
    }

    if (isCatastrophicCommand(command)) {
      return {
        decision: "catastrophic",
        source: "catastrophic_guard",
        reason: "Blocked catastrophic shell command by security policy.",
      };
    }

    const hardBlock = getHardBlockedShellReason(command);
    if (hardBlock) {
      return {
        decision: "deny",
        source: "hard_block",
        reason: `Blocked by security policy: ${hardBlock}.`,
      };
    }

    const sensitiveBlock = getSensitiveTargetMutationBlockReason(command);
    if (sensitiveBlock) {
      return {
        decision: "deny",
        source: "sandbox_boundary",
        reason: `Blocked by security policy: ${sensitiveBlock}.`,
      };
    }

    if (options.permissionGate) {
      const callId = request.callId ?? `cmd_${Date.now()}`;
      const res = await options.permissionGate.authorize(
        { id: callId, name: "run_shell", arguments: { command, cwd: cwdCheck.resolvedCwd } },
        SYNTHETIC_RUN_SHELL_TOOL,
        { command, cwd: cwdCheck.resolvedCwd },
        request.abortSignal,
      );
      if (res.decision === "deny") {
        if (res.decisionSource === "catastrophic") {
          return {
            decision: "catastrophic",
            source: "permission_gate",
            reason: res.reason || "Blocked catastrophic command.",
          };
        }
        return {
          decision: "deny",
          source: res.decisionSource ?? "permission_gate",
          reason: res.reason || "Command denied by PermissionGate.",
        };
      }
      return { decision: "allow", source: res.decisionSource ?? "permission_gate" };
    }

    return { decision: "allow", source: request.source };
  }

  async function execute(request: CommandExecutionRequest): Promise<CommandExecutionResult> {
    if (request.abortSignal?.aborted) {
      return {
        stdout: "",
        stderr: "Shell command aborted before launch.",
        exitCode: 130,
        timedOut: false,
        aborted: true,
        decision: { decision: "deny", source: "abort", reason: "Aborted before execution." },
      };
    }

    const decision = await authorize(request);
    if (decision.decision !== "allow") {
      return {
        stdout: "",
        stderr: decision.reason,
        exitCode: 126,
        timedOut: false,
        aborted: false,
        decision,
      };
    }

    const cwdCheck = checkCwdBoundary(request.cwd, options.workspaceRoot, options.allowedRoots);
    const resolvedCwd = cwdCheck.ok ? cwdCheck.resolvedCwd : path.resolve(request.cwd);
    const timeoutMs = Math.max(1_000, Math.min(request.timeoutMs ?? 120_000, maxTimeoutMs));
    const execRes = await sandbox.exec(request.command.trim(), {
      cwd: resolvedCwd,
      timeoutMs,
      abortSignal: request.abortSignal,
      onOutput: request.onOutput,
    });

    const aborted = Boolean(request.abortSignal?.aborted);
    return {
      stdout: execRes.stdout.trim(),
      stderr: execRes.stderr.trim(),
      exitCode: execRes.exitCode,
      timedOut: execRes.timedOut,
      aborted,
      decision,
    };
  }

  return { authorize, execute };
}
