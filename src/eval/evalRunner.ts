import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LLMProvider } from "../contracts/types.js";
import { loadConfig } from "../input/configLoader.js";
import { AgentController } from "../input/agentController.js";
import { SWE_EVAL_CASES } from "./sweCases.js";
import {
  compareHarnessReports,
  formatHarnessBenchmarkMarkdown,
  loadHarnessBaseline,
  runHarnessRegressionBenchmark,
  saveHarnessBaseline,
} from "./harnessRegressionSuite.js";
import { BUILTIN_EVAL_CASES, CAPABILITY_EVAL_CASES, DIAGNOSTIC_EVAL_CASES } from "./evalCases.js";
import { POLYGLOT_EVAL_CASES } from "./evalPolyglotCases.js";
import {
  buildWeaknessRecommendations,
  createDeterministicEvalMockProvider,
  detectFailureSignatures,
  formatDiagnosticMarkdownReport,
  type EvalCase,
  type EvalCaseResult,
  type EvalDimension,
  type EvalSuiteReport,
  type FailureSignature,
} from "./evalReporting.js";

export {
  BUILTIN_EVAL_CASES,
  CAPABILITY_EVAL_CASES,
  DIAGNOSTIC_EVAL_CASES,
  POLYGLOT_EVAL_CASES,
  createDeterministicEvalMockProvider,
  formatDiagnosticMarkdownReport,
  type EvalCase,
  type EvalCaseResult,
  type EvalDimension,
  type EvalSuiteReport,
  type FailureSignature,
};

const isDirectRun =
  process.argv[1]?.replace(/\\/g, "/").endsWith("evalRunner.ts") ||
  process.argv[1]?.replace(/\\/g, "/").endsWith("evalRunner.js");

/**
 * Node: eval_harness
 * Runs benchmark cases in isolated temporary workspaces, supports k-trial pass@k / pass^k stability,
 * classifies trajectory failure signatures, and computes quantitative Harness health metrics.
 */
