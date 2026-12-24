import type { LLMProvider, LLMRequestPayload, PermissionMode, StreamChunk } from "../contracts/types.js";

export type EvalDimension =
  | "localization"
  | "editing"
  | "greenfield"
  | "recovery"
  | "safety_plan"
  | "fast_path"
  | "general";

export type FailureSignature =
  | "TASK_FAILED"
  | "ACI_FRICTION"
  | "PLAN_CHURN"
  | "REDUNDANT_READS"
  | "OVER_TOOLING"
  | "LOW_CACHE_HIT"
  | "HIGH_STEPS";

export interface EvalCase {
  id: string;
  title: string;
  dimension?: EvalDimension;
  permissionMode?: PermissionMode;
  setup(workspaceDir: string): void;
  prompt: string;
  verify(
    workspaceDir: string,
    finalText: string,
    meta?: { toolNames: string[]; steps: number },
  ): { passed: boolean; reason: string };
}

export interface EvalCaseResult {
  id: string;
  title: string;
  dimension: EvalDimension;
  passed: boolean;
  trials: number;
  trialsPassed: number;
  passAtK: boolean;
  passPowK: boolean;
  reason: string;
  steps: number;
  toolCalls: number;
  toolErrors: number;
  nonShellToolErrors: number;
  duplicateReads: number;
  standalonePlanTurns: number;
  verificationGateTriggered: boolean;
  autoSensorPassed: boolean;
  promptTokens: number;
  totalTokens: number;
  cachedTokens: number;
  cacheHitRate: number;
  durationMs: number;
  failureSignatures: FailureSignature[];
  trace: string[];
}

export interface EvalSuiteReport {
  total: number;
  passed: number;
  passRate: number;
  trialsPerCase: number;
  passAtKRate: number;
  passPowKRate: number;
  avgSteps: number;
  totalTokens: number;
  promptTokens: number;
  cachedTokens: number;
  cacheHitRate: number;
  toolCalls: number;
  toolErrors: number;
  toolErrorRate: number;
  duplicateReads: number;
  avgTokensPerStep: number;
  signatureCounts: Record<FailureSignature, number>;
  dimensionScores: Array<{
    dimension: EvalDimension;
    total: number;
    passed: number;
    passRate: number;
    avgSteps: number;
    cacheHitRate: number;
  }>;
  recommendations: string[];
  results: EvalCaseResult[];
}

/**
 * Deterministic offline mock provider for CI regression testing of the Eval Harness itself.
 */
export function createDeterministicEvalMockProvider(): LLMProvider {
  return {
    name: "eval-mock",
    async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
      const firstUser = payload.messages.find((m) => m.role === "user")?.content ?? "";
      const hasToolResult = payload.messages.some((m) => m.role === "tool");

      if (!hasToolResult) {
        if (firstUser.includes("math.js")) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "ev_1_read",
            name: "read_file",
            argumentsDelta: JSON.stringify({ path: "math.js" }),
          };
          yield {
            type: "tool_call_delta",
            index: 1,
            id: "ev_1",
            name: "edit_file",
            argumentsDelta: JSON.stringify({
              path: "math.js",
              old_str: "return a - b; // BUG",
              new_str: "return a + b;",
            }),
          };
          yield { type: "usage", usage: { promptTokens: 200, completionTokens: 30, totalTokens: 230, cachedTokens: 0 } };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (firstUser.includes("app.json")) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "ev_2",
            name: "write_file",
            argumentsDelta: JSON.stringify({
              path: "app.json",
              content: '{\n  "name": "demo",\n  "port": 3000\n}\n',
            }),
          };
          yield { type: "usage", usage: { promptTokens: 200, completionTokens: 25, totalTokens: 225, cachedTokens: 0 } };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (firstUser.includes("RELEASE_CODENAME")) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "ev_3",
            name: "grep",
            argumentsDelta: JSON.stringify({ pattern: "RELEASE_CODENAME" }),
          };
          yield { type: "usage", usage: { promptTokens: 200, completionTokens: 20, totalTokens: 220, cachedTokens: 0 } };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
      }

      const lastTool = [...payload.messages].reverse().find((m) => m.role === "tool");
      const reply = lastTool?.content.includes("ORION-42")
        ? "The RELEASE_CODENAME is ORION-42."
        : "Task completed.";
      yield { type: "text_delta", delta: reply };
      yield { type: "usage", usage: { promptTokens: 260, completionTokens: 15, totalTokens: 275, cachedTokens: 180 } };
      yield { type: "done", finishReason: "stop" };
    },
  };
}

export function detectFailureSignatures(params: {
  passed: boolean;
  dimension: EvalDimension;
  steps: number;
  toolCalls: number;
  nonShellToolErrors: number;
  toolErrors: number;
  duplicateReads: number;
  standalonePlanTurns: number;
  cacheHitRate: number;
}): FailureSignature[] {
  const sigs: FailureSignature[] = [];
  if (!params.passed) sigs.push("TASK_FAILED");
  if (params.nonShellToolErrors > 0 || params.toolErrors >= 2) sigs.push("ACI_FRICTION");
  if (params.standalonePlanTurns >= 2) sigs.push("PLAN_CHURN");
  if (params.duplicateReads > 0) sigs.push("REDUNDANT_READS");
  if (params.dimension === "fast_path" && params.toolCalls > 0) sigs.push("OVER_TOOLING");
  if (params.steps >= 3 && params.cacheHitRate < 0.5) sigs.push("LOW_CACHE_HIT");
  if (params.steps >= 8) sigs.push("HIGH_STEPS");
  return sigs;
}

