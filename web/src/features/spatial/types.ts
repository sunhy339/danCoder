export type SpatialWindowKind = "agent" | "terminal" | "note";
export type SpatialWindowTab = "chat" | "terminal" | "diff";
export type SpatialRunStatus = "idle" | "running" | "done" | "stuck" | "error";

export interface SpatialMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  at: number;
  durationMs?: number;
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
  position: { x: number; y: number };
}

export interface SpatialAgentNodeData extends Record<string, unknown> {
  window: SpatialWindowState;
  agentOptions: Array<{ value: string; label: string; dotClass?: string }>;
  upstreamTitles: string[];
  downstreamCount: number;
  onUpdateWindow: (id: string, patch: Partial<SpatialWindowState>) => void;
  onRunPrompt: (id: string, prompt: string) => void;
  onHandoffToDownstream: (sourceId: string) => void;
  onSpawnRaceSibling: (sourceId: string) => void;
  onDeleteWindow: (id: string) => void;
}
