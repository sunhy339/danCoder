import { describe, expect, it } from "vitest";
import {
  BUILTIN_EVAL_CASES,
  createDeterministicEvalMockProvider,
  DIAGNOSTIC_EVAL_CASES,
  formatDiagnosticMarkdownReport,
  runEvalSuite,
} from "../evalRunner.js";

describe("evalRunner diagnostic capability radar", () => {
  it("computes pass@k, pass^k, dimensionScores, failureSignatures, and Markdown report", async () => {
    const report = await runEvalSuite(BUILTIN_EVAL_CASES, {
      provider: createDeterministicEvalMockProvider(),
      trials: 2,
    });

    expect(report.total).toBe(3);
    expect(report.passed).toBe(3);
    expect(report.trialsPerCase).toBe(2);
    expect(report.passAtKRate).toBe(1);
    expect(report.passPowKRate).toBe(1);
    expect(report.dimensionScores.length).toBeGreaterThan(0);
    expect(report.recommendations.length).toBeGreaterThan(0);
    expect(DIAGNOSTIC_EVAL_CASES.length).toBe(6);

    const md = formatDiagnosticMarkdownReport(report, "DanCoder-Test");
    expect(md).toContain("# DanCoder-Test Capability & Trajectory Health Report");
    expect(md).toContain("## 1. Capability Radar by Dimension");
    expect(md).toContain("## 3. Top Harness Improvement Recommendations");
  });
});
