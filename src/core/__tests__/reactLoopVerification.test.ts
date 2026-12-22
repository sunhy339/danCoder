import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DanCoderConfig, LLMProvider, StreamChunk, ToolCallBatch } from "../../contracts/types.js";
import { AgentEventBus } from "../eventBus.js";
import { ContextManager } from "../contextManager.js";
import { SessionStore } from "../sessionStore.js";
import { ReActLoop, type ToolPipelineExecutor } from "../reactLoop.js";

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
});
