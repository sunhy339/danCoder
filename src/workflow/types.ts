import type { AcpAgentConfig, ImageAttachment } from "../contracts/types.js";
import type { PermissionGate } from "../tools/permissionGate.js";

export interface AcpAgentStatus extends AcpAgentConfig {
  builtin: boolean;
  available: boolean;
  active: boolean;
}

export type AcpWorkflowNodeKind =
  | "start"
  | "agent"
  | "shell"
  | "approval"
  | "condition"
  | "loop"
  | "merge"
  | "end"
  | "tool"
  | "review"
  | "iteration"
  | "image_gen"
  | "http"
  | "subworkflow";

export type AcpNodePermissionMode = "chat" | "readonly" | "workspace-write" | "auto";

export interface AcpStartInputField {
  key: string;
  label: string;
  type: "text" | "textarea" | "select" | "boolean" | "file";
  defaultValue?: string;
  options?: string[];
  placeholder?: string;
}

export interface AcpWorkflowNode {
  id: string;
  name: string;
  /** Node execution type (default: "agent"). */
  kind?: AcpWorkflowNodeKind;
  /** Target harness id: "dancoder" | "claude-code" | "codex" | "gemini" | "antigravity" | custom ACP id */
  agent: string;
  /** Optional fallback harness id automatically used when primary agent fails (e.g. unauthenticated or unavailable). */
  fallbackAgent?: string;
  promptTemplate: string;
  dependsOn?: string[];
  /** Optional branch port mapping from upstream condition nodes: { [upstreamId]: "true" | "false" }. */
  dependsOnBranches?: Record<string, "true" | "false">;
  continueOnError?: boolean;
  timeoutMs?: number;
  /** Automatic retries on failure (0..3). */
  retries?: number;
  /** Optional max ReAct tool-use steps for built-in DanCoder agent nodes (default 24 for write, 12 for readonly). */
  maxSteps?: number;
  /** Optional relative/absolute working directory override. */
  cwd?: string;
  /** When true, runs this node inside an isolated Git worktree branch to prevent parallel write conflicts. */
  isolateWorktree?: boolean;
  /** Execution permission hint for agent nodes. */
  permissionMode?: AcpNodePermissionMode;
  /** Structured input schema when kind === "start". */
  inputSchema?: AcpStartInputField[];
  /** Shell command when kind === "shell". Supports {{goal}}, {{input.<key>}}, {{node.<id>.output}}. */
  shellCommand?: string;
  /** Human approval prompt when kind === "approval". */
  approvalPrompt?: string;
  /** Optional explicit context variable reference (e.g. "{{node.design.text}}" or "{{node.code.git_diff}}"). */
  contextVariable?: string;
  /** Optional explicit variable reference for condition evaluation (default: "{{prev_output}}"). */
  conditionVariable?: string;
  /** Condition pattern when kind === "condition". */
  conditionPattern?: string;
  /** Condition match mode when kind === "condition" (default: "contains"). */
  conditionMode?:
    | "contains"
    | "not_contains"
    | "regex"
    | "non_empty"
    | "equals"
    | "not_equals"
    | "gt"
    | "lt"
    | "is_true"
    | "is_false";
  /** Loop self-healing settings when kind === "loop". */
  loopMaxIterations?: number;
  loopVerifyCommand?: string;
  loopStopPattern?: string;
  /** Parallel merge strategy when kind === "merge". */
  mergeStrategy?: "concat" | "first_success" | "json";
  /** End node output action when kind === "end". */
  outputFilePath?: string;
  /** Deterministic tool / MCP call settings when kind === "tool". */
  toolName?: string;
  toolArgsJson?: string;
  /** Adversarial code review settings when kind === "review". */
  reviewRef?: string;
  reviewStaged?: boolean;
  /** Batch Map/Iteration settings when kind === "iteration". */
  iterationSplit?: "lines" | "json_array" | "comma";
  iterationConcurrency?: number;
  iterationMaxItems?: number;
  /** Image generation settings when kind === "image_gen". */
  imageSize?: string;
  imageOutputPath?: string;
  /** Vision image attachment settings for kind === "agent" (default: enabled). */
  visionEnabled?: boolean;
  visionVariable?: string;
  /** Bounded cross-node loopback settings when kind === "condition". */
  loopbackTargetNodeId?: string;
  loopbackBranch?: "true" | "false";
  loopbackMaxRounds?: number;
  /** Lightweight HTTP / Webhook request settings when kind === "http". */
  httpMethod?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  httpUrl?: string;
  httpHeadersJson?: string;
  httpBodyTemplate?: string;
  httpAllowLocal?: boolean;
  /** Sub-workflow template id when kind === "subworkflow". */
  subWorkflowId?: string;
  /** Optional provider name override when agent === "dancoder". */
  provider?: string;
  /** Optional model name override when agent === "dancoder". */
  model?: string;
  /** Optional persisted canvas coordinates for the visual DAG editor. */
  position?: { x: number; y: number };
}

