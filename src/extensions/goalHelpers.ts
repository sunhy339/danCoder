import { resolveWorkspaceVerifyCommands } from "../core/verificationGates.js";

export type GoalStatus = "running" | "paused" | "completed" | "failed" | "stopped";
export type GoalPhase = "running" | "verifying" | "reviewing" | "pausing" | "paused" | "completed" | "failed" | "stopped";

export interface GoalIterationLog {
  iteration: number;
  startedAt: number;
  finishedAt: number;
  summary: string;
  agentDeclaredDone: boolean;
  verifyPassed?: boolean;
  verifyOutput?: string;
  verifierPassed?: boolean;
  verifierFeedback?: string;
  failureSignature?: string;
  costDeltaUsd: number;
}

export interface GoalRecord {
  id: string;
  goal: string;
  status: GoalStatus;
  createdAt: number;
  updatedAt: number;
  iteration: number;
  maxIterations: number;
  verifyCommand?: string;
  autoDetectedVerify?: boolean;
  budgetUsd?: number;
  totalCostUsd: number;
  lastError?: string;
  history: GoalIterationLog[];
}

export interface ActiveGoalSnapshot {
  goalId: string;
  goal: string;
  status: GoalPhase;
  iteration: number;
  maxIterations: number;
  costUsd: number;
  budgetUsd?: number;
  verifyCommand?: string;
  lastSummary?: string;
}

export interface ParsedGoalArgs {
  subcommand: "start" | "status" | "pause" | "stop" | "resume" | "list" | "help";
  goalText: string;
  targetId?: string;
  verifyCommand?: string;
  maxIterations: number;
  budgetUsd?: number;
}

/**
 * Auto-detect a deterministic project verification command when the user did not pass --verify.
 * Prioritizes project-configured `verifyCommands`, then delegates to the unified polyglot manifest resolver.
 */
export function detectWorkspaceVerifyCommand(
  workspaceRoot: string,
  configuredVerifyCommands?: string[],
): string | undefined {
  const resolved = resolveWorkspaceVerifyCommands(workspaceRoot, configuredVerifyCommands, {
    includeBuildWithTest: true,
  });
  if (resolved.commands.length === 0) return undefined;
  if (resolved.commands.length === 1) return resolved.commands[0];
  return process.platform === "win32"
    ? resolved.commands.join("; if ($LASTEXITCODE -eq 0) { ") + " }".repeat(resolved.commands.length - 1)
    : resolved.commands.join(" && ");
}

export function parseGoalCommandArgs(raw: string): ParsedGoalArgs {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { subcommand: "status", goalText: "", maxIterations: 10 };
  }

  const lower = trimmed.toLowerCase();
  if (lower === "status") return { subcommand: "status", goalText: "", maxIterations: 10 };
  if (lower === "pause") return { subcommand: "pause", goalText: "", maxIterations: 10 };
  if (lower === "stop" || lower === "cancel") return { subcommand: "stop", goalText: "", maxIterations: 10 };
  if (lower === "list" || lower === "ls") return { subcommand: "list", goalText: "", maxIterations: 10 };
  if (lower === "help" || lower === "-h" || lower === "--help") {
    return { subcommand: "help", goalText: "", maxIterations: 10 };
  }
  if (lower === "resume" || lower.startsWith("resume ")) {
    return {
      subcommand: "resume",
      goalText: "",
      targetId: trimmed.slice("resume".length).trim() || undefined,
      maxIterations: 10,
    };
  }

  let remaining = trimmed;
  let verifyCommand: string | undefined;
  let maxIterations = 10;
  let budgetUsd: number | undefined;

  const verifyQuoted = /--verify\s+(?:"([^"]+)"|'([^']+)')/i.exec(remaining);
  if (verifyQuoted) {
    verifyCommand = (verifyQuoted[1] ?? verifyQuoted[2] ?? "").trim();
    remaining = remaining.replace(verifyQuoted[0], " ").trim();
  } else {
    const verifyBare = /--verify\s+(\S+)/i.exec(remaining);
    if (verifyBare) {
      verifyCommand = verifyBare[1].trim();
      remaining = remaining.replace(verifyBare[0], " ").trim();
    }
  }

  const maxIterMatch = /--max-iter(?:ations)?\s+(\d+)/i.exec(remaining);
  if (maxIterMatch) {
    maxIterations = Math.max(1, Math.min(50, Number(maxIterMatch[1]) || 10));
    remaining = remaining.replace(maxIterMatch[0], " ").trim();
  }

  const budgetMatch = /--budget\s+\$?(\d+(?:\.\d+)?)/i.exec(remaining);
  if (budgetMatch) {
    const parsed = Number(budgetMatch[1]);
    if (Number.isFinite(parsed) && parsed > 0) budgetUsd = parsed;
    remaining = remaining.replace(budgetMatch[0], " ").trim();
  }

  return {
    subcommand: "start",
    goalText: remaining.replace(/\s{2,}/g, " ").trim(),
    verifyCommand: verifyCommand || undefined,
    maxIterations,
    budgetUsd,
  };
}

/**
 * Normalizes shell verification output or verifier feedback into a stable failure signature
 * so repeated no-progress loops (same error across consecutive rounds) are detected reliably.
 */
export function normalizeGoalFailureSignature(
  kind: "verify" | "verifier",
  rawText?: string,
): string | undefined {
  const cleaned = (rawText ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^(Duration|Start at|Time):/i.test(l))
    .slice(0, 4)
    .join(" | ")
    .replace(/\b\d+(?:\.\d+)?m?s\b/gi, "<t>")
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}\S*/g, "<ts>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
  if (!cleaned) return undefined;
  return `${kind}:${cleaned}`;
}

/**
 * Counts how many trailing history entries share the exact same non-empty failureSignature.
 */
export function countConsecutiveSameFailures(history: readonly GoalIterationLog[]): number {
  if (history.length === 0) return 0;
  const lastSig = history[history.length - 1]?.failureSignature;
  if (!lastSig) return 0;
  let count = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i]?.failureSignature === lastSig) count += 1;
    else break;
  }
  return count;
}
