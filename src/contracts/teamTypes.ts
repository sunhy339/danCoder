/**
 * Shared contracts for Multi-Agent Team Workbench (aligned 1:1 with cc-haha / Claude Code Agent Teams).
 * Pure types only — Layer 0 (src/contracts/) must not import from other src/* layers.
 */

export type AgentTeamColor =
  | "red"
  | "blue"
  | "green"
  | "yellow"
  | "purple"
  | "orange"
  | "pink"
  | "cyan";

export const AGENT_TEAM_COLORS: readonly AgentTeamColor[] = [
  "blue",
  "purple",
  "green",
  "orange",
  "pink",
  "cyan",
  "yellow",
  "red",
] as const;

/**
 * Dual-axis member state (matches cc-haha):
 * - `status`: member's lifecycle status within the team run
 * - `activity`: whether the member is actively generating a turn right now
 */
export type TeamMemberLifecycleStatus = "running" | "idle" | "completed" | "error";
export type TeamMemberActivity = "active" | "idle" | "exited" | "stopped" | "unknown";

export interface TeamMemberSnapshot {
  agentId: string;
  name: string;
  role: string;
  status: TeamMemberLifecycleStatus;
  activity: TeamMemberActivity;
  currentTask?: string;
  lastStep?: string;
  lastError?: string;
  color: AgentTeamColor;
  avatarSeed: number;
  sessionId?: string;
  model?: string;
  provider?: string;
  branchName?: string;
  worktreeMerged?: boolean;
  readOnly?: boolean;
  tokens?: number;
  costUsd?: number;
  traceCount?: number;
  startedAt?: number;
  finishedAt?: number;
  canFollowUp?: boolean;
}

export interface TeamDetailSnapshot {
  name: string;
  title: string;
  description?: string;
  leadAgentId?: string;
  leadSessionId?: string;
  leadModel?: string;
  members: TeamMemberSnapshot[];
  createdAt: string;
}

export type TeamTaskStatus = "pending" | "in_progress" | "completed" | "blocked";

export interface TeamWorkbenchTask {
  id: string;
  subject: string;
  description?: string;
  owner?: string;
  status: TeamTaskStatus;
  blocks: string[];
  blockedBy: string[];
  note?: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface TeamWorkbenchMessage {
  id: string;
  from: string;
  to: string | "*";
  kind: "direct" | "broadcast" | "system";
  topic?: string;
  text: string;
  summary?: string;
  timestamp: string;
  color?: AgentTeamColor;
}

export type TeamWorkbenchSource = "live" | "archive" | "external-claude";

export interface TeamWorkbenchStats {
  totalMembers: number;
  activeMembers: number;
  totalTasks: number;
  completedTasks: number;
  inProgressTasks: number;
  failedMembers: number;
  totalTokens: number;
  totalCostUsd?: number;
  isRunning: boolean;
}

export interface TeamWorkbenchSnapshot {
  version: string;
  generatedAt: string;
  source: TeamWorkbenchSource;
  team: TeamDetailSnapshot;
  tasks: TeamWorkbenchTask[];
  messages: TeamWorkbenchMessage[];
  stats: TeamWorkbenchStats;
}

export interface TeamSummaryItem {
  name: string;
  title: string;
  source: TeamWorkbenchSource;
  memberCount: number;
  activeCount: number;
  completedTasks: number;
  totalTasks: number;
  isRunning: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TeamMemberTranscriptEntry {
  role: "user" | "assistant" | "tool" | "system";
  content: string;
  toolName?: string;
  timestamp?: string;
}

export interface TeamMemberTranscriptResponse {
  teamName: string;
  agentId: string;
  source: TeamWorkbenchSource;
  canFollowUp: boolean;
  status: TeamMemberLifecycleStatus;
  activity: TeamMemberActivity;
  branchName?: string;
  lastOutput?: string;
  trace: string[];
  messages: TeamMemberTranscriptEntry[];
}

export interface TeamTimelineFrame {
  index: number;
  at: string;
  elapsedSec: number;
  snapshot: TeamWorkbenchSnapshot;
}

export interface TeamWorkbenchTimelineResponse {
  teamName: string;
  source: TeamWorkbenchSource;
  frames: TeamTimelineFrame[];
}
