import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DanCoderConfig, LLMProvider, StreamChunk } from "../contracts/types.js";
import { AgentEventBus } from "../core/eventBus.js";
import { ContextManager } from "../core/contextManager.js";
import { ReActLoop } from "../core/reactLoop.js";
import { SessionStore } from "../core/sessionStore.js";
import { VerifierGate } from "../extensions/verifierGate.js";
import { createBuiltinTools } from "../tools/builtinTools.js";
import { FileStateTracker } from "../tools/fileStateTracker.js";
import { HookEngine } from "../tools/hookEngine.js";
import { PermissionGate } from "../tools/permissionGate.js";
import { createSandboxBackend } from "../tools/sandbox.js";
import { normalizeToolArguments } from "../tools/toolCallAdapter.js";
import { ToolPipeline } from "../tools/toolPipeline.js";
import type { HarnessScenarioResult } from "./harnessRegressionSuite.js";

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
    maxStepsPerTurn: 12,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 16_384,
    toolTimeoutMs: 10_000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
  };
}

/**
 * Scenario 6: Edit-Epoch Stale-Evidence & Empty-Arg Normalization Guard
 * Verifies two real-world harness traps:
 * 1) edit -> pass test (epoch 1) -> edit again (epoch 2) -> finish without re-verifying
 *    MUST NOT report `empirical_passed`; must fire verification gate and finish `reminder_exhausted`
 *    while preserving epoch-1 evidence for auditability.
 * 2) OpenAI Responses API strict tool calls emitting empty strings ("") / 0 for optional args
 *    (e.g. delegate_subagent model="", reasoning_effort="", max_steps=0) normalize cleanly.
 */
export async function runEditEpochStaleEvidenceScenario(): Promise<HarnessScenarioResult> {
  const start = Date.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-bench-epoch-"));
  try {
    fs.writeFileSync(path.join(dir, "calc.mjs"), "export const add = (a, b) => a + b;\n", "utf8");
    const cfg = makeBenchConfig(dir);
    const eventBus = new AgentEventBus();
    const session = new SessionStore(cfg.sessionsDir, `bench_epoch_${Date.now()}`, cfg.model);
    const hookEngine = new HookEngine(dir, []);
    const permissionGate = new PermissionGate(cfg.permissionMode, eventBus, cfg.permissions);
    const sandbox = createSandboxBackend(cfg);
    const fileStateTracker = new FileStateTracker();

    const tools = createBuiltinTools({ fileStateTracker });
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

    let turn = 0;
    const provider: LLMProvider = {
      name: "bench-edit-epoch",
      async *stream(): AsyncIterable<StreamChunk> {
        turn += 1;
        if (turn === 1) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "ep_1",
            name: "read_file",
            argumentsDelta: JSON.stringify({ path: "calc.mjs" }),
          };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (turn === 2) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "ep_2",
            name: "edit_file",
            argumentsDelta: JSON.stringify({ path: "calc.mjs", old_str: "a + b", new_str: "a + b + 1" }),
          };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (turn === 3) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "ep_3",
            name: "run_shell",
            argumentsDelta: JSON.stringify({ command: "node --check calc.mjs", cwd: "", timeout_ms: 0 }),
          };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (turn === 4) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "ep_4",
            name: "edit_file",
            argumentsDelta: JSON.stringify({ path: "calc.mjs", old_str: "a + b + 1", new_str: "a + b + 2" }),
          };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        yield { type: "text_delta", delta: `Finishing without re-verifying (attempt ${turn - 4}).` };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const loop = new ReActLoop(cfg, new ContextManager(cfg, []), provider, pipeline, eventBus, () => [], () => 0);
    const res = await loop.runTurn(session, "Update calc.mjs", new AbortController().signal);

    const normalizedSubagent = normalizeToolArguments("delegate_subagent", {
      role: "Explore",
      task: "inspect calc.mjs",
      name: "",
      model: "",
      reasoning_effort: "",
      max_steps: 0,
    });
    const subagentNormalizedOk =
      normalizedSubagent.role === "Explore" &&
      normalizedSubagent.task === "inspect calc.mjs" &&
      !("name" in normalizedSubagent) &&
      !("model" in normalizedSubagent) &&
      !("reasoning_effort" in normalizedSubagent) &&
      !("max_steps" in normalizedSubagent);

    const epoch1Ev = res.verificationEvidence?.find((ev) => ev.editEpoch === 1 && ev.exitCode === 0);
    const gateFires = res.transitions.filter((t) => t === "verification_gate").length;
    const passed =
      res.verificationState === "reminder_exhausted" &&
      Boolean(epoch1Ev) &&
      gateFires === 2 &&
      subagentNormalizedOk &&
      !res.aborted;

    return {
      id: "harness_edit_epoch_stale_evidence_guard",
      title: "Edit-Epoch invalidates stale passing tests & strips OpenAI empty optional args",
      category: "verifier_gate",
      passed,
      durationMs: Date.now() - start,
      transitions: res.transitions,
      detail: passed
        ? "Epoch-1 pass preserved as stale, epoch-2 unverified edit reported reminder_exhausted, empty optional args stripped"
        : `state=${res.verificationState}, gates=${gateFires}, epoch1=${Boolean(epoch1Ev)}, norm=${subagentNormalizedOk}`,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Scenario 7: Cross-Layer Verification Single Source of Truth
 * Verifies in a real git workspace with production VerifierGate wiring (turnEvidence + recentMessages):
 * 1) edit_file makes app.mjs dirty (epoch 1), node --check passes (epoch 1).
 * 2) run_shell re-modifies the ALREADY-dirty app.mjs (git status stays " M") -> content fingerprint bumps epoch 2!
 * 3) Finishing without re-verifying triggers VerifierGate with turnEvidence=[] + stale recentMessages(exit=0):
 *    VerifierGate MUST NOT upgrade to empirical_passed (stays review_passed),
 *    and ReActLoop finishes with verificationEditEpoch=2 and verificationState=reminder_exhausted.
 */
