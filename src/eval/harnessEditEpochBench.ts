import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DanCoderConfig, LLMProvider, StreamChunk } from "../contracts/types.js";
import { AgentEventBus } from "../core/eventBus.js";
import { ContextManager } from "../core/contextManager.js";
import { ReActLoop } from "../core/reactLoop.js";
import { SessionStore } from "../core/sessionStore.js";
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
