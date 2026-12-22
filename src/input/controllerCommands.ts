import { execFileSync } from "node:child_process";
import path from "node:path";
import type {
  DanCoderConfig,
  PermissionMode,
  ReasoningEffort,
  SandboxMode,
} from "../contracts/types.js";
import type { PermissionGate } from "../tools/permissionGate.js";
import { getEffectiveMaxContextTokens } from "../core/contextManager.js";
import {
  removeProjectAllowRule,
  saveProjectSettings,
  saveUserSettings,
} from "./configLoader.js";

export interface ControllerCommandContext {
  config: DanCoderConfig;
  permissionGate: PermissionGate;
  rebuildProviderAndLoop: () => void;
  rebuildSandboxPipelineAndLoop: () => void;
}

export function handlePermissionsCommand(ctx: ControllerCommandContext, arg: string): string {
  const trimmed = arg.trim();
  const spaceIdx = trimmed.indexOf(" ");
  const sub = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
  const rest = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx + 1).trim();

  if (sub === "clear") {
    ctx.permissionGate.clearSessionAllowed();
    return "Cleared all session-only allow rules.";
  }

  if ((sub === "remove" || sub === "revoke" || sub === "rm") && rest) {
    const removedLive = ctx.permissionGate.removeAllowRule(rest);
    const removedDisk = removeProjectAllowRule(ctx.config.workspaceRoot, rest);
    if (!removedLive && !removedDisk) {
      return `Permission rule "${rest}" not found. Run /permissions to list active rules.`;
    }
    return `Removed allow rule "${rest}"${removedDisk ? " (and updated .dancoder/settings.json)" : " (session)"}.`;
  }

  const staticRules = ctx.permissionGate.getStaticRules();
  const sessionRules = ctx.permissionGate.getSessionAllowed();
  const shadowed = ctx.permissionGate.detectShadowedRules();
  const shadowedSection =
    shadowed.length > 0
      ? [
          "",
          `Warning — Shadowed Allow Rules (${shadowed.length}):`,
          ...shadowed.map((w) => `  ! "${w.allowRule}" (${w.source}) is shadowed by deny rule "${w.shadowedBy}". ${w.fix}`),
        ]
      : [];
  return [
    `Permission Mode: ${ctx.permissionGate.getMode()}`,
    `Persisted Allow Rules (${staticRules.allow.length}):`,
    staticRules.allow.length > 0 ? staticRules.allow.map((r) => `  + ${r}`).join("\n") : "  (none)",
    `Session Allow Rules (${sessionRules.length}):`,
    sessionRules.length > 0 ? sessionRules.map((r) => `  ~ ${r}`).join("\n") : "  (none)",
    `Deny Rules (${staticRules.deny.length}):`,
    staticRules.deny.length > 0 ? staticRules.deny.map((r) => `  - ${r}`).join("\n") : "  (none)",
    ...shadowedSection,
    "",
    "Usage: /permissions [remove <rule> | clear]",
  ].join("\n");
}