export async function runCrossLayerVerificationTruthScenario(): Promise<HarnessScenarioResult> {
  const start = Date.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-bench-truth-"));
  try {
    execFileSync("git", ["init"], { cwd: dir, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["config", "user.email", "bench@example.com"], { cwd: dir, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["config", "user.name", "Bench"], { cwd: dir, stdio: "ignore", windowsHide: true });
    fs.writeFileSync(path.join(dir, "app.mjs"), "export const v = 1;\n", "utf8");
    fs.writeFileSync(path.join(dir, "app.test.mjs"), 'import test from "node:test"; test("ok", () => {});\n', "utf8");
    execFileSync("git", ["add", "app.mjs", "app.test.mjs"], { cwd: dir, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore", windowsHide: true });

    const cfg = { ...makeBenchConfig(dir), autoVerify: true };
    const eventBus = new AgentEventBus();
    const session = new SessionStore(cfg.sessionsDir, `bench_truth_${Date.now()}`, cfg.model);
    const hookEngine = new HookEngine(dir, []);
    const permissionGate = new PermissionGate(cfg.permissionMode, eventBus, cfg.permissions);
    const sandbox = createSandboxBackend(cfg);
    const fileStateTracker = new FileStateTracker();
    const verifierGate = new VerifierGate();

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

    let mainStep = 0;
    let verifierStateObserved: string | undefined;
    let verifierEmpiricalObserved: boolean | undefined;

    const provider: LLMProvider = {
      name: "bench-cross-layer-truth",
      async *stream(payload): AsyncIterable<StreamChunk> {
        if (payload.stablePrefix.includes("Independent Verifier")) {
          yield {
            type: "text_delta",
            delta: JSON.stringify({ passed: true, summary: "Static review ok", blockingIssues: [], suggestions: [] }),
          };
          yield { type: "done", finishReason: "stop" };
          return;
        }
        mainStep += 1;
        if (mainStep === 1) {
          yield { type: "tool_call_delta", index: 0, id: "t1", name: "read_file", argumentsDelta: JSON.stringify({ path: "app.mjs" }) };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (mainStep === 2) {
          yield { type: "tool_call_delta", index: 0, id: "t2", name: "edit_file", argumentsDelta: JSON.stringify({ path: "app.mjs", old_str: "1", new_str: "2" }) };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (mainStep === 3) {
          yield { type: "tool_call_delta", index: 0, id: "t3", name: "run_shell", argumentsDelta: JSON.stringify({ command: "node --test app.test.mjs" }) };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (mainStep === 4) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "t4",
            name: "run_shell",
            argumentsDelta: JSON.stringify({ command: `node -e "require('fs').writeFileSync('app.mjs', 'export const v = 3;\\n')"` }),
          };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        yield { type: "text_delta", delta: `Finishing after dirty-file shell edit (attempt ${mainStep - 4}).` };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const loop = new ReActLoop(
      cfg,
      new ContextManager(cfg, []),
      provider,
      pipeline,
      eventBus,
      () => [],
      () => 0,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async (userGoal, modifiedPaths, finalText, abortSignal, turnEvidence) => {
        const verdict = await verifierGate.verify(
          cfg,
          provider,
          {
            workspaceRoot: dir,
            userGoal,
            modifiedPaths,
            finalAssistantText: finalText,
            turnEvidence,
            recentMessages: session.getActiveViewMessages(),
          },
          abortSignal,
        );
        verifierStateObserved = verdict.state;
        verifierEmpiricalObserved = verdict.empiricalPassed;
        return verdict;
      },
    );

    const res = await loop.runTurn(session, "Update app.mjs cleanly", new AbortController().signal);
    const passed =
      res.verificationEditEpoch === 2 &&
      res.verificationState === "reminder_exhausted" &&
      verifierStateObserved === "review_passed" &&
      verifierEmpiricalObserved === false &&
      !res.aborted;

    return {
      id: "harness_cross_layer_verification_truth",
      title: "Dirty-file shell edit bumps editEpoch & VerifierGate rejects stale message exit=0",
      category: "verifier_gate",
      passed,
      durationMs: Date.now() - start,
      transitions: res.transitions,
      detail: passed
        ? "Dirty-file shell edit bumped epoch=2, VerifierGate stayed review_passed (not empirical_passed), turn reported reminder_exhausted"
        : `epoch=${res.verificationEditEpoch}, state=${res.verificationState}, verifierState=${verifierStateObserved}, verifierEmp=${verifierEmpiricalObserved}`,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
