import type { z } from "zod";

// ============================================================
// 1. Configuration & Runtime Modes
// ============================================================

export type PermissionMode = "default" | "auto-edit" | "plan" | "dontAsk" | "bypass";
export type SandboxMode = "local" | "os-sandbox" | "docker";
export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh" | "max";
export type RiskLevel = "safe" | "moderate" | "high";

export type HookEventName =
  | "SessionStart"
  | "UserPromptSubmit"
  | "PreToolUse"
  | "PostToolUse"
  | "PostToolUseFailure"
  | "PreCompact"
  | "PostCompact"
  | "SubagentStart"
  | "SubagentStop"
  | "Stop";

export interface HookCommandRule {
  event: HookEventName;
  matcher?: string; // regex or tool name, e.g. "run_shell|edit_file"
  command: string;
  timeoutMs?: number;
  /** When true on a session-scoped hook (e.g. from a Skill), automatically removes itself after its first execution. */
  once?: boolean;
  /** Optional origin label (e.g. "skill:sql-migrations") for traceability. */
  source?: string;
}

export interface McpServerConfig {
  name: string;
  /** Local Stdio MCP server command */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** Remote Streamable HTTP JSON-RPC MCP endpoint */
  url?: string;
  headers?: Record<string, string>;
  /** When true, server config is retained but skipped on connectAll(). */
  disabled?: boolean;
  timeoutMs?: number;
}

export interface PermissionRules {
  allow: string[];
  deny: string[];
}

export type ProviderProtocol = "openai" | "openai-responses" | "anthropic" | "gemini" | "azure-openai";
export type ImageGenProtocol = "openai-images" | "gemini" | "openai-chat";
export type ProxyMode = "system" | "direct" | "custom";

export interface ProviderProfile {
  name: string;
  protocol?: ProviderProtocol;
  baseUrl: string;
  apiKey?: string;
  defaultModel?: string;
  apiVersion?: string;
  imageGenEnabled?: boolean;
  imageGenProtocol?: ImageGenProtocol;
  imageGenModel?: string;
  imageGenBaseUrl?: string;
  imageGenApiKey?: string;
  proxyMode?: ProxyMode;
  proxyUrl?: string;
}

export interface LspServerConfig {
  languageId: string;
  extensions: string[];
  command: string;
  args?: string[];
}

export interface AcpAgentConfig {
  id: string;
  name: string;
  description?: string;
  /** Command to spawn the ACP server (omit for built-in "dancoder"). */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** How to respond to `session/request_permission` from this external ACP agent. */
  permissionPolicy?: "auto-allow" | "deny";
  timeoutMs?: number;
  disabled?: boolean;
}

export interface WebSearchConfig {
  tavilyApiKey?: string;
  braveApiKey?: string;
  searxngUrl?: string;
}

