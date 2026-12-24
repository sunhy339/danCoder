import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ContextManager,
  adjustSliceStartToPreserveToolPairs,
  buildPostCompactFileRestoreSection,
  computeAutoCompactThreshold,
  computeSafeMicroCompactCutoff,
  extractStructuredCompactSummary,
  groupMessagesByApiRound,
  isColdCacheIdleGap,
  shouldTripCompactBreaker,
  stripImagesFromMessages,
} from "../contextManager.js";
import { SessionStore } from "../sessionStore.js";
import { AgentEventBus } from "../eventBus.js";
import { ReActLoop } from "../reactLoop.js";
import { ContextLengthExceededError } from "../llmProvider.js";
import type { ChatMessage, DanCoderConfig, LLMProvider, LLMRequestPayload, StreamChunk } from "../../contracts/types.js";

function makeTempConfig(): { root: string; sessionsDir: string; config: DanCoderConfig } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-compact-test-"));
  const sessionsDir = path.join(root, "sessions");
  const config: DanCoderConfig = {
    workspaceRoot: root,
    sessionsDir,
    baseUrl: "http://127.0.0.1:0",
    apiKey: "test-key",
    model: "test-model",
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
  };
  return { root, sessionsDir, config };
}

describe("Block 3: 3-Tier Context Compaction & Media Recovery", () => {
  it("micro-compacts verbose I/O tools while preserving plan/task/subagent results and counts images in tokens", () => {
    const { config } = makeTempConfig();
    const cm = new ContextManager(config);
    const big = "X".repeat(1200);
    const msgs: ChatMessage[] = [
      { role: "tool", toolCallId: "1", toolName: "run_shell", content: big },
      { role: "tool", toolCallId: "2", toolName: "task_list", content: big },
      { role: "tool", toolCallId: "3", toolName: "delegate_subagent", content: big },
      { role: "user", content: "recent 1" },
      { role: "assistant", content: "recent 2" },
    ];

    const res = cm.microCompactMessages(msgs, 2, 600);
    expect(res.compactedCount).toBe(1);
    expect(res.messages[0].content).toContain("[Micro-compacted run_shell output");
    expect(res.messages[1].content).toBe(big);
    expect(res.messages[2].content).toBe(big);

    const noImgTokens = cm.estimatePayloadTokens([{ role: "user", content: "hi" }], []);
    const withImgTokens = cm.estimatePayloadTokens(
      [
        {
          role: "user",
          content: "hi",
          images: [
            { path: "a.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA" },
            { path: "b.png", mimeType: "image/png", dataUrl: "data:image/png;base64,BB" },
          ],
        },
      ],
      [],
    );
    expect(withImgTokens - noImgTokens).toBe(3600);
  });

  it("strips <analysis> drafting scratchpad and extracts structured <summary> body", () => {
    const raw = `<analysis>
Step 1: looked at foo.ts
Step 2: checked bar.ts
</analysis>
<summary>
1. Primary Request & Intent: Fix auth timeout
2. Exact Next Step: Run vitest
</summary>`;
    const cleaned = extractStructuredCompactSummary(raw);
    expect(cleaned).not.toContain("<analysis>");
    expect(cleaned).not.toContain("looked at foo.ts");
    expect(cleaned).toContain("1. Primary Request & Intent: Fix auth timeout");
  });

  it("peels oldest 35% messages when compact() itself overflows context", async () => {
    const { root, sessionsDir, config } = makeTempConfig();
    const cm = new ContextManager(config);
    const session = new SessionStore(sessionsDir, root, config.model);
    for (let i = 0; i < 8; i++) {
      session.appendMessage({ role: i % 2 === 0 ? "user" : "assistant", content: `turn ${i}: ${"A".repeat(400)}` });
    }

    let attempts = 0;
    const seenLengths: number[] = [];
    const provider: LLMProvider = {
      name: "mock-peel",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        attempts += 1;
        seenLengths.push(payload.messages[0].content.length);
        if (attempts === 1) {
          throw new ContextLengthExceededError("prompt is too long");
        }
        yield {
          type: "text_delta",
          delta: "<analysis>draft</analysis><summary>1. Primary Request: Recovered after peel</summary>",
        };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const summary = await cm.compact(session, provider);
    expect(attempts).toBe(2);
    expect(seenLengths[1]).toBeLessThan(seenLengths[0]);
    expect(summary).toContain("1. Primary Request: Recovered after peel");
  });

  it("recovers from 413/context overflow by stripping images before resorting to compaction", async () => {
    const { root, sessionsDir, config } = makeTempConfig();
    const cm = new ContextManager(config);
    const bus = new AgentEventBus();
    const session = new SessionStore(sessionsDir, root, config.model);

    let callCount = 0;
    const sawImages: boolean[] = [];
    const provider: LLMProvider = {
      name: "mock-413",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        callCount += 1;
        const hasImg = payload.messages.some((m) => Boolean(m.images && m.images.length > 0));
        sawImages.push(hasImg);
        if (hasImg) {
          throw new ContextLengthExceededError("HTTP 413 Request Entity Too Large");
        }
        yield { type: "text_delta", delta: "Answered after stripping image." };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const loop = new ReActLoop(
      config,
      cm,
      provider,
      {
        getToolSchemas: () => [],
        executeBatch: async (b) => ({ turnId: b.turnId, step: b.step, results: [] }),
      },
      bus,
      () => [],
      () => 0,
    );

    const res = await loop.runTurn(session, "Inspect screenshot", new AbortController().signal, [
      { path: "shot.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" },
    ]);
    expect(callCount).toBe(2);
    expect(sawImages).toEqual([true, false]);
    expect(res.transitions).toEqual(["media_strip_retry"]);
    expect(res.finalText).toBe("Answered after stripping image.");

    // Direct helper check for keepLatestUserImages
    const stripped = stripImagesFromMessages(
      [
        { role: "user", content: "old", images: [{ path: "1.png", mimeType: "image/png", dataUrl: "x" }] },
        { role: "user", content: "new", images: [{ path: "2.png", mimeType: "image/png", dataUrl: "y" }] },
      ],
      true,
    );
    expect(stripped.strippedCount).toBe(1);
    expect(stripped.messages[0].images).toBeUndefined();
    expect(stripped.messages[1].images?.length).toBe(1);
  });

  it("trips auto-compact circuit breaker on consecutive failures or rapid-refill thrashing", () => {
    expect(
      shouldTripCompactBreaker(
        { consecutiveFailures: 3, consecutiveRapidRefills: 0, lastCompactStep: 0, lastPostCompactTokens: 0 },
        5,
        50000,
      ),
    ).toEqual({ tripped: true, reason: "consecutive_failures" });

    expect(
      shouldTripCompactBreaker(
        { consecutiveFailures: 0, consecutiveRapidRefills: 2, lastCompactStep: 10, lastPostCompactTokens: 42000 },
        12,
        50000,
      ),
    ).toEqual({ tripped: true, reason: "rapid_refill_thrashing" });

    // Useful compaction that freed plenty of room must NOT trip
    expect(
      shouldTripCompactBreaker(
        { consecutiveFailures: 0, consecutiveRapidRefills: 2, lastCompactStep: 10, lastPostCompactTokens: 15000 },
        12,
        50000,
      ),
    ).toEqual({ tripped: false });
  });
});

describe("File #06 Deep Audit Fixes (microCompact.ts + apiMicrocompact.ts)", () => {
  it("never slices through the middle of a parallel role=tool batch when computing safe cutoff", () => {
    const big = "Y".repeat(900);
    const msgs: ChatMessage[] = [
      { role: "user", content: "step 1" },
      { role: "assistant", content: "reading old file" },
      { role: "tool", toolCallId: "old1", toolName: "read_file", content: big },
      { role: "assistant", content: "reading 8 files in parallel" },
      ...Array.from({ length: 8 }, (_, i) => ({
        role: "tool" as const,
        toolCallId: `par_${i}`,
        toolName: "read_file",
        content: big,
      })),
    ];
    // Total length = 12; naive length - 6 = 6 would slice right into the 8 parallel tool results!
    const safeCutoff = computeSafeMicroCompactCutoff(msgs, 6);
    expect(safeCutoff).toBe(4); // Right before the 8-tool parallel batch (index 4..11)

    const { config } = makeTempConfig();
    const cm = new ContextManager(config);
    const res = cm.microCompactMessages(msgs, 6, 600);
    expect(res.compactedCount).toBe(1); // Only old1 compacted!
    expect(res.messages[2].content).toContain("[Micro-compacted read_file output");
    for (let i = 4; i < msgs.length; i++) {
      expect(res.messages[i].content).toBe(big); // All 8 recent parallel tool results intact!
    }
  });

  it("triggers zero-penalty time-based microcompact when idle gap exceeds cold-cache threshold", () => {
    const { root, sessionsDir, config } = makeTempConfig();
    const cm = new ContextManager(config);
    const session = new SessionStore(sessionsDir, root, config.model);
    const oldTs = Date.now() - 20 * 60 * 1000; // 20 minutes ago (cold cache)
    const staleBody = "S".repeat(500);

    session.appendMessage({ role: "user", content: "inspect repo", timestamp: oldTs });
    session.appendMessage({ role: "assistant", content: "checking", timestamp: oldTs });
    session.appendMessage({ role: "tool", toolCallId: "t1", toolName: "run_shell", content: staleBody, timestamp: oldTs });
    session.appendMessage({ role: "assistant", content: "done checking", timestamp: oldTs });
    session.appendMessage({ role: "user", content: "next question", timestamp: Date.now() });
    session.appendMessage({ role: "assistant", content: "still recent", timestamp: oldTs });
    session.appendMessage({ role: "user", content: "follow up", timestamp: Date.now() });

    expect(isColdCacheIdleGap(session.getActiveViewMessages(), Date.now(), 10 * 60 * 1000)).toBe(true);
    // Token count is tiny (far below 65% watermark), yet cold-cache microcompact still cleans stale tool output!
    const built = cm.buildPayload(session, [], [], undefined, {
      nowMs: Date.now(),
      coldCacheIdleGapMs: 10 * 60 * 1000,
    });
    expect(built.microCompactedCount).toBe(1);
    expect(built.payload.messages[2].content).toContain("[Micro-compacted run_shell output");
  });

  it("excludes unsent historical m.thinking from estimatePayloadTokens", () => {
    const { config } = makeTempConfig();
    const cm = new ContextManager(config);
    const withoutThinking = cm.estimatePayloadTokens(
      [{ role: "assistant", content: "short answer" }],
      [],
    );
    const withHugeThinking = cm.estimatePayloadTokens(
      [{ role: "assistant", content: "short answer", thinking: "T".repeat(20_000) }],
      [],
    );
    expect(withHugeThinking).toBe(withoutThinking);
  });

  it("keeps frozen microCompact prefix byte-identical when the same file is re-read after cutoff", () => {
    const { config } = makeTempConfig();
    const cm = new ContextManager(config);
    const body = "export const value = 42;\n".repeat(12); // > 200 chars, < 600 chars
    const baseMessages = [
      { role: "user" as const, content: "inspect a.ts" },
      {
        role: "assistant" as const,
        content: "",
        toolCalls: [{ id: "r1", name: "read_file", arguments: { path: "src/a.ts" } }],
      },
      { role: "tool" as const, toolCallId: "r1", toolName: "read_file", content: body },
      { role: "assistant" as const, content: "inspected" },
    ];
    const cutoff = 3;
    const scanLimitAtFreeze = baseMessages.length;
    const before = cm.microCompactMessages(baseMessages, 6, 600, cutoff, scanLimitAtFreeze);
    const withLaterReread = cm.microCompactMessages(
      [
        ...baseMessages,
        { role: "user" as const, content: "re-read a.ts" },
        {
          role: "assistant" as const,
          content: "",
          toolCalls: [{ id: "r2", name: "read_file", arguments: { path: "src/a.ts" } }],
        },
        { role: "tool" as const, toolCallId: "r2", toolName: "read_file", content: body },
      ],
      6,
      600,
      cutoff,
      scanLimitAtFreeze,
    );
    expect(withLaterReread.messages[2].content).toBe(before.messages[2].content);
    expect(withLaterReread.messages[2].content).toBe(body);
  });
});

describe("File #07 Deep Audit Fixes (autoCompact.ts + promptTooLongRecovery.ts)", () => {
  it("clamps auto-compact threshold to preserve summary-output and buffer headroom on both small and large windows", () => {
    // 200K window with aggressive 0.98 ratio must still clamp below effective(180K) - buffer(13K) = 167K
    expect(computeAutoCompactThreshold(200_000, 0.98)).toBe(167_000);
    // 200K window with conservative 0.60 ratio honors user's 120K ratio
    expect(computeAutoCompactThreshold(200_000, 0.6)).toBe(120_000);
    // Small 16K window scales reserve (1.6K) and buffer (1.04K) -> headroom threshold 13,360
    expect(computeAutoCompactThreshold(16_000, 0.9)).toBe(13_360);
  });

  it("learns provider context ceiling from rejected request size when 413 omits explicit token limit", async () => {
    const { root, sessionsDir, config } = makeTempConfig();
    config.maxContextTokens = 200_000;
    const cm = new ContextManager(config);
    const bus = new AgentEventBus();
    const session = new SessionStore(sessionsDir, root, config.model);
    // Seed ~10,000+ estimated tokens (>= 8,000 threshold, < 200,000 configured)
    const chunk = "code_line ".repeat(4_000);
    session.appendMessage({ role: "user", content: chunk });
    session.appendMessage({ role: "assistant", content: "noted" });

    let mainCalls = 0;
    const provider: LLMProvider = {
      name: "mock-silent-413",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        if (payload.tools.length === 0 && payload.stablePrefix.includes("session compactor")) {
          yield { type: "text_delta", delta: "<summary>Compact summary</summary>" };
          yield { type: "done", finishReason: "stop" };
          return;
        }
        mainCalls += 1;
        if (mainCalls === 1) {
          // Gateway gives NO numeric limit in error string
          throw new ContextLengthExceededError("HTTP 413 Request Entity Too Large");
        }
        yield { type: "text_delta", delta: "Recovered from silent 413." };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const loop = new ReActLoop(
      config,
      cm,
      provider,
      {
        getToolSchemas: () => [{ name: "read_file", description: "read", parameters: {} }],
        executeBatch: async (b) => ({ turnId: b.turnId, step: b.step, results: [] }),
      },
      bus,
      () => [],
      () => 0,
    );

    const res = await loop.runTurn(session, "Continue work", new AbortController().signal);
    expect(res.finalText).toBe("Recovered from silent 413.");
    const learned = cm.getLearnedContextLimit(config.model);
    expect(learned).toBeDefined();
    expect(learned!).toBeGreaterThanOrEqual(8_000);
    expect(learned!).toBeLessThan(200_000);
  });

  it("exits cleanly without counting abort as a compaction failure when user aborts mid-compaction", async () => {
    const { root, sessionsDir, config } = makeTempConfig();
    config.maxContextTokens = 4_000;
    config.compactThresholdRatio = 0.5;
    const cm = new ContextManager(config, ["STABLE ".repeat(600)]);
    const bus = new AgentEventBus();
    const session = new SessionStore(sessionsDir, root, config.model);
    session.appendMessage({ role: "user", content: "hi" });
    session.appendMessage({ role: "assistant", content: "hello" });

    const ac = new AbortController();
    const provider: LLMProvider = {
      name: "mock-abort-compact",
      async *stream(): AsyncIterable<StreamChunk> {
        ac.abort();
        throw new Error("Aborted");
      },
    };

    const loop = new ReActLoop(
      config,
      cm,
      provider,
      {
        getToolSchemas: () => [],
        executeBatch: async (b) => ({ turnId: b.turnId, step: b.step, results: [] }),
      },
      bus,
      () => [],
      () => 0,
    );

    const res = await loop.runTurn(session, "Trigger compact", ac.signal);
    expect(res.aborted).toBe(true);
  });
});

describe("File #08 Deep Audit Fixes (compact.ts + grouping.ts + postCompactCleanup.ts)", () => {
  it("refuses to persist an empty summary_anchor when compaction returns empty text or is aborted", async () => {
    const { root, sessionsDir, config } = makeTempConfig();
    const cm = new ContextManager(config);
    const session = new SessionStore(sessionsDir, root, config.model);
    session.appendMessage({ role: "user", content: "important context 1" });
    session.appendMessage({ role: "assistant", content: "important work 1" });
    session.appendMessage({ role: "user", content: "important context 2" });
    const beforeCount = session.getRecordCount();

    const emptyProvider: LLMProvider = {
      name: "mock-empty-compact",
      async *stream(): AsyncIterable<StreamChunk> {
        yield { type: "text_delta", delta: "   " };
        yield { type: "done", finishReason: "stop" };
      },
    };

    await expect(cm.compact(session, emptyProvider)).rejects.toThrow(/empty/i);
    // Session history MUST remain untouched (no destructive empty summary_anchor written!)
    expect(session.getRecordCount()).toBe(beforeCount);
    expect(session.getActiveViewMessages().length).toBe(3);
  });

  it("groups messages by API round and supports up to 3 progressive head-peeling retries on compact PTL", async () => {
    const msgs: ChatMessage[] = [
      { role: "user", content: "u0" },
      { role: "assistant", content: "a1", toolCalls: [{ id: "t1", name: "read_file", arguments: {} }] },
      { role: "tool", toolCallId: "t1", toolName: "read_file", content: "file1" },
      { role: "assistant", content: "a2", toolCalls: [{ id: "t2", name: "read_file", arguments: {} }] },
      { role: "tool", toolCallId: "t2", toolName: "read_file", content: "file2" },
      { role: "assistant", content: "a3" },
    ];
    const groups = groupMessagesByApiRound(msgs);
    expect(groups.length).toBe(4);
    expect(groups[1].map((m) => m.role)).toEqual(["assistant", "tool"]);
    expect(groups[2].map((m) => m.role)).toEqual(["assistant", "tool"]);

    const { root, sessionsDir, config } = makeTempConfig();
    const cm = new ContextManager(config);
    const session = new SessionStore(sessionsDir, root, config.model);
    for (let i = 0; i < 6; i++) {
      session.appendMessage({ role: "user", content: `prompt ${i}: ${"A".repeat(400)}` });
      session.appendMessage({ role: "assistant", content: `reply ${i}: ${"B".repeat(400)}` });
    }

    let attempts = 0;
    const lengths: number[] = [];
    const provider: LLMProvider = {
      name: "mock-3ptl",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        attempts += 1;
        lengths.push(payload.messages[0].content.length);
        if (attempts <= 3) {
          throw new ContextLengthExceededError("prompt is too long");
        }
        yield { type: "text_delta", delta: "<summary>Recovered on 3rd PTL peel</summary>" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const summary = await cm.compact(session, provider);
    expect(attempts).toBe(4); // 1 initial + 3 PTL peel retries
    expect(lengths[3]).toBeLessThan(lengths[1]);
    expect(summary).toContain("Recovered on 3rd PTL peel");
  });

  it("restores top-N recently accessed workspace files after compaction while excluding binary/meta files", () => {
    const { root } = makeTempConfig();
    const f1 = path.join(root, "src", "core.ts");
    const f2 = path.join(root, "AGENTS.md");
    const fBin = path.join(root, "img.bin");
    fs.mkdirSync(path.dirname(f1), { recursive: true });
    fs.writeFileSync(f1, "export const x = 42;\n", "utf8");
    fs.writeFileSync(f2, "# Rules", "utf8");
    fs.writeFileSync(fBin, Buffer.from([0x89, 0x50, 0x00, 0x47]));

    const section = buildPostCompactFileRestoreSection([f1, f2, fBin, path.join(root, "missing.ts")], root);
    expect(section).toContain('<restored-file path="src/core.ts">');
    expect(section).toContain("export const x = 42;");
    expect(section).not.toContain("AGENTS.md");
    expect(section).not.toContain("img.bin");
  });
});

describe("File #09 Deep Audit Fixes (sessionMemoryCompact.ts + prompt.ts)", () => {
  it("adjusts slice start backwards to never leave an orphaned tool_result without its matching assistant tool_call", () => {
    const msgs: ChatMessage[] = [
      { role: "user", content: "start" },
      {
        role: "assistant",
        content: "reading",
        toolCalls: [
          { id: "c1", name: "read_file", arguments: { path: "a.ts" } },
          { id: "c2", name: "read_file", arguments: { path: "b.ts" } },
        ],
      },
      { role: "tool", toolCallId: "c1", toolName: "read_file", content: "a" },
      { role: "tool", toolCallId: "c2", toolName: "read_file", content: "b" },
      { role: "assistant", content: "done" },
    ];
    // Slicing at index 3 (tool c2) would orphan c2 -> must walk back to index 1 (assistant emitting c1+c2)
    expect(adjustSliceStartToPreserveToolPairs(msgs, 3)).toBe(1);
    // Slicing at index 4 (final assistant) has no orphan tool_results -> stays at 4
    expect(adjustSliceStartToPreserveToolPairs(msgs, 4)).toBe(4);
  });

  it("includes transcript path pointer, auto-compact seamless continuation directive, and collapses excess blank lines", async () => {
    expect(extractStructuredCompactSummary("<summary>Line 1\n\n\n\nLine 2</summary>")).toBe(
      "Line 1\n\nLine 2",
    );

    const { root, sessionsDir, config } = makeTempConfig();
    const cm = new ContextManager(config);
    const session = new SessionStore(sessionsDir, root, config.model);
    session.appendMessage({ role: "user", content: "p1" });
    session.appendMessage({ role: "assistant", content: "a1" });
    session.appendMessage({ role: "user", content: "p2" });

    const provider: LLMProvider = {
      name: "mock-auto-summary",
      async *stream(): AsyncIterable<StreamChunk> {
        yield { type: "text_delta", delta: "<summary>Clean state</summary>" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const summary = await cm.compact(session, provider, undefined, undefined, null, undefined, true);
    expect(summary).toContain("Clean state");
    expect(summary).toContain(session.jsonlPath);
    expect(summary).toContain("resume directly from where you left off");
  });

  it("falls back to main model when fastModel compaction fails and marks read_file superseded by write_file", async () => {
    const { root, sessionsDir, config } = makeTempConfig();
    config.model = "main-strong-model";
    config.fastModel = "tiny-fast-model";
    const cm = new ContextManager(config);
    const session = new SessionStore(sessionsDir, root, config.model);
    session.appendMessage({ role: "user", content: "build feature" });
    session.appendMessage({ role: "assistant", content: "working" });
    session.appendMessage({ role: "user", content: "keep going" });

    const seenModels: string[] = [];
    const provider: LLMProvider = {
      name: "mock-fast-fallback",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        seenModels.push(payload.model);
        if (payload.model === "tiny-fast-model") {
          throw new Error("HTTP 429 fastModel overloaded");
        }
        yield { type: "text_delta", delta: "<summary>Recovered via main model</summary>" };
        yield { type: "done", finishReason: "stop" };
      },
    };
    const summary = await cm.compact(session, provider);
    expect(seenModels).toEqual(["tiny-fast-model", "main-strong-model"]);
    expect(summary).toContain("Recovered via main model");

    const oldBody = "const legacy = 1;\n".repeat(30);
    const micro = cm.microCompactMessages(
      [
        { role: "user", content: "rewrite app.ts" },
        { role: "assistant", content: "", toolCalls: [{ id: "r1", name: "read_file", arguments: { path: "src/app.ts" } }] },
        { role: "tool", toolCallId: "r1", toolName: "read_file", content: oldBody },
        { role: "assistant", content: "", toolCalls: [{ id: "w1", name: "write_file", arguments: { path: "src/app.ts", content: "export const v = 2;" } }] },
        { role: "tool", toolCallId: "w1", toolName: "write_file", content: "wrote src/app.ts" },
        { role: "assistant", content: "done" },
      ],
      1,
      600,
    );
    expect(micro.messages[2].content).toContain("Superseded read_file(src/app.ts): file was overwritten later");
    // Hot-cache microcompact stays conservative (78% watermark) to preserve server KV-cache hits
    expect(cm.shouldMicroCompact(Math.floor(config.maxContextTokens * 0.70))).toBe(false);
    expect(cm.shouldMicroCompact(Math.floor(config.maxContextTokens * 0.78))).toBe(true);
  });
});
