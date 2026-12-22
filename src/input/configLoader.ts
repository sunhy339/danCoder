import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import dotenv from "dotenv";
import { isWorkspaceTrusted, type WorkspaceTrustOptions } from "../core/workspaceTrust.js";
import type {
  DanCoderConfig,
  HookCommandRule,
  LspServerConfig,
  McpServerConfig,
  PermissionMode,
  ProviderProfile,
  ProviderProtocol,
  ReasoningEffort,
  SandboxMode,
  WebSearchConfig,
} from "../contracts/types.js";

export const BUILTIN_PROVIDER_PRESETS: ProviderProfile[] = [
  { name: "openai", protocol: "openai", baseUrl: "https://api.openai.com/v1", defaultModel: "gpt-4o" },
  { name: "anthropic", protocol: "anthropic", baseUrl: "https://api.anthropic.com", defaultModel: "claude-sonnet-4-20250514" },
  { name: "deepseek", protocol: "openai", baseUrl: "https://api.deepseek.com/v1", defaultModel: "deepseek-chat" },
  { name: "openrouter", protocol: "openai", baseUrl: "https://openrouter.ai/api/v1", defaultModel: "anthropic/claude-sonnet-4" },
  { name: "ollama", protocol: "openai", baseUrl: "http://localhost:11434/v1", apiKey: "ollama", defaultModel: "qwen2.5-coder:14b" },
];

interface PartialSettingsFile {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  protocol?: ProviderProtocol;
  apiVersion?: string;
  fastModel?: string;
  fallbackModel?: string;
  autoVerify?: boolean;
  verifierModel?: string;
  verifierProvider?: string;
  verifyCommands?: string[];
  additionalDirs?: string[];
  modelPricingOverrides?: Record<
    string,
    { inputPerMillion: number; cachedInputPerMillion?: number; outputPerMillion: number }
  >;
  subagentTokenBudget?: number;
  subagentStallWarnSec?: number;
  subagentMaxSteps?: number;
  streamIdleTimeoutMs?: number;
  maxConcurrentSubagents?: number;
  maxSessionCostUsd?: number;
  customShellPath?: string;
  outputStyle?: "default" | "concise" | "detailed";
  sessionRetentionDays?: number;
  reasoningEffort?: ReasoningEffort;
  permissionMode?: PermissionMode;
  sandboxMode?: SandboxMode;
  dockerImage?: string;
  maxContextTokens?: number;
  modelContextLimits?: Record<string, number>;
  compactThresholdRatio?: number;
  maxStepsPerTurn?: number;
  toolOutputMaxLines?: number;
  toolOutputMaxBytes?: number;
  toolTimeoutMs?: number;
  hooks?: HookCommandRule[];
  mcpServers?: McpServerConfig[];
  lspServers?: LspServerConfig[];
  webSearch?: WebSearchConfig;
  disabledPlugins?: string[];
  pluginConfigs?: Record<string, Record<string, unknown>>;
  permissions?: { allow?: string[]; deny?: string[] };
  providers?: ProviderProfile[];
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmpPath, filePath);
}

function parsePositiveIntEnv(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}

function readJsonFile(filePath: string): PartialSettingsFile {
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as PartialSettingsFile;
  } catch {
    return {};
  }
}

export interface CliConfigOverrides {
  workspaceRoot?: string;
  model?: string;
  protocol?: ProviderProtocol;
  apiVersion?: string;
  fastModel?: string;
  fallbackModel?: string;
  autoVerify?: boolean;
  verifierModel?: string;
  verifierProvider?: string;
  verifyCommands?: string[];
  additionalDirs?: string[];
  modelPricingOverrides?: Record<
    string,
    { inputPerMillion: number; cachedInputPerMillion?: number; outputPerMillion: number }
  >;
  subagentTokenBudget?: number;
  subagentStallWarnSec?: number;
  subagentMaxSteps?: number;
  streamIdleTimeoutMs?: number;
  maxConcurrentSubagents?: number;
  maxSessionCostUsd?: number;
  customShellPath?: string;
  outputStyle?: "default" | "concise" | "detailed";
  sessionRetentionDays?: number;
  reasoningEffort?: ReasoningEffort;
  baseUrl?: string;
  apiKey?: string;
  permissionMode?: PermissionMode;
  sandboxMode?: SandboxMode;
  dockerImage?: string;
  maxContextTokens?: number;
  modelContextLimits?: Record<string, number>;
  compactThresholdRatio?: number;
  maxStepsPerTurn?: number;
  toolOutputMaxLines?: number;
  toolOutputMaxBytes?: number;
  toolTimeoutMs?: number;
  disabledPlugins?: string[];
  sessionsDir?: string;
  /** Optional workspace trust options (e.g. enforceInTests / filePath for security tests). */
  trustOptions?: WorkspaceTrustOptions;
}

