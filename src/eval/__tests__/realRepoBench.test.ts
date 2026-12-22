import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  REAL_REPO_BENCH_CASES,
  applyReferencePatch,
  materializeFixture,
  runFixtureOracle,
} from "../realRepoBench/realRepoFixtures.js";
import {
  formatRealRepoLeaderboardMarkdown,
  summarizeRealRepoBench,
} from "../realRepoBench/realRepoRunner.js";

describe("realRepoBench fixtures and deterministic oracles", () => {
  it("contains 6 distinct coding benchmark cases covering all core categories", () => {
    expect(REAL_REPO_BENCH_CASES).toHaveLength(6);
    const categories = new Set(REAL_REPO_BENCH_CASES.map((c) => c.category));
    expect(categories).toEqual(new Set(["concurrency", "cli", "fullstack", "web-ui", "python", "refactor"]));
  });

  for (const caseDef of REAL_REPO_BENCH_CASES) {
    it(`fixture "${caseDef.id}" fails unpatched and passes with reference patch`, async () => {
      const repoDir = materializeFixture(caseDef);
      try {
        const before = await runFixtureOracle(caseDef, repoDir);
        expect(before.passed, `Expected baseline "${caseDef.id}" to fail before patch`).toBe(false);

        applyReferencePatch(caseDef, repoDir);
        const after = await runFixtureOracle(caseDef, repoDir);
        expect(after.passed, `Expected patched "${caseDef.id}" to pass oracle:\n${after.output}`).toBe(true);
      } finally {
        fs.rmSync(repoDir, { recursive: true, force: true });
      }
    }, 20_000);
  }

  it("summarizes pass@1, cache hit rate, and renders Markdown leaderboard", () => {
    const summary = summarizeRealRepoBench({
      model: "test-model",
      effort: "high",
      dryRun: false,
      results: [
        {
          id: "ts_singleflight_race",
          title: "Race",
          category: "concurrency",
          passed: true,
          durationMs: 12_000,
          tokens: 100_000,
          cachedTokens: 80_000,
          estimatedCostUsd: 0.125,
          oracleExitCode: 0,
          detail: "oracle passed",
        },
        {
          id: "cli_ttl_flag",
          title: "CLI",
          category: "cli",
          passed: false,
          durationMs: 8_000,
          tokens: 50_000,
          cachedTokens: 10_000,
          estimatedCostUsd: 0.05,
          oracleExitCode: 1,
          detail: "assertion failed",
        },
      ],
    });
    expect(summary.passedCases).toBe(1);
    expect(summary.passAt1).toBe(50);
    expect(summary.cacheHitRatePct).toBe(60);
    expect(summary.totalEstimatedCostUsd).toBe(0.175);

    const md = formatRealRepoLeaderboardMarkdown(summary);
    expect(md).toContain("1/2 (50.0%)");
    expect(md).toContain("60.0% cached");
    expect(md).toContain("`ts_singleflight_race`");
    expect(md).toContain("**PASS**");
    expect(md).toContain("**FAIL**");
  });
});
