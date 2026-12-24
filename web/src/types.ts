import type React from "react";

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens?: number;
}

export interface PlanStep {
  id: string;
  title: string;
  description?: string;
  blockedBy?: string[];
  status: "pending" | "in_progress" | "done" | "failed";
}

export interface PlanState {
  goal: string;
  steps: PlanStep[];
  planFilePath: string;
  updatedAt: number;
}

export interface CheckpointEntry {
  id: string;
  turnIndex: number;
  promptPreview: string;
  files: Record<string, unknown>;
}

export interface SessionSummary {
  sessionId: string;
  runningSessionId?: string | null;
  createdAt: number;
  messageCount: number;
  preview: string;
  engine?: string;
}

export interface LoadedPluginInfo {
  name: string;
  version?: string;
  description?: string;
  scope: "project" | "user";
  enabled: boolean;
  toolNames: string[];
  commandNames: string[];
  providedServices: string[];
  toolCount: number;
  commandCount: number;
  error?: string;
}

export interface AppState {
  workspaceRoot: string;
  gitBranch?: string;
  isWorktree?: boolean;
  sessionId: string;
  runningSessionId?: string | null;
  model: string;
  baseUrl: string;
  protocol?: "openai" | "openai-responses" | "anthropic" | "gemini" | "azure-openai";
  imageGenEnabled?: boolean;
  imageGenProtocol?: "openai-images" | "gemini" | "openai-chat";
  imageGenModel?: string;
  imageGenBaseUrl?: string;
  hasImageGenApiKey?: boolean;
  proxyMode?: "system" | "direct" | "custom";
  proxyUrl?: string;
  providers?: Array<{
    name: string;
    protocol: "openai" | "openai-responses" | "anthropic" | "gemini" | "azure-openai";
    baseUrl: string;
    defaultModel?: string;
    apiVersion?: string;
    imageGenEnabled?: boolean;
    imageGenProtocol?: "openai-images" | "gemini" | "openai-chat";
    imageGenModel?: string;
    imageGenBaseUrl?: string;
    hasImageGenApiKey?: boolean;
    proxyMode?: "system" | "direct" | "custom";
    proxyUrl?: string;
  }>;
  reasoningEffort: "none" | "low" | "medium" | "high" | "xhigh" | "max";
  permissionMode: "default" | "auto-edit" | "plan" | "dontAsk" | "bypass";
  sandboxMode: "local" | "os-sandbox" | "docker";
  sandboxSafetyStatus?: "isolated" | "write_isolated" | "degraded" | "not_supported" | "local";
  verifyCommands?: string[];
  additionalDirs?: string[];
  fastModel?: string;
  fallbackModel?: string;
  autoVerify?: boolean;
  streamIdleTimeoutMs?: number;
  maxConcurrentSubagents?: number;
  maxSessionCostUsd?: number;
  customShellPath?: string;
  outputStyle?: "default" | "concise" | "detailed";
  sessionRetentionDays?: number;
  maxContextTokens: number;
  compactThresholdRatio: number;
  contextTokens: number;
  contextBreakdown?: {
    messages: number;
    systemAndTools: number;
    skillsAndMemory: number;
    mcpTools: Array<{ name: string; tokens: number }>;
  };
  usage: TokenUsage;
  cacheHitRate: number;
  estimatedCostUsd: number;
  costAttribution?: {
    mainUsd: number;
    subagentsUsd: number;
    totalUsd: number;
    budgetUsd: number;
    subagents: Array<{ id: string; role: string; tokens: number; costUsd: number }>;
  };
  plan: PlanState | null;
  promptSuggestion?: string | null;
  checkpoints: CheckpointEntry[];
  sessions: SessionSummary[];
  recentMessages: Array<{ role: "user" | "assistant"; content: string; images?: string[] }>;
  timeline?: TimelineItem[];
  plugins: LoadedPluginInfo[];
  skills?: Array<{ name: string; description: string; scope: string }>;
  mcpServers?: Array<{ name: string; toolCount: number; tools: string[] }>;
  pluginsSummary: string;
  lspSummary: string;
  mcpSummary: string;
  tasksSummary: string;
  subagentsSummary: string;
  subagents?: Array<{
    id: string;
    role: string;
    task?: string;
    status: string;
    startedAt: number;
    finishedAt?: number;
    tokens: number;
    readOnly: boolean;
    traceCount?: number;
    lastStep?: string;
  }>;
  backgroundTasks?: Array<{
    id: string;
    label: string;
    command: string;
    status: string;
    startedAt: number;
    exitedAt?: number;
    exitCode: number | null;
    previewUrl?: string;
  }>;
  activeGoal?: {
    goalId: string;
    goal: string;
    status: "running" | "verifying" | "reviewing" | "pausing" | "paused" | "completed" | "failed" | "stopped";
    iteration: number;
    maxIterations: number;
    costUsd: number;
    budgetUsd?: number;
    verifyCommand?: string;
    lastSummary?: string;
  } | null;
  activeLoops?: Array<{
    id: string;
    intervalMs: number;
    intervalLabel: string;
    command: string;
    runCount: number;
    skippedCount: number;
  }>;
  pendingApprovals?: Array<{
    sessionId: string;
    request: {
      callId: string;
      toolName: string;
      args: Record<string, unknown>;
      riskLevel: string;
      summary: string;
      scopeRule: string;
    };
  }>;
  pendingQuestions?: Array<{
    id: string;
    sessionId: string;
    request: {
      question: string;
      options: Array<{ label: string; description?: string }>;
      multiSelect?: boolean;
      questions?: Array<{
        question: string;
        options: Array<{ label: string; description?: string }>;
        multiSelect?: boolean;
      }>;
    };
  }>;
  pendingPlanApprovals?: Array<{
    id: string;
    sessionId: string;
    plan: PlanState;
  }>;
  pendingContinues?: Array<{
    id: string;
    sessionId: string;
    reason: string;
    step: number;
  }>;
  runtimeCapabilities?: RuntimeCapabilities;
}