export interface DanCoderConfig {
  workspaceRoot: string;
  apiKey: string;
  baseUrl: string;
  protocol?: ProviderProtocol;
  apiVersion?: string;
  imageGenEnabled?: boolean;
  imageGenProtocol?: ImageGenProtocol;
  imageGenModel?: string;
  imageGenBaseUrl?: string;
  imageGenApiKey?: string;
  proxyMode?: ProxyMode;
  proxyUrl?: string;
  model: string;
  /** Optional low-latency model used for compaction summarization and read-only exploration subagents. */
  fastModel?: string;
  /** Optional fallback model used automatically when the primary model fails with 503/529/overloaded/model_not_available. */
  fallbackModel?: string;
  /** When true, runs an independent read-only Verifier audit before finishing multi-file code modifications. */
  autoVerify?: boolean;
  /** Optional dedicated model for independent VerifierGate audits (defaults to main model, never weak fastModel). */
  verifierModel?: string;
  /** Optional named ProviderProfile from `providers` used by VerifierGate for true cross-provider evaluation. */
  verifierProvider?: string;
  /** Optional project-level deterministic verification commands (e.g. ["mvn -q test"], ["npm test"]). */
  verifyCommands?: string[];
  /** Optional extra read-only reference directories outside workspaceRoot (aligned with --add-dir). */
  additionalDirs?: string[];
  /** Optional per-model USD/1M token pricing overrides; local endpoints default to $0. */
  modelPricingOverrides?: Record<string, { inputPerMillion: number; cachedInputPerMillion?: number; outputPerMillion: number }>;
  /** Optional subagent guard thresholds (default 600k tokens, 60s stall, max 80 steps). */
  subagentTokenBudget?: number;
  subagentStallWarnSec?: number;
  subagentMaxSteps?: number;
  /** Idle watchdog timeout (ms) for LLM SSE streaming before aborting hung connections (default 90000). */
  streamIdleTimeoutMs?: number;
  /** Max simultaneously running subagents (default 4). */
  maxConcurrentSubagents?: number;
  /** Optional custom shell binary path for run_shell (e.g. Git Bash on Windows). */
  customShellPath?: string;
  /** Assistant response verbosity style. */
  outputStyle?: "default" | "concise" | "detailed";
  /** Auto-prune saved sessions older than N days (0 = keep forever). */
  sessionRetentionDays?: number;
  reasoningEffort: ReasoningEffort;
  permissionMode: PermissionMode;
  sandboxMode: SandboxMode;
  dockerImage: string;
  maxContextTokens: number;
  /** Per-model context window overrides (modelId -> max tokens). Takes precedence over global maxContextTokens. */
  modelContextLimits?: Record<string, number>;
  /** Optional target output-token budget per turn with diminishing-returns stop guard (0/unset = disabled). */
  turnTokenBudget?: number;
  /** Optional per-session USD spend guardrail (0/unset = unlimited). Triggers ask_continue when reached. */
  maxSessionCostUsd?: number;
  compactThresholdRatio: number;
  maxStepsPerTurn: number;
  toolOutputMaxLines: number;
  toolOutputMaxBytes: number;
  toolTimeoutMs: number;
  hooks: HookCommandRule[];
  mcpServers: McpServerConfig[];
  lspServers?: LspServerConfig[];
  acpAgents?: AcpAgentConfig[];
  webSearch?: WebSearchConfig;
  disabledPlugins?: string[];
  pluginConfigs?: Record<string, Record<string, unknown>>;
  permissions: PermissionRules;
  providers: ProviderProfile[];
  sessionsDir: string;
}

// ============================================================
// 2. Entry Input & Queue Contract (entry_input -> core_transform)
// ============================================================

export type InputKind = "prompt" | "steer" | "command" | "interrupt";

export interface FileAttachment {
  path: string;
  content: string;
  truncated?: boolean;
}

export interface ImageAttachment {
  path: string;
  mimeType: string;
  dataUrl: string;
}

export interface InputEnvelope {
  id: string;
  kind: InputKind;
  content: string;
  attachments: FileAttachment[];
  images?: ImageAttachment[];
  sessionId: string;
  timestamp: number;
}

// ============================================================
// 3. Messages, Session JSONL & Context Contracts
// ============================================================

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  rawArguments?: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  images?: ImageAttachment[];
  thinking?: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  truncatedRef?: string;
  durationMs?: number;
  diff?: string;
  turnId?: string;
  timestamp?: number;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens?: number;
}

export type SessionRecord =
  | {
      type: "meta";
      sessionId: string;
      workspaceRoot: string;
      model: string;
      createdAt: number;
    }
  | {
      type: "message";
      step: number;
      message: ChatMessage;
      usage?: TokenUsage;
      timestamp: number;
    }
  | {
      type: "summary_anchor";
      summary: string;
      compactedUpToIndex: number;
      timestamp: number;
    }
  | {
      type: "notice";
      text: string;
      isError?: boolean;
      timestamp: number;
    }
  | {
      type: "verification";
      turnId: string;
      state: VerificationState;
      evidence: VerificationEvidence[];
      editEpoch?: number;
      timestamp: number;
    };

// core_transform_perceive -> core_transform_decide
export interface LLMToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LLMRequestPayload {
  model: string;
  reasoningEffort?: ReasoningEffort;
  promptCacheKey?: string;
  stablePrefix: string; // immutable system prompt + AGENTS.md for Prompt Caching
  messages: ChatMessage[];
  tools: LLMToolSchema[];
  abortSignal?: AbortSignal;
}