export async function runEvalSuite(
  cases: EvalCase[] = BUILTIN_EVAL_CASES,
  options?: { provider?: LLMProvider; trials?: number },
): Promise<EvalSuiteReport> {
  const trialsPerCase = Math.max(1, Math.min(5, options?.trials ?? 1));
  const results: EvalCaseResult[] = [];

  for (const c of cases) {
    const dimension: EvalDimension = c.dimension ?? "general";
    let trialsPassed = 0;
    let lastTrial: Omit<EvalCaseResult, "trials" | "trialsPassed" | "passAtK" | "passPowK"> | null = null;

    for (let tIdx = 0; tIdx < trialsPerCase; tIdx++) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `dancoder-eval-${c.id}-`));
      c.setup(tmpDir);

      const cfg = loadConfig({ workspaceRoot: tmpDir, permissionMode: c.permissionMode ?? "bypass" });
      const controller = new AgentController(cfg, {
        provider: options?.provider,
        skipExternalMcp: options?.provider?.name === "eval-mock",
      });

      let steps = 0;
      let toolCalls = 0;
      let toolErrors = 0;
      let nonShellToolErrors = 0;
      let duplicateReads = 0;
      let verificationGateTriggered = false;
      let autoSensorPassed = false;
      const seenReadPaths = new Set<string>();
      const toolNames: string[] = [];
      const trace: string[] = [];
      const toolsPerStep = new Map<number, string[]>();
      let finalText = "";
      let promptTokens = 0;
      let totalTokens = 0;
      let cachedTokens = 0;

      controller.eventBus.subscribe((ev) => {
        if (ev.type === "ask_plan_approval") {
          ev.resolve({ decision: "keep_planning" });
          return;
        }
        if (ev.type === "status_update" && ev.step > steps) steps = ev.step;
        if (ev.type === "tool_start") {
          toolCalls += 1;
          toolNames.push(ev.toolName);
          const list = toolsPerStep.get(steps) ?? [];
          list.push(ev.toolName);
          toolsPerStep.set(steps, list);
          if (ev.toolName === "read_file") {
            const p = String((ev.args as Record<string, unknown>)?.path ?? "").trim();
            if (p) {
              if (seenReadPaths.has(p)) duplicateReads += 1;
              else seenReadPaths.add(p);
            }
          }
        }
        if (ev.type === "tool_end") {
          if (ev.isError) {
            toolErrors += 1;
            if (ev.toolName !== "run_shell") nonShellToolErrors += 1;
          }
          trace.push(`s${steps}:${ev.toolName}${ev.isError ? "(ERR)" : ""}`);
        }
        if (ev.type === "system_notice") {
          if (ev.message.includes("Verification gate:")) verificationGateTriggered = true;
          if (ev.message.includes("Auto-verification sensor PASSED")) autoSensorPassed = true;
        }
        if (ev.type === "turn_end") {
          finalText = ev.finalText;
          promptTokens = ev.usage.promptTokens;
          totalTokens = ev.usage.totalTokens;
          cachedTokens = ev.usage.cachedTokens ?? 0;
        }
      });

      const t0 = Date.now();
      const caseTimeoutMs = 300_000;
      let timedOut = false;
      const watchdog = setTimeout(() => {
        timedOut = true;
        controller.interrupt();
      }, caseTimeoutMs);
      try {
        await controller.start();
        await controller.submitInput(c.prompt);
      } finally {
        clearTimeout(watchdog);
        controller.dispose();
      }
      const durationMs = Date.now() - t0;

      let standalonePlanTurns = 0;
      for (const names of toolsPerStep.values()) {
        if (names.length === 1 && names[0] === "update_plan") standalonePlanTurns += 1;
      }

      const verdict = timedOut
        ? { passed: false, reason: `Case timed out after ${Math.round(caseTimeoutMs / 1000)}s` }
        : c.verify(tmpDir, finalText, { toolNames, steps });
      if (isDirectRun) {
        console.error(
          `[eval] ${verdict.passed ? "PASS" : "FAIL"} ${c.id} (trial ${tIdx + 1}/${trialsPerCase}) | steps=${steps} | tools=${toolCalls}(err=${toolErrors}) | ${(durationMs / 1000).toFixed(1)}s`,
        );
      }
      if (verdict.passed) trialsPassed += 1;
      const cacheHitRate = promptTokens > 0 ? cachedTokens / promptTokens : 0;
      const failureSignatures = detectFailureSignatures({
        passed: verdict.passed,
        dimension,
        steps,
        toolCalls,
        nonShellToolErrors,
        toolErrors,
        duplicateReads,
        standalonePlanTurns,
        cacheHitRate,
      });

      lastTrial = {
        id: c.id,
        title: c.title,
        dimension,
        passed: verdict.passed,
        reason: verdict.reason,
        steps,
        toolCalls,
        toolErrors,
        nonShellToolErrors,
        duplicateReads,
        standalonePlanTurns,
        verificationGateTriggered,
        autoSensorPassed,
        promptTokens,
        totalTokens,
        cachedTokens,
        cacheHitRate,
        durationMs,
        failureSignatures,
        trace,
      };
    }

    if (lastTrial) {
      results.push({
        ...lastTrial,
        passed: trialsPassed === trialsPerCase,
        trials: trialsPerCase,
        trialsPassed,
        passAtK: trialsPassed >= 1,
        passPowK: trialsPassed === trialsPerCase,
      });
    }
  }

  const passed = results.filter((r) => r.passed).length;
  const passAtKCount = results.filter((r) => r.passAtK).length;
  const passPowKCount = results.filter((r) => r.passPowK).length;
  const totalTokens = results.reduce((s, r) => s + r.totalTokens, 0);
  const promptTokens = results.reduce((s, r) => s + r.promptTokens, 0);
  const cachedTokens = results.reduce((s, r) => s + r.cachedTokens, 0);
  const totalSteps = results.reduce((s, r) => s + r.steps, 0);
  const toolCalls = results.reduce((s, r) => s + r.toolCalls, 0);
  const toolErrors = results.reduce((s, r) => s + r.toolErrors, 0);
  const duplicateReads = results.reduce((s, r) => s + r.duplicateReads, 0);
  const avgSteps = results.length > 0 ? totalSteps / results.length : 0;

  const signatureCounts: Record<FailureSignature, number> = {
    TASK_FAILED: 0,
    ACI_FRICTION: 0,
    PLAN_CHURN: 0,
    REDUNDANT_READS: 0,
    OVER_TOOLING: 0,
    LOW_CACHE_HIT: 0,
    HIGH_STEPS: 0,
  };
  const dimMap = new Map<EvalDimension, EvalCaseResult[]>();
  for (const r of results) {
    for (const s of r.failureSignatures) signatureCounts[s] += 1;
    const arr = dimMap.get(r.dimension) ?? [];
    arr.push(r);
    dimMap.set(r.dimension, arr);
  }
  const dimensionScores = [...dimMap.entries()].map(([dimension, arr]) => {
    const dimPassed = arr.filter((x) => x.passed).length;
    const dimPrompt = arr.reduce((s, x) => s + x.promptTokens, 0);
    const dimCached = arr.reduce((s, x) => s + x.cachedTokens, 0);
    return {
      dimension,
      total: arr.length,
      passed: dimPassed,
      passRate: arr.length > 0 ? dimPassed / arr.length : 0,
      avgSteps: arr.length > 0 ? arr.reduce((s, x) => s + x.steps, 0) / arr.length : 0,
      cacheHitRate: dimPrompt > 0 ? dimCached / dimPrompt : 0,
    };
  });
  const recommendations = buildWeaknessRecommendations(signatureCounts, dimensionScores);

  return {
    total: results.length,
    passed,
    passRate: results.length > 0 ? passed / results.length : 0,
    trialsPerCase,
    passAtKRate: results.length > 0 ? passAtKCount / results.length : 0,
    passPowKRate: results.length > 0 ? passPowKCount / results.length : 0,
    avgSteps,
    totalTokens,
    promptTokens,
    cachedTokens,
    cacheHitRate: promptTokens > 0 ? cachedTokens / promptTokens : 0,
    toolCalls,
    toolErrors,
    toolErrorRate: toolCalls > 0 ? toolErrors / toolCalls : 0,
    duplicateReads,
    avgTokensPerStep: totalSteps > 0 ? totalTokens / totalSteps : 0,
    signatureCounts,
    dimensionScores,
    recommendations,
    results,
  };
}

