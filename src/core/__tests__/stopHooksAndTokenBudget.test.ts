import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HookEngine } from "../../tools/hookEngine.js";
import { AgentEventBus } from "../eventBus.js";
import { SessionStore } from "../sessionStore.js";
import { ContextManager } from "../contextManager.js";
import { ReActLoop } from "../reactLoop.js";
import { createTurnBudgetTracker, evaluateTurnTokenBudget } from "../tokenBudget.js";
import type {
  AgentEvent,
  DanCoderConfig,
  LLMProvider,
  StreamChunk,
} from "../../contracts/types.js";

function makeTempConfig(overrides?: Partial<DanCoderConfig>): {
  root: string;
  sessionsDir: string;
  config: DanCoderConfig;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-file02-test-"));
  const sessionsDir = path.join(root, "sessions");
  const config: DanCoderConfig = {
    workspaceRoot: root,
    sessionsDir,
    baseUrl: "http://127.0.0.1:0",
    apiKey: "test-key",
    model: "primary-model",
    reasoningEffort: "none",
    permissionMode: "auto-edit",
    sandboxMode: "local",
    dockerImage: "node:20",
    maxContextTokens: 64000,
    compactThresholdRatio: 0.85,
    maxStepsPerTurn: 12,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 16384,
    toolTimeoutMs: 10000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
    ...overrides,
  };
  return { root, sessionsDir, config };
}

const noopPipeline = {
  getToolSchemas: () => [],
  executeBatch: async (b: { turnId: string; step: number }) => ({
    turnId: b.turnId,
    step: b.step,
    results: [],
  }),
};