export interface AcpWorkflowDefinition {
  id: string;
  name: string;
  description?: string;
  nodes: AcpWorkflowNode[];
  builtin?: boolean;
}

export interface AcpNodeRunResult {
  nodeId: string;
  name: string;
  agent: string;
  status: "done" | "error" | "skipped";
  output: string;
  /** Rendered input / prompt / command actually received by this node (truncated to 8KB for UI inspection). */
  renderedInput?: string;
  /** Real-time step-by-step progress log lines emitted while this node ran. */
  progressLogs?: string[];
  /** Typed structured output fields produced by this node (e.g. text, changed_files, git_diff, exit_code, passed). */
  outputs?: Record<string, unknown>;
  /** Optional workspace-relative file path written by an End node. */
  outputFilePath?: string;
  error?: string;
  durationMs: number;
  sessionId?: string;
  /** Evaluated branch for kind === "condition" ("true" | "false"). */
  branchResult?: "true" | "false";
  /** Actual iterations executed for kind === "loop" or "iteration". */
  iterations?: number;
  /** True when output was reused from a pinned/cached value (Resume / Pin Data). */
  pinned?: boolean;
  /** Isolated git worktree path & branch when worktree isolation was active for this node. */
  worktreePath?: string;
  worktreeBranch?: string;
  /** Hydra-style machine routing outcome ("completed" | "stuck" | "error"). */
  contractOutcome?: "completed" | "stuck" | "error";
  stuckReason?: "needs_clarification" | "needs_credentials" | "needs_context" | "blocked_technical";
  /** Per-node LLM token & latency telemetry. */
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    cachedTokens?: number;
  };
  costUsd?: number;
  steps?: number;
  toolCalls?: number;
  toolErrors?: number;
  model?: string;
  provider?: string;
  ttftMs?: number;
}

export interface AcpPipelineRunReport {
  resumeFingerprint?: { version: 1; context: string; nodes: Record<string, string> };
  runId: string;
  workflowId?: string;
  workflowName: string;
  goal: string;
  /** Snapshot of structured Start-node inputs used for this run (enables one-click reproduction). */
  inputs?: Record<string, string>;
  /** Final deliverable output (from the End node or the last completed node). */
  finalOutput?: string;
  createdAt: number;
  durationMs: number;
  ok: boolean;
  /** True while intermediate waves are still executing (incremental checkpoint persisted to disk). */
  inProgress?: boolean;
  /** Aggregated token usage & estimated USD cost across all nodes in this pipeline run. */
  totalUsage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    cachedTokens: number;
  };
  totalCostUsd?: number;
  nodes: AcpNodeRunResult[];
}

export type AcpPipelineProgressEvent =
  | { type: "pipeline_start"; runId: string; workflowId?: string; workflowName: string; totalNodes: number }
  | { type: "node_start"; nodeId: string; name: string; agent: string }
  | { type: "node_progress"; nodeId: string; message: string; iteration?: number; maxIterations?: number }
  | { type: "node_waiting_approval"; runId: string; nodeId: string; name: string; prompt: string; upstreamPreview: string }
  | { type: "node_done"; result: AcpNodeRunResult }
  | { type: "node_error"; result: AcpNodeRunResult }
  | { type: "node_skipped"; result: AcpNodeRunResult }
  | { type: "pipeline_done"; report: AcpPipelineRunReport };

export type LocalDanCoderRunner = (
  prompt: string,
  abortSignal?: AbortSignal,
  opts?: {
    provider?: string;
    model?: string;
    cwd?: string;
    permissionMode?: AcpNodePermissionMode;
    maxSteps?: number;
    images?: ImageAttachment[];
    onProgress?: (message: string) => void;
  },
) => Promise<{
  text: string;
  sessionId?: string;
  aborted?: boolean;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    cachedTokens?: number;
  };
  steps?: number;
  toolCalls?: number;
  toolErrors?: number;
  model?: string;
  provider?: string;
  ttftMs?: number;
}>;

export type LocalToolRunner = (
  toolName: string,
  args: Record<string, unknown>,
  abortSignal?: AbortSignal,
) => Promise<{ ok: boolean; output: string }>;

export type LocalReviewRunner = (opts: {
  ref?: string;
  staged?: boolean;
  abortSignal?: AbortSignal;
}) => Promise<{ ok: boolean; markdown: string }>;

export interface AcpProviderCredentials {
  name: string;
  apiKey: string;
  baseUrl: string;
  defaultModel?: string;
  protocol?: string;
}

export interface AcpHarnessHooks {
  runTool?: LocalToolRunner;
  runReview?: LocalReviewRunner;
  resolveProviderCredentials?: (providerName?: string) => AcpProviderCredentials | null;
  getPermissionGate?: () => PermissionGate | undefined;
  onProgressBroadcast?: (ev: AcpPipelineProgressEvent) => void;
}

export interface WorkflowErrorClassification {
  retryable: boolean;
  category: "auth" | "config" | "timeout" | "rate_limit" | "network" | "unknown";
  hint: string;
}