// core_transform_decide streaming & output
export type StreamChunk =
  | { type: "thinking_delta"; delta: string }
  | { type: "text_delta"; delta: string }
  | { type: "tool_call_delta"; index: number; id?: string; name?: string; argumentsDelta?: string }
  | { type: "tool_call_done"; index: number }
  | { type: "usage"; usage: TokenUsage }
  | { type: "done"; finishReason: string };

export interface AssistantStepResult {
  text: string;
  thinking: string;
  toolCalls: ToolCall[];
  usage: TokenUsage;
  finishReason: string;
  aborted: boolean;
}

export interface LoopFeedback {
  kind: "reflect_hint" | "tool_results" | "aborted_synth_results" | "compacted";
  message?: string;
  toolResults?: ToolResult[];
}

export interface LLMProvider {
  readonly name: string;
  stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk>;
  listModels?(): Promise<string[]>;
}

// ============================================================
// 4. Tool Pipeline Contracts (core_transform <-> tool_pipeline)
// ============================================================

export interface ToolContext {
  workspaceRoot: string;
  additionalDirs?: string[];
  sessionId: string;
  abortSignal?: AbortSignal;
  sandbox: SandboxBackend;
  onOutput?: (chunk: string) => void;
}

export interface ToolExecutionResult {
  output: string;
  isError?: boolean;
  diff?: string;
  exitCode?: number;
  timedOut?: boolean;
  /** Optional multimodal images produced by the tool (e.g. screenshots), hoisted after tool_results for vision models. */
  images?: ImageAttachment[];
}

export interface ToolDefinition<TArgs extends Record<string, unknown> = Record<string, unknown>> {
  name: string;
  /** Optional legacy/compatibility aliases resolved when primary name lookup misses. */
  aliases?: string[];
  description: string;
  schema: z.ZodType<TArgs>;
  jsonSchema: Record<string, unknown>;
  readOnly: boolean;
  riskLevel: RiskLevel;
  deferred?: boolean;
  execute(args: TArgs, ctx: ToolContext): Promise<ToolExecutionResult>;
}

export interface ToolCallBatch {
  turnId: string;
  step: number;
  calls: ToolCall[];
  abortSignal?: AbortSignal;
}

export interface AuthorizedToolTask {
  call: ToolCall;
  tool: ToolDefinition;
  validatedArgs: Record<string, unknown>;
  riskLevel: RiskLevel;
  abortSignal?: AbortSignal;
}

export interface RawToolOutcome {
  callId: string;
  toolName: string;
  stdout: string;
  stderr: string;
  exitCode: number;
  diff?: string;
  durationMs: number;
  isError: boolean;
}

export interface ToolResult {
  callId: string;
  toolName: string;
  content: string;
  isError: boolean;
  exitCode?: number;
  timedOut?: boolean;
  truncatedRef?: string;
  diff?: string;
  durationMs: number;
  images?: ImageAttachment[];
}

export interface ToolResultBatch {
  turnId: string;
  step: number;
  results: ToolResult[];
}

export interface SandboxExecOptions {
  cwd: string;
  timeoutMs: number;
  abortSignal?: AbortSignal;
  onOutput?: (chunk: string) => void;
}

export interface SandboxExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
}

export interface SandboxBackend {
  readonly mode: SandboxMode;
  exec(command: string, options: SandboxExecOptions): Promise<SandboxExecResult>;
  dispose?(): void;
}

// ============================================================
// 5. Approval & Event Stream Contracts (tool_pipeline <-> final_output)
// ============================================================

export interface ApprovalRequest {
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
  riskLevel: RiskLevel;
  summary: string;
  scopeRule: string;
}

export type ApprovalDecisionSource =
  | "catastrophic"
  | "static_deny"
  | "plan_mode"
  | "dont_ask"
  | "bypass"
  | "hook_allow"
  | "auto_edit"
  | "allow_rule"
  | "read_only"
  | "user"
  | "im_relay";

export interface ApprovalDecision {
  callId: string;
  decision: "allow" | "allow_session" | "allow_always" | "deny";
  reason?: string;
  /** Traceable source of the permission decision (policy rule, mode, hook, user UI, or IM relay). */
  decisionSource?: ApprovalDecisionSource;
  /** Optional guidance note provided by the user when approving a tool call. */
  feedback?: string;
  /** True when the user explicitly rejected an interactive approval prompt (vs static policy deny). */
  userRejected?: boolean;
}

