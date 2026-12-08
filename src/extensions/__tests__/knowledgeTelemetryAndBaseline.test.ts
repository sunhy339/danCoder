import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  compareHarnessReports,
  formatHarnessBenchmarkMarkdown,
  loadHarnessBaseline,
  saveHarnessBaseline,
  type HarnessBenchmarkReport,
} from "../../eval/harnessRegressionSuite.js";
import { KnowledgeTelemetryStore } from "../knowledgeTelemetry.js";

describe("KnowledgeTelemetryStore & Harness Baseline Diffing", () => {
  it("tracks skill and memory hits persistently and flags unused or >30d stale entries", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-telemetry-"));
    const now = 1_800_000_000_000;
    const fortyDaysAgo = now - 40 * 24 * 60 * 60 * 1000;

    const store = new KnowledgeTelemetryStore(dir);
    store.recordHit("skill", "tdd", "load_skill", now - 1000);
    store.recordHit("skill", "tdd", "conditional_path", now);
    store.recordHit("skill", "old-skill", "load_skill", fortyDaysAgo);
    store.recordHit("memory", "db_rules", "relevant_recall", now);

    // Reload from disk in a fresh instance
    const reloaded = new KnowledgeTelemetryStore(dir);
    const summary = reloaded.summarize(["tdd", "old-skill", "never-used"], ["db_rules", "unused_mem"], now);

    expect(summary.totals).toEqual({
      totalSkills: 3,
      activeSkills: 1,
      staleSkills: 2,
      totalMemories: 2,
      activeMemories: 1,
      staleMemories: 1,
    });
    expect(summary.skills[0]).toMatchObject({ name: "tdd", hits: 2, stale: false });
    expect(summary.skills.find((s) => s.name === "old-skill")?.stale).toBe(true);
    expect(summary.skills.find((s) => s.name === "never-used")).toMatchObject({ hits: 0, stale: true });
    expect(summary.memories[0]).toMatchObject({ name: "db_rules", hits: 1, stale: false });
  });

  it("saves/loads harness baseline and detects pass-rate regressions and improvements in Markdown report", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-baseline-"));
    const baseline: HarnessBenchmarkReport = {
      generatedAt: "2026-12-08T00:00:00.000Z",
      total: 2,
      passed: 1,
      passRate: 0.5,
      totalDurationMs: 1000,
      results: [
        { id: "scen_a", title: "A", category: "living_plan", passed: true, durationMs: 400, transitions: [], detail: "ok" },
        { id: "scen_b", title: "B", category: "verifier_gate", passed: false, durationMs: 600, transitions: [], detail: "fail" },
      ],
    };
    saveHarnessBaseline(dir, baseline);
    const loaded = loadHarnessBaseline(dir);
    expect(loaded?.total).toBe(2);

    const current: HarnessBenchmarkReport = {
      generatedAt: "2026-12-08T01:00:00.000Z",
      total: 2,
      passed: 1,
      passRate: 0.5,
      totalDurationMs: 900,
      results: [
        { id: "scen_a", title: "A", category: "living_plan", passed: false, durationMs: 450, transitions: [], detail: "broke" },
        { id: "scen_b", title: "B", category: "verifier_gate", passed: true, durationMs: 450, transitions: [], detail: "fixed" },
      ],
    };

    const diff = compareHarnessReports(current, loaded!);
    expect(diff.regressions).toEqual(["scen_a"]);
    expect(diff.improvements).toEqual(["scen_b"]);
    expect(diff.durationDeltaMs).toBe(-100);

    const md = formatHarnessBenchmarkMarkdown(current, diff);
    expect(md).toContain("Baseline Comparison");
    expect(md).toContain("REGRESSION (FAIL)");
    expect(md).toContain("FIXED (PASS)");
  });
});
