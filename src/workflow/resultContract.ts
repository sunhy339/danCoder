import fs from "node:fs";
import path from "node:path";

export const WORKFLOW_RESULT_SCHEMA_VERSION = "dancoder/result/v0.1";

export type ContractOutcome = "completed" | "stuck" | "error";

/**
 * Coarse intervention categories inspired by TermCanvas Hydra / A2A task states.
 * Lets the workflow orchestrator pause and surface the exact blocker without parsing prose.
 */
export type ContractStuckReason =
  | "needs_clarification"
  | "needs_credentials"
  | "needs_context"
  | "blocked_technical";

export interface WorkflowNodeContractResult {
  schemaVersion: string;
  outcome: ContractOutcome;
  stuckReason?: ContractStuckReason;
  summary?: string;
}

const VALID_OUTCOMES = new Set<ContractOutcome>(["completed", "stuck", "error"]);
const VALID_STUCK_REASONS = new Set<ContractStuckReason>([
  "needs_clarification",
  "needs_credentials",
  "needs_context",
  "blocked_technical",
]);

export function parseContractResultObject(raw: unknown): WorkflowNodeContractResult | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const outcomeRaw = typeof rec.outcome === "string" ? rec.outcome.trim().toLowerCase() : "";
  if (!VALID_OUTCOMES.has(outcomeRaw as ContractOutcome)) return null;
  const outcome = outcomeRaw as ContractOutcome;

  const reasonRaw =
    typeof rec.stuck_reason === "string"
      ? rec.stuck_reason.trim()
      : typeof rec.stuckReason === "string"
        ? rec.stuckReason.trim()
        : undefined;
  let stuckReason: ContractStuckReason | undefined;
  if (outcome === "stuck" && reasonRaw && VALID_STUCK_REASONS.has(reasonRaw as ContractStuckReason)) {
    stuckReason = reasonRaw as ContractStuckReason;
  }

  const schemaVersion =
    typeof rec.schema_version === "string"
      ? rec.schema_version
      : typeof rec.schemaVersion === "string"
        ? rec.schemaVersion
        : WORKFLOW_RESULT_SCHEMA_VERSION;

  const summary = typeof rec.summary === "string" ? rec.summary.trim().slice(0, 600) : undefined;
  return { schemaVersion, outcome, stuckReason, summary };
}

/**
 * Extracts a structured machine-routing contract from either:
 * 1. Disk `result.json` inside the node's run artifact directory, or
 * 2. A trailing fenced JSON block containing `"outcome": "completed" | "stuck" | "error"`.
 */
export function extractNodeContractResult(
  outputText: string,
  nodeArtifactDir?: string,
): WorkflowNodeContractResult | null {
  if (nodeArtifactDir) {
    const filePath = path.join(nodeArtifactDir, "result.json");
    if (fs.existsSync(filePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
        const validated = parseContractResultObject(parsed);
        if (validated) return validated;
      } catch {
        // ignore invalid json on disk
      }
    }
  }

  const text = outputText ?? "";
  const matches = [...text.matchAll(/```json\s*([\s\S]*?)\s*```/gi)];
  for (let i = matches.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(matches[i][1]) as unknown;
      const validated = parseContractResultObject(parsed);
      if (validated) return validated;
    } catch {
      // keep scanning earlier blocks
    }
  }
  return null;
}