// CLI execution: `npm run eval` or `--mock` or `--suite=diagnostic|capability|polyglot|swe|builtin|all` `--trials=2` `--report=out.md`
if (isDirectRun) {
  const useMock = process.argv.includes("--mock");
  const suiteArg = process.argv.find((a) => a.startsWith("--suite="))?.split("=")[1] ?? "builtin";
  const trialsArg = Number(process.argv.find((a) => a.startsWith("--trials="))?.split("=")[1] ?? "1");
  const reportPath = process.argv.find((a) => a.startsWith("--report="))?.split("=")[1];
  const saveBaseline = process.argv.includes("--save-baseline");
  if (suiteArg === "harness") {
    runHarnessRegressionBenchmark()
      .then((report) => {
        const baseline = loadHarnessBaseline(process.cwd());
        const diff = baseline ? compareHarnessReports(report, baseline) : null;
        console.log(`\n=== DanCoder Harness Regression Benchmark (${report.passed}/${report.total}, ${report.totalDurationMs}ms) ===`);
        for (const r of report.results) {
          console.log(`[${r.passed ? "PASS" : "FAIL"}] ${r.id.padEnd(36)} | ${String(r.durationMs).padStart(4)}ms | ${r.detail}`);
        }
        if (diff) {
          const ratePct = `${diff.passRateDelta >= 0 ? "+" : ""}${Math.round(diff.passRateDelta * 100)}%`;
          const durStr = `${diff.durationDeltaMs >= 0 ? "+" : ""}${diff.durationDeltaMs}ms`;
          console.log(`\nBaseline Diff (vs ${diff.baselineGeneratedAt}): passRate ${ratePct} | duration ${durStr} | regressions: ${diff.regressions.length}`);
        }
        if (saveBaseline) {
          const savedPath = saveHarnessBaseline(process.cwd(), report);
          console.log(`Saved Harness baseline to: ${savedPath}`);
        }
        if (reportPath) {
          fs.mkdirSync(path.dirname(path.resolve(reportPath)), { recursive: true });
          fs.writeFileSync(reportPath, formatHarnessBenchmarkMarkdown(report, diff), "utf8");
          console.log(`\nSaved Markdown harness report to: ${path.resolve(reportPath)}`);
        }
        const hasRegression = Boolean(diff && diff.regressions.length > 0);
        process.exit(report.passed === report.total && !hasRegression ? 0 : 1);
      })
      .catch((err) => {
        console.error("Harness benchmark failed:", err);
        process.exit(1);
      });
  } else {
    const selectedCases =
      suiteArg === "diagnostic"
        ? DIAGNOSTIC_EVAL_CASES
        : suiteArg === "capability"
          ? CAPABILITY_EVAL_CASES
          : suiteArg === "polyglot"
            ? POLYGLOT_EVAL_CASES
            : suiteArg === "swe"
              ? SWE_EVAL_CASES
              : suiteArg === "all"
                ? [...BUILTIN_EVAL_CASES, ...CAPABILITY_EVAL_CASES, ...DIAGNOSTIC_EVAL_CASES, ...POLYGLOT_EVAL_CASES, ...SWE_EVAL_CASES]
                : BUILTIN_EVAL_CASES;
    runEvalSuite(selectedCases, {
      provider: useMock ? createDeterministicEvalMockProvider() : undefined,
      trials: Number.isFinite(trialsArg) && trialsArg >= 1 ? trialsArg : 1,
    })
      .then((report) => {
        console.log(`\n=== DanCoder Trajectory Eval Report (${useMock ? "mock" : "live"}, suite=${suiteArg}, trials=${report.trialsPerCase}) ===`);
        for (const r of report.results) {
          const cachePct = Math.round(r.cacheHitRate * 100);
          const sigs = r.failureSignatures.length ? ` | sig=[${r.failureSignatures.join(",")}]` : "";
          console.log(
            `[${r.passed ? "PASS" : "FAIL"}] ${r.id.padEnd(24)} (${r.dimension.padEnd(12)}) | steps=${r.steps} | tools=${r.toolCalls}(err=${r.toolErrors},dup=${r.duplicateReads}) | tok=${r.totalTokens}(cache=${cachePct}%) | ${r.durationMs}ms${sigs} | ${r.reason}`,
          );
        }
        console.log(
          `\nSummary: ${report.passed}/${report.total} passed (pass@${report.trialsPerCase}=${Math.round(report.passAtKRate * 100)}%, pass^${report.trialsPerCase}=${Math.round(report.passPowKRate * 100)}%) | avgSteps=${report.avgSteps.toFixed(1)} | avgTok/step=${Math.round(report.avgTokensPerStep)} | cacheHit=${Math.round(report.cacheHitRate * 100)}% | toolErrRate=${Math.round(report.toolErrorRate * 100)}%`,
        );
        console.log("\nTop Recommendations:");
        report.recommendations.forEach((rec, i) => console.log(`  ${i + 1}. ${rec}`));
        if (reportPath) {
          fs.mkdirSync(path.dirname(path.resolve(reportPath)), { recursive: true });
          fs.writeFileSync(reportPath, formatDiagnosticMarkdownReport(report), "utf8");
          console.log(`\nSaved Markdown health report to: ${path.resolve(reportPath)}`);
        }
        process.exit(report.passed === report.total ? 0 : 1);
      })
      .catch((err) => {
        console.error("Eval failed:", err);
        process.exit(1);
      });
  }
}