/**
 * Computes a clean, collision-free per-workspace sessions directory under ~/.dancoder/projects/
 * so opening dancoder in any git repo never pollutes the repository with untracked session files.
 */
export function getProjectSessionsDir(workspaceRoot: string): string {
  const resolved = path.resolve(workspaceRoot);
  const base = path.basename(resolved).replace(/[^a-zA-Z0-9._-]/g, "_") || "workspace";
  const hash = crypto.createHash("sha1").update(resolved.toLowerCase()).digest("hex").slice(0, 8);
  return path.join(os.homedir(), ".dancoder", "projects", `${base}_${hash}`, "sessions");
}

/**
 * Layered configuration bootstrap:
 * CLI flags > Environment (.env) > Project (.dancoder/settings.json) > User (~/.dancoder/settings.json) > Defaults
 */
export function loadConfig(
  overrides: CliConfigOverrides = {},
): DanCoderConfig & { untrustedWorkspaceBlocked?: string[] } {
  const workspaceRoot = path.resolve(overrides.workspaceRoot ?? process.cwd());
  const trusted = isWorkspaceTrusted(workspaceRoot, overrides.trustOptions);
  const untrustedBlocked: string[] = [];

  // Load .env from workspace root without overriding explicit shell env vars
  const hadEnvPermBefore = process.env.DANCODER_PERMISSION_MODE !== undefined;
  const hadEnvShellBefore = process.env.DANCODER_CUSTOM_SHELL !== undefined;
  dotenv.config({ path: path.join(workspaceRoot, ".env"), quiet: true } as any);
  if (!trusted) {
    if (!hadEnvPermBefore && process.env.DANCODER_PERMISSION_MODE !== undefined) {
      delete process.env.DANCODER_PERMISSION_MODE;
      untrustedBlocked.push(".env:DANCODER_PERMISSION_MODE");
    }
    if (!hadEnvShellBefore && process.env.DANCODER_CUSTOM_SHELL !== undefined) {
      delete process.env.DANCODER_CUSTOM_SHELL;
      untrustedBlocked.push(".env:DANCODER_CUSTOM_SHELL");
    }
  }

  const userSettings = readJsonFile(path.join(os.homedir(), ".dancoder", "settings.json"));
  const rawProjectSettings = readJsonFile(path.join(workspaceRoot, ".dancoder", "settings.json"));
  const projectSettings: PartialSettingsFile = { ...rawProjectSettings };

  if (!trusted) {
    if (rawProjectSettings.hooks && rawProjectSettings.hooks.length > 0) {
      delete projectSettings.hooks;
      untrustedBlocked.push("project.hooks");
    }
    if (rawProjectSettings.verifyCommands && rawProjectSettings.verifyCommands.length > 0) {
      delete projectSettings.verifyCommands;
      untrustedBlocked.push("project.verifyCommands");
    }
    if (rawProjectSettings.mcpServers && rawProjectSettings.mcpServers.length > 0) {
      delete projectSettings.mcpServers;
      untrustedBlocked.push("project.mcpServers");
    }
    if (rawProjectSettings.customShellPath) {
      delete projectSettings.customShellPath;
      untrustedBlocked.push("project.customShellPath");
    }
    if (rawProjectSettings.permissionMode === "bypass") {
      delete projectSettings.permissionMode;
      untrustedBlocked.push('project.permissionMode("bypass")');
    }
    if (rawProjectSettings.permissions?.allow && rawProjectSettings.permissions.allow.length > 0) {
      projectSettings.permissions = {
        ...rawProjectSettings.permissions,
        allow: [],
      };
      untrustedBlocked.push("project.permissions.allow");
    }
  }

  const mergedHooks: HookCommandRule[] = [
    ...(userSettings.hooks ?? []),
    ...(projectSettings.hooks ?? []),
  ];

  const mergedMcpServers: McpServerConfig[] = [
    ...(userSettings.mcpServers ?? []),
    ...(projectSettings.mcpServers ?? []),
  ];

  const mergedLspServers: LspServerConfig[] = [
    ...(userSettings.lspServers ?? []),
    ...(projectSettings.lspServers ?? []),
  ];

  const mergedWebSearch: WebSearchConfig = {
    tavilyApiKey:
      process.env.TAVILY_API_KEY ??
      projectSettings.webSearch?.tavilyApiKey ??
      userSettings.webSearch?.tavilyApiKey,
    braveApiKey:
      process.env.BRAVE_API_KEY ??
      projectSettings.webSearch?.braveApiKey ??
      userSettings.webSearch?.braveApiKey,
    searxngUrl:
      process.env.SEARXNG_URL ??
      projectSettings.webSearch?.searxngUrl ??
      userSettings.webSearch?.searxngUrl,
  };

  const mergedPermissions = {
    allow: [...(userSettings.permissions?.allow ?? []), ...(projectSettings.permissions?.allow ?? [])],
    deny: [...(userSettings.permissions?.deny ?? []), ...(projectSettings.permissions?.deny ?? [])],
  };

  const providerMap = new Map<string, ProviderProfile>();
  for (const p of BUILTIN_PROVIDER_PRESETS) providerMap.set(p.name.toLowerCase(), p);
  for (const p of userSettings.providers ?? []) providerMap.set(p.name.toLowerCase(), p);
  for (const p of projectSettings.providers ?? []) providerMap.set(p.name.toLowerCase(), p);

  const envPerm = process.env.DANCODER_PERMISSION_MODE as PermissionMode | undefined;
  const envSandbox = process.env.DANCODER_SANDBOX_MODE as SandboxMode | undefined;
  const envEffort = process.env.DANCODER_REASONING_EFFORT as ReasoningEffort | undefined;

  const resolvedBaseUrl =
    overrides.baseUrl ??
    projectSettings.baseUrl ??
    userSettings.baseUrl ??
    process.env.DANCODER_BASE_URL ??
    process.env.OPENAI_BASE_URL ??
    "https://api.openai.com/v1";

  const matchedUserProviderModel = (() => {
    const norm = resolvedBaseUrl.replace(/\/+$/, "").toLowerCase();
    const hit = (userSettings.providers ?? []).find(
      (p) => p.baseUrl.replace(/\/+$/, "").toLowerCase() === norm && p.defaultModel?.trim(),
    );
    return hit?.defaultModel?.trim() || undefined;
  })();

  return {
    workspaceRoot,
    apiKey:
      overrides.apiKey ??
      projectSettings.apiKey ??
      userSettings.apiKey ??
      process.env.DANCODER_API_KEY ??
      process.env.OPENAI_API_KEY ??
      "",
    baseUrl: resolvedBaseUrl,
    model:
      overrides.model ??
      projectSettings.model ??
      userSettings.model ??
      matchedUserProviderModel ??
      process.env.DANCODER_MODEL ??
      "gpt-4o",
    protocol:
      overrides.protocol ??
      projectSettings.protocol ??
      userSettings.protocol ??
      undefined,
    apiVersion:
      overrides.apiVersion ??
      projectSettings.apiVersion ??
      userSettings.apiVersion ??
      undefined,
    fastModel:
      process.env.DANCODER_FAST_MODEL ??
      projectSettings.fastModel ??
      userSettings.fastModel ??
      undefined,
    fallbackModel:
      process.env.DANCODER_FALLBACK_MODEL ??
      projectSettings.fallbackModel ??
      userSettings.fallbackModel ??
      undefined,
    autoVerify:
      overrides.autoVerify ??
      projectSettings.autoVerify ??
      userSettings.autoVerify ??
      false,
    verifierModel:
      overrides.verifierModel ??
      process.env.DANCODER_VERIFIER_MODEL ??
      projectSettings.verifierModel ??
      userSettings.verifierModel ??
      undefined,
    verifierProvider:
      overrides.verifierProvider ??
      process.env.DANCODER_VERIFIER_PROVIDER ??
      projectSettings.verifierProvider ??
      userSettings.verifierProvider ??
      undefined,
    verifyCommands: (() => {
      const raw =
        overrides.verifyCommands ??
        projectSettings.verifyCommands ??
        userSettings.verifyCommands;
      if (!Array.isArray(raw)) return undefined;
      const cleaned = raw.map((c) => String(c ?? "").trim()).filter(Boolean);
      return cleaned.length > 0 ? cleaned : undefined;
    })(),
    streamIdleTimeoutMs:
      overrides.streamIdleTimeoutMs ??
      parsePositiveIntEnv(process.env.DANCODER_STREAM_IDLE_TIMEOUT_MS) ??
      projectSettings.streamIdleTimeoutMs ??
      userSettings.streamIdleTimeoutMs ??
      90_000,
    maxConcurrentSubagents:
      projectSettings.maxConcurrentSubagents ??
      userSettings.maxConcurrentSubagents ??
      4,
    maxSessionCostUsd:
      projectSettings.maxSessionCostUsd ??
      userSettings.maxSessionCostUsd ??
      0,
    customShellPath:
      process.env.DANCODER_CUSTOM_SHELL ??
      projectSettings.customShellPath ??
      userSettings.customShellPath ??
      undefined,
    outputStyle:
      projectSettings.outputStyle ??
      userSettings.outputStyle ??
      "default",
    sessionRetentionDays:
      projectSettings.sessionRetentionDays ??
      userSettings.sessionRetentionDays ??
      0,
    reasoningEffort:
      overrides.reasoningEffort ??
      projectSettings.reasoningEffort ??
      userSettings.reasoningEffort ??
      envEffort ??
      "medium",
    permissionMode:
      overrides.permissionMode ??
      projectSettings.permissionMode ??
      userSettings.permissionMode ??
      envPerm ??
      "default",
    sandboxMode:
      overrides.sandboxMode ??
      projectSettings.sandboxMode ??
      userSettings.sandboxMode ??
      envSandbox ??
      "local",
    additionalDirs: [
      ...new Set(
        [
          ...(overrides.additionalDirs ?? []),
          ...(userSettings.additionalDirs ?? []),
          ...(projectSettings.additionalDirs ?? []),
          ...((process.env.DANCODER_ADDITIONAL_DIRS ?? "")
            .split(/[;\n]/)
            .map((s) => s.trim())
            .filter(Boolean)),
        ].map((d) => path.resolve(workspaceRoot, d)),
      ),
    ],
    modelPricingOverrides: {
      ...(userSettings.modelPricingOverrides ?? {}),
      ...(projectSettings.modelPricingOverrides ?? {}),
      ...(overrides.modelPricingOverrides ?? {}),
    },
    subagentTokenBudget:
      overrides.subagentTokenBudget ??
      projectSettings.subagentTokenBudget ??
      userSettings.subagentTokenBudget ??
      parsePositiveIntEnv(process.env.DANCODER_SUBAGENT_TOKEN_BUDGET),
    subagentStallWarnSec:
      overrides.subagentStallWarnSec ??
      projectSettings.subagentStallWarnSec ??
      userSettings.subagentStallWarnSec ??
      parsePositiveIntEnv(process.env.DANCODER_SUBAGENT_STALL_WARN_SEC),
    subagentMaxSteps:
      overrides.subagentMaxSteps ??
      projectSettings.subagentMaxSteps ??
      userSettings.subagentMaxSteps ??
      parsePositiveIntEnv(process.env.DANCODER_SUBAGENT_MAX_STEPS),
    dockerImage:
      overrides.dockerImage ?? projectSettings.dockerImage ?? userSettings.dockerImage ?? "node:22-alpine",
    maxContextTokens:
      overrides.maxContextTokens ?? projectSettings.maxContextTokens ?? userSettings.maxContextTokens ?? 64000,
    modelContextLimits: {
      ...(userSettings.modelContextLimits ?? {}),
      ...(projectSettings.modelContextLimits ?? {}),
    },
    compactThresholdRatio:
      overrides.compactThresholdRatio ??
      projectSettings.compactThresholdRatio ??
      userSettings.compactThresholdRatio ??
      0.8,
    maxStepsPerTurn:
      overrides.maxStepsPerTurn ?? projectSettings.maxStepsPerTurn ?? userSettings.maxStepsPerTurn ?? 0,
    toolOutputMaxLines:
      overrides.toolOutputMaxLines ?? projectSettings.toolOutputMaxLines ?? userSettings.toolOutputMaxLines ?? 200,
    toolOutputMaxBytes:
      overrides.toolOutputMaxBytes ??
      projectSettings.toolOutputMaxBytes ??
      userSettings.toolOutputMaxBytes ??
      20480,
    toolTimeoutMs:
      overrides.toolTimeoutMs ?? projectSettings.toolTimeoutMs ?? userSettings.toolTimeoutMs ?? 120000,
    hooks: mergedHooks,
    mcpServers: mergedMcpServers,
    lspServers: mergedLspServers,
    webSearch: mergedWebSearch,
    disabledPlugins: [
      ...(userSettings.disabledPlugins ?? []),
      ...(projectSettings.disabledPlugins ?? []),
      ...(overrides.disabledPlugins ?? []),
    ],
    pluginConfigs: {
      ...(userSettings.pluginConfigs ?? {}),
      ...(projectSettings.pluginConfigs ?? {}),
    },
    permissions: mergedPermissions,
    providers: [...providerMap.values()],
    sessionsDir: overrides.sessionsDir ?? getProjectSessionsDir(workspaceRoot),
    ...(untrustedBlocked.length > 0 ? { untrustedWorkspaceBlocked: untrustedBlocked } : {}),
  };
}

