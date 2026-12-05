import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type {
  DanCoderConfig,
  LLMProvider,
  LLMRequestPayload,
  StreamChunk,
  ToolCallBatch,
  ToolResultBatch,
} from "../../contracts/types.js";
import { AgentEventBus } from "../eventBus.js";
import { SessionStore } from "../sessionStore.js";
import { ContextManager } from "../contextManager.js";
import { ReActLoop } from "../reactLoop.js";

function makeTempConfig(dir: string): DanCoderConfig {
  return {
    workspaceRoot: dir,
    apiKey: "test",
    baseUrl: "http://localhost",
    model: "mock-model",
    reasoningEffort: "medium",
    permissionMode: "default",
    sandboxMode: "local",
    dockerImage: "node:22-alpine",
    maxContextTokens: 8000,
    compactThresholdRatio: 0.8,
    maxStepsPerTurn: 10,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 20480,
    toolTimeoutMs: 15000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
    sessionsDir: path.join(dir, ".dancoder", "sessions"),
  };
}

class MockProvider implements LLMProvider {
  readonly name = "mock";
  public calls: LLMRequestPayload[] = [];
  private step = 0;

  constructor(private readonly script: StreamChunk[][]) {}

  async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
    this.calls.push(payload);
    const chunks = this.script[this.step] ?? [
      { type: "text_delta", delta: "done" },
      { type: "done", finishReason: "stop" },
    ];
    this.step += 1;
    for (const c of chunks) {
      yield c;
    }
  }
}

