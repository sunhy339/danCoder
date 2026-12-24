import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DanCoderConfig, LLMProvider, StreamChunk } from "../contracts/types.js";
import { AgentEventBus } from "../core/eventBus.js";
import { ContextManager } from "../core/contextManager.js";
import { ReActLoop } from "../core/reactLoop.js";
import { SessionStore } from "../core/sessionStore.js";
import { classifyUserInputIntent } from "../input/inputIntent.js";
import { createBuiltinTools } from "../tools/builtinTools.js";
import { FileStateTracker } from "../tools/fileStateTracker.js";
import { HookEngine } from "../tools/hookEngine.js";
import { PermissionGate } from "../tools/permissionGate.js";
import { createSandboxBackend } from "../tools/sandbox.js";
import { ToolPipeline } from "../tools/toolPipeline.js";
import type { HarnessScenarioResult } from "./harnessBenchmarkReport.js";

function makeBenchConfig(root: string): DanCoderConfig {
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
    maxContextTokens: 64_000,
    compactThresholdRatio: 0.85,
    maxStepsPerTurn: 16,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 16_384,
    toolTimeoutMs: 10_000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
  };
}

function buildMinimalLoop(dir: string, provider: LLMProvider) {
  const cfg = makeBenchConfig(dir);
  const eventBus = new AgentEventBus();
  const session = new SessionStore(cfg.sessionsDir, `bench_tdd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, cfg.model);
  const hookEngine = new HookEngine(dir, []);
  const permissionGate = new PermissionGate(cfg.permissionMode, eventBus, cfg.permissions);
  const sandbox = createSandboxBackend(cfg);
  const fileStateTracker = new FileStateTracker();
  const pipeline = new ToolPipeline(
    cfg,
    createBuiltinTools({ fileStateTracker }),
    hookEngine,
    permissionGate,
    sandbox,
    eventBus,
    () => session.outputsDir,
    () => session.sessionId,
  );
  const loop = new ReActLoop(cfg, new ContextManager(cfg, []), provider, pipeline, eventBus, () => [], () => 0);
  return { session, loop };
}

/**
 * Scenario 8: Edit-Epoch-Aware TDD Circuit Breaker
 * Legitimate TDD cycle running the EXACT SAME test command 3 times:
 *   run test (red: missing impl) -> write impl -> run test (red: wrong math) -> edit impl -> run test (green!)
 * MUST NOT trip repeat_failure_circuit_breaker and MUST reach empirical_passed.
 */
export async function runTddEditEpochCircuitBreakerScenario(): Promise<HarnessScenarioResult> {
  const start = Date.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-bench-tdd-"));
  try {
    fs.writeFileSync(
      path.join(dir, "math.test.mjs"),
      'import assert from "node:assert/strict";\nimport { add } from "./math.mjs";\nassert.equal(add(4, 6), 10);\nconsole.log("TDD_GREEN");\n',
      "utf8",
    );

    let step = 0;
    const provider: LLMProvider = {
      name: "bench-tdd-circuit",
      async *stream(): AsyncIterable<StreamChunk> {
        step += 1;
        if (step === 1) {
          // Red #1: math.mjs does not exist yet
          yield { type: "tool_call_delta", index: 0, id: "t1", name: "run_shell", argumentsDelta: JSON.stringify({ command: "node math.test.mjs" }) };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (step === 2) {
          // Write buggy initial implementation (workspaceMutationEpoch -> 1)
          yield { type: "tool_call_delta", index: 0, id: "w1", name: "write_file", argumentsDelta: JSON.stringify({ path: "math.mjs", content: "export const add = (a, b) => a + b - 1;\n" }) };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (step === 3) {
          // Red #2: same test command, now fails with AssertionError 9 !== 10
          yield { type: "tool_call_delta", index: 0, id: "t2", name: "run_shell", argumentsDelta: JSON.stringify({ command: "node math.test.mjs" }) };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (step === 4) {
          // Fix implementation (workspaceMutationEpoch -> 2)
          yield { type: "tool_call_delta", index: 0, id: "e1", name: "edit_file", argumentsDelta: JSON.stringify({ path: "math.mjs", old_str: "a + b - 1", new_str: "a + b" }) };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (step === 5) {
          // Green #3: exact same test command must NOT be blocked by CircuitBreaker!
          yield { type: "tool_call_delta", index: 0, id: "t3", name: "run_shell", argumentsDelta: JSON.stringify({ command: "node math.test.mjs" }) };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        yield { type: "text_delta", delta: "TDD cycle completed green." };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const { session, loop } = buildMinimalLoop(dir, provider);
    const res = await loop.runTurn(session, "Implement math.mjs via TDD and pass math.test.mjs", new AbortController().signal);
    const blocked = res.transitions.includes("repeat_failure_circuit_breaker");
    const passed = !blocked && res.verificationState === "empirical_passed" && !res.aborted;

    return {
      id: "harness_tdd_edit_epoch_circuit_breaker",
      title: "Edit-epoch-aware CircuitBreaker allows legitimate TDD red->edit->red->edit->green cycles",
      category: "circuit_breaker",
      passed,
      durationMs: Date.now() - start,
      transitions: res.transitions,
      detail: passed
        ? "3 identical test runs across 2 edits passed green without false breaker block"
        : `blocked=${blocked}, state=${res.verificationState}, aborted=${res.aborted}`,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Scenario 9: Blind Retry & Cross-Epoch Identical-Error Spin Circuit Breaker
 * Part A: Repeating the exact same failing command 3x WITHOUT editing files trips same-epoch breaker on attempt 3.
 * Part B: Repeating the exact same error fingerprint across dummy edits trips cross-epoch spin breaker on attempt 4.
 */
export async function runBlindRetryAndSpinBreakerScenario(): Promise<HarnessScenarioResult> {
  const start = Date.now();
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), "dc-bench-blind-"));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), "dc-bench-spin-"));
  try {
    // Part A: Blind retries without edits
    let stepA = 0;
    const providerA: LLMProvider = {
      name: "bench-blind-retry",
      async *stream(): AsyncIterable<StreamChunk> {
        stepA += 1;
        if (stepA <= 3) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: `b${stepA}`,
            name: "run_shell",
            argumentsDelta: JSON.stringify({ command: 'node -e "console.error(\'BROKEN_ONCE\'); process.exit(1)"' }),
          };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        yield { type: "text_delta", delta: "Stopped after blind retry breaker." };
        yield { type: "done", finishReason: "stop" };
      },
    };
    const runA = buildMinimalLoop(dirA, providerA);
    const resA = await runA.loop.runTurn(runA.session, "Run failing command", new AbortController().signal);
    const blindBlocked = resA.transitions.includes("repeat_failure_circuit_breaker");

    // Part B: Cross-epoch identical error despite dummy file edits
    let stepB = 0;
    let sawCrossEpochMsg = false;
    const providerB: LLMProvider = {
      name: "bench-spin-retry",
      async *stream(payload): AsyncIterable<StreamChunk> {
        stepB += 1;
        const lastTool = [...payload.messages].reverse().find((m) => m.role === "tool");
        if (lastTool?.content.includes("produced the exact same error 3 times in a row despite intervening edits")) {
          sawCrossEpochMsg = true;
        }
        if (stepB === 1 || stepB === 3 || stepB === 5 || stepB === 7) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: `s${stepB}`,
            name: "run_shell",
            argumentsDelta: JSON.stringify({ command: 'node -e "console.error(\'ModuleNotFoundError: No module named foo\'); process.exit(1)"' }),
          };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (stepB === 2 || stepB === 4 || stepB === 6) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: `w${stepB}`,
            name: "write_file",
            argumentsDelta: JSON.stringify({ path: `notes_${stepB}.txt`, content: `v${stepB}\n` }),
          };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        yield { type: "text_delta", delta: "Stopped after cross-epoch spin breaker." };
        yield { type: "done", finishReason: "stop" };
      },
    };
    const runB = buildMinimalLoop(dirB, providerB);
    const resB = await runB.loop.runTurn(runB.session, "Spin on identical error", new AbortController().signal);
    const spinBlocked = resB.transitions.includes("repeat_failure_circuit_breaker") && sawCrossEpochMsg;

    const passed = blindBlocked && spinBlocked;
    return {
      id: "harness_blind_retry_and_spin_breaker",
      title: "CircuitBreaker still blocks blind same-epoch retries AND cross-epoch identical-error spins",
      category: "circuit_breaker",
      passed,
      durationMs: Date.now() - start,
      transitions: [...resA.transitions, ...resB.transitions],
      detail: passed
        ? "Blocked blind retry at attempt 3 and cross-epoch identical error spin at attempt 4"
        : `blindBlocked=${blindBlocked}, spinBlocked=${spinBlocked}, sawCrossEpochMsg=${sawCrossEpochMsg}`,
    };
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
}

/**
 * Scenario 10: Prompt Archetype Intent Routing Contract
 * Verifies deterministic zero-cache-churn intent classification across core user archetypes:
 * pure conceptual Q&A, read-only codebase audit, ambiguous greenfield tool, continuation with
 * trailing <agent_team_directive>, frustration recovery, and concrete edit requests (normal).
 */
export async function runIntentRoutingArchetypesScenario(): Promise<HarnessScenarioResult> {
  const start = Date.now();
  const checks: Array<{ name: string; ok: boolean }> = [
    {
      name: "pure_question_zh",
      ok: classifyUserInputIntent("主流 agent 怎么防止死循环？").kind === "pure_question",
    },
    {
      name: "pure_question_en",
      ok: classifyUserInputIntent("What is the difference between Raft and Paxos?").kind === "pure_question",
    },
    {
      name: "readonly_investigate_zh",
      ok: classifyUserInputIntent("查一下为什么我在我们的 dancoder 上没有看到远程控制").kind === "readonly_investigate",
    },
    {
      name: "readonly_investigate_en",
      ok: classifyUserInputIntent("Inspect src/core/reactLoop.ts and explain why it retried").kind === "readonly_investigate",
    },
    {
      name: "ambiguous_greenfield",
      ok:
        classifyUserInputIntent("帮我写一个 Python 个人月度账单分析小工具，支持读取 CSV 账单并输出汇总报告").kind ===
        "ambiguous_greenfield",
    },
    {
      name: "greenfield_override_proceed",
      ok: classifyUserInputIntent("帮我写一个 Python 账单小工具，直接做别问").kind === "normal",
    },
    {
      name: "continuation_with_team_directive",
      ok:
        classifyUserInputIntent("重新开始\n\n<agent_team_directive>\nAgent Team Mode is ENABLED\n</agent_team_directive>")
          .kind === "continuation",
    },
    {
      name: "frustration_recovery",
      ok: classifyUserInputIntent("还是报错，又错了，换个思路").kind === "frustration_recovery",
    },
    {
      name: "concrete_code_fix_normal",
      ok: classifyUserInputIntent("修复 src/core/reactLoopToolDispatch.ts 里的熔断器 bug 并跑单测").kind === "normal",
    },
  ];
  const failed = checks.filter((c) => !c.ok).map((c) => c.name);
  const passed = failed.length === 0;
  return {
    id: "harness_intent_routing_archetypes",
    title: "Deterministic prompt-archetype intent routing (Q&A / audit / greenfield / recovery / normal)",
    category: "intent_routing",
    passed,
    durationMs: Date.now() - start,
    transitions: [],
    detail: passed
      ? `All ${checks.length} prompt archetype intent checks matched expected routes`
      : `Failed intent checks: ${failed.join(", ")}`,
  };
}