export function handleDiffCommand(workspaceRoot: string, arg: string): string {
  const trimmed = arg.trim();
  const gitArgs = ["diff"];
  if (trimmed === "staged" || trimmed === "--staged" || trimmed === "--cached") {
    gitArgs.push("--staged");
  } else if (trimmed) {
    gitArgs.push("--", trimmed);
  }

  try {
    const statusOut = execFileSync("git", ["status", "-s"], {
      cwd: workspaceRoot,
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    const diffOut = execFileSync("git", gitArgs, {
      cwd: workspaceRoot,
      encoding: "utf8",
      timeout: 5000,
      maxBuffer: 2 * 1024 * 1024,
    }).trim();

    if (!diffOut && !statusOut) {
      return "Working tree clean — no uncommitted changes.";
    }
    const sections: string[] = [];
    if (statusOut) sections.push(`Git Status:\n${statusOut}`);
    if (diffOut) {
      sections.push(diffOut);
    } else {
      sections.push("(No diff for the selected scope. Try `/diff staged` for staged changes.)");
    }
    return sections.join("\n\n");
  } catch (err) {
    const msg = (err as Error).message || "";
    if (msg.includes("not a git repository")) {
      return "当前工作区不是 Git 仓库，无法执行 git diff。";
    }
    return `Unable to run git diff: ${msg}`;
  }
}

export function buildCommitPrompt(workspaceRoot: string, arg: string): string {
  const hint = arg.trim();
  const diffPreview = handleDiffCommand(workspaceRoot, "").slice(0, 6000);
  return [
    "Review the current git changes below, draft a concise Conventional Commit message, stage the appropriate files, and run `git commit` (ask approval via run_shell).",
    hint ? `User hint: ${hint}` : "",
    "Current git status & diff:",
    "```diff",
    diffPreview,
    "```",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function parseShorthandInt(raw: string): number {
  const s = raw.trim().toLowerCase();
  if (/^\d+(?:\.\d+)?k$/.test(s)) return Math.round(parseFloat(s.slice(0, -1)) * 1000);
  if (/^\d+(?:\.\d+)?m$/.test(s)) return Math.round(parseFloat(s.slice(0, -1)) * 1_000_000);
  if (/^\d+(?:\.\d+)?s$/.test(s)) return Math.round(parseFloat(s.slice(0, -1)) * 1000);
  if (/^\d+(?:\.\d+)?ms$/.test(s)) return Math.round(parseFloat(s.slice(0, -2)));
  return Math.round(Number(s));
}

function parseShorthandRatio(raw: string): number {
  const s = raw.trim();
  if (s.endsWith("%")) return Number(s.slice(0, -1)) / 100;
  const n = Number(s);
  return n > 1 && n <= 100 ? n / 100 : n;
}

export function handleConfigCommand(ctx: ControllerCommandContext, arg: string): string {
  const tokens = arg.trim().split(/\s+/).filter(Boolean);
  const sub = (tokens[0] ?? "").toLowerCase();

  if (!sub || sub === "list" || sub === "show") {
    const effectiveMaxCtx = getEffectiveMaxContextTokens(ctx.config);
    const microTokens = Math.round(effectiveMaxCtx * 0.65);
    const fullTokens = Math.round(effectiveMaxCtx * ctx.config.compactThresholdRatio);
    return [
      "Current Runtime Settings:",
      `  maxContextTokens      : ${effectiveMaxCtx.toLocaleString()} (for model "${ctx.config.model}"; micro-compact @ 65% = ${microTokens.toLocaleString()}, full-compact @ ${Math.round(ctx.config.compactThresholdRatio * 100)}% = ${fullTokens.toLocaleString()})`,
      `  compactThresholdRatio : ${ctx.config.compactThresholdRatio} (${Math.round(ctx.config.compactThresholdRatio * 100)}%)`,
      `  maxStepsPerTurn       : ${ctx.config.maxStepsPerTurn}${ctx.config.maxStepsPerTurn === 0 ? " (unlimited)" : ""}`,
      `  toolTimeoutMs         : ${ctx.config.toolTimeoutMs}ms (${(ctx.config.toolTimeoutMs / 1000).toFixed(1)}s)`,
      `  toolOutputMaxLines    : ${ctx.config.toolOutputMaxLines}`,
      `  toolOutputMaxBytes    : ${ctx.config.toolOutputMaxBytes} bytes`,
      `  dockerImage           : ${ctx.config.dockerImage}`,
      `  model / effort        : ${ctx.config.model} / ${ctx.config.reasoningEffort}`,
      `  fastModel             : ${ctx.config.fastModel ?? "(inherit main model)"}`,
      `  fallbackModel         : ${ctx.config.fallbackModel ?? "(disabled)"}`,
      `  autoVerify            : ${ctx.config.autoVerify ? "on" : "off"}`,
      `  verifierModel         : ${ctx.config.verifierModel ?? "(inherit main model)"}`,
      `  verifierProvider      : ${ctx.config.verifierProvider ?? "(inherit active provider)"}`,
      `  streamIdleTimeoutMs   : ${ctx.config.streamIdleTimeoutMs ?? 90000}ms`,
      `  maxConcurrentSubagents: ${ctx.config.maxConcurrentSubagents ?? 4}`,
      `  maxSessionCostUsd: ${ctx.config.maxSessionCostUsd ?? 0} (0 = unlimited)`,
      `  customShellPath       : ${ctx.config.customShellPath ?? "(OS default)"}`,
      `  outputStyle           : ${ctx.config.outputStyle ?? "default"}`,
      `  sessionRetentionDays  : ${ctx.config.sessionRetentionDays ?? 0} (0 = keep forever)`,
      `  mode / sandbox        : ${ctx.permissionGate.getMode()} / ${ctx.config.sandboxMode}`,
      "",
      "Usage:",
      "  /config set <key> <value> [--project|--session]",
      "Examples:",
      "  /config set maxContextTokens 128k",
      "  /config set compactThresholdRatio 85%",
      "  /config set maxStepsPerTurn 50",
      "  /config set toolTimeoutMs 60s",
      "  /config set dockerImage python:3.12-slim",
      "(Defaults to saving globally in ~/.dancoder/settings.json; add --project for workspace or --session for memory only.)",
    ].join("\n");
  }

  if (sub === "set") {
    const flagSet = new Set(tokens.slice(1).filter((t) => t.startsWith("--")));
    const positional = tokens.slice(1).filter((t) => !t.startsWith("--"));
    if (positional.length < 2) {
      return "Usage: /config set <key> <value> [--project|--session]";
    }
    const rawKey = positional[0].toLowerCase();
    const rawVal = positional.slice(1).join(" ");
    const scope = flagSet.has("--session") ? "session" : flagSet.has("--project") ? "project" : "user";

    const keyAliases: Record<string, string> = {
      maxcontexttokens: "maxContextTokens",
      modelcontext: "modelContext",
      model_context: "modelContext",
      context: "maxContextTokens",
      max_context: "maxContextTokens",
      compactthresholdratio: "compactThresholdRatio",
      compact: "compactThresholdRatio",
      compact_ratio: "compactThresholdRatio",
      maxstepsperturn: "maxStepsPerTurn",
      steps: "maxStepsPerTurn",
      max_steps: "maxStepsPerTurn",
      tooltimeoutms: "toolTimeoutMs",
      timeout: "toolTimeoutMs",
      tool_timeout: "toolTimeoutMs",
      tooloutputmaxlines: "toolOutputMaxLines",
      max_lines: "toolOutputMaxLines",
      tooloutputmaxbytes: "toolOutputMaxBytes",
      max_bytes: "toolOutputMaxBytes",
      dockerimage: "dockerImage",
      docker_image: "dockerImage",
      model: "model",
      fastmodel: "fastModel",
      fast_model: "fastModel",
      fallbackmodel: "fallbackModel",
      fallback_model: "fallbackModel",
      autoverify: "autoVerify",
      auto_verify: "autoVerify",
      verifiermodel: "verifierModel",
      verifier_model: "verifierModel",
      verifierprovider: "verifierProvider",
      verifier_provider: "verifierProvider",
      streamidletimeoutms: "streamIdleTimeoutMs",
      stream_timeout: "streamIdleTimeoutMs",
      maxconcurrentsubagents: "maxConcurrentSubagents",
      subagent_concurrency: "maxConcurrentSubagents",
      maxsessioncostusd: "maxSessionCostUsd",
      budget: "maxSessionCostUsd",
      cost_limit: "maxSessionCostUsd",
      customshellpath: "customShellPath",
      shell_path: "customShellPath",
      bash_path: "customShellPath",
      outputstyle: "outputStyle",
      output_style: "outputStyle",
      sessionretentiondays: "sessionRetentionDays",
      retention_days: "sessionRetentionDays",
      effort: "reasoningEffort",
      reasoningeffort: "reasoningEffort",
      mode: "permissionMode",
      permissionmode: "permissionMode",
      sandbox: "sandboxMode",
      sandboxmode: "sandboxMode",
      verifycommands: "verifyCommands",
      verify_commands: "verifyCommands",
      additionaldirs: "additionalDirs",
      additional_dirs: "additionalDirs",
      adddir: "additionalDirs",
      subagenttokenbudget: "subagentTokenBudget",
      subagentmaxsteps: "subagentMaxSteps",
    };

    const canonical = keyAliases[rawKey];
    if (!canonical) {
      return `Unknown config key "${positional[0]}". Run /config to see supported keys.`;
    }

    const patch: Record<string, unknown> = {};
    let displayVal = rawVal;

    if (canonical === "maxContextTokens") {
      const n = parseShorthandInt(rawVal);
      if (!Number.isFinite(n) || n < 4000 || n > 2_000_000) {
        return `Invalid maxContextTokens "${rawVal}". Must be between 4000 and 2000000 (e.g. 128k).`;
      }
      ctx.config.maxContextTokens = n;
      patch.maxContextTokens = n;
      displayVal = `${n.toLocaleString()} tokens`;
    } else if (canonical === "modelContext") {
      const n = parseShorthandInt(rawVal);
      if (!Number.isFinite(n) || n < 4000 || n > 2_000_000) {
        return `Invalid modelContext "${rawVal}". Must be between 4000 and 2000000 (e.g. 128k).`;
      }
      ctx.config.modelContextLimits = {
        ...(ctx.config.modelContextLimits ?? {}),
        [ctx.config.model]: n,
      };
      patch.modelContextLimits = ctx.config.modelContextLimits;
      displayVal = `${n.toLocaleString()} tokens (${ctx.config.model})`;
    } else if (canonical === "compactThresholdRatio") {
      const r = parseShorthandRatio(rawVal);
      if (!Number.isFinite(r) || r < 0.3 || r > 0.95) {
        return `Invalid compactThresholdRatio "${rawVal}". Must be between 0.3 and 0.95 (or 30%..95%).`;
      }
      const rounded = Math.round(r * 1000) / 1000;
      ctx.config.compactThresholdRatio = rounded;
      patch.compactThresholdRatio = rounded;
      displayVal = `${rounded} (${Math.round(rounded * 100)}%)`;
    } else if (canonical === "maxStepsPerTurn") {
      const n = Math.round(Number(rawVal));
      if (!Number.isFinite(n) || n < 0 || n > 200) {
        return `Invalid maxStepsPerTurn "${rawVal}". Must be between 0 (unlimited) and 200.`;
      }
      ctx.config.maxStepsPerTurn = n;
      patch.maxStepsPerTurn = n;
      displayVal = n === 0 ? "0 (unlimited)" : String(n);
    } else if (canonical === "toolTimeoutMs") {
      const n = parseShorthandInt(rawVal);
      if (!Number.isFinite(n) || n < 1000 || n > 600_000) {
        return `Invalid toolTimeoutMs "${rawVal}". Must be between 1000 and 600000 ms (e.g. 60s).`;
      }
      ctx.config.toolTimeoutMs = n;
      patch.toolTimeoutMs = n;
      displayVal = `${n}ms`;
    } else if (canonical === "toolOutputMaxLines") {
      const n = Math.round(Number(rawVal));
      if (!Number.isFinite(n) || n < 20 || n > 5000) {
        return `Invalid toolOutputMaxLines "${rawVal}". Must be between 20 and 5000.`;
      }
      ctx.config.toolOutputMaxLines = n;
      patch.toolOutputMaxLines = n;
      displayVal = String(n);
    } else if (canonical === "toolOutputMaxBytes") {
      const n = parseShorthandInt(rawVal);
      if (!Number.isFinite(n) || n < 2048 || n > 524_288) {
        return `Invalid toolOutputMaxBytes "${rawVal}". Must be between 2048 and 524288 bytes (e.g. 32k).`;
      }
      ctx.config.toolOutputMaxBytes = n;
      patch.toolOutputMaxBytes = n;
      displayVal = `${n} bytes`;
    } else if (canonical === "dockerImage") {
      ctx.config.dockerImage = rawVal;
      patch.dockerImage = rawVal;
      if (ctx.config.sandboxMode === "docker") {
        ctx.rebuildSandboxPipelineAndLoop();
      }
    } else if (canonical === "model") {
      ctx.config.model = rawVal;
      patch.model = rawVal;
    } else if (canonical === "fastModel") {
      const lower = rawVal.toLowerCase();
      if (lower === "off" || lower === "none" || lower === "inherit" || lower === "clear") {
        ctx.config.fastModel = undefined;
        patch.fastModel = undefined;
        displayVal = "(inherit main model)";
      } else {
        ctx.config.fastModel = rawVal;
        patch.fastModel = rawVal;
      }
    } else if (canonical === "fallbackModel") {
      const lower = rawVal.toLowerCase();
      if (lower === "off" || lower === "none" || lower === "clear") {
        ctx.config.fallbackModel = undefined;
        patch.fallbackModel = undefined;
        displayVal = "(disabled)";
      } else {
        ctx.config.fallbackModel = rawVal;
        patch.fallbackModel = rawVal;
      }
    } else if (canonical === "autoVerify") {
      const lower = rawVal.toLowerCase();
      if (["on", "true", "1", "yes", "enable"].includes(lower)) {
        ctx.config.autoVerify = true;
        patch.autoVerify = true;
        displayVal = "on";
      } else if (["off", "false", "0", "no", "disable"].includes(lower)) {
        ctx.config.autoVerify = false;
        patch.autoVerify = false;
        displayVal = "off";
      } else {
        return `Invalid autoVerify "${rawVal}". Use on or off.`;
      }
    } else if (canonical === "verifierModel") {
      const lower = rawVal.toLowerCase();
      if (lower === "off" || lower === "none" || lower === "inherit" || lower === "clear") {
        ctx.config.verifierModel = undefined;
        patch.verifierModel = undefined;
        displayVal = "(inherit main model)";
      } else {
        ctx.config.verifierModel = rawVal;
        patch.verifierModel = rawVal;
      }
    } else if (canonical === "verifierProvider") {
      const lower = rawVal.toLowerCase();
      if (lower === "off" || lower === "none" || lower === "inherit" || lower === "clear") {
        ctx.config.verifierProvider = undefined;
        patch.verifierProvider = undefined;
        displayVal = "(inherit active provider)";
      } else {
        ctx.config.verifierProvider = rawVal;
        patch.verifierProvider = rawVal;
      }
    } else if (canonical === "streamIdleTimeoutMs") {
      const n = parseShorthandInt(rawVal);
      if (!Number.isFinite(n) || n < 10_000 || n > 600_000) {
        return `Invalid streamIdleTimeoutMs "${rawVal}". Must be between 10s and 600s.`;
      }
      ctx.config.streamIdleTimeoutMs = n;
      patch.streamIdleTimeoutMs = n;
      ctx.rebuildProviderAndLoop();
      displayVal = `${n}ms`;
    } else if (canonical === "maxConcurrentSubagents") {
      const n = Math.round(Number(rawVal));
      if (!Number.isFinite(n) || n < 1 || n > 16) {
        return `Invalid maxConcurrentSubagents "${rawVal}". Must be between 1 and 16.`;
      }
      ctx.config.maxConcurrentSubagents = n;
      patch.maxConcurrentSubagents = n;
      displayVal = String(n);
    } else if (canonical === "maxSessionCostUsd") {
      const n = Number(rawVal);
      if (!Number.isFinite(n) || n < 0 || n > 10_000) {
        return `Invalid maxSessionCostUsd "${rawVal}". Must be between 0 (unlimited) and 10000 USD.`;
      }
      const rounded = Math.round(n * 100) / 100;
      ctx.config.maxSessionCostUsd = rounded;
      patch.maxSessionCostUsd = rounded;
      displayVal = rounded === 0 ? "0 (unlimited)" : `$${rounded.toFixed(2)}`;
    } else if (canonical === "customShellPath") {
      const lower = rawVal.toLowerCase();
      if (lower === "off" || lower === "none" || lower === "default" || lower === "clear") {
        ctx.config.customShellPath = undefined;
        patch.customShellPath = undefined;
        displayVal = "(OS default)";
      } else {
        ctx.config.customShellPath = rawVal;
        patch.customShellPath = rawVal;
      }
      ctx.rebuildSandboxPipelineAndLoop();
    } else if (canonical === "outputStyle") {
      if (!["default", "concise", "detailed"].includes(rawVal)) {
        return `Invalid outputStyle "${rawVal}". Use: default | concise | detailed.`;
      }
      ctx.config.outputStyle = rawVal as "default" | "concise" | "detailed";
      patch.outputStyle = rawVal;
    } else if (canonical === "sessionRetentionDays") {
      const n = Math.round(Number(rawVal));
      if (!Number.isFinite(n) || n < 0 || n > 3650) {
        return `Invalid sessionRetentionDays "${rawVal}". Must be between 0 (forever) and 3650.`;
      }
      ctx.config.sessionRetentionDays = n;
      patch.sessionRetentionDays = n;
      displayVal = n === 0 ? "0 (keep forever)" : `${n} days`;
    } else if (canonical === "reasoningEffort") {
      if (!["none", "low", "medium", "high", "xhigh", "max"].includes(rawVal)) {
        return `Invalid reasoningEffort "${rawVal}". Use: none | low | medium | high | xhigh | max.`;
      }
      ctx.config.reasoningEffort = rawVal as ReasoningEffort;
      patch.reasoningEffort = rawVal;
    } else if (canonical === "permissionMode") {
      if (!["default", "auto-edit", "plan", "dontAsk", "bypass"].includes(rawVal)) {
        return `Invalid permissionMode "${rawVal}". Use: default | auto-edit | plan | dontAsk | bypass.`;
      }
      ctx.config.permissionMode = rawVal as PermissionMode;
      ctx.permissionGate.setMode(rawVal as PermissionMode);
      patch.permissionMode = rawVal;
    } else if (canonical === "sandboxMode") {
      if (!["local", "os-sandbox", "docker"].includes(rawVal)) {
        return `Invalid sandboxMode "${rawVal}". Use: local | os-sandbox | docker.`;
      }
      ctx.config.sandboxMode = rawVal as SandboxMode;
      patch.sandboxMode = rawVal;
      ctx.rebuildSandboxPipelineAndLoop();
    } else if (canonical === "verifyCommands") {
      const clear = ["off", "none", "clear", "-"].includes(rawVal.toLowerCase());
      const list = clear
        ? []
        : positional
            .slice(1)
            .join(" ")
            .split(/[;\n]/)
            .map((s) => s.trim())
            .filter(Boolean);
      ctx.config.verifyCommands = list.length > 0 ? list : undefined;
      patch.verifyCommands = list;
      displayVal = list.length > 0 ? list.join(" ; ") : "(auto-detect)";
    } else if (canonical === "additionalDirs") {
      const clear = ["off", "none", "clear", "-"].includes(rawVal.toLowerCase());
      const list = clear
        ? []
        : positional
            .slice(1)
            .join(" ")
            .split(/[;\n]/)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((d) => path.resolve(ctx.config.workspaceRoot, d));
      ctx.config.additionalDirs = list;
      patch.additionalDirs = list;
      displayVal = list.length > 0 ? list.join(" ; ") : "(none)";
    } else if (canonical === "subagentTokenBudget") {
      const n = parseShorthandInt(rawVal);
      if (!Number.isFinite(n) || n < 50_000 || n > 10_000_000) {
        return `Invalid subagentTokenBudget "${rawVal}". Must be between 50k and 10M.`;
      }
      ctx.config.subagentTokenBudget = n;
      patch.subagentTokenBudget = n;
      displayVal = `${n.toLocaleString()} tokens`;
    } else if (canonical === "subagentMaxSteps") {
      const n = Math.round(Number(rawVal));
      if (!Number.isFinite(n) || n < 10 || n > 200) {
        return `Invalid subagentMaxSteps "${rawVal}". Must be between 10 and 200.`;
      }
      ctx.config.subagentMaxSteps = n;
      patch.subagentMaxSteps = n;
      displayVal = `${n} steps`;
    }

    if (scope === "user") {
      const savedPath = saveUserSettings(patch);
      return `Updated ${canonical} = ${displayVal} (saved globally to ${savedPath}).`;
    }
    if (scope === "project") {
      const savedPath = saveProjectSettings(ctx.config.workspaceRoot, patch);
      return `Updated ${canonical} = ${displayVal} (saved to project ${savedPath}).`;
    }
    return `Updated ${canonical} = ${displayVal} (current session only).`;
  }

  return "Usage: /config [list | set <key> <value> [--project|--session]]";
}