describe("File #02 Deep Audit Fixes (stopHooks.ts + tokenBudget.ts vs hookEngine.ts)", () => {
  it("aggregates multiple blocking Stop hooks, honors JSON decision/continue protocol, and forwards stop_hook_active", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-hook-proto-"));
    const dumpPath = path.join(tmp, "payload.json");
    const h1Script = path.join(tmp, "h1.cjs");
    const h2Script = path.join(tmp, "h2.cjs");
    const hStopScript = path.join(tmp, "hStop.cjs");

    // Hook 1: writes stdin payload to disk and returns JSON block
    fs.writeFileSync(
      h1Script,
      `const fs = require("fs");
const raw = fs.readFileSync(0, "utf8");
fs.writeFileSync(${JSON.stringify(dumpPath)}, raw);
console.log(JSON.stringify({ decision: "block", reason: "Missing lint check" }));
`,
      "utf8",
    );
    // Hook 2: exits with code 2 and stderr reason
    fs.writeFileSync(
      h2Script,
      `console.error("Missing unit tests");
process.exit(2);
`,
      "utf8",
    );
    // Hook 3: explicit preventContinuation override
    fs.writeFileSync(
      hStopScript,
      `console.log(JSON.stringify({ continue: false, stopReason: "Budget exhausted" }));
`,
      "utf8",
    );

    const engine = new HookEngine(tmp, [
      { event: "Stop", command: `node "${h1Script}"` },
      { event: "Stop", command: `node "${h2Script}"` },
    ]);

    const res = await engine.runStop("Done!", false, {
      stopHookActive: true,
      sessionId: "sess_42",
      permissionMode: "auto-edit",
    });

    expect(res.block).toBe(true);
    expect(res.preventContinuation).toBe(false);
    expect(res.blockingReasons).toEqual(["Missing lint check", "Missing unit tests"]);
    expect(res.reason).toContain("Missing lint check");
    expect(res.reason).toContain("Missing unit tests");

    const received = JSON.parse(fs.readFileSync(dumpPath, "utf8")) as Record<string, unknown>;
    expect(received.stop_hook_active).toBe(true);
    expect(received.session_id).toBe("sess_42");
    expect(received.permission_mode).toBe("auto-edit");

    // Now test preventContinuation ({ continue: false }) taking strict precedence over a blocking hook
    const engine2 = new HookEngine(tmp, [
      { event: "Stop", command: `node "${h2Script}"` },
      { event: "Stop", command: `node "${hStopScript}"` },
    ]);
    const res2 = await engine2.runStop("Done!", false);
    expect(res2.preventContinuation).toBe(true);
    expect(res2.block).toBe(false);
    expect(res2.stopReason).toBe("Budget exhausted");
  });

  it("aborts slow external Stop hooks immediately when AbortSignal fires", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-hook-abort-"));
    const slowCmd = `node -e "setTimeout(() => {}, 15000)"`;
    const engine = new HookEngine(tmp, [{ event: "Stop", command: slowCmd, timeoutMs: 15000 }]);

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 120);

    const start = Date.now();
    const res = await engine.runStop("Done", false, { abortSignal: ac.signal });
    const elapsed = Date.now() - start;

    expect(res.preventContinuation).toBe(true);
    expect(res.block).toBe(false);
    expect(elapsed).toBeLessThan(3000);
  });

  it("surfaces non-blocking hook failures and thrown middlewares as warnings without crashing the turn", async () => {
    const { root, sessionsDir, config } = makeTempConfig();
    const engine = new HookEngine(root, [
      { event: "Stop", command: `node -e "console.error('syntax error in lint script');process.exit(1)"` },
    ]);
    engine.registerStop(() => {
      throw new Error("boom in custom stop middleware");
    });

    const stopRes = await engine.runStop("Final reply", false);
    expect(stopRes.block).toBe(false);
    expect(stopRes.warnings?.length).toBe(2);
    expect(stopRes.warnings?.some((w) => w.includes("boom in custom stop middleware"))).toBe(true);
    expect(stopRes.warnings?.some((w) => w.includes("syntax error in lint script"))).toBe(true);

    // Even if onBeforeStop itself throws directly, ReActLoop must catch it and complete the turn cleanly
    const bus = new AgentEventBus();
    const events: AgentEvent[] = [];
    bus.subscribe((e) => events.push(e));
    const session = new SessionStore(sessionsDir, root, config.model);
    const cm = new ContextManager(config);
    const provider: LLMProvider = {
      name: "mock-stop-safe",
      async *stream(): AsyncIterable<StreamChunk> {
        yield { type: "text_delta", delta: "Completed safely." };
        yield { type: "done", finishReason: "stop" };
      },
    };
    const loop = new ReActLoop(
      config,
      cm,
      provider,
      noopPipeline,
      bus,
      () => [],
      () => 0,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => {
        throw new Error("unexpected stop hook crash");
      },
    );
    const res = await loop.runTurn(session, "Do work", new AbortController().signal);
    expect(res.finalText).toBe("Completed safely.");
    expect(events.some((e) => e.type === "system_notice" && e.message.includes("unexpected stop hook crash"))).toBe(true);
  });

  it("evaluates turn token budget with diminishing-returns circuit breaker and skips subagents", () => {
    const tracker = createTurnBudgetTracker();
    // Subagents never trigger token budget continuation
    expect(
      evaluateTurnTokenBudget(tracker, { budget: 10000, usedTokens: 500, isSubagent: true }).action,
    ).toBe("stop");

    // Steps 1..3 continue while below 90%
    const d1 = evaluateTurnTokenBudget(tracker, { budget: 10000, usedTokens: 1000 });
    expect(d1.action).toBe("continue");
    const d2 = evaluateTurnTokenBudget(tracker, { budget: 10000, usedTokens: 2000 });
    expect(d2.action).toBe("continue");
    const d3 = evaluateTurnTokenBudget(tracker, { budget: 10000, usedTokens: 2100 }); // delta 100 (<500), count becomes 3
    expect(d3.action).toBe("continue");

    // Step 4: count is already 3, previous delta was 100 (<500), current delta is 150 (<500) -> diminishing returns stop!
    const d4 = evaluateTurnTokenBudget(tracker, { budget: 10000, usedTokens: 2250 });
    expect(d4.action).toBe("stop");
    if (d4.action === "stop") {
      expect(d4.summary?.diminishingReturns).toBe(true);
      expect(d4.summary?.continuationCount).toBe(3);
    }
  });

  it("defers Plan Completion Gate when background subagents are still running", async () => {
    const { root, sessionsDir, config } = makeTempConfig();
    const bus = new AgentEventBus();
    const events: AgentEvent[] = [];
    bus.subscribe((e) => events.push(e));
    const session = new SessionStore(sessionsDir, root, config.model);
    const cm = new ContextManager(config);

    let llmCalls = 0;
    const provider: LLMProvider = {
      name: "mock-bg-defer",
      async *stream(): AsyncIterable<StreamChunk> {
        llmCalls += 1;
        yield { type: "text_delta", delta: "Waiting for background subagent results." };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const loop = new ReActLoop(
      config,
      cm,
      provider,
      noopPipeline,
      bus,
      () => [],
      () => 0,
      undefined,
      undefined,
      undefined,
      undefined,
      () => ({
        incompleteCount: 2,
        snapshot: "- [ ] s1\n- [ ] s2",
        incompleteSummary: "- [s1] (pending) Build backend\n- [s2] (pending) Build frontend",
      }),
      undefined,
      undefined,
      () => true, // background subagents are actively running
    );

    const res = await loop.runTurn(session, "Delegate tasks", new AbortController().signal);
    expect(llmCalls).toBe(1);
    expect(res.transitions).not.toContain("plan_completion_gate");
    expect(events.some((e) => e.type === "system_notice" && e.message.includes("后台子代理仍在运行"))).toBe(true);
  });
});