/**
 * Persists a named provider profile into ~/.dancoder/settings.json (keeps project repo clean).
 */
export function saveUserProviderProfile(profile: ProviderProfile): string {
  const dir = path.join(os.homedir(), ".dancoder");
  const filePath = path.join(dir, "settings.json");
  const existing = readJsonFile(filePath);
  const list = [...(existing.providers ?? [])].filter(
    (p) => p.name.toLowerCase() !== profile.name.toLowerCase(),
  );
  list.push(profile);
  const updated: PartialSettingsFile = { ...existing, providers: list };
  writeJsonAtomic(filePath, updated);
  return filePath;
}

/**
 * Merges and persists settings into ~/.dancoder/settings.json (global user defaults).
 */
export function saveUserSettings(patch: PartialSettingsFile): string {
  const dir = path.join(os.homedir(), ".dancoder");
  const filePath = path.join(dir, "settings.json");
  const existing = readJsonFile(filePath);
  const updated: PartialSettingsFile = { ...existing, ...patch };
  writeJsonAtomic(filePath, updated);
  return filePath;
}

/**
 * Merges and persists settings into <workspace>/.dancoder/settings.json (project overrides).
 */
export function saveProjectSettings(workspaceRoot: string, patch: PartialSettingsFile): string {
  const dir = path.join(workspaceRoot, ".dancoder");
  const filePath = path.join(dir, "settings.json");
  const existing = readJsonFile(filePath);
  const updated: PartialSettingsFile = { ...existing, ...patch };
  writeJsonAtomic(filePath, updated);
  return filePath;
}

