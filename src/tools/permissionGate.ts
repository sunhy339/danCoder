import type {
  ApprovalDecision,
  PermissionMode,
  PermissionRules,
  ToolCall,
  ToolDefinition,
} from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import { isCatastrophicCommand } from "./sandbox.js";

const TWO_WORD_BINARIES = new Set(["git", "npm", "npx", "pnpm", "yarn", "docker", "pip", "winget", "cargo"]);

/**
 * Extracts a fine-grained permission rule key for a tool call.
 * Example: run_shell("Set-Location x; git status") -> "run_shell:git status"
 *          run_shell("python test/app.py") -> "run_shell:python"
 */
export function deriveScopeRule(toolName: string, args: Record<string, unknown>): string {
  if (toolName === "run_shell" && typeof args.command === "string") {
    // Strip leading Set-Location / cd prefixes to find the actual command
    const segments = args.command
      .split(/[;&|]+/)
      .map((s) => s.trim())
      .filter((s) => s && !/^(Set-Location|cd|sl)\b/i.test(s) && !/^\$[a-zA-Z_]+\s*=/.test(s));
    const mainSeg = segments[0] ?? args.command.trim();
    const tokens = mainSeg.split(/\s+/).filter(Boolean);
    const bin = (tokens[0] ?? "shell").replace(/^['"]|['"]$/g, "").toLowerCase();
    if (TWO_WORD_BINARIES.has(bin) && tokens[1] && !tokens[1].startsWith("-")) {
      return `run_shell:${bin} ${tokens[1].toLowerCase()}`;
    }
    return `run_shell:${bin}`;
  }

  if ((toolName === "edit_file" || toolName === "write_file") && typeof args.path === "string") {
    const norm = args.path.replace(/\\/g, "/");
    const dir = norm.includes("/") ? norm.slice(0, norm.lastIndexOf("/")) : ".";
    return `${toolName}:${dir}/*`;
  }

  return toolName;
}

function matchesRule(pattern: string, target: string): boolean {
  const p = pattern.trim().toLowerCase();
  const t = target.trim().toLowerCase();
  if (p === "*" || p === t) return true;
  if (p.endsWith("*")) {
    return t.startsWith(p.slice(0, -1));
  }
  // Exact tool name rule like "edit_file" matches "edit_file:src/*"
  if (!p.includes(":") && t.startsWith(`${p}:`)) {
    return true;
  }
  return false;
}

/**
 * Node: tool_pipeline_in (Fine-Grained Rule-Based Permission Gate)
 * Supports permissionMode, settings.json allow/deny rules, and command-prefix session grants.
 */
export class PermissionGate {
  private sessionAllowedRules = new Set<string>();

  constructor(
    private mode: PermissionMode,
    private readonly eventBus: AgentEventBus,
    private readonly staticRules: PermissionRules = { allow: [], deny: [] },
    private readonly onPersistAllowRule?: (rule: string) => void,
  ) {}

  getMode(): PermissionMode {
    return this.mode;
  }

  setMode(mode: PermissionMode): void {
    this.mode = mode;
  }

  getSessionAllowed(): string[] {
    return [...this.sessionAllowedRules];
  }

  getStaticRules(): PermissionRules {
    return {
      allow: [...this.staticRules.allow],
      deny: [...this.staticRules.deny],
    };
  }

  removeAllowRule(rule: string): boolean {
    const removedSession = this.sessionAllowedRules.delete(rule);
    const idx = this.staticRules.allow.indexOf(rule);
    if (idx >= 0) {
      this.staticRules.allow.splice(idx, 1);
      return true;
    }
    return removedSession;
  }

  clearSessionAllowed(): void {
    this.sessionAllowedRules.clear();
  }

  /**
   * Synchronous check for whether a tool call is immediately allowed without
   * prompting the user (and is not blocked by any explicit deny rule).
   */
  wouldAutoAllow(tool: ToolDefinition, args: Record<string, unknown>): boolean {
    const scopeRule = deriveScopeRule(tool.name, args);
    if (this.staticRules.deny.some((r) => matchesRule(r, scopeRule))) {
      return false;
    }
    if (tool.readOnly) return true;
    if (this.mode === "plan") return false;
    if (this.mode === "bypass") return true;
    if (this.mode === "auto-edit" && tool.riskLevel === "moderate") return true;
    if (this.staticRules.allow.some((r) => matchesRule(r, scopeRule))) return true;
    if ([...this.sessionAllowedRules].some((r) => matchesRule(r, scopeRule))) return true;
    return false;
  }

  async authorize(
    call: ToolCall,
    tool: ToolDefinition,
    validatedArgs: Record<string, unknown>,
    abortSignal?: AbortSignal,
    hookPermission?: { decision: "allow" | "ask"; reason?: string },
  ): Promise<ApprovalDecision> {
    // Hard block catastrophic commands regardless of mode or hook approval
    if (tool.name === "run_shell" && typeof validatedArgs.command === "string") {
      if (isCatastrophicCommand(validatedArgs.command)) {
        return {
          callId: call.id,
          decision: "deny",
          reason: "Blocked catastrophic command by security policy.",
        };
      }
    }

    const scopeRule = deriveScopeRule(tool.name, validatedArgs);

    // 1. Explicit deny rules always win — PreToolUse hook 'allow' MUST NEVER bypass static deny rules
    if (this.staticRules.deny.some((r) => matchesRule(r, scopeRule))) {
      return {
        callId: call.id,
        decision: "deny",
        reason: `Blocked by configured deny rule matching "${scopeRule}".`,
      };
    }

    // 2. Read-only tools are safe to auto-allow unless a PreToolUse hook explicitly forces interactive confirmation
    if (tool.readOnly && hookPermission?.decision !== "ask") {
      return { callId: call.id, decision: "allow" };
    }

    // 3. Plan mode forbids all side-effect tools (never bypassed by hook 'allow')
    if (this.mode === "plan" && !tool.readOnly) {
      return {
        callId: call.id,
        decision: "deny",
        reason: "Currently in read-only 'plan' mode. Side-effect tools are disabled.",
      };
    }

    // 4. Bypass mode always allows
    if (this.mode === "bypass") {
      return { callId: call.id, decision: "allow" };
    }

    // 4b. PreToolUse hook 'ask' forces an interactive prompt (skipping auto-edit / allow-rule shortcuts)
    if (hookPermission?.decision !== "ask") {
      // PreToolUse hook 'allow' skips the interactive prompt after passing catastrophic + static deny + plan checks
      if (hookPermission?.decision === "allow") {
        return { callId: call.id, decision: "allow" };
      }

      if (this.mode === "auto-edit" && tool.riskLevel === "moderate") {
        return { callId: call.id, decision: "allow" };
      }

      if (this.staticRules.allow.some((r) => matchesRule(r, scopeRule))) {
        return { callId: call.id, decision: "allow" };
      }

      if ([...this.sessionAllowedRules].some((r) => matchesRule(r, scopeRule))) {
        return { callId: call.id, decision: "allow" };
      }
    }

    const baseSummary = this.formatSummary(tool.name, validatedArgs);
    const summary =
      hookPermission?.decision === "ask" && hookPermission.reason
        ? `${baseSummary} (Hook requires confirmation: ${hookPermission.reason})`
        : baseSummary;
    const decision = await this.eventBus.requestApproval(
      {
        callId: call.id,
        toolName: tool.name,
        args: validatedArgs,
        riskLevel: tool.riskLevel,
        summary,
        scopeRule,
      },
      abortSignal,
    );

    if (decision.decision === "allow_session") {
      this.sessionAllowedRules.add(scopeRule);
    } else if (decision.decision === "allow_always") {
      this.sessionAllowedRules.add(scopeRule);
      if (!this.staticRules.allow.includes(scopeRule)) {
        this.staticRules.allow.push(scopeRule);
      }
      this.onPersistAllowRule?.(scopeRule);
    } else if (decision.decision === "deny") {
      return { ...decision, userRejected: true };
    }
    return decision;
  }

  private formatSummary(toolName: string, args: Record<string, unknown>): string {
    if (toolName === "run_shell") return `Run command: ${String(args.command ?? "")}`;
    if (toolName === "edit_file") return `Edit file: ${String(args.path ?? "")}`;
    if (toolName === "write_file") return `Write file: ${String(args.path ?? "")}`;
    return `${toolName}(${JSON.stringify(args).slice(0, 120)})`;
  }
}