export interface ActiveSkillInfo {
  name: string;
  scope: string;
  activation: "conditional" | "invoked";
  paths?: string[];
}

export interface RuntimeCapabilities {
  modelFamily: string;
  coordinatorMode: boolean;
  totalSkillsCount: number;
  activeSkills: ActiveSkillInfo[];
  sessionHookCount: number;
  shadowedRuleCount: number;
  denialStats: {
    consecutiveDenials: number;
    totalDenials: number;
    thresholdReached: boolean;
  };
}

export interface ShadowedAllowRuleInfo {
  allowRule: string;
  shadowedBy: string;
  fix: string;
  source: "static" | "session";
}

export interface PermissionsDiagnosticsPayload {
  mode: AppState["permissionMode"];
  allow: string[];
  deny: string[];
  sessionAllow: string[];
  shadowed: ShadowedAllowRuleInfo[];
  denialStats: {
    consecutiveDenials: number;
    totalDenials: number;
    thresholdReached: boolean;
  };
  modelFamily: string;
  coordinatorMode: boolean;
}

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
}

export interface GitChange {
  status: string;
  path: string;
}

export interface ImageChip {
  path: string;
  mimeType: string;
  dataUrl: string;
}

export type VerificationState =
  | "not_run"
  | "review_passed"
  | "empirical_passed"
  | "blocked"
  | "unavailable"
  | "malformed"
  | "aborted"
  | "reminder_exhausted";

export interface VerificationEvidence {
  kind: "command" | "browser_smoke" | "static_scan" | "model_review" | "none";
  command?: string;
  exitCode?: number;
  timedOut?: boolean;
  editEpoch?: number;
  complete: boolean;
  truncated: boolean;
  filesIncluded?: number;
  filesTotal?: number;
  charsIncluded?: number;
  charsTotal?: number;
  summary: string;
}

