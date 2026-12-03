import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import dotenv from "dotenv";
import type {
  DanCoderConfig,
  HookCommandRule,
  McpServerConfig,
  PermissionMode,
  ReasoningEffort,
  SandboxMode,
} from "../contracts/types.js";

interface PartialSettingsFile {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  permissionMode?: PermissionMode;
  sandboxMode?: SandboxMode;
  dockerImage?: string;
  maxContextTokens?: number;
  compactThresholdRatio?: number;
  maxStepsPerTurn?: number;
  toolOutputMaxLines?: number;
  toolOutputMaxBytes?: number;
  toolTimeoutMs?: number;
  hooks?: HookCommandRule[];
  mcpServers?: McpServerConfig[];
  permissions?: { allow?: string[]; deny?: string[] };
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
  reasoningEffort?: ReasoningEffort;
  baseUrl?: string;
  apiKey?: string;
  permissionMode?: PermissionMode;
  sandboxMode?: SandboxMode;
}

/**
 * Layered configuration bootstrap:
 * CLI flags > Environment (.env) > Project (.dancoder/settings.json) > User (~/.dancoder/settings.json) > Defaults
 */
export function loadConfig(overrides: CliConfigOverrides = {}): DanCoderConfig {
  const workspaceRoot = path.resolve(overrides.workspaceRoot ?? process.cwd());

  // Load .env from workspace root without overriding explicit shell env vars
  dotenv.config({ path: path.join(workspaceRoot, ".env"), quiet: true } as any);

  const userSettings = readJsonFile(path.join(os.homedir(), ".dancoder", "settings.json"));
  const projectSettings = readJsonFile(path.join(workspaceRoot, ".dancoder", "settings.json"));

  const mergedHooks: HookCommandRule[] = [
    ...(userSettings.hooks ?? []),
    ...(projectSettings.hooks ?? []),
  ];

  const mergedMcpServers: McpServerConfig[] = [
    ...(userSettings.mcpServers ?? []),
    ...(projectSettings.mcpServers ?? []),
  ];

  const mergedPermissions = {
    allow: [...(userSettings.permissions?.allow ?? []), ...(projectSettings.permissions?.allow ?? [])],
    deny: [...(userSettings.permissions?.deny ?? []), ...(projectSettings.permissions?.deny ?? [])],
  };

  const envPerm = process.env.DANCODER_PERMISSION_MODE as PermissionMode | undefined;
  const envSandbox = process.env.DANCODER_SANDBOX_MODE as SandboxMode | undefined;
  const envEffort = process.env.DANCODER_REASONING_EFFORT as ReasoningEffort | undefined;

  return {
    workspaceRoot,
    apiKey:
      overrides.apiKey ??
      process.env.DANCODER_API_KEY ??
      process.env.OPENAI_API_KEY ??
      projectSettings.apiKey ??
      userSettings.apiKey ??
      "",
    baseUrl:
      overrides.baseUrl ??
      process.env.DANCODER_BASE_URL ??
      process.env.OPENAI_BASE_URL ??
      projectSettings.baseUrl ??
      userSettings.baseUrl ??
      "https://api.openai.com/v1",
    model:
      overrides.model ??
      process.env.DANCODER_MODEL ??
      projectSettings.model ??
      userSettings.model ??
      "gpt-4o",
    reasoningEffort:
      overrides.reasoningEffort ??
      envEffort ??
      projectSettings.reasoningEffort ??
      userSettings.reasoningEffort ??
      "medium",
    permissionMode:
      overrides.permissionMode ??
      envPerm ??
      projectSettings.permissionMode ??
      userSettings.permissionMode ??
      "default",
    sandboxMode:
      overrides.sandboxMode ??
      envSandbox ??
      projectSettings.sandboxMode ??
      userSettings.sandboxMode ??
      "local",
    dockerImage: projectSettings.dockerImage ?? userSettings.dockerImage ?? "node:22-alpine",
    maxContextTokens: projectSettings.maxContextTokens ?? userSettings.maxContextTokens ?? 64000,
    compactThresholdRatio:
      projectSettings.compactThresholdRatio ?? userSettings.compactThresholdRatio ?? 0.8,
    maxStepsPerTurn: projectSettings.maxStepsPerTurn ?? userSettings.maxStepsPerTurn ?? 25,
    toolOutputMaxLines: projectSettings.toolOutputMaxLines ?? userSettings.toolOutputMaxLines ?? 200,
    toolOutputMaxBytes:
      projectSettings.toolOutputMaxBytes ?? userSettings.toolOutputMaxBytes ?? 20480,
    toolTimeoutMs: projectSettings.toolTimeoutMs ?? userSettings.toolTimeoutMs ?? 30000,
    hooks: mergedHooks,
    mcpServers: mergedMcpServers,
    permissions: mergedPermissions,
    sessionsDir: path.join(workspaceRoot, ".dancoder", "sessions"),
  };
}