export interface UserQuestionOption {
  label: string;
  description?: string;
}

export interface UserQuestionRequest {
  question: string;
  options: UserQuestionOption[];
  multiSelect?: boolean;
}

export interface UserQuestionAnswer {
  selected: string[];
  customText?: string;
  cancelled?: boolean;
}

export interface ContinueDecision {
  continueRunning: boolean;
  extraSteps?: number;
}

export interface PlanApprovalDecision {
  decision: "approve_auto_edit" | "approve_default" | "keep_planning";
  feedback?: string;
}

export type PlanStepStatus = "pending" | "in_progress" | "done" | "failed";

export interface PlanStep {
  id: string;
  title: string;
  description?: string;
  status: PlanStepStatus;
  blockedBy?: string[];
}

export interface PlanState {
  goal: string;
  steps: PlanStep[];
  planFilePath: string;
  updatedAt: number;
}

import type { VerificationEvidence, VerificationState } from "./verificationTypes.js";
export type {
  CommandDecision,
  CommandExecutionRequest,
  CommandExecutionResult,
  CommandSource,
  VerificationEvidence,
  VerificationEvidenceKind,
  VerificationGateResult,
  VerificationState,
} from "./verificationTypes.js";

export type AgentEvent =
  | { type: "turn_start"; turnId: string; userText: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "text_delta"; delta: string }
  | {
      type: "stream_reset";
      reason: "model_fallback" | "reactive_compact" | "media_strip" | "empty_retry" | "stream_retry";
      /** Speculative early-started tool call IDs discarded along with the failed stream. */
      discardedCallIds?: string[];
    }
  | { type: "tool_start"; callId: string; toolName: string; args: Record<string, unknown> }
  | { type: "tool_output_delta"; callId: string; toolName: string; chunk: string }
  | {
      type: "tool_end";
      callId: string;
      toolName: string;
      isError: boolean;
      summary: string;
      output?: string;
      durationMs: number;
      truncatedRef?: string;
      diff?: string;
      images?: string[];
    }
  | { type: "ask_approval"; request: ApprovalRequest; resolve: (decision: ApprovalDecision) => void }
  | {
      type: "ask_continue";
      reason: string;
      step: number;
      resolve: (decision: ContinueDecision) => void;
    }
  | {
      type: "status_update";
      state: "idle" | "thinking" | "tool_running" | "waiting_approval" | "compacting";
      step: number;
      queueLength: number;
      usage: TokenUsage;
      contextTokens: number;
      maxContextTokens: number;
  /** Per-model context window overrides (modelId -> max tokens). Takes precedence over global maxContextTokens. */
  modelContextLimits?: Record<string, number>;
    }
  | {
      type: "ask_plan_approval";
      plan: PlanState;
      resolve: (decision: PlanApprovalDecision) => void;
    }
  | {
      type: "ask_user_question";
      request: UserQuestionRequest;
      resolve: (answer: UserQuestionAnswer) => void;
    }
  | { type: "plan_update"; plan: PlanState | null }
  | { type: "prompt_suggestion"; suggestion: string | null; sessionId: string }
  | { type: "session_title_updated"; sessionId: string; title: string }
  | { type: "system_notice"; level: "info" | "warn" | "error"; message: string }
  | { type: "step_usage"; usage: TokenUsage; cumulative: TokenUsage }
  | {
      type: "turn_end";
      turnId: string;
      finalText: string;
      usage: TokenUsage;
      aborted: boolean;
      verificationState?: VerificationState;
      verificationEvidence?: VerificationEvidence[];
      verificationEditEpoch?: number;
    }
  | { type: "error"; message: string; recoverable: boolean }
  | { type: "workflow_progress"; event: Record<string, unknown> }
  | {
      type: "goal_progress";
      goalId: string;
      goal: string;
      status: "running" | "verifying" | "reviewing" | "pausing" | "paused" | "completed" | "failed" | "stopped";
      iteration: number;
      maxIterations: number;
      costUsd: number;
      budgetUsd?: number;
      verifyCommand?: string;
      lastSummary?: string;
    };

export type EventListener = (event: AgentEvent) => void;
