export type SpatialWindowKind = "agent" | "terminal" | "note";
export type SpatialWindowTab = "chat" | "terminal" | "diff";
export type SpatialRunStatus = "idle" | "running" | "done" | "stuck" | "error" | "cancelled";
export type SpatialJoinPolicy = "ALL" | "ANY";
export type SpatialEdgeKind = "context" | "dependency";

export interface SpatialResultRecord {
  sourceNodeId: string;
  sourceTitle: string;
  runId: string;
  attempt: number;
  status: "done" | "stuck" | "error" | "cancelled";
  resultVersion: number;
  output: string;
  producedAt: number;
}

export interface SpatialToolStepView {
  callId: string;
  toolName: string;
  target?: string;
  status: "running" | "done" | "error";
  durationMs?: number;
  outputPreview?: string;
}

export interface SpatialMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  at: number;
  durationMs?: number;
  toolLogs?: string[];
  toolSteps?: SpatialToolStepView[];
  reasoning?: string;
}

export interface SpatialWindowState {
  id: string;
  kind: SpatialWindowKind;
  title: string;
  agent: string;
  isolateWorktree: boolean;
  worktreePath?: string;
  worktreeBranch?: string;
  changedFilesCount?: number;
  status: SpatialRunStatus;
  stuckReason?: string;
  activeTab: SpatialWindowTab;
  messages: SpatialMessage[];
  /** Shared PRD / context body when kind === "note". */
  noteContent?: string;
  lastOutput?: string;
  errorText?: string;
  /** P1-6: Fan-in convergence policy for multi-upstream dependencies (default: "ALL"). */
  joinPolicy?: SpatialJoinPolicy;
  /** P1-6: Current active run ID & monotonic attempt counter. */
  currentRunId?: string;
  attemptCount?: number;
  /** P1-6: Versioned output provenance for this window. */
  lastResult?: SpatialResultRecord;
  /** P1-6: Exact upstream result snapshots consumed by this window's latest run. */
  consumedInputs?: SpatialResultRecord[];
  /** P1-6: Marked true whenever an upstream window is re-run; cleared when this window runs fresh. */
  stale?: boolean;
  staleReason?: string;
  /** P1-6: Dedup signature of the last convergence snapshot that triggered this window. */
  lastTriggeredSignature?: string;
  /** P1-6: Default prompt used when auto-triggered via dependency convergence. */
  autoRunPrompt?: string;
  acceptance?: { mode: 'exact' | 'json'; value: string; retry: boolean };
  /** Phase 3: Latest run token usage, estimated USD cost, and TTFT telemetry. */
  lastUsage?: { promptTokens: number; completionTokens: number; totalTokens: number; cachedTokens?: number };
  lastCostUsd?: number;
  lastTtftMs?: number;
  /** Live streaming tool-call & thinking progress lines while status === "running". */
  liveToolLogs?: string[];
  liveToolSteps?: SpatialToolStepView[];
  liveStreamingText?: string;
  liveReasoning?: string;
  position: { x: number; y: number };
}

export interface SpatialConvergenceBadge {
  policy: SpatialJoinPolicy;
  ready: boolean;
  blocked: boolean;
  satisfiedCount: number;
  totalRequired: number;
  hasDependencyEdges: boolean;
  reason: string;
}

export interface SpatialAgentNodeData extends Record<string, unknown> {
  window: SpatialWindowState;
  agentOptions: Array<{ value: string; label: string; dotClass?: string }>;
  upstreamTitles: string[];
  downstreamCount: number;
  convergence?: SpatialConvergenceBadge;
  onUpdateWindow: (id: string, patch: Partial<SpatialWindowState>) => void;
  onRunPrompt: (id: string, prompt: string) => void;
  onCancelRun: (id: string) => void;
  onHandoffToDownstream: (sourceId: string) => void;
  onSpawnRaceSibling: (sourceId: string) => void;
  onDeleteWindow: (id: string) => void;
}