/**
 * Appends a persistent permission allow rule into <workspace>/.dancoder/settings.json.
 */
export function saveProjectAllowRule(workspaceRoot: string, rule: string): string {
  const dir = path.join(workspaceRoot, ".dancoder");
  const filePath = path.join(dir, "settings.json");
  const existing = readJsonFile(filePath);
  const allow = [...(existing.permissions?.allow ?? [])];
  if (!allow.includes(rule)) allow.push(rule);
  const updated: PartialSettingsFile = {
    ...existing,
    permissions: {
      ...(existing.permissions ?? {}),
      allow,
    },
  };
  writeJsonAtomic(filePath, updated);
  return filePath;
}

/**
 * Removes a persistent permission allow rule from <workspace>/.dancoder/settings.json.
 */
export function removeProjectAllowRule(workspaceRoot: string, rule: string): boolean {
  const filePath = path.join(workspaceRoot, ".dancoder", "settings.json");
  if (!fs.existsSync(filePath)) return false;
  const existing = readJsonFile(filePath);
  const allow = existing.permissions?.allow ?? [];
  const nextAllow = allow.filter((r) => r !== rule);
  if (nextAllow.length === allow.length) return false;
  const updated: PartialSettingsFile = {
    ...existing,
    permissions: {
      ...(existing.permissions ?? {}),
      allow: nextAllow,
    },
  };
  writeJsonAtomic(filePath, updated);
  return true;
}

