import type {
  ApprovalDecision,
  PermissionMode,
  PermissionRules,
  ToolCall,
  ToolDefinition,
} from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import {
  getDestructiveCommandWarning, hasDangerousShellPrimitive,
  isCatastrophicCommand, normalizePowerShellAltDashes,
} from "./sandbox.js";
import {
  getHardBlockedShellReason, getNonAutoAllowableShellReason, getProtectedWritePathReason,
} from "./securityPolicies.js";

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

const LITERAL_VAR_ASSIGN_RE = /^\$[a-zA-Z_][a-zA-Z0-9_]*\s*=\s*(?:'[^']*'|"[^"$`]*"|-?\d+(?:\.\d+)?)\s*$/;
const NAV_CMD_RE = /^(?:Set-Location|cd|sl|Push-Location|Pop-Location|pushd|popd)\b/i;

function isHarmlessShellSegment(s: string): boolean {
  return !s || NAV_CMD_RE.test(s) || LITERAL_VAR_ASSIGN_RE.test(s);
}

function segmentToScopeRule(segment: string): string {
  const cleaned = segment.trim().replace(/^\$[a-zA-Z_][a-zA-Z0-9_]*\s*=\s*/, "").replace(/^[&.]\s+/, "");
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  const rawBin = (tokens[0] ?? "shell").replace(/^['"]|['"]$/g, "");
  if (rawBin.includes("/") || rawBin.includes("\\")) {
    return `run_shell:${rawBin.toLowerCase()}`;
  }
  const baseBin = rawBin.toLowerCase().replace(/\.exe$/, "");
  if ((baseBin === "npm" || baseBin === "pnpm" || baseBin === "yarn") && tokens[1]?.toLowerCase() === "run" && tokens[2] && !tokens[2].startsWith("-")) {
    return `run_shell:${baseBin} run ${tokens[2].toLowerCase()}`;
  }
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
    const meaningful = splitShellSegments(args.command).filter((s) => !isHarmlessShellSegment(s));
    const list = meaningful.length > 0 ? meaningful : [args.command.trim()];
    return [...new Set(list.map(segmentToScopeRule))];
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
    const segments = splitShellSegments(args.command).filter((s) => !isHarmlessShellSegment(s));
    return segmentToScopeRule(segments[0] ?? args.command.trim());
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

export interface ShadowedAllowRule {
  allowRule: string;
  shadowedBy: string;
  source: "static" | "session";
  fix: string;
}

/**
 * Detects `allow` rules that are unreachable because a broader or identical `deny` rule
 * always wins first during permission evaluation.
 */
export function detectShadowedAllowRules(
  staticRules: PermissionRules,
  sessionAllowed: readonly string[] = [],
): ShadowedAllowRule[] {
  const warnings: ShadowedAllowRule[] = [];
  const check = (rule: string, source: "static" | "session") => {
    const normalizedAllow = rule.endsWith("*") ? rule.slice(0, -1) : rule;
    for (const deny of staticRules.deny) {
      if (matchesRule(deny, rule) || matchesRule(deny, normalizedAllow)) {
        warnings.push({
          allowRule: rule,
          shadowedBy: deny,
          source,
          fix: `Remove deny rule "${deny}" or delete unreachable ${source} allow rule "${rule}".`,
        });
        return;
      }
    }
  };
  for (const r of staticRules.allow) check(r, "static");
  for (const r of sessionAllowed) check(r, "session");
  return warnings;
}

export const DENIAL_TRACKER_MAX_CONSECUTIVE = 3;
export const DENIAL_TRACKER_MAX_TOTAL = 20;

const READ_ONLY_STANDALONE_BINS = new Set([
  "pwd",
  "get-location",
  "ls",
  "dir",
  "get-childitem",
  "test-path",
  "where",
  "which",
  "whoami",
  "hostname",
  "uname",
  "select-object",
  "measure-object",
  "sort-object",
  "select-string",
  "findstr",
  "wc",
]);

const VERSION_ONLY_BINS = new Set([
  "node",
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "go",
  "rustc",
  "cargo",
  "tsc",
  "docker",
  "java",
  "dotnet",
]);

const GIT_READ_ONLY_SUBCOMMANDS = new Set([
  "status",
  "diff",
  "log",
  "show",
  "rev-parse",
  "describe",
  "ls-files",
]);

/**
 * Fail-closed deterministic check for strictly read-only shell commands (e.g. `git status`,
 * `git diff`, `ls`, `Get-ChildItem`, `node --version`). Rejects any redirection, scriptblock,
 * subexpression, variable/env expansion, git `-c` injection, or output-file flag.
 */
export function isSafeReadOnlyShellCommand(command: string): boolean {
  const trimmed = normalizePowerShellAltDashes((command || "").trim());
  if (!trimmed || trimmed.length > 500) return false;
  if (isCatastrophicCommand(trimmed) || hasDangerousShellPrimitive(trimmed)) return false;

  // Reject redirections, scriptblocks, subexpressions, backticks, env/variable expansion, file-writing cmdlets
  if (/[<>`{}]|\$\(|\$env:|@\{|\b(?:out-file|set-content|add-content|tee-object)\b/i.test(trimmed)) {
    return false;
  }

  const segments = splitShellSegments(trimmed);
  if (segments.length === 0) return false;

  for (const seg of segments) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return false;
    const rawBin = tokens[0]!.replace(/^['"]|['"]$/g, "");
    if (rawBin.includes("/") || rawBin.includes("\\")) return false;
    const bin = rawBin.toLowerCase().replace(/\.exe$/, "");
    const rest = tokens.slice(1);

    // Reject file-writing output flags across all commands
    if (rest.some((t) => /^(?:-o|--output(?:=.*)?|--ext-diff|--exec(?:=.*)?)$/i.test(t))) {
      return false;
    }

    if (bin === "git") {
      // Reject global flags before subcommand like `git -c core.pager=...`
      const sub = rest[0]?.toLowerCase();
      if (!sub || sub.startsWith("-")) return false;
      if (GIT_READ_ONLY_SUBCOMMANDS.has(sub)) continue;
      if (sub === "branch") {
        const branchArgs = rest.slice(1);
        const safeBranchFlags = new Set(["--show-current", "-a", "--all", "-l", "--list", "-v", "-vv", "-r", "--remotes"]);
        if (branchArgs.every((a) => safeBranchFlags.has(a.toLowerCase()))) continue;
      }
      return false;
    }

    if (READ_ONLY_STANDALONE_BINS.has(bin)) {
      continue;
    }

    if (VERSION_ONLY_BINS.has(bin)) {
      if (rest.length === 1 && /^(?:-v|-V|--version|version)$/i.test(rest[0]!)) {
        continue;
      }
      return false;
    }

    return false;
  }

  return true;
}

/**
 * Node: tool_pipeline_in (Fine-Grained Rule-Based Permission Gate)
 * Supports permissionMode, settings.json allow/deny rules, and command-prefix session grants.
 */
export class PermissionGate {
  private sessionAllowedRules = new Set<string>();
  private consecutiveDenials = 0;
  private totalDenials = 0;

  constructor(
    private mode: PermissionMode,
    private readonly eventBus: AgentEventBus,
    private staticRules: PermissionRules = { allow: [], deny: [] },
    private readonly onPersistAllowRule?: (rule: string) => void,
  ) {}

  replaceStaticRules(rules: PermissionRules): void {
    this.staticRules = { allow: [...rules.allow], deny: [...rules.deny] };
  }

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

  addAllowRule(rule: string): boolean {
    const trimmed = rule.trim();
    if (!trimmed) return false;
    if (!this.staticRules.allow.includes(trimmed)) {
      this.staticRules.allow.push(trimmed);
      return true;
    }
    return false;
  }

  addDenyRule(rule: string): boolean {
    const trimmed = rule.trim();
    if (!trimmed) return false;
    if (!this.staticRules.deny.includes(trimmed)) {
      this.staticRules.deny.push(trimmed);
      return true;
    }
    return false;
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

  removeDenyRule(rule: string): boolean {
    const idx = this.staticRules.deny.indexOf(rule);
    if (idx >= 0) {
      this.staticRules.deny.splice(idx, 1);
      return true;
    }
    return false;
  }

  removeSessionAllowed(rule: string): boolean {
    return this.sessionAllowedRules.delete(rule);
  }

  clearSessionAllowed(): void {
    this.sessionAllowedRules.clear();
    this.consecutiveDenials = 0;
    this.totalDenials = 0;
  }

  detectShadowedRules(): ShadowedAllowRule[] {
    return detectShadowedAllowRules(this.staticRules, [...this.sessionAllowedRules]);
  }

  getDenialStats(): { consecutiveDenials: number; totalDenials: number; thresholdReached: boolean } {
    return {
      consecutiveDenials: this.consecutiveDenials,
      totalDenials: this.totalDenials,
      thresholdReached:
        this.consecutiveDenials >= DENIAL_TRACKER_MAX_CONSECUTIVE ||
        this.totalDenials >= DENIAL_TRACKER_MAX_TOTAL,
    };
  }

  private finalizeDecision(decision: ApprovalDecision): ApprovalDecision {
    if (decision.decision === "deny") {
      this.consecutiveDenials += 1;
      this.totalDenials += 1;
      if (
        this.consecutiveDenials >= DENIAL_TRACKER_MAX_CONSECUTIVE ||
        this.totalDenials >= DENIAL_TRACKER_MAX_TOTAL
      ) {
        const base = decision.reason ?? "Permission denied.";
        return {
          ...decision,
          reason: `${base} [DenialTracker: ${this.consecutiveDenials} consecutive / ${this.totalDenials} total denials — stop retrying blocked tools and report what requires user permission or a different mode.]`,
        };
      }
      return decision;
    }
    this.consecutiveDenials = 0;
    return decision;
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
      if (isCatastrophicCommand(args.command) || getHardBlockedShellReason(args.command)) return false;
    }
    const allScopeRules = deriveAllScopeRules(tool.name, args);
    if (this.isDeniedByStaticRules(allScopeRules)) return false;
    if (tool.readOnly) return true;
    if (tool.name === "memory_write" && tool.riskLevel === "safe") return true;
    if (this.mode === "plan") return false;
    if (this.mode === "bypass") return true;
    if ((tool.name === "edit_file" || tool.name === "write_file") && getProtectedWritePathReason(String(args.path ?? ""))) {
      return false;
    }
    if (tool.name === "run_shell" && typeof args.command === "string") {
      if (isSafeReadOnlyShellCommand(args.command)) return true;
      if (hasDangerousShellPrimitive(args.command) || getNonAutoAllowableShellReason(args.command) || /\$\(|`|[<>]\(/.test(args.command)) return false;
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
    // Hard block catastrophic & safety-policy-blocked commands regardless of mode or hook approval
    if (tool.name === "run_shell" && typeof validatedArgs.command === "string") {
      if (isCatastrophicCommand(validatedArgs.command)) {
        return { callId: call.id, decision: "deny", decisionSource: "catastrophic", reason: "Blocked catastrophic command by security policy." };
      }
      const hardBlock = getHardBlockedShellReason(validatedArgs.command);
      if (hardBlock) {
        return { callId: call.id, decision: "deny", decisionSource: "catastrophic", reason: `Blocked by security policy: ${hardBlock}.` };
      }
    }

    const allScopeRules = deriveAllScopeRules(tool.name, validatedArgs);
    const scopeRule = allScopeRules.length > 1
      ? allScopeRules.join(" + ")
      : (allScopeRules[0] ?? deriveScopeRule(tool.name, validatedArgs));

    // 1. Explicit deny rules always win across ALL segments — PreToolUse hook 'allow' MUST NEVER bypass static deny rules
    const deniedRule = this.isDeniedByStaticRules(allScopeRules);
    if (deniedRule) {
      return { callId: call.id, decision: "deny", decisionSource: "static_deny", reason: `Blocked by configured deny rule matching "${deniedRule}".` };
    }

    // 2. Read-only tools (and isolated internal memory_write) are safe to auto-allow unless a PreToolUse hook explicitly forces confirmation
    if ((tool.readOnly || (tool.name === "memory_write" && tool.riskLevel === "safe")) && hookPermission?.decision !== "ask") {
      return { callId: call.id, decision: "allow", decisionSource: tool.readOnly ? "read_only" : "auto_edit" };
    }

    // 3. Plan mode forbids all side-effect tools (never bypassed by hook 'allow')
    if (this.mode === "plan" && !tool.readOnly) {
      return { callId: call.id, decision: "deny", decisionSource: "plan_mode", reason: "Currently in read-only 'plan' mode. Side-effect tools are disabled." };
    }

    // 4. Bypass mode always allows (after passing catastrophic & hard git-safety guards above)
    if (this.mode === "bypass") {
      return { callId: call.id, decision: "allow", decisionSource: "bypass" };
    }

    const protectedPathReason =
      tool.name === "edit_file" || tool.name === "write_file"
        ? getProtectedWritePathReason(String(validatedArgs.path ?? ""))
        : null;
    const dangerousPrimitive =
      tool.name === "run_shell" && typeof validatedArgs.command === "string"
        ? hasDangerousShellPrimitive(validatedArgs.command) ||
          getNonAutoAllowableShellReason(validatedArgs.command) ||
          (/\$\(|`|[<>]\(/.test(validatedArgs.command) ? "Contains shell command/process substitution" : null)
        : null;

    // 4b. PreToolUse hook 'ask' (and protected write paths) force explicit interactive confirmation
    if (hookPermission?.decision !== "ask" && !protectedPathReason) {
      if (hookPermission?.decision === "allow") {
        return this.finalizeDecision({ callId: call.id, decision: "allow", decisionSource: "hook_allow" });
      }
      if (this.mode === "auto-edit" && tool.riskLevel === "moderate") {
        return this.finalizeDecision({ callId: call.id, decision: "allow", decisionSource: "auto_edit" });
      }
      if (!dangerousPrimitive) {
        const combinedAllow = [...this.staticRules.allow, ...this.sessionAllowedRules];
        if (this.isAllAllowedByRules(allScopeRules, combinedAllow)) {
          return this.finalizeDecision({ callId: call.id, decision: "allow", decisionSource: "allow_rule" });
        }
      }
      if (tool.name === "run_shell" && typeof validatedArgs.command === "string" && isSafeReadOnlyShellCommand(validatedArgs.command)) {
        return this.finalizeDecision({ callId: call.id, decision: "allow", decisionSource: "read_only" });
      }
    }

    // 4c. Non-interactive `dontAsk` mode: never block waiting for a human prompt; deny cleanly
    if (this.mode === "dontAsk") {
      return this.finalizeDecision({
        callId: call.id,
        decision: "deny",
        decisionSource: "dont_ask",
        reason: `Non-interactive 'dontAsk' mode: "${scopeRule}" requires explicit approval and was automatically denied.`,
      });
    }

    const baseSummary = this.formatSummary(tool.name, validatedArgs);
    const suffix =
      protectedPathReason
        ? ` (Protected path: ${protectedPathReason})`
        : hookPermission?.decision === "ask" && hookPermission.reason
          ? ` (Hook requires confirmation: ${hookPermission.reason})`
          : "";
    const summary = `${baseSummary}${suffix}`;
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

    const canPersistRule = allScopeRules.length === 1 && !dangerousPrimitive && !protectedPathReason;
    if (decision.decision === "allow_session") {
      if (canPersistRule) {
        this.sessionAllowedRules.add(scopeRule);
      } else {
        this.eventBus.emit({ type: "system_notice", level: "info", message: `高危/受保护/复合操作仅本次放行，不会加入本会话自动放行列表（${scopeRule}）。` });
      }
    } else if (decision.decision === "allow_always") {
      if (canPersistRule) {
        this.sessionAllowedRules.add(scopeRule);
        if (!this.staticRules.allow.includes(scopeRule)) {
          this.staticRules.allow.push(scopeRule);
        }
        this.onPersistAllowRule?.(scopeRule);
      } else {
        this.eventBus.emit({ type: "system_notice", level: "warn", message: `安全策略限制：高危原语、受保护路径或复合命令仅本次放行，禁止写入永久放行规则（${scopeRule}）。` });
      }
    } else if (decision.decision === "deny") {
      return this.finalizeDecision({
        ...decision,
        decisionSource: decision.decisionSource ?? "user",
        userRejected: true,
      });
    }
    return this.finalizeDecision({
      ...decision,
      decisionSource: decision.decisionSource ?? "user",
    });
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