export type TimelineItem =
  | { id: string; kind: "user"; text: string; timestamp?: number; imagesCount?: number; images?: string[] }
  | {
      id: string;
      kind: "assistant";
      text: string;
      timestamp?: number;
      turnId?: string;
      verificationState?: VerificationState;
      verificationEvidence?: VerificationEvidence[];
      verificationEditEpoch?: number;
    }
  | { id: string; kind: "thinking"; text: string; streaming?: boolean; startedAt?: number; durationMs?: number }
  | {
      id: string;
      kind: "tool";
      callId: string;
      toolName: string;
      args: Record<string, unknown>;
      status: "running" | "ok" | "error";
      output: string;
      diff?: string;
      images?: string[];
      detailUrl?: string;
      diffStats?: { added: number; removed: number };
      durationMs?: number;
    }
  | { id: string; kind: "notice"; text: string; isError?: boolean }
  | {
      id: string;
      kind: "approval";
      resolved?: string;
      request: {
        callId: string;
        toolName: string;
        riskLevel: string;
        summary: string;
        scopeRule: string;
      };
    }
  | {
      id: string;
      kind: "question";
      questionId: string;
      resolved?: string;
      request: {
        question: string;
        options: Array<{ label: string; description?: string }>;
        multiSelect?: boolean;
        questions?: Array<{
          question: string;
          options: Array<{ label: string; description?: string }>;
          multiSelect?: boolean;
        }>;
      };
    }
  | {
      id: string;
      kind: "plan_approval";
      planId: string;
      resolved?: string;
      plan: PlanState;
    }
  | {
      id: string;
      kind: "continue";
      continueId: string;
      reason: string;
      step: number;
      resolved?: string;
    };

export interface TaskRunRecord {
  ranAt: number;
  status: "ok" | "error";
  durationMs: number;
  summary: string;
}

export interface ScheduledTask {
  id: string;
  name: string;
  description?: string;
  prompt: string;
  workspaceRoot?: string;
  model?: string;
  timezone?: string;
  notifyOnComplete?: boolean;
  scheduleType: "interval" | "cron";
  intervalMinutes?: number;
  cronExpr?: string;
  enabled: boolean;
  createdAt: number;
  lastRunAt?: number;
  lastStatus?: "ok" | "error";
  lastOutput?: string;
  runHistory: TaskRunRecord[];
}

export interface AppNotification {
  id: string;
  title: string;
  body: string;
  level: "info" | "success" | "error";
  createdAt: number;
  read: boolean;
  taskId?: string;
}

export interface WorkspaceEntry {
  path: string;
  name: string;
  pinned?: boolean;
  lastOpenedAt: number;
  gitBranch?: string;
  isWorktree?: boolean;
  sessions?: SessionSummary[];
}

export interface DanCoderDesktopBridge {
  isElectron: boolean;
  platform: string;
  pickFolder: () => Promise<string | null>;
  setTitleBarTheme: (dark: boolean) => Promise<void>;
  setPreventSleep?: (enabled: boolean, source?: string) => Promise<boolean>;
  getAutoLaunch?: () => Promise<boolean>;
  setAutoLaunch?: (enabled: boolean) => Promise<boolean>;
  readClipboardText?: () => Promise<string>;
  writeClipboardText?: (text: string) => Promise<boolean>;
  readClipboardImage?: () => Promise<{ dataUrl: string; width: number; height: number } | null>;
  readClipboardPreview?: () => Promise<{ kind: "text" | "image" | "empty"; summary: string }>;
  getPetEnabled?: () => Promise<boolean>;
  setPetEnabled?: (enabled: boolean) => Promise<boolean>;
  setPetExpanded?: (expanded: boolean, width?: number, height?: number) => Promise<boolean>;
  startPetDrag?: () => Promise<boolean>;
  stopPetDrag?: () => Promise<{ moved: boolean }>;
  movePetBy?: (dx: number, dy: number) => Promise<boolean>;
  savePetPosition?: () => Promise<boolean>;
  pickPetSkin?: () => Promise<{ path: string; name: string } | null>;
  showMainWindow?: () => Promise<boolean>;
  quitApp?: () => Promise<boolean>;
  onPetSummon?: (callback: (payload?: { tab?: string }) => void) => () => void;
}

declare global {
  interface Window {
    dancoderDesktop?: DanCoderDesktopBridge;
  }
}