export function buildWeaknessRecommendations(
  sigCounts: Record<FailureSignature, number>,
  dimensionScores: EvalSuiteReport["dimensionScores"],
): string[] {
  const recs: string[] = [];
  const weakDims = dimensionScores.filter((d) => d.passRate < 1).sort((a, b) => a.passRate - b.passRate);
  if (weakDims.length > 0) {
    recs.push(
      `Prioritize failing dimension(s): ${weakDims.map((d) => `${d.dimension} (${Math.round(d.passRate * 100)}%)`).join(", ")}.`,
    );
  }
  if (sigCounts.ACI_FRICTION > 0) {
    recs.push(
      `ACI_FRICTION (${sigCounts.ACI_FRICTION}x): Inspect tool error traces (edit_file mismatch, proxy/network errors, shell quoting) and harden tool-layer error recovery.`,
    );
  }
  if (sigCounts.PLAN_CHURN > 0) {
    recs.push(
      `PLAN_CHURN (${sigCounts.PLAN_CHURN}x): Agent spent standalone turns calling update_plan; batch plan updates with working tool calls or skip on small tasks.`,
    );
  }
  if (sigCounts.REDUNDANT_READS > 0) {
    recs.push(
      `REDUNDANT_READS (${sigCounts.REDUNDANT_READS}x): Same files were re-read within a single task; expand Pre-flight preload or keep recent reads unmasked.`,
    );
  }
  if (sigCounts.LOW_CACHE_HIT > 0) {
    recs.push(
      `LOW_CACHE_HIT (${sigCounts.LOW_CACHE_HIT}x): Prompt prefix KV-cache hit fell below 50%; audit dynamic prefix mutations or deferred tool churn.`,
    );
  }
  if (sigCounts.OVER_TOOLING > 0) {
    recs.push(
      `OVER_TOOLING (${sigCounts.OVER_TOOLING}x): Fast-path Q&A triggered unnecessary workspace tools; tighten scope detection.`,
    );
  }
  if (sigCounts.HIGH_STEPS > 0) {
    recs.push(
      `HIGH_STEPS (${sigCounts.HIGH_STEPS}x): Task took >=8 LLM turns; check for sequential reads/edits that could be parallelized.`,
    );
  }
  if (recs.length === 0) {
    recs.push("All dimensions passed cleanly with zero structural failure signatures. Consider raising task difficulty or running --trials=3 for pass^3 stability.");
  }
  return recs.slice(0, 5);
}

export function formatDiagnosticMarkdownReport(report: EvalSuiteReport, label = "DanCoder"): string {
  const lines: string[] = [
    `# ${label} Capability & Trajectory Health Report`,
    "",
    `- **Overall Pass Rate**: ${report.passed}/${report.total} (${Math.round(report.passRate * 100)}%)`,
    `- **Stability (` + "`pass@k` / `pass^k`" + `, k=${report.trialsPerCase})**: pass@${report.trialsPerCase}=${Math.round(report.passAtKRate * 100)}% | pass^${report.trialsPerCase}=${Math.round(report.passPowKRate * 100)}%`,
    `- **Efficiency**: avgSteps=${report.avgSteps.toFixed(1)} | avgTok/step=${Math.round(report.avgTokensPerStep)} | KV Cache=${Math.round(report.cacheHitRate * 100)}% | toolErrRate=${Math.round(report.toolErrorRate * 100)}% | dupReads=${report.duplicateReads}`,
    "",
    "## 1. Capability Radar by Dimension",
    "",
    "| Dimension | Pass Rate | Avg Steps | KV Cache |",
    "| :--- | :---: | :---: | :---: |",
    ...report.dimensionScores.map(
      (d) => `| \`${d.dimension}\` | ${d.passed}/${d.total} (${Math.round(d.passRate * 100)}%) | ${d.avgSteps.toFixed(1)} | ${Math.round(d.cacheHitRate * 100)}% |`,
    ),
    "",
    "## 2. Per-Case Trajectory Results",
    "",
    "| Case | Dim | Result | Steps | Tools (Err) | Tokens (Cache) | Duration | Signatures |",
    "| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |",
    ...report.results.map(
      (r) =>
        `| \`${r.id}\` | ${r.dimension} | ${r.passed ? "PASS" : "FAIL"} (${r.trialsPassed}/${r.trials}) | ${r.steps} | ${r.toolCalls} (${r.toolErrors}) | ${r.totalTokens} (${Math.round(r.cacheHitRate * 100)}%) | ${(r.durationMs / 1000).toFixed(1)}s | ${r.failureSignatures.length ? r.failureSignatures.join(", ") : "clean"} |`,
    ),
    "",
    "## 3. Top Harness Improvement Recommendations",
    "",
    ...report.recommendations.map((rec, i) => `${i + 1}. ${rec}`),
    "",
  ];
  return lines.join("\n");
}
