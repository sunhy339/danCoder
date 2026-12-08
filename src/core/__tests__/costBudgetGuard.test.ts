import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { DanCoderConfig, LLMProvider, LLMRequestPayload, StreamChunk } from "../../contracts/types.js";
import { ContextManager } from "../contextManager.js";
import { estimateTokensCostUsd, estimateUsageCostUsd } from "../costEstimator.js";
import { AgentEventBus } from "../eventBus.js";
import { ReActLoop } from "../reactLoop.js";
import { SessionStore } from "../sessionStore.js";

function makeConfig(root: string, maxSessionCostUsd: number): DanCoderConfig {
  return {
    workspaceRoot: root,
    sessionsDir: path.join(root, "sessions"),
    baseUrl: "http://127.0.0.1:0",
    apiKey: "test",
    model: "claude-sonnet-4",
    reasoningEffort: "none",
    permissionMode: "bypass",
    sandboxMode: "local",
    dockerImage: "node:20",
    maxContextTokens: 64_000,
    compactThresholdRatio: 0.85,
    maxStepsPerTurn: 10,
    maxSessionCostUsd,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 16384,
    toolTimeoutMs: 5000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
  };
}

describe("Cost estimator & session USD budget guardrail", () => {
  it("estimates costs for Chinese and frontier models including blended token helper", () => {
    const minimaxUsd = estimateUsageCostUsd("minimax-m4", {
      promptTokens: 1_000_000,
      cachedTokens: 500_000,
      completionTokens: 100_000,
      totalTokens: 1_100_000,
    });
    // 0.5M * 0.3 + 0.5M * 0.08 + 0.1M * 1.2 = 0.15 + 0.04 + 0.12 = 0.31
    expect(minimaxUsd).toBeCloseTo(0.31, 4);

    const blended = estimateTokensCostUsd("deepseek-chat", 1_000_000);
    expect(blended).toBeGreaterThan(0.4);
    expect(blended).toBeLessThan(0.6);
    expect(estimateTokensCostUsd("deepseek-chat", 0)).toBe(0);
  });

  it("pauses via ask_continue when session USD budget is exceeded, and supports both decline and approve-more", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-budget-"));
    const cfg = makeConfig(dir, 0.5);
    const bus = new AgentEventBus();
    const session = new SessionStore(cfg.sessionsDir, dir, "budget-s1");

    let stepNum = 0;
    const provider: LLMProvider = {
      name: "mock",
      async *stream(_req: LLMRequestPayload): AsyncIterable<StreamChunk> {
        stepNum++;
        if (stepNum <= 2) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: `c_${stepNum}`,
            name: "noop_tool",
            argumentsDelta: "{}",
          };
          yield { type: "done", finishReason: "tool_calls" };
        } else {
          yield { type: "text_delta", delta: "Completed after budget approval" };
          yield { type: "done", finishReason: "stop" };
        }
      },
    };

    const mockPipeline = {
      getToolSchemas: () => [
        { name: "noop_tool", description: "noop", parameters: { type: "object", properties: {} } },
      ],
      getDeferredToolNames: () => [],
      executeBatch: async (batch: { calls: Array<{ id: string; name: string }> }) => ({
        results: batch.calls.map((c) => ({
          toolCallId: c.id,
          toolName: c.name,
          content: "ok",
          isError: false,
          durationMs: 1,
        })),
      }),
    };

    const cm = new ContextManager(cfg, ["sys"]);
    const loop = new ReActLoop(cfg, cm, provider, mockPipeline as any, bus, () => [], () => 0);

    let simulatedCost = 0.6; // exceeds $0.50 budget on step 2
    loop.setSessionCostProvider(() => simulatedCost);

    const askPrompts: string[] = [];
    // Case 1: User declines extra budget -> aborts cleanly
    const off1 = bus.subscribe((ev) => {
      if (ev.type === "ask_continue") {
        askPrompts.push(ev.reason);
        ev.resolve({ continueRunning: false });
      }
    });
    const res1 = await loop.runTurn(session, "Run expensive task", new AbortController().signal);
    off1();
    expect(res1.aborted).toBe(true);
    expect(askPrompts.length).toBe(1);
    expect(askPrompts[0]).toContain("$0.6000");
    expect(askPrompts[0]).toContain("$0.50");

    // Case 2: User approves extra budget slice -> continues to completion
    stepNum = 0;
    const session2 = new SessionStore(cfg.sessionsDir, dir, "budget-s2");
    const off2 = bus.subscribe((ev) => {
      if (ev.type === "ask_continue") {
        ev.resolve({ continueRunning: true });
      }
    });
    const res2 = await loop.runTurn(session2, "Run and approve extra budget", new AbortController().signal);
    off2();
    expect(res2.aborted).toBe(false);
    expect(res2.finalText).toBe("Completed after budget approval");
  });
});
