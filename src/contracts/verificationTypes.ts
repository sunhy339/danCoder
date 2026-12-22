/**
 * Shared contracts for Verification Gates, Evidence Accounting, and Unified Command Execution Policy.
 * Pure types only — Layer 0 (src/contracts/) must not import from other src/* layers.
 */

export type VerificationState =
  | "not_run"
  | "review_passed"
  | "empirical_passed"
  | "blocked"
  | "unavailable"
  | "malformed"
  | "aborted"
  | "reminder_exhausted";

export type VerificationEvidenceKind =
  | "command"
  | "browser_smoke"
  | "static_scan"
  | "model_review"
  | "none";

export interface VerificationEvidence {
  kind: VerificationEvidenceKind;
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

export interface VerificationGateResult {
  state: VerificationState;
  reviewPassed: boolean;
  empiricalPassed: boolean;
  summary: string;
  blockingIssues: string[];
  evidence: VerificationEvidence[];
}

export type CommandSource =
  | "builtin_tool"
  | "workflow"
  | "acp"
  | "verifier"
  | "internal_readonly";

export interface CommandExecutionRequest {
  command: string;
  cwd: string;
  source: CommandSource;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
  onOutput?: (chunk: string) => void;
  allowApproval?: boolean;
  sessionId?: string;
  callId?: string;
}

export type CommandDecision =
  | { decision: "allow"; source: string }
  | { decision: "deny"; source: string; reason: string }
  | { decision: "approval_required"; source: string; reason: string }
  | { decision: "catastrophic"; source: string; reason: string };

export interface CommandExecutionResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
  aborted: boolean;
  decision: CommandDecision;
}
