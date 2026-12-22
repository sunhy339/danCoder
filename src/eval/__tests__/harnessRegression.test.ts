import { describe, expect, it } from "vitest";
import {
  formatHarnessBenchmarkMarkdown,
  runHarnessRegressionBenchmark,
} from "../harnessRegressionSuite.js";

describe("Block 12: Multi-Scenario Harness Regression Benchmark Suite", () => {
  it("passes all 7 end-to-end harness invariant scenarios and produces a Markdown report", async () => {
    const report = await runHarnessRegressionBenchmark();

    expect(report.total).toBe(7);
    expect(report.passed).toBe(7);
    expect(report.passRate).toBe(1);

    const byId = new Map(report.results.map((r) => [r.id, r]));
    expect(byId.get("harness_living_plan_completion_gate")?.transitions).toContain("plan_completion_gate");
    expect(byId.get("harness_read_before_edit_guard")?.passed).toBe(true);
    expect(byId.get("harness_fault_recovery_cascade")?.transitions).toContain("model_fallback_retry");
    expect(byId.get("harness_fault_recovery_cascade")?.transitions).toContain("max_output_tokens_recovery");
    expect(byId.get("harness_streaming_early_dispatch")?.passed).toBe(true);
    expect(byId.get("harness_independent_verifier_gate")?.transitions).toContain("independent_verifier_gate");
    expect(byId.get("harness_edit_epoch_stale_evidence_guard")?.passed).toBe(true);
    expect(byId.get("harness_cross_layer_verification_truth")?.passed).toBe(true);

    const md = formatHarnessBenchmarkMarkdown(report);
    expect(md).toContain("# DanCoder Harness Regression Benchmark Report");
    expect(md).toContain("**7/7** (100%)");
  }, 20_000);
});