describe("core_transform ring subsystem", () => {
  it("persists JSONL, resumes, and builds non-destructive summary_anchor views", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-core-"));
    const cfg = makeTempConfig(tmp);
    const store = new SessionStore(cfg.sessionsDir, tmp, cfg.model);
    store.appendMessage({ role: "user", content: "msg 1" });
    store.appendMessage({ role: "assistant", content: "reply 1" });
    store.appendSummaryAnchor("Goal: build agent. Completed step 1.");
    store.appendMessage({ role: "user", content: "msg 2" });

    // Resume from disk
    const resumed = new SessionStore(cfg.sessionsDir, tmp, cfg.model, store.sessionId);
    expect(resumed.getAllMessages()).toHaveLength(3);
    const active = resumed.getActiveViewMessages();
    expect(active).toHaveLength(2);
    expect(active[0].content).toContain("Goal: build agent");
    expect(active[1].content).toBe("msg 2");
  });

  it("runs a multi-step ReAct loop with tool feedback and steer injection", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-react-"));
    const cfg = makeTempConfig(tmp);
    const session = new SessionStore(cfg.sessionsDir, tmp, cfg.model);
    const bus = new AgentEventBus();
    const ctx = new ContextManager(cfg);

    const provider = new MockProvider([
      [
        { type: "text_delta", delta: "Checking files..." },
        {
          type: "tool_call_delta",
          index: 0,
          id: "call_1",
          name: "read_file",
          argumentsDelta: '{"path":"a.txt"}',
        },
        { type: "usage", usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 } },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text_delta", delta: "All set!" },
        { type: "usage", usage: { promptTokens: 150, completionTokens: 10, totalTokens: 160 } },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const steerQueue = ["Also check formatting"];
    let firstDrain = true;

    const loop = new ReActLoop(
      cfg,
      ctx,
      provider,
      {
        getToolSchemas: () => [
          { name: "read_file", description: "read", parameters: { type: "object" } },
        ],
        executeBatch: async (batch: ToolCallBatch): Promise<ToolResultBatch> => ({
          turnId: batch.turnId,
          step: batch.step,
          results: batch.calls.map((c) => ({
            callId: c.id,
            toolName: c.name,
            content: "file content here",
            isError: false,
            durationMs: 5,
          })),
        }),
      },
      bus,
      () => {
        if (firstDrain) {
          firstDrain = false;
          return [];
        }
        return steerQueue.splice(0);
      },
      () => steerQueue.length,
    );

    const ac = new AbortController();
    const res = await loop.runTurn(session, "Read a.txt", ac.signal);
    expect(res.finalText).toBe("All set!");
    expect(res.aborted).toBe(false);
    expect(res.usage.totalTokens).toBe(280);
    // Second LLM call should contain the injected steer reminder AND persist it in session.jsonl
    const secondCallMsgs = provider.calls[1].messages;
    expect(secondCallMsgs.some((m) => m.content.includes("Also check formatting"))).toBe(true);
    expect(session.getAllMessages().some((m) => m.content.includes("Also check formatting"))).toBe(true);
  });

  it("synthesizes tool_result when aborted mid-tool-batch to keep history valid", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-abort-"));
    const cfg = makeTempConfig(tmp);
    const session = new SessionStore(cfg.sessionsDir, tmp, cfg.model);
    const bus = new AgentEventBus();
    const ctx = new ContextManager(cfg);

    const ac = new AbortController();
    const provider = new MockProvider([
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "call_abort_1",
          name: "run_shell",
          argumentsDelta: '{"command":"sleep 10"}',
        },
        { type: "done", finishReason: "tool_calls" },
      ],
    ]);

    const loop = new ReActLoop(
      cfg,
      ctx,
      provider,
      {
        getToolSchemas: () => [],
        executeBatch: async (batch) => {
          ac.abort();
          return { turnId: batch.turnId, step: batch.step, results: [] };
        },
      },
      bus,
      () => [],
      () => 0,
    );

    const res = await loop.runTurn(session, "Run slow cmd", ac.signal);
    expect(res.aborted).toBe(true);
    const msgs = session.getAllMessages();
    const toolMsg = msgs.find((m) => m.role === "tool" && m.toolCallId === "call_abort_1");
    expect(toolMsg).toBeDefined();
    expect(toolMsg?.isError).toBe(true);
    expect(toolMsg?.content).toContain("Interrupted by user");
  });

  it("calibrates token estimates from real usage and micro-compacts older oversized tool outputs", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-micro-"));
    const cfg = makeTempConfig(tmp);
    const ctx = new ContextManager(cfg);

    ctx.calibrateFromUsage(1000, 1500);
    expect(ctx.getCalibrationFactor()).toBeGreaterThan(1.0);

    const bigOutput = "A".repeat(1200);
    const msgs = [
      { role: "user" as const, content: "task" },
      { role: "tool" as const, toolName: "read_file", content: bigOutput, truncatedRef: "out.log" },
      { role: "assistant" as const, content: "ok 1" },
      { role: "user" as const, content: "next" },
      { role: "assistant" as const, content: "ok 2" },
      { role: "tool" as const, toolName: "read_file", content: bigOutput },
    ];
    const micro = ctx.microCompactMessages(msgs, 3, 600);
    expect(micro.compactedCount).toBe(1);
    expect(micro.messages[1].content).toContain("Micro-compacted read_file output");
    expect(micro.messages[5].content).toBe(bigOutput); // recent message kept intact
  });

  it("deduplicates superseded read_file outputs and preserves Failure Ledger across compaction", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-dedup-"));
    const cfg = makeTempConfig(tmp);
    const session = new SessionStore(cfg.sessionsDir, tmp, cfg.model);
    const ctx = new ContextManager(cfg);

    const oldRead = "line1\n" + "x".repeat(260);
    const newRead = "line1_updated\n" + "y".repeat(260);
    const msgs = [
      { role: "user" as const, content: "inspect a.ts" },
      { role: "assistant" as const, content: "", toolCalls: [{ id: "r1", name: "read_file", arguments: { path: "src/a.ts" } }] },
      { role: "tool" as const, toolCallId: "r1", toolName: "read_file", content: oldRead },
      { role: "assistant" as const, content: "", toolCalls: [{ id: "r2", name: "read_file", arguments: { path: "src/a.ts" } }] },
      { role: "tool" as const, toolCallId: "r2", toolName: "read_file", content: newRead },
    ];
    const micro = ctx.microCompactMessages(msgs, 1, 600, 3);
    expect(micro.compactedCount).toBe(1);
    expect(micro.messages[2].content).toContain("Superseded read_file(src/a.ts)");
    expect(micro.messages[4].content).toBe(newRead);

    // Failure ledger preserved in compaction prompt
    ctx.recordFailure(session.sessionId, "run_shell (npm test): missing vitest config");
    session.appendMessage({ role: "user", content: "fix it" });
    session.appendMessage({ role: "assistant", content: "trying..." });
    session.appendMessage({ role: "user", content: "continue" });

    const mockProv = new MockProvider([[{ type: "text_delta", delta: "Summary with Tried & Failed" }, { type: "done", finishReason: "stop" }]]);
    await ctx.compact(session, mockProv);
    expect(mockProv.calls[0].messages[0].content).toContain("Recorded Failed Attempts");
    expect(mockProv.calls[0].messages[0].content).toContain("missing vitest config");
  });

  it("triggers sensor-driven Verification Gate once after code edits without verification", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-vgate-"));
    const cfg = makeTempConfig(tmp);
    const session = new SessionStore(cfg.sessionsDir, tmp, cfg.model);
    const bus = new AgentEventBus();
    const ctx = new ContextManager(cfg);

    const notices: string[] = [];
    bus.subscribe((ev) => {
      if (ev.type === "system_notice") notices.push(ev.message);
    });

    const provider = new MockProvider([
      // Step 1: edit code file
      [
        { type: "tool_call_delta", index: 0, id: "e1", name: "edit_file", argumentsDelta: '{"path":"app.ts"}' },
        { type: "done", finishReason: "tool_calls" },
      ],
      // Step 2: tries to finish without verifying -> Verification Gate nudges!
      [
        { type: "text_delta", delta: "Done editing!" },
        { type: "done", finishReason: "stop" },
      ],
      // Step 3: runs test command
      [
        { type: "tool_call_delta", index: 0, id: "t1", name: "run_shell", argumentsDelta: '{"command":"npm test"}' },
        { type: "done", finishReason: "tool_calls" },
      ],
      // Step 4: finishes cleanly
      [
        { type: "text_delta", delta: "Verified and done!" },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const loop = new ReActLoop(
      cfg,
      ctx,
      provider,
      {
        getToolSchemas: () => [],
        executeBatch: async (batch) => ({
          turnId: batch.turnId,
          step: batch.step,
          results: batch.calls.map((c) => ({
            callId: c.id,
            toolName: c.name,
            content: "ok",
            isError: false,
            durationMs: 2,
          })),
        }),
      },
      bus,
      () => [],
      () => 0,
    );

    const res = await loop.runTurn(session, "Edit app.ts", new AbortController().signal);
    expect(res.finalText).toBe("Verified and done!");
    expect(notices.some((n) => n.includes("Verification gate:"))).toBe(true);
    expect(provider.calls.length).toBe(4);
  });

  it("routes compact() to fastModel and deterministically appends durable progress anchor", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-fast-anchor-"));
    const cfg = makeTempConfig(tmp);
    cfg.model = "strong-model-v1";
    cfg.fastModel = "fast-mini-v1";
    const session = new SessionStore(cfg.sessionsDir, tmp, cfg.model);
    session.appendMessage({ role: "user", content: "Build 4 modules" });
    session.appendMessage({ role: "assistant", content: "Finished module 1" });
    session.appendMessage({ role: "user", content: "Continue to module 2" });

    const seenPayloads: LLMRequestPayload[] = [];
    const mockProvider: LLMProvider = {
      name: "mock-fast",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        seenPayloads.push(payload);
        yield { type: "text_delta", delta: "Concise summary of prior work." };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const ctx = new ContextManager(cfg);
    const anchor = "=== Durable Progress Anchor (Authoritative) ===\n  [x] 1. Module A\n  [ ] 2. Module B";
    const out = await ctx.compact(session, mockProvider, undefined, undefined, anchor);
    expect(seenPayloads[0]?.model).toBe("fast-mini-v1");
    expect(seenPayloads[0]?.reasoningEffort).toBe("none");
    expect(out).toContain("Concise summary of prior work.");
    expect(out).toContain("[ ] 2. Module B");
    const active = session.getActiveViewMessages();
    expect(active[0]?.content).toContain("=== Durable Progress Anchor (Authoritative) ===");
  });
});
