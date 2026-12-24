import { describe, it, expect, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DanCoderConfig, LLMProvider, StreamChunk, ToolCallBatch } from "../../contracts/types.js";
import { AgentEventBus } from "../eventBus.js";
import { ContextManager } from "../contextManager.js";
import { SessionStore } from "../sessionStore.js";
import { ReActLoop, type ToolPipelineExecutor } from "../reactLoop.js";
import { detectShellCodeEdits, isTrackedCodeFilePath, snapshotGitDirtyFiles } from "../verificationGates.js";
import { hasPassingEmpiricalEvidence } from "../verificationEvidence.js";
import { VerifierGate } from "../../extensions/verifierGate.js";

function makeTempConfig(overrides?: Partial<DanCoderConfig>): { config: DanCoderConfig; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-react-verify-"));
  const config: DanCoderConfig = {
    protocol: "openai",
    baseUrl: "http://127.0.0.1:1",
    apiKey: "test",
    model: "test-model",
    workspaceRoot: dir,
    maxStepsPerTurn: 10,
    maxContextTokens: 64_000,
    compactThresholdRatio: 0.85,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 16_000,
    toolTimeoutMs: 30_000,
    permissionMode: "bypass",
    reasoningEffort: "medium",
    sandboxMode: "local",
    dockerImage: "",
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
    sessionsDir: dir,
    autoVerify: true,
    ...overrides,
  };
  return { config, dir };
}

function makeScriptedProvider(steps: StreamChunk[][]): LLMProvider {
  let idx = 0;
  return {
    name: "scripted",
    async *stream(): AsyncIterable<StreamChunk> {
      const chunks = steps[Math.min(idx, steps.length - 1)] ?? [];
      idx += 1;
      for (const c of chunks) yield c;
    },
  };
}

