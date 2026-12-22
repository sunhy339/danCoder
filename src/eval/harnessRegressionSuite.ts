import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { DanCoderConfig, LLMProvider, LLMRequestPayload, StreamChunk } from "../contracts/types.js";
import { AgentEventBus } from "../core/eventBus.js";
import { ContextManager } from "../core/contextManager.js";
import { ProviderHTTPError } from "../core/llmProvider.js";
import { ReActLoop, type LoopTransitionReason } from "../core/reactLoop.js";
import { SessionStore } from "../core/sessionStore.js";
import { PlanTracker } from "../extensions/planTracker.js";
import { VerifierGate } from "../extensions/verifierGate.js";
import { createBuiltinTools } from "../tools/builtinTools.js";
import { FileStateTracker } from "../tools/fileStateTracker.js";
import { HookEngine } from "../tools/hookEngine.js";
import { PermissionGate } from "../tools/permissionGate.js";
import { createSandboxBackend } from "../tools/sandbox.js";
import { ToolPipeline } from "../tools/toolPipeline.js";
import { runCrossLayerVerificationTruthScenario, runEditEpochStaleEvidenceScenario } from "./harnessEditEpochBench.js";

export interface HarnessScenarioResult {
  id: string;
  title: string;
  category: "living_plan" | "file_guard" | "fault_recovery" | "streaming_tools" | "verifier_gate";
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

function makeBaseConfig(root: string, overrides?: Partial<DanCoderConfig>): DanCoderConfig {
  return {
    workspaceRoot: root,
    sessionsDir: path.join(root, "sessions"),
    baseUrl: "http://127.0.0.1:0",
    apiKey: "bench-key",
    model: "bench-primary",
    fallbackModel: "bench-fallback",
    fastModel: "bench-fast",
    autoVerify: false,
    reasoningEffort: "none",
    permissionMode: "bypass",
    sandboxMode: "local",
    dockerImage: "node:20",
    maxContextTokens: 64000,
    compactThresholdRatio: 0.85,
    maxStepsPerTurn: 14,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 16384,
    toolTimeoutMs: 10000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
    ...overrides,
  };
}

function buildRuntime(root: string, provider: LLMProvider, overrides?: Partial<DanCoderConfig>) {
  const cfg = makeBaseConfig(root, overrides);
  const eventBus = new AgentEventBus();
  const session = new SessionStore(cfg.sessionsDir, `bench_${Date.now()}`, cfg.model);
  const hookEngine = new HookEngine(root, []);
  const permissionGate = new PermissionGate(cfg.permissionMode, eventBus, cfg.permissions);
  const sandbox = createSandboxBackend(cfg);
  const fileStateTracker = new FileStateTracker();
  const planTracker = new PlanTracker(session.sessionDir, eventBus, () => permissionGate.getMode(), () => {});
  const verifierGate = new VerifierGate();

  const tools = [
    ...createBuiltinTools({ fileStateTracker }),
    planTracker.createTool(),
    ...planTracker.createTaskTools(),
    verifierGate.createTool({
      config: cfg,
      getProvider: () => provider,
      getPlanSnapshot: () => {
        const p = planTracker.getPlan();
        return p && p.steps.length > 0 ? planTracker.formatSnapshot() : null;
      },
    }),
  ];

  const pipeline = new ToolPipeline(
    cfg,
    tools,
    hookEngine,
    permissionGate,
    sandbox,
    eventBus,
    () => session.outputsDir,
    () => session.sessionId,
  );
  const ctxMgr = new ContextManager(cfg, []);
  const loop = new ReActLoop(
    cfg,
    ctxMgr,
    provider,
    pipeline,
    eventBus,
    () => [],
    () => 0,
    undefined,
    undefined,
    undefined,
    undefined,
    () => {
      const incomplete = planTracker.getIncompleteSteps();
      if (incomplete.length === 0) return null;
      return {
        incompleteCount: incomplete.length,
        snapshot: planTracker.formatSnapshot(),
        incompleteSummary: incomplete.map((s) => `- [${s.id}] (${s.status}) ${s.title}`).join("\n"),
      };
    },
    undefined,
    (userGoal, modifiedPaths, finalText, abortSignal, turnEvidence) =>
      verifierGate.verify(
        cfg,
        provider,
        {
          workspaceRoot: root, userGoal, modifiedPaths, finalAssistantText: finalText,
          turnEvidence, recentMessages: session.getActiveViewMessages(),
          planSnapshot: (() => {
            const p = planTracker.getPlan();
            return p && p.steps.length > 0 ? planTracker.formatSnapshot() : null;
          })(),
        },
        abortSignal,
      ),
  );

  return { cfg, session, loop, planTracker, eventBus, pipeline };
}

async function runLivingPlanGateScenario(): Promise<HarnessScenarioResult> {
  const start = Date.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-bench-plan-"));
  try {
    fs.writeFileSync(path.join(dir, "calc.mjs"), "export const sum = (a, b) => a - b;\n", "utf8");
    fs.writeFileSync(
      path.join(dir, "calc.test.mjs"),
      'import assert from "node:assert/strict";\nimport { sum } from "./calc.mjs";\nassert.equal(sum(4, 5), 9);\nconsole.log("CALC_OK");\n',
      "utf8",
    );

    let step = 0;
    const provider: LLMProvider = {
      name: "bench-plan-provider",
      async *stream(): AsyncIterable<StreamChunk> {
        step++;
        if (step === 1) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "p1",
            name: "task_create",
            argumentsDelta: JSON.stringify({ title: "Fix sum() in calc.mjs", status: "in_progress" }),
          };
          yield { type: "tool_call_done", index: 0 };
          yield {
            type: "tool_call_delta",
            index: 1,
            id: "p2",
            name: "task_create",
            argumentsDelta: JSON.stringify({ title: "Verify calc.test.mjs passes", status: "pending" }),
          };
          yield { type: "tool_call_done", index: 1 };
          yield {
            type: "tool_call_delta",
            index: 2,
            id: "r1",
            name: "read_file",
            argumentsDelta: JSON.stringify({ path: "calc.mjs" }),
          };
          yield { type: "tool_call_done", index: 2 };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (step === 2) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "e1",
            name: "edit_file",
            argumentsDelta: JSON.stringify({ path: "calc.mjs", old_str: "a - b", new_str: "a + b" }),
          };
          yield { type: "tool_call_done", index: 0 };
          yield {
            type: "tool_call_delta",
            index: 1,
            id: "sh1",
            name: "run_shell",
            argumentsDelta: JSON.stringify({ command: "node calc.test.mjs" }),
          };
          yield { type: "tool_call_done", index: 1 };
          yield {
            type: "tool_call_delta",
            index: 2,
            id: "u1",
            name: "task_update",
            argumentsDelta: JSON.stringify({ task_id: "s1", status: "done" }),
          };
          yield { type: "tool_call_done", index: 2 };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (step === 3) {
          // Premature finish attempt while s2 is still pending -> Plan Completion Gate must intercept!
          yield { type: "text_delta", delta: "Done editing!" };
          yield { type: "done", finishReason: "stop" };
          return;
        }
        if (step === 4) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "u2",
            name: "task_update",
            argumentsDelta: JSON.stringify({ task_id: "s2", status: "done" }),
          };
          yield { type: "tool_call_done", index: 0 };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        yield { type: "text_delta", delta: "All tasks completed and verified." };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const { session, loop, planTracker } = buildRuntime(dir, provider);
    const res = await loop.runTurn(session, "Fix calc.mjs and verify calc.test.mjs", new AbortController().signal);
    const out = execFileSync(process.execPath, ["calc.test.mjs"], { cwd: dir, encoding: "utf8" });
    const passed =
      out.includes("CALC_OK") &&
      res.transitions.includes("plan_completion_gate") &&
      planTracker.getIncompleteSteps().length === 0;

    return {
      id: "harness_living_plan_completion_gate",
      title: "Living Plan incremental CRUD + premature-finish Plan Completion Gate",
      category: "living_plan",
      passed,
      durationMs: Date.now() - start,
      transitions: res.transitions,
      detail: passed ? "Intercepted premature finish and verified 0 remaining tasks" : "Plan gate or test check failed",
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function runFileStateGuardScenario(): Promise<HarnessScenarioResult> {
  const start = Date.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-bench-guard-"));
  try {
    fs.writeFileSync(path.join(dir, "config.mjs"), "export const PORT = 8080;\n", "utf8");
    let step = 0;
    let sawBlockedError = false;

    const provider: LLMProvider = {
      name: "bench-guard-provider",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        step++;
        if (step === 1) {
          // Blind edit before reading must be rejected by FileStateTracker
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "blind1",
            name: "edit_file",
            argumentsDelta: JSON.stringify({ path: "config.mjs", old_str: "8080", new_str: "9090" }),
          };
          yield { type: "tool_call_done", index: 0 };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (step === 2) {
          const lastToolMsg = [...payload.messages].reverse().find((m) => m.role === "tool");
          if (lastToolMsg?.isError && /has not been read yet/i.test(lastToolMsg.content)) {
            sawBlockedError = true;
          }
          // Self-recover: read then edit in one ordered batch
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "rd1",
            name: "read_file",
            argumentsDelta: JSON.stringify({ path: "config.mjs" }),
          };
          yield { type: "tool_call_done", index: 0 };
          yield {
            type: "tool_call_delta",
            index: 1,
            id: "ed1",
            name: "edit_file",
            argumentsDelta: JSON.stringify({ path: "config.mjs", old_str: "8080", new_str: "9090" }),
          };
          yield { type: "tool_call_done", index: 1 };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        yield { type: "text_delta", delta: "Updated PORT to 9090 after reading file." };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const { session, loop } = buildRuntime(dir, provider);
    const res = await loop.runTurn(session, "Change PORT to 9090 in config.mjs", new AbortController().signal);
    const updated = fs.readFileSync(path.join(dir, "config.mjs"), "utf8");
    const passed = sawBlockedError && updated.includes("9090") && !res.aborted;

    return {
      id: "harness_read_before_edit_guard",
      title: "FileStateTracker read-before-edit enforcement & ordered batch recovery",
      category: "file_guard",
      passed,
      durationMs: Date.now() - start,
      transitions: res.transitions,
      detail: passed ? "Blocked blind edit and succeeded on ordered [read_file, edit_file]" : "Guard or recovery failed",
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function runFaultRecoveryScenario(): Promise<HarnessScenarioResult> {
  const start = Date.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-bench-recovery-"));
  try {
    let callNum = 0;
    const provider: LLMProvider = {
      name: "bench-recovery-provider",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        callNum++;
        if (callNum === 1) {
          throw new ProviderHTTPError(503, "Primary model overloaded");
        }
        if (callNum === 2) {
          if (payload.model !== "bench-fallback") {
            throw new Error(`Expected fallback model, got ${payload.model}`);
          }
          yield { type: "text_delta", delta: "Part 1 of answer..." };
          yield { type: "done", finishReason: "max_tokens" };
          return;
        }
        yield { type: "text_delta", delta: "Part 2 completed cleanly." };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const { session, loop } = buildRuntime(dir, provider);
    const res = await loop.runTurn(session, "Explain architecture", new AbortController().signal);
    const passed =
      res.usedFallbackModel === "bench-fallback" &&
      res.transitions.includes("model_fallback_retry") &&
      res.transitions.includes("max_output_tokens_recovery") &&
      res.finalText.includes("Part 2 completed cleanly");

    return {
      id: "harness_fault_recovery_cascade",
      title: "503 automatic model fallback + max_output_tokens auto-continuation cascade",
      category: "fault_recovery",
      passed,
      durationMs: Date.now() - start,
      transitions: res.transitions,
      detail: passed ? "Recovered through 503 fallback and truncation continuation" : "Recovery cascade failed",
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function runStreamingEarlyDispatchScenario(): Promise<HarnessScenarioResult> {
  const start = Date.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-bench-stream-"));
  try {
    fs.writeFileSync(path.join(dir, "a.txt"), "ALPHA\n", "utf8");
    fs.writeFileSync(path.join(dir, "b.txt"), "BETA\n", "utf8");
    fs.writeFileSync(path.join(dir, "c.txt"), "GAMMA\n", "utf8");

    let step = 0;
    const timestamps: Record<string, number> = {};
    const provider: LLMProvider = {
      name: "bench-stream-provider",
      async *stream(): AsyncIterable<StreamChunk> {
        step++;
        if (step === 1) {
          yield { type: "tool_call_delta", index: 0, id: "r1", name: "read_file", argumentsDelta: '{"path":"a.txt"}' };
          yield { type: "tool_call_done", index: 0 };
          await new Promise((r) => setTimeout(r, 45));
          yield { type: "tool_call_delta", index: 1, id: "r2", name: "read_file", argumentsDelta: '{"path":"b.txt"}' };
          yield { type: "tool_call_done", index: 1 };
          await new Promise((r) => setTimeout(r, 45));
          yield { type: "tool_call_delta", index: 2, id: "r3", name: "read_file", argumentsDelta: '{"path":"c.txt"}' };
          yield { type: "tool_call_done", index: 2 };
          timestamps.streamDone = Date.now();
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        yield { type: "text_delta", delta: "Read ALPHA, BETA, GAMMA." };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const { session, loop, eventBus } = buildRuntime(dir, provider);
    const unsubscribe = eventBus.subscribe((ev) => {
      if (ev.type === "tool_start" && ev.callId === "r1") {
        timestamps.r1Start = Date.now();
      }
    });

    const res = await loop.runTurn(session, "Read a.txt, b.txt, c.txt", new AbortController().signal);
    unsubscribe();
    const overlapped =
      typeof timestamps.r1Start === "number" &&
      typeof timestamps.streamDone === "number" &&
      timestamps.r1Start < timestamps.streamDone;
    const passed = overlapped && res.finalText.includes("GAMMA");

    return {
      id: "harness_streaming_early_dispatch",
      title: "StreamingToolExecutor overlaps safe read_file calls with LLM stream",
      category: "streaming_tools",
      passed,
      durationMs: Date.now() - start,
      transitions: res.transitions,
      detail: overlapped
        ? `r1 launched ${timestamps.streamDone - timestamps.r1Start}ms before stream finished`
        : "Early dispatch did not overlap with stream",
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function runVerifierGateScenario(): Promise<HarnessScenarioResult> {
  const start = Date.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-bench-verifier-"));
  try {
    fs.writeFileSync(path.join(dir, "a.mjs"), "export const a = 1;\n", "utf8");
    fs.writeFileSync(path.join(dir, "b.mjs"), "export const b = 1;\n", "utf8");

    let mainStep = 0;
    const provider: LLMProvider = {
      name: "bench-verifier-provider",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        // Independent verifier call uses fastModel ("bench-fast")
        if (payload.model === "bench-fast") {
          yield {
            type: "text_delta",
            delta: JSON.stringify({
              passed: false,
              summary: "b.mjs must export 20 instead of 2",
              blockingIssues: ["b.mjs exports 2 instead of required 20"],
              suggestions: [],
            }),
          };
          yield { type: "done", finishReason: "stop" };
          return;
        }

        mainStep++;
        if (mainStep === 1) {
          yield { type: "tool_call_delta", index: 0, id: "ra", name: "read_file", argumentsDelta: '{"path":"a.mjs"}' };
          yield { type: "tool_call_done", index: 0 };
          yield { type: "tool_call_delta", index: 1, id: "rb", name: "read_file", argumentsDelta: '{"path":"b.mjs"}' };
          yield { type: "tool_call_done", index: 1 };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (mainStep === 2) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "ea",
            name: "edit_file",
            argumentsDelta: JSON.stringify({ path: "a.mjs", old_str: "1", new_str: "10" }),
          };
          yield { type: "tool_call_done", index: 0 };
          yield {
            type: "tool_call_delta",
            index: 1,
            id: "eb",
            name: "edit_file",
            argumentsDelta: JSON.stringify({ path: "b.mjs", old_str: "1", new_str: "2" }),
          };
          yield { type: "tool_call_done", index: 1 };
          yield {
            type: "tool_call_delta",
            index: 2,
            id: "sh",
            name: "run_shell",
            argumentsDelta: JSON.stringify({ command: "node -e \"console.log('ok')\"" }),
          };
          yield { type: "tool_call_done", index: 2 };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (mainStep === 3) {
          // Attempt finish -> Independent Verifier Gate intercepts!
          yield { type: "text_delta", delta: "Updated a and b." };
          yield { type: "done", finishReason: "stop" };
          return;
        }
        if (mainStep === 4) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "eb2",
            name: "edit_file",
            argumentsDelta: JSON.stringify({ path: "b.mjs", old_str: "2", new_str: "20" }),
          };
          yield { type: "tool_call_done", index: 0 };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        yield { type: "text_delta", delta: "Fixed b.mjs to 20 per verifier feedback." };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const { session, loop } = buildRuntime(dir, provider, { autoVerify: true });
    const res = await loop.runTurn(session, "Set a=10 and b=20", new AbortController().signal);
    const bText = fs.readFileSync(path.join(dir, "b.mjs"), "utf8");
    const passed =
      res.transitions.includes("independent_verifier_gate") &&
      bText.includes("20") &&
      !res.aborted;

    return {
      id: "harness_independent_verifier_gate",
      title: "Independent Read-Only Verifier Gate catches multi-file defect and drives fix",
      category: "verifier_gate",
      passed,
      durationMs: Date.now() - start,
      transitions: res.transitions,
      detail: passed ? "Verifier caught b=2 defect and drove fix to b=20" : "Verifier gate did not drive expected fix",
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function runHarnessRegressionBenchmark(): Promise<HarnessBenchmarkReport> {
  const started = Date.now();
  const results: HarnessScenarioResult[] = [
    await runLivingPlanGateScenario(), await runFileStateGuardScenario(),
    await runFaultRecoveryScenario(), await runStreamingEarlyDispatchScenario(),
    await runVerifierGateScenario(), await runEditEpochStaleEvidenceScenario(),
    await runCrossLayerVerificationTruthScenario(),
  ];
  const passed = results.filter((r) => r.passed).length;
  return {
    generatedAt: new Date().toISOString(),
    total: results.length,
    passed,
    passRate: results.length > 0 ? passed / results.length : 1,
    totalDurationMs: Date.now() - started,
    results,
  };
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
