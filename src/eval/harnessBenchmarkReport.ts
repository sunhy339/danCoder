import fs from "node:fs";
import path from "node:path";
import type { LoopTransitionReason } from "../core/reactLoop.js";

export interface HarnessScenarioResult {
  id: string;
  title: string;
  category:
    | "living_plan"
    | "file_guard"
    | "fault_recovery"
    | "streaming_tools"
    | "verifier_gate"
    | "circuit_breaker"
    | "intent_routing";
  passed: boolean;
  durationMs: number;
  transitions: LoopTransitionReason[];
  detail: string;
}

export interface HarnessBenchmarkReport {
  generatedAt: string;
  total: number;
  passed: number;
  passRate: number;
  totalDurationMs: number;
  results: HarnessScenarioResult[];
}

export interface HarnessBaselineDiff {
  baselineGeneratedAt: string;
  passRateDelta: number;
  durationDeltaMs: number;
  regressions: string[];
  improvements: string[];
  perScenario: Array<{
    id: string;
    statusChange: "unchanged_pass" | "unchanged_fail" | "regression" | "fixed" | "new";
    durationDeltaMs: number;
  }>;
}

export function compareHarnessReports(
  current: HarnessBenchmarkReport,
  baseline: HarnessBenchmarkReport,
): HarnessBaselineDiff {
  const baseMap = new Map(baseline.results.map((r) => [r.id, r]));
  const regressions: string[] = [];
  const improvements: string[] = [];
  const perScenario: HarnessBaselineDiff["perScenario"] = [];

  for (const cur of current.results) {
    const prev = baseMap.get(cur.id);
    if (!prev) {
      perScenario.push({ id: cur.id, statusChange: "new", durationDeltaMs: 0 });
      continue;
    }
    const durationDeltaMs = cur.durationMs - prev.durationMs;
    if (prev.passed && !cur.passed) {
      regressions.push(cur.id);
      perScenario.push({ id: cur.id, statusChange: "regression", durationDeltaMs });
    } else if (!prev.passed && cur.passed) {
      improvements.push(cur.id);
      perScenario.push({ id: cur.id, statusChange: "fixed", durationDeltaMs });
    } else {
      perScenario.push({
        id: cur.id,
        statusChange: cur.passed ? "unchanged_pass" : "unchanged_fail",
        durationDeltaMs,
      });
    }
  }

  return {
    baselineGeneratedAt: baseline.generatedAt,
    passRateDelta: Math.round((current.passRate - baseline.passRate) * 1000) / 1000,
    durationDeltaMs: current.totalDurationMs - baseline.totalDurationMs,
    regressions,
    improvements,
    perScenario,
  };
}

export function saveHarnessBaseline(workspaceRoot: string, report: HarnessBenchmarkReport): string {
  const file = path.join(workspaceRoot, ".dancoder", "harness-baseline.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(report, null, 2), "utf8");
  return file;
}

export function loadHarnessBaseline(workspaceRoot: string): HarnessBenchmarkReport | null {
  const file = path.join(workspaceRoot, ".dancoder", "harness-baseline.json");
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as HarnessBenchmarkReport;
  } catch {
    return null;
  }
}

export function formatHarnessBenchmarkMarkdown(
  report: HarnessBenchmarkReport,
  diff?: HarnessBaselineDiff | null,
): string {
  const lines = [
    "# DanCoder Harness Regression Benchmark Report",
    "",
    `- Generated: ${report.generatedAt}`,
    `- Score: **${report.passed}/${report.total}** (${Math.round(report.passRate * 100)}%)`,
    `- Total Duration: ${report.totalDurationMs}ms`,
  ];
  if (diff) {
    const ratePct = `${diff.passRateDelta >= 0 ? "+" : ""}${Math.round(diff.passRateDelta * 100)}%`;
    const durStr = `${diff.durationDeltaMs >= 0 ? "+" : ""}${diff.durationDeltaMs}ms`;
    lines.push(
      `- Baseline Comparison (vs ${diff.baselineGeneratedAt}): passRate **${ratePct}**, duration **${durStr}**, regressions: **${diff.regressions.length}**${diff.regressions.length > 0 ? ` (${diff.regressions.join(", ")})` : ""}`,
    );
  }
  lines.push(
    "",
    "| Scenario | Category | Status | Duration | Transitions | Detail |",
    "| :--- | :--- | :---: | :---: | :--- | :--- |",
  );
  const deltaById = new Map((diff?.perScenario ?? []).map((s) => [s.id, s]));
  for (const r of report.results) {
    const d = deltaById.get(r.id);
    const durCell = d && d.statusChange !== "new"
      ? `${r.durationMs}ms (${d.durationDeltaMs >= 0 ? "+" : ""}${d.durationDeltaMs}ms)`
      : `${r.durationMs}ms`;
    const statusCell =
      d?.statusChange === "regression"
        ? "REGRESSION (FAIL)"
        : d?.statusChange === "fixed"
          ? "FIXED (PASS)"
          : r.passed
            ? "PASS"
            : "FAIL";
    lines.push(
      `| \`${r.id}\` | ${r.category} | ${statusCell} | ${durCell} | ${r.transitions.join(", ") || "—"} | ${r.detail} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
