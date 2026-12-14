import type { NodePermissionMode, WorkflowNodeKind } from "../../lib/workflowPresets";
import type { ToolOptionWithSchema } from "../../components/ui/ToolArgsFormEditor";

export interface AcpAgentStatus {
  id: string;
  name: string;
  description?: string;
  command?: string;
  args?: string[];
  builtin: boolean;
  available: boolean;
  active: boolean;
}

export interface AcpModelOption {
  providerId: string;
  providerName: string;
  model: string;
}

export type AcpToolOption = ToolOptionWithSchema;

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
  kind?: WorkflowNodeKind;
  agent: string;
  fallbackAgent?: string;
  provider?: string;
  model?: string;
  promptTemplate: string;
  dependsOn?: string[];
  dependsOnBranches?: Record<string, "true" | "false">;
  continueOnError?: boolean;
  timeoutMs?: number;
  retries?: number;
  cwd?: string;
  isolateWorktree?: boolean;
  permissionMode?: NodePermissionMode;
  inputSchema?: AcpStartInputField[];
  shellCommand?: string;
  approvalPrompt?: string;
  contextVariable?: string;
  conditionVariable?: string;
  conditionPattern?: string;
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
  loopMaxIterations?: number;
  loopVerifyCommand?: string;
  loopStopPattern?: string;
  mergeStrategy?: "concat" | "first_success" | "json";
  outputFilePath?: string;
  toolName?: string;
  toolArgsJson?: string;
  reviewRef?: string;
  reviewStaged?: boolean;
  iterationSplit?: "lines" | "json_array" | "comma";
  iterationConcurrency?: number;
  iterationMaxItems?: number;
  imageSize?: string;
  imageOutputPath?: string;
  visionEnabled?: boolean;
  visionVariable?: string;
  loopbackTargetNodeId?: string;
  loopbackBranch?: "true" | "false";
  loopbackMaxRounds?: number;
  httpMethod?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  httpUrl?: string;
  httpHeadersJson?: string;
  httpBodyTemplate?: string;
  httpAllowLocal?: boolean;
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
  renderedInput?: string;
  progressLogs?: string[];
  outputs?: Record<string, unknown>;
  outputFilePath?: string;
  error?: string;
  durationMs: number;
  branchResult?: "true" | "false";
  iterations?: number;
  pinned?: boolean;
  worktreePath?: string;
  worktreeBranch?: string;
  contractOutcome?: "completed" | "stuck" | "error";
  stuckReason?: string;
}

export interface AcpPipelineRunReport {
  runId: string;
  workflowId?: string;
  workflowName: string;
  goal: string;
  inputs?: Record<string, string>;
  finalOutput?: string;
  createdAt?: number;
  durationMs: number;
  ok: boolean;
  inProgress?: boolean;
  nodes: AcpNodeRunResult[];
}

export interface AcpWorkflowStudioProps {
  workspaceRoot?: string;
  initialWorkflowId?: string;
  onConsumedInitialWorkflow?: () => void;
  onSendToChat?: (text: string) => void;
}

export interface PendingApprovalState {
  runId: string;
  nodeId: string;
  name: string;
  prompt: string;
  upstreamPreview: string;
}

export interface WorkspaceHints {
  workspaceRoot: string;
  scripts: Array<{ label: string; command: string }>;
  dirs: string[];
}

export type LiveNodeState = "idle" | "running" | "waiting_approval" | "done" | "error" | "skipped";

export interface AcpFlowNodeData extends Record<string, unknown> {
  nodeId: string;
  name: string;
  kind: WorkflowNodeKind;
  agent: string;
  modelLabel?: string;
  available: boolean;
  liveState: LiveNodeState;
  liveProgressText?: string;
  branchResult?: "true" | "false";
  durationMs?: number;
  previewText: string;
  ioBinding?: { label: string; token: string };
  permissionMode?: NodePermissionMode;
  retries?: number;
  output?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  contractOutcome?: "completed" | "stuck" | "error";
  stuckReason?: string;
  isPinned?: boolean;
  onQuickAddChild: (parentId: string, kind: WorkflowNodeKind) => void;
  onQuickAddParallel: (siblingId: string) => void;
  onQuickResumeFrom: (nodeId: string) => void;
  onQuickTest: (nodeId: string) => void;
  onQuickDuplicate: (nodeId: string) => void;
  onQuickDelete: (nodeId: string) => void;
}

export interface DeletableEdgeData extends Record<string, unknown> {
  branchLabel?: string;
  edgeKind?: "context" | "dependency";
  onToggleEdgeKind?: (edgeId: string) => void;
  onDeleteEdge: (source: string, target: string) => void;
}
