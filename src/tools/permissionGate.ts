import type {
  ApprovalDecision,
  PermissionMode,
  PermissionRules,
  ToolCall,
  ToolDefinition,
} from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import {
  getDestructiveCommandWarning,
  hasDangerousShellPrimitive,
  isCatastrophicCommand,
} from "./sandbox.js";

const TWO_WORD_BINARIES = new Set(["git", "npm", "npx", "pnpm", "yarn", "docker", "pip", "winget", "cargo"]);

/**
 * Splits a shell command into top-level segments separated by unquoted
 * `;`, `|`, `&&`, `||`, or newlines so compound commands cannot smuggle
 * unapproved sub-commands behind a benign first command.
 */
function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    const prev = i > 0 ? command[i - 1] : "";
    if (quote) {
      cur += ch;
      if (ch === quote && prev !== "\\" && prev !== "`") {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ";" || ch === "\n" || ch === "\r") {
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
      continue;
    }
    if (ch === "|" || ch === "&") {
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
      if (command[i + 1] === ch) i += 1;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

function segmentToScopeRule(segment: string): string {
  const cleaned = segment.trim().replace(/^[&.]\s+/, "");
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  const rawBin = (tokens[0] ?? "shell").replace(/^['"]|['"]$/g, "");
  const baseBin = (rawBin.split(/[\\/]/).pop() ?? rawBin).toLowerCase().replace(/\.exe$/, "");
  if (TWO_WORD_BINARIES.has(baseBin) && tokens[1] && !tokens[1].startsWith("-")) {
    return `run_shell:${baseBin} ${tokens[1].toLowerCase()}`;
  }
  return `run_shell:${baseBin || "shell"}`;
}

/**
 * Extracts scope rules for ALL executable segments of a tool call.
 * For compound `run_shell` commands (e.g. `git status; rm -rf src`), every
 * segment is returned so deny rules cannot be bypassed and allow rules must
 * cover every segment.
 */
export function deriveAllScopeRules(toolName: string, args: Record<string, unknown>): string[] {
  if (toolName === "run_shell" && typeof args.command === "string") {
    const rawSegments = splitShellSegments(args.command);
    const meaningful = rawSegments.filter(
      (s) =>
        s &&
        !/^(Set-Location|cd|sl|Push-Location|Pop-Location|pushd|popd)\b/i.test(s) &&
        !(/^\$[a-zA-Z_]+\s*=/.test(s) && !/\$\(|\b(?:iex|Invoke-Expression)\b/i.test(s)),
    );
    const list = meaningful.length > 0 ? meaningful : [args.command.trim()];
    const rules = new Set<string>();
    for (const seg of list) {
      rules.add(segmentToScopeRule(seg));
    }
    return [...rules];
  }
  return [deriveScopeRule(toolName, args)];
}

/**
 * Extracts a fine-grained permission rule key for a tool call.
 * Example: run_shell("Set-Location x; git status") -> "run_shell:git status"
 *          run_shell("python test/app.py") -> "run_shell:python"
 */
export function deriveScopeRule(toolName: string, args: Record<string, unknown>): string {
  if (toolName === "run_shell" && typeof args.command === "string") {
    const rawSegments = splitShellSegments(args.command);
    const segments = rawSegments.filter(
      (s) =>
        s &&
        !/^(Set-Location|cd|sl|Push-Location|Pop-Location|pushd|popd)\b/i.test(s) &&
        !(/^\$[a-zA-Z_]+\s*=/.test(s) && !/\$\(|\b(?:iex|Invoke-Expression)\b/i.test(s)),
    );
    const mainSeg = segments[0] ?? args.command.trim();
    return segmentToScopeRule(mainSeg);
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

  private isDeniedByStaticRules(scopeRules: string[]): string | null {
    for (const sr of scopeRules) {
      if (this.staticRules.deny.some((r) => matchesRule(r, sr))) {
        return sr;
      }
    }
    return null;
  }

  private isAllAllowedByRules(scopeRules: string[], rules: Iterable<string>): boolean {
    const ruleList = [...rules];
    if (ruleList.length === 0 || scopeRules.length === 0) return false;
    return scopeRules.every((sr) => ruleList.some((r) => matchesRule(r, sr)));
  }

  /**
   * Synchronous check for whether a tool call is immediately allowed without
   * prompting the user (and is not blocked by any explicit deny rule).
   */
  wouldAutoAllow(tool: ToolDefinition, args: Record<string, unknown>): boolean {
    if (tool.name === "run_shell" && typeof args.command === "string") {
      if (isCatastrophicCommand(args.command)) return false;
    }
    const allScopeRules = deriveAllScopeRules(tool.name, args);
    if (this.isDeniedByStaticRules(allScopeRules)) {
      return false;
    }
    if (tool.readOnly) return true;
    if (this.mode === "plan") return false;
    if (this.mode === "bypass") return true;
    if (tool.name === "run_shell" && typeof args.command === "string") {
      // Never auto-allow dangerous execution primitives or shell subexpressions via coarse prefix rules
      if (hasDangerousShellPrimitive(args.command) || /\$\(/.test(args.command)) {
        return false;
      }
    }
    if (this.mode === "auto-edit" && tool.riskLevel === "moderate") return true;
    const combinedAllow = [...this.staticRules.allow, ...this.sessionAllowedRules];
    if (this.isAllAllowedByRules(allScopeRules, combinedAllow)) return true;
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
          decisionSource: "catastrophic",
          reason: "Blocked catastrophic command by security policy.",
        };
      }
    }

    const allScopeRules = deriveAllScopeRules(tool.name, validatedArgs);
    const scopeRule = allScopeRules[0] ?? deriveScopeRule(tool.name, validatedArgs);

    // 1. Explicit deny rules always win across ALL segments — PreToolUse hook 'allow' MUST NEVER bypass static deny rules
    const deniedRule = this.isDeniedByStaticRules(allScopeRules);
    if (deniedRule) {
      return {
        callId: call.id,
        decision: "deny",
        decisionSource: "static_deny",
        reason: `Blocked by configured deny rule matching "${deniedRule}".`,
      };
    }

    // 2. Read-only tools are safe to auto-allow unless a PreToolUse hook explicitly forces interactive confirmation
    if (tool.readOnly && hookPermission?.decision !== "ask") {
      return { callId: call.id, decision: "allow", decisionSource: "read_only" };
    }

    // 3. Plan mode forbids all side-effect tools (never bypassed by hook 'allow')
    if (this.mode === "plan" && !tool.readOnly) {
      return {
        callId: call.id,
        decision: "deny",
        decisionSource: "plan_mode",
        reason: "Currently in read-only 'plan' mode. Side-effect tools are disabled.",
      };
    }

    // 4. Bypass mode always allows
    if (this.mode === "bypass") {
      return { callId: call.id, decision: "allow", decisionSource: "bypass" };
    }

    const dangerousPrimitive =
      tool.name === "run_shell" && typeof validatedArgs.command === "string"
        ? hasDangerousShellPrimitive(validatedArgs.command) ||
          (/\$\(/.test(validatedArgs.command) ? "Contains shell subexpression $()" : null)
        : null;

    // 4b. PreToolUse hook 'ask' forces an interactive prompt (skipping auto-edit / allow-rule shortcuts)
    if (hookPermission?.decision !== "ask") {
      // PreToolUse hook 'allow' skips the interactive prompt after passing catastrophic + static deny + plan checks
      if (hookPermission?.decision === "allow") {
        return { callId: call.id, decision: "allow", decisionSource: "hook_allow" };
      }

      if (this.mode === "auto-edit" && tool.riskLevel === "moderate") {
        return { callId: call.id, decision: "allow", decisionSource: "auto_edit" };
      }

      if (!dangerousPrimitive) {
        const combinedAllow = [...this.staticRules.allow, ...this.sessionAllowedRules];
        if (this.isAllAllowedByRules(allScopeRules, combinedAllow)) {
          return { callId: call.id, decision: "allow", decisionSource: "allow_rule" };
        }
      }
    }

    // 4c. Non-interactive `dontAsk` mode: never block waiting for a human prompt; deny cleanly
    if (this.mode === "dontAsk") {
      return {
        callId: call.id,
        decision: "deny",
        decisionSource: "dont_ask",
        reason: `Non-interactive 'dontAsk' mode: "${scopeRule}" requires explicit approval and was automatically denied.`,
      };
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
      return {
        ...decision,
        decisionSource: decision.decisionSource ?? "user",
        userRejected: true,
      };
    }
    return {
      ...decision,
      decisionSource: decision.decisionSource ?? "user",
    };
  }

  private formatSummary(toolName: string, args: Record<string, unknown>): string {
    if (toolName === "run_shell") {
      const cmd = String(args.command ?? "");
      const warn = getDestructiveCommandWarning(cmd);
      return warn ? `Run command: ${cmd}\n[WARNING: ${warn}]` : `Run command: ${cmd}`;
    }
    if (toolName === "edit_file") return `Edit file: ${String(args.path ?? "")}`;
    if (toolName === "write_file") return `Write file: ${String(args.path ?? "")}`;
    return `${toolName}(${JSON.stringify(args).slice(0, 120)})`;
  }
}