describe("ReActLoop fail-closed verification state machine", () => {
  it("reports unavailable (never passed) when independent verifier throws", async () => {
    const { config, dir } = makeTempConfig({ autoVerify: true });
    try {
      const bus = new AgentEventBus();
      const ctx = new ContextManager(config);
      const session = new SessionStore(dir, dir, "test-model", "s1");
      const provider = makeScriptedProvider([
        [
          { type: "tool_call_delta", index: 0, id: "c1", name: "edit_file", argumentsDelta: JSON.stringify({ path: "src/app.ts", old_string: "a", new_string: "b" }) },
          { type: "done", finishReason: "tool_calls" },
        ],
        [
          { type: "tool_call_delta", index: 0, id: "c2", name: "run_shell", argumentsDelta: JSON.stringify({ command: "npm test" }) },
          { type: "done", finishReason: "tool_calls" },
        ],
        [
          { type: "text_delta", delta: "Done." },
          { type: "done", finishReason: "stop" },
        ],
      ]);
      const pipeline: ToolPipelineExecutor = {
        getToolSchemas: () => [],
        executeBatch: async (batch: ToolCallBatch) => ({
          turnId: batch.turnId,
          step: batch.step,
          results: batch.calls.map((c) => ({
            callId: c.id,
            toolName: c.name,
            content: c.name === "run_shell" ? "All tests passed (exit 0)" : "edited",
            isError: false,
            durationMs: 5,
          })),
        }),
      };

      const loop = new ReActLoop(
        config,
        ctx,
        provider,
        pipeline,
        bus,
        () => [],
        () => 0,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async () => {
          throw new Error("relay 503");
        },
      );

      const events: Array<{ type: string; verificationState?: string }> = [];
      bus.subscribe((e) => {
        if (e.type === "turn_end") events.push({ type: e.type, verificationState: e.verificationState });
      });

      const res = await loop.runTurn(session, "fix bug", new AbortController().signal);
      expect(res.verificationState).toBe("unavailable");
      expect(res.transitions).toContain("independent_verifier_gate");
      expect(events[0]?.verificationState).toBe("unavailable");
      const persistedVerification = session.getRecords().find((r) => r.type === "verification");
      expect(persistedVerification).toMatchObject({ type: "verification", state: "unavailable" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports reminder_exhausted when code is modified but verification gate is ignored twice", async () => {
    const { config, dir } = makeTempConfig({ autoVerify: false });
    try {
      const bus = new AgentEventBus();
      const ctx = new ContextManager(config);
      const session = new SessionStore(dir, dir, "test-model", "s2");
      const provider = makeScriptedProvider([
        [
          { type: "tool_call_delta", index: 0, id: "c1", name: "write_file", argumentsDelta: JSON.stringify({ path: "src/index.ts", content: "export const x = 1;" }) },
          { type: "done", finishReason: "tool_calls" },
        ],
        [{ type: "text_delta", delta: "Looks good to me!" }, { type: "done", finishReason: "stop" }],
        [{ type: "text_delta", delta: "Still looks good!" }, { type: "done", finishReason: "stop" }],
        [{ type: "text_delta", delta: "Done without running tests." }, { type: "done", finishReason: "stop" }],
      ]);
      const pipeline: ToolPipelineExecutor = {
        getToolSchemas: () => [],
        executeBatch: async (batch: ToolCallBatch) => ({
          turnId: batch.turnId,
          step: batch.step,
          results: batch.calls.map((c) => ({ callId: c.id, toolName: c.name, content: "written", isError: false, durationMs: 2 })),
        }),
      };

      const loop = new ReActLoop(config, ctx, provider, pipeline, bus, () => [], () => 0);
      const res = await loop.runTurn(session, "write index.ts", new AbortController().signal);
      expect(res.verificationState).toBe("reminder_exhausted");
      expect(res.transitions.filter((t) => t === "verification_gate").length).toBe(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("re-enters the loop when independent verifier blocks and finishes with empirical_passed after fix + test", async () => {
    const { config, dir } = makeTempConfig({ autoVerify: true });
    try {
      const bus = new AgentEventBus();
      const ctx = new ContextManager(config);
      const session = new SessionStore(dir, dir, "test-model", "s3");
      const verifier = vi.fn().mockResolvedValueOnce({
        passed: false,
        state: "blocked",
        summary: "Missing edge case",
        blockingIssues: ["Handle null input"],
      });
      const provider = makeScriptedProvider([
        [
          { type: "tool_call_delta", index: 0, id: "c1", name: "edit_file", argumentsDelta: JSON.stringify({ path: "src/calc.ts", old_string: "a", new_string: "b" }) },
          { type: "done", finishReason: "tool_calls" },
        ],
        [
          { type: "tool_call_delta", index: 0, id: "c2", name: "run_shell", argumentsDelta: JSON.stringify({ command: "npm test" }) },
          { type: "done", finishReason: "tool_calls" },
        ],
        [{ type: "text_delta", delta: "First attempt done." }, { type: "done", finishReason: "stop" }],
        [
          { type: "tool_call_delta", index: 0, id: "c3", name: "edit_file", argumentsDelta: JSON.stringify({ path: "src/calc.ts", old_string: "b", new_string: "c" }) },
          { type: "done", finishReason: "tool_calls" },
        ],
        [
          { type: "tool_call_delta", index: 0, id: "c4", name: "run_shell", argumentsDelta: JSON.stringify({ command: "npm test" }) },
          { type: "done", finishReason: "tool_calls" },
        ],
        [{ type: "text_delta", delta: "Fixed null input and re-tested." }, { type: "done", finishReason: "stop" }],
      ]);
      const pipeline: ToolPipelineExecutor = {
        getToolSchemas: () => [],
        executeBatch: async (batch: ToolCallBatch) => ({
          turnId: batch.turnId,
          step: batch.step,
          results: batch.calls.map((c) => ({ callId: c.id, toolName: c.name, content: "ok", isError: false, durationMs: 2 })),
        }),
      };

      const loop = new ReActLoop(
        config,
        ctx,
        provider,
        pipeline,
        bus,
        () => [],
        () => 0,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        verifier,
      );
      const res = await loop.runTurn(session, "fix calc", new AbortController().signal);
      expect(verifier).toHaveBeenCalledTimes(1);
      expect(res.transitions).toContain("independent_verifier_gate");
      expect(res.finalText).toBe("Fixed null input and re-tested.");
      expect(res.verificationState).toBe("empirical_passed");
      expect(res.verificationEvidence?.length).toBeGreaterThanOrEqual(2);
      expect(res.verificationEvidence?.[0]?.editEpoch).toBe(1);
      expect(res.verificationEvidence?.[1]?.editEpoch).toBe(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("invalidates stale editEpoch evidence when code is edited again without re-verifying", async () => {
    const { config, dir } = makeTempConfig({ autoVerify: false });
    try {
      const bus = new AgentEventBus();
      const ctx = new ContextManager(config);
      const session = new SessionStore(dir, dir, "test-model", "s4");
      const provider = makeScriptedProvider([
        [
          { type: "tool_call_delta", index: 0, id: "c1", name: "edit_file", argumentsDelta: JSON.stringify({ path: "src/app.ts", old_string: "a", new_string: "b" }) },
          { type: "done", finishReason: "tool_calls" },
        ],
        [
          { type: "tool_call_delta", index: 0, id: "c2", name: "run_shell", argumentsDelta: JSON.stringify({ command: "npm test" }) },
          { type: "done", finishReason: "tool_calls" },
        ],
        [
          { type: "tool_call_delta", index: 0, id: "c3", name: "edit_file", argumentsDelta: JSON.stringify({ path: "src/app.ts", old_string: "b", new_string: "c" }) },
          { type: "done", finishReason: "tool_calls" },
        ],
        [{ type: "text_delta", delta: "Tweaked one more line, done!" }, { type: "done", finishReason: "stop" }],
        [{ type: "text_delta", delta: "Still done without re-testing." }, { type: "done", finishReason: "stop" }],
        [{ type: "text_delta", delta: "Final answer without epoch-2 verification." }, { type: "done", finishReason: "stop" }],
      ]);
      const pipeline: ToolPipelineExecutor = {
        getToolSchemas: () => [],
        executeBatch: async (batch: ToolCallBatch) => ({
          turnId: batch.turnId,
          step: batch.step,
          results: batch.calls.map((c) => ({
            callId: c.id,
            toolName: c.name,
            content: c.name === "run_shell" ? "Tests passed" : "edited",
            isError: false,
            durationMs: 3,
          })),
        }),
      };

      const loop = new ReActLoop(config, ctx, provider, pipeline, bus, () => [], () => 0);
      const res = await loop.runTurn(session, "update app", new AbortController().signal);
      expect(res.verificationState).toBe("reminder_exhausted");
      expect(res.verificationEvidence).toHaveLength(1);
      expect(res.verificationEvidence?.[0]).toMatchObject({ kind: "command", exitCode: 0, editEpoch: 1 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("records failed and timed-out verification commands into verificationEvidence", async () => {
    const { config, dir } = makeTempConfig({ autoVerify: false });
    try {
      const bus = new AgentEventBus();
      const ctx = new ContextManager(config);
      const session = new SessionStore(dir, dir, "test-model", "s5");
      const provider = makeScriptedProvider([
        [
          { type: "tool_call_delta", index: 0, id: "c1", name: "edit_file", argumentsDelta: JSON.stringify({ path: "src/app.ts", old_string: "a", new_string: "b" }) },
          { type: "done", finishReason: "tool_calls" },
        ],
        [
          { type: "tool_call_delta", index: 0, id: "c2", name: "run_shell", argumentsDelta: JSON.stringify({ command: "npm test" }) },
          { type: "done", finishReason: "tool_calls" },
        ],
        [{ type: "text_delta", delta: "Tests failed, stopping anyway." }, { type: "done", finishReason: "stop" }],
        [{ type: "text_delta", delta: "Still stopping." }, { type: "done", finishReason: "stop" }],
        [{ type: "text_delta", delta: "Done." }, { type: "done", finishReason: "stop" }],
      ]);
      const pipeline: ToolPipelineExecutor = {
        getToolSchemas: () => [],
        executeBatch: async (batch: ToolCallBatch) => ({
          turnId: batch.turnId,
          step: batch.step,
          results: batch.calls.map((c) => ({
            callId: c.id,
            toolName: c.name,
            content: c.name === "run_shell" ? "Command timed out after 10000ms (exit code 124)" : "edited",
            isError: c.name === "run_shell",
            durationMs: 10000,
          })),
        }),
      };

      const loop = new ReActLoop(config, ctx, provider, pipeline, bus, () => [], () => 0);
      const res = await loop.runTurn(session, "test timeout", new AbortController().signal);
      expect(res.verificationState).toBe("reminder_exhausted");
      expect(res.verificationEditEpoch).toBe(1);
      expect(res.verificationEvidence).toHaveLength(1);
      expect(res.verificationEvidence?.[0]).toMatchObject({
        kind: "command",
        command: "npm test",
        exitCode: 124,
        timedOut: true,
        editEpoch: 1,
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prevents VerifierGate from reusing stale recentMessages exit=0 when explicit turnEvidence is empty, and aligns fail-then-pass semantics", async () => {
    const { config, dir } = makeTempConfig({ autoVerify: true });
    try {
      fs.writeFileSync(path.join(dir, "app.ts"), "export const v = 2;\n", "utf8");
      const gate = new VerifierGate();
      const passProvider = makeScriptedProvider([
        [{ type: "text_delta", delta: JSON.stringify({ passed: true, summary: "Looks good", blockingIssues: [], suggestions: [] }) }, { type: "done", finishReason: "stop" }],
        [{ type: "text_delta", delta: JSON.stringify({ passed: true, summary: "Looks good", blockingIssues: [], suggestions: [] }) }, { type: "done", finishReason: "stop" }],
      ]);
      const staleMessages = [
        { role: "assistant" as const, content: "", toolCalls: [{ id: "old_test", name: "run_shell", arguments: { command: "npm test" } }] },
        { role: "tool" as const, toolCallId: "old_test", toolName: "run_shell", content: "All tests passed\nEXIT_CODE: 0", isError: false },
      ];

      // Explicit empty current-epoch turnEvidence MUST NOT fall back to stale recentMessages
      const staleVerdict = await gate.verify(config, passProvider, {
        workspaceRoot: dir,
        userGoal: "update app",
        modifiedPaths: ["app.ts"],
        recentMessages: staleMessages,
        turnEvidence: [],
      });
      expect(staleVerdict.state).toBe("review_passed");
      expect(staleVerdict.empiricalPassed).toBe(false);

      // Same-epoch fail followed by retry pass MUST match ReActLoop semantics -> empirical_passed
      const retryPassVerdict = await gate.verify(config, passProvider, {
        workspaceRoot: dir,
        userGoal: "update app",
        modifiedPaths: ["app.ts"],
        recentMessages: staleMessages,
        turnEvidence: [
          { kind: "command", command: "npm test", exitCode: 1, editEpoch: 2, complete: true, truncated: false, summary: "fail 1" },
          { kind: "command", command: "npm test", exitCode: 0, editEpoch: 2, complete: true, truncated: false, summary: "pass 2" },
        ],
      });
      expect(retryPassVerdict.state).toBe("empirical_passed");
      expect(retryPassVerdict.empiricalPassed).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("detects content re-modification of an already-dirty git file via shell fingerprints", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-dirty-fp-"));
    try {
      execFileSync("git", ["init"], { cwd: dir, stdio: "ignore", windowsHide: true });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore", windowsHide: true });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: dir, stdio: "ignore", windowsHide: true });
      fs.writeFileSync(path.join(dir, "app.ts"), "export const x = 1;\n", "utf8");
      execFileSync("git", ["add", "app.ts"], { cwd: dir, stdio: "ignore", windowsHide: true });
      execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore", windowsHide: true });

      // Make file dirty once (git status = " M")
      fs.writeFileSync(path.join(dir, "app.ts"), "export const x = 2;\n", "utf8");
      const baseline = snapshotGitDirtyFiles(dir);
      expect(baseline?.size).toBe(1);

      // Re-edit the ALREADY-dirty file (git status stays " M", content changes)
      fs.writeFileSync(path.join(dir, "app.ts"), "export const x = 3;\n", "utf8");
      const diff = detectShellCodeEdits(dir, baseline);
      expect(diff.changedPaths).toContain("app.ts");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("records auto-verification sensor timeout as structured timedOut evidence", async () => {
    const { config, dir } = makeTempConfig({ autoVerify: false });
    try {
      const bus = new AgentEventBus();
      const ctx = new ContextManager(config);
      const session = new SessionStore(dir, dir, "test-model", "s6");
      const provider = makeScriptedProvider([
        [
          { type: "tool_call_delta", index: 0, id: "c1", name: "edit_file", argumentsDelta: JSON.stringify({ path: "src/app.ts", old_string: "a", new_string: "b" }) },
          { type: "done", finishReason: "tool_calls" },
        ],
        [{ type: "text_delta", delta: "Done 1" }, { type: "done", finishReason: "stop" }],
        [{ type: "text_delta", delta: "Done 2" }, { type: "done", finishReason: "stop" }],
        [{ type: "text_delta", delta: "Done 3" }, { type: "done", finishReason: "stop" }],
      ]);
      const pipeline: ToolPipelineExecutor = {
        getToolSchemas: () => [],
        executeBatch: async (batch: ToolCallBatch) => ({
          turnId: batch.turnId,
          step: batch.step,
          results: batch.calls.map((c) => ({ callId: c.id, toolName: c.name, content: "edited", isError: false, durationMs: 2 })),
        }),
      };
      const loop = new ReActLoop(
        config,
        ctx,
        provider,
        pipeline,
        bus,
        () => [],
        () => 0,
        undefined,
        async () => ({ ran: true, command: "npm test", passed: false, timedOut: true, exitCode: 124, output: "timed out" }),
      );
      const res = await loop.runTurn(session, "edit app", new AbortController().signal);
      expect(res.verificationState).toBe("reminder_exhausted");
      expect(res.verificationEvidence?.[0]).toMatchObject({ command: "npm test", exitCode: 124, timedOut: true, editEpoch: 1 });
      expect(isTrackedCodeFilePath("dist/index.html")).toBe(false);
      expect(isTrackedCodeFilePath("build/assets/app.js")).toBe(false);
      expect(isTrackedCodeFilePath("node_modules/pkg/index.js")).toBe(false);
      expect(isTrackedCodeFilePath("src/app.ts")).toBe(true);
      expect(isTrackedCodeFilePath("index.html")).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when browser_smoke has undefined exitCode or complete=false", () => {
    expect(
      hasPassingEmpiricalEvidence([
        { kind: "browser_smoke", complete: true, truncated: false, summary: "missing exitCode" },
      ]),
    ).toBe(false);
    expect(
      hasPassingEmpiricalEvidence([
        { kind: "browser_smoke", exitCode: 0, complete: false, truncated: false, summary: "incomplete smoke" },
      ]),
    ).toBe(false);
    expect(
      hasPassingEmpiricalEvidence([
        { kind: "command", command: "npm test", exitCode: 0, complete: true, truncated: false, summary: "ok" },
        { kind: "browser_smoke", complete: false, truncated: false, summary: "crashed smoke" },
      ]),
    ).toBe(false);
    expect(
      hasPassingEmpiricalEvidence([
        { kind: "browser_smoke", exitCode: 0, timedOut: false, complete: true, truncated: false, summary: "clean smoke" },
      ]),
    ).toBe(true);
  });

  it("defers auto-verification and independent verifier while background subagents are active, and records step-limit wrap-up usage", async () => {
    const { config, dir } = makeTempConfig({ autoVerify: true });
    try {
      // 1. Background subagent active -> stop gates defer cleanly without blocking coordinator yield
      const bus1 = new AgentEventBus();
      const ctx1 = new ContextManager(config);
      const session1 = new SessionStore(dir, dir, "test-model", "bg-defer");
      let sensorCalls = 0;
      let verifierCalls = 0;
      const p1 = makeScriptedProvider([
        [
          { type: "tool_call_delta", index: 0, id: "e1", name: "edit_file", argumentsDelta: JSON.stringify({ path: "src/types.ts", old_string: "a", new_string: "b" }) },
          { type: "done", finishReason: "tool_calls" },
        ],
        [{ type: "text_delta", delta: "等待后台队友完成。" }, { type: "done", finishReason: "stop" }],
      ]);
      const pipe: ToolPipelineExecutor = {
        getToolSchemas: () => [],
        executeBatch: async (b: ToolCallBatch) => ({
          turnId: b.turnId,
          step: b.step,
          results: b.calls.map((c) => ({ callId: c.id, toolName: c.name, content: "ok", isError: false, durationMs: 1 })),
        }),
      };
      const loop1 = new ReActLoop(
        config,
        ctx1,
        p1,
        pipe,
        bus1,
        () => [],
        () => 0,
        undefined,
        async () => { sensorCalls += 1; return { ran: true, command: "npm test", passed: false, exitCode: 1, output: "fail" }; },
        undefined,
        undefined,
        undefined,
        undefined,
        async () => { verifierCalls += 1; return { passed: false, summary: "blocked", blockingIssues: ["x"] }; },
        () => true,
      );
      const res1 = await loop1.runTurn(session1, "edit contract and wait", new AbortController().signal);
      expect(res1.finalText).toBe("等待后台队友完成。");
      expect(sensorCalls).toBe(0);
      expect(verifierCalls).toBe(0);

      // 2. Step-limit wrap-up accumulates its usage into loop cumulative usage
      const bus2 = new AgentEventBus();
      bus2.subscribe((ev) => {
        if (ev.type === "ask_continue") ev.resolve({ continueRunning: false });
      });
      const cfg2 = { ...config, maxStepsPerTurn: 1, autoVerify: false };
      const ctx2 = new ContextManager(cfg2);
      const session2 = new SessionStore(dir, dir, "test-model", "wrap-usage");
      const p2 = makeScriptedProvider([
        [
          { type: "tool_call_delta", index: 0, id: "r1", name: "read_file", argumentsDelta: JSON.stringify({ path: "src/app.ts" }) },
          { type: "usage", usage: { promptTokens: 50, completionTokens: 10, totalTokens: 60 } },
          { type: "done", finishReason: "tool_calls" },
        ],
        [
          { type: "text_delta", delta: "Wrap-up summary." },
          { type: "usage", usage: { promptTokens: 80, completionTokens: 20, totalTokens: 100 } },
          { type: "done", finishReason: "stop" },
        ],
      ]);
      const loop2 = new ReActLoop(cfg2, ctx2, p2, pipe, bus2, () => [], () => 0);
      const res2 = await loop2.runTurn(session2, "inspect app", new AbortController().signal);
      expect(res2.finalText).toBe("Wrap-up summary.");
      expect(res2.usage.totalTokens).toBe(160);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