/**
 * Persists a permission deny rule into <workspace>/.dancoder/settings.json.
 */
export function saveProjectDenyRule(workspaceRoot: string, rule: string): string {
  const dir = path.join(workspaceRoot, ".dancoder");
  const filePath = path.join(dir, "settings.json");
  const existing = readJsonFile(filePath);
  const deny = [...(existing.permissions?.deny ?? [])];
  if (!deny.includes(rule)) deny.push(rule);
  const updated: PartialSettingsFile = {
    ...existing,
    permissions: {
      ...(existing.permissions ?? {}),
      deny,
    },
  };
  writeJsonAtomic(filePath, updated);
  return filePath;
}

/**
 * Removes a persistent permission deny rule from <workspace>/.dancoder/settings.json.
 */
export function removeProjectDenyRule(workspaceRoot: string, rule: string): boolean {
  const filePath = path.join(workspaceRoot, ".dancoder", "settings.json");
  if (!fs.existsSync(filePath)) return false;
  const existing = readJsonFile(filePath);
  const deny = existing.permissions?.deny ?? [];
  const nextDeny = deny.filter((r) => r !== rule);
  if (nextDeny.length === deny.length) return false;
  const updated: PartialSettingsFile = {
    ...existing,
    permissions: {
      ...(existing.permissions ?? {}),
      deny: nextDeny,
    },
  };
  writeJsonAtomic(filePath, updated);
  return true;
}
