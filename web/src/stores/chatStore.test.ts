import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatStore, shallowEqual } from "./chatStore";
import type { AppState } from "../types";

function makeAppState(overrides?: Partial<AppState>): AppState {
  return {
    workspaceRoot: "D:/py/demo",
    sessionId: "sess_a",
    runningSessionId: null,
    model: "gpt-6-luna",
    protocol: "openai",
    baseUrl: "https://api.example.com/v1",
    providers: [],
    reasoningEffort: "medium",
    permissionMode: "default",
    sandboxMode: "local",
    maxContextTokens: 128000,
    compactThresholdRatio: 0.85,
    contextTokens: 1000,
    usage: { promptTokens: 800, completionTokens: 200, totalTokens: 1000, cachedTokens: 600 },
    cacheHitRate: 0.75,
    estimatedCostUsd: 0.01,
    plan: null,
    checkpoints: [],
    sessions: [{ sessionId: "sess_a", createdAt: 1, messageCount: 2, preview: "Build dashboard" }],
    recentMessages: [],
    timeline: [
      { id: "h1", kind: "user", text: "Build dashboard" },
      { id: "h2", kind: "assistant", text: "Done." },
    ],
    plugins: [],
    pluginsSummary: "",
    lspSummary: "",
    mcpSummary: "",
    tasksSummary: "",
    subagentsSummary: "",
    ...overrides,
  };
}

describe("timeline history", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const state = makeAppState({ timeline: [{ id: "hist_2", kind: "assistant", text: "latest" }] });
  const page = { sessionId: state.sessionId, workspaceRoot: state.workspaceRoot, before: "hist_2",
    nextBefore: null, items: [{ id: "hist_1", kind: "user", text: "first" }] };

  it("coalesces clicks and preserves live appends", async () => {
    const store = new ChatStore();
    store.applyAuthoritativeState(state);
    const fetchPage = vi.fn().mockResolvedValue(Response.json(page));
    vi.stubGlobal("fetch", fetchPage);
    const load = () => store.history.load(state.sessionId, "hist_2");
    const pending = [load(), load()];
    store.setActiveTimeline(items => [...items, { id: "live", kind: "assistant", text: "delta" }]);
    await Promise.all(pending);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().timelinesBySession.sess_a.map(item => item.id)).toEqual(["hist_1", "hist_2", "live"]);
    expect(store.history.before(state.sessionId)).toBeUndefined();
  });

  it.each([{ sessionId: "b" }, { workspaceRoot: "other" }])("ignores late pages after switching away and back: %o", async patch => {
    const store = new ChatStore();
    store.applyAuthoritativeState(state);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(page)));
    const pending = store.history.load(state.sessionId, "hist_2");
    store.applyAuthoritativeState({ ...state, ...patch });
    store.applyAuthoritativeState(state);
    await pending;
    expect(store.getSnapshot().timelinesBySession.sess_a).toEqual(state.timeline);
    expect(store.history.before(state.sessionId)).toBe("hist_2");
  });
});

describe("Block 6: Frontend ChatStore & Authoritative State Sync", () => {
  it("hydrates resumed session timelines cleanly and never leaves empty timeline on resume", () => {
    const store = new ChatStore();
    store.applyAuthoritativeState(makeAppState());
    const snap = store.getSnapshot();
    expect(snap.appState?.sessionId).toBe("sess_a");
    expect(snap.timelinesBySession["sess_a"]?.length).toBe(2);
    expect(snap.openSessionTabs).toEqual([{ sessionId: "sess_a", title: "Build dashboard" }]);

    // Switching to another session hydrates its full history immediately
    store.applyAuthoritativeState(
      makeAppState({
        sessionId: "sess_b",
        sessions: [
          { sessionId: "sess_a", createdAt: 1, messageCount: 2, preview: "Build dashboard" },
          { sessionId: "sess_b", createdAt: 2, messageCount: 4, preview: "Fix backend" },
        ],
        timeline: [
          { id: "b1", kind: "user", text: "Fix backend" },
          { id: "b2", kind: "assistant", text: "Checking..." },
          { id: "b3", kind: "notice", text: "HTTP 503", isError: true },
        ],
      }),
    );
    const snap2 = store.getSnapshot();
    expect(snap2.timelinesBySession["sess_b"]?.length).toBe(3);
    expect(snap2.timelinesBySession["sess_a"]?.length).toBe(2);
  });

  it("reconciles pending approvals/questions on SSE sync_state reconnect without duplicates", () => {
    const store = new ChatStore();
    const stateWithPending = makeAppState({
      runningSessionId: "sess_a",
      pendingApprovals: [
        {
          sessionId: "sess_a",
          request: {
            callId: "call_99",
            toolName: "run_shell",
            args: { command: "npm test" },
            riskLevel: "high",
            summary: "Run npm test",
            scopeRule: "run_shell:npm test",
          },
        },
      ],
      pendingQuestions: [
        {
          id: "q_1",
          sessionId: "sess_a",
          request: { question: "Pick DB?", options: [{ label: "H2" }, { label: "Postgres" }] },
        },
      ],
    });

    store.applyServerEvent({ type: "sync_state", state: stateWithPending });
    // Second reconnect sync with the same pending items must not duplicate cards
    store.applyServerEvent({ type: "sync_state", state: stateWithPending });

    const tl = store.getSnapshot().timelinesBySession["sess_a"] ?? [];
    expect(tl.filter((i) => i.kind === "approval").length).toBe(1);
    expect(tl.filter((i) => i.kind === "question").length).toBe(1);
    expect(store.getSnapshot().agentStatus.state).toBe("thinking");
  });

  it("isolates interleaved tool logs, keeps the newest output and ignores unknown calls", () => {
    const store = new ChatStore();
    const sessionId = "sess_a";
    for (const callId of ["a", "b"]) {
      store.applyServerEvent({ type: "tool_start", sessionId, callId, toolName: "test" });
    }
    const push = (callId: string, chunk: string) =>
      store.applyServerEvent({ type: "tool_output_delta", sessionId, callId, chunk });
    push("a", "old");
    push("b", "other");
    const before = store.getSnapshot();
    push("missing", "ignored");
    expect(store.getSnapshot()).toBe(before);
    const tail = "x".repeat(65_536);
    push("a", tail);
    const after = store.getSnapshot().timelinesBySession[sessionId]!;
    expect(after[0]).toMatchObject({ output: `...[earlier output truncated]\n${tail}` });
    expect(after[1]).toBe(before.timelinesBySession[sessionId]![1]);
    expect(before.timelinesBySession[sessionId]![0]).toMatchObject({ output: "old" });
  });

  it("finishes parallel tools independently and keeps refreshes for unknown calls", () => {
    const store = new ChatStore();
    const sessionId = "sess_a";
    for (const callId of ["a", "b"]) {
      store.applyServerEvent({ type: "tool_start", sessionId, callId, toolName: "test" });
    }
    let refreshes = 0;
    const end = (callId: string) => store.applyServerEvent(
      { type: "tool_end", sessionId, callId, isError: true, durationMs: 42, summary: "failed" },
      { onRefreshState: () => { refreshes++; } },
    );
    const before = store.getSnapshot();
    end("unknown");
    expect(store.getSnapshot()).toBe(before);
    end("a");
    const items = store.getSnapshot().timelinesBySession[sessionId]!;
    expect(items[0]).toMatchObject({ status: "error", output: "failed", durationMs: 42 });
    expect(items[1]).toBe(before.timelinesBySession[sessionId]![1]);
    expect(refreshes).toBe(2);
  });

  it("publishes speed and timeline together once per delta", () => {
    const store = new ChatStore();
    const snapshots: ReturnType<typeof store.getSnapshot>[] = [];
    store.subscribe(() => snapshots.push(store.getSnapshot()));
    for (const type of ["thinking_delta", "thinking_delta", "text_delta", "text_delta"]) {
      store.applyServerEvent({ type, sessionId: "sess_a", delta: "x" });
    }
    expect(snapshots).toHaveLength(4);
    expect(snapshots[0]?.tokensPerSec).toBeGreaterThan(0);
    expect(snapshots[2]?.timelinesBySession.sess_a).toMatchObject([
      { kind: "thinking", text: "xx", streaming: false }, { kind: "assistant", text: "x" },
    ]);
  });

  it("updates the active stream behind newer items without mutating the old snapshot", () => {
    const store = new ChatStore();
    const event = { type: "text_delta", sessionId: "sess_a", delta: "A" };
    store.applyServerEvent(event);
    store.setSessionTimeline("sess_a", items => [...items, { id: "later", kind: "user", text: "next", timestamp: 1 }]);
    const before = store.getSnapshot().timelinesBySession.sess_a!;
    store.applyServerEvent({ ...event, delta: "B" });
    const after = store.getSnapshot().timelinesBySession.sess_a!;
    expect(before[0]).toMatchObject({ text: "A" });
    expect(after[0]).toMatchObject({ text: "AB" });
    expect(after[1]).toBe(before[1]);
  });

  it("reduces streaming deltas, tool events, and routes events strictly by sessionId", () => {
    const store = new ChatStore();
    store.applyAuthoritativeState(makeAppState({ timeline: [] }));

    store.applyServerEvent({ type: "thinking_delta", sessionId: "sess_a", delta: "Analyzing " });
    store.applyServerEvent({ type: "thinking_delta", sessionId: "sess_a", delta: "code" });
    store.applyServerEvent({ type: "tool_start", sessionId: "sess_a", callId: "t1", toolName: "read_file", args: { path: "a.ts" } });
    store.applyServerEvent({ type: "tool_output_delta", sessionId: "sess_a", callId: "t1", chunk: "line1\n" });
    store.applyServerEvent({ type: "tool_end", sessionId: "sess_a", callId: "t1", output: "line1\nline2", durationMs: 42, isError: false });
    store.applyServerEvent({ type: "text_delta", sessionId: "sess_a", delta: "All " });
    store.applyServerEvent({ type: "text_delta", sessionId: "sess_a", delta: "fixed." });
    store.applyServerEvent({
      type: "turn_end",
      sessionId: "sess_a",
      verificationState: "empirical_passed",
      verificationEvidence: [{ kind: "command", command: "npm test", exitCode: 0, complete: true, truncated: false, summary: "30 passed" }],
    });

    // Background event for another session must not leak into sess_a
    store.applyServerEvent({ type: "error", sessionId: "sess_other", message: "Other session err" });

    const tlA = store.getSnapshot().timelinesBySession["sess_a"] ?? [];
    expect(tlA.map((i) => i.kind)).toEqual(["thinking", "tool", "assistant"]);
    const thinking = tlA[0];
    if (thinking.kind === "thinking") {
      expect(thinking.text).toBe("Analyzing code");
      expect(thinking.streaming).toBe(false);
    }
    const tool = tlA[1];
    if (tool.kind === "tool") {
      expect(tool.status).toBe("ok");
      expect(tool.durationMs).toBe(42);
    }
    const assistant = tlA[2];
    if (assistant.kind === "assistant") {
      expect(assistant.text).toBe("All fixed.");
      expect(assistant.verificationState).toBe("empirical_passed");
      expect(assistant.verificationEvidence?.[0]?.command).toBe("npm test");
    }
    expect(store.getSnapshot().timelinesBySession["sess_other"]?.length).toBe(1);
  });

  it("clears queued steers immediately on stop and filters internal noise notices", () => {
    const store = new ChatStore();
    store.applyAuthoritativeState(makeAppState({ timeline: [] }));
    store.setQueuedSteers([{ id: "q1", text: "follow up" }]);

    store.markImmediateStop();
    expect(store.getSnapshot().queuedSteers).toEqual([]);

    store.applyServerEvent({ type: "system_notice", sessionId: "sess_a", message: "Resumed session: sess_a" });
    store.applyServerEvent({ type: "system_notice", sessionId: "sess_a", message: "Switched model to gpt-6-luna" });
    store.applyServerEvent({ type: "error", sessionId: "sess_a", message: "HTTP 503" });
    store.applyServerEvent({ type: "error", sessionId: "sess_a", message: "HTTP 503" });

    const tl = store.getSnapshot().timelinesBySession["sess_a"] ?? [];
    expect(tl.length).toBe(1);
    expect(tl[0].kind === "notice" && tl[0].text).toBe("HTTP 503");
  });

  it("removes orphaned partial thinking/assistant bubbles on stream_reset tombstone before fallback retry", () => {
    const store = new ChatStore();
    store.applyAuthoritativeState(makeAppState({ timeline: [{ id: "u1", kind: "user", text: "Hello" }] }));

    // Primary model streams partial thinking + text + speculative early tool, then fails mid-stream
    store.applyServerEvent({ type: "thinking_delta", sessionId: "sess_a", delta: "Primary half thought..." });
    store.applyServerEvent({ type: "text_delta", sessionId: "sess_a", delta: "Halfway corrupted" });
    store.applyServerEvent({
      type: "tool_start",
      sessionId: "sess_a",
      callId: "spec_c1",
      toolName: "read_file",
      args: { path: "a.ts" },
    });
    store.applyServerEvent({
      type: "stream_reset",
      sessionId: "sess_a",
      reason: "model_fallback",
      discardedCallIds: ["spec_c1"],
    });

    // Fallback model streams a clean response
    store.applyServerEvent({ type: "text_delta", sessionId: "sess_a", delta: "Clean fallback answer." });
    store.applyServerEvent({ type: "turn_end", sessionId: "sess_a" });

    const tl = store.getSnapshot().timelinesBySession["sess_a"] ?? [];
    expect(tl.map((i) => i.kind)).toEqual(["user", "assistant"]);
    expect(tl[1].kind === "assistant" && tl[1].text).toBe("Clean fallback answer.");
  });

  it("seals running tool cards on turn_end/stop, prunes resolved approvals, isolates per-session cursors, and scopes status_update (F15-1..F15-3)", () => {
    const store = new ChatStore();
    store.applyAuthoritativeState(
      makeAppState({
        sessionId: "sess_a",
        contextTokens: 1200,
        timeline: [],
        pendingApprovals: [
          {
            sessionId: "sess_a",
            request: {
              callId: "ap_1",
              toolName: "run_shell",
              args: { command: "npm test" },
              riskLevel: "high",
              summary: "Run npm test",
              scopeRule: "run_shell:npm test",
            },
          },
        ],
      }),
    );

    // 1. Authoritative sync with empty pendingApprovals prunes the stale approval card
    expect((store.getSnapshot().timelinesBySession["sess_a"] ?? []).some((i) => i.kind === "approval")).toBe(true);
    store.applyAuthoritativeState(makeAppState({ sessionId: "sess_a", timeline: [], pendingApprovals: [] }));
    expect((store.getSnapshot().timelinesBySession["sess_a"] ?? []).some((i) => i.kind === "approval")).toBe(false);

    // 2. Interleaved streaming across sess_a and sess_b uses isolated per-session cursors without dropping deltas
    store.applyServerEvent({ type: "text_delta", sessionId: "sess_a", delta: "Alpha " });
    store.applyServerEvent({ type: "text_delta", sessionId: "sess_b", delta: "Beta " });
    store.applyServerEvent({ type: "text_delta", sessionId: "sess_a", delta: "end." });
    store.applyServerEvent({ type: "text_delta", sessionId: "sess_b", delta: "done." });

    const tlA = store.getSnapshot().timelinesBySession["sess_a"] ?? [];
    const tlB = store.getSnapshot().timelinesBySession["sess_b"] ?? [];
    expect(tlA[0]?.kind === "assistant" && tlA[0].text).toBe("Alpha end.");
    expect(tlB[0]?.kind === "assistant" && tlB[0].text).toBe("Beta done.");

    // 3. status_update from background sess_b must not overwrite active sess_a contextTokens
    store.applyServerEvent({
      type: "status_update",
      sessionId: "sess_b",
      state: "thinking",
      step: 2,
      contextTokens: 99999,
      maxContextTokens: 128000,
      usage: { promptTokens: 99999, completionTokens: 0, totalTokens: 99999 },
    });
    expect(store.getSnapshot().appState?.contextTokens).toBe(1000);

    // 4. Unfinished running tool card is sealed on markImmediateStop()
    store.applyServerEvent({
      type: "tool_start",
      sessionId: "sess_a",
      callId: "hung_1",
      toolName: "run_shell",
      args: { command: "sleep 60" },
    });
    store.markImmediateStop();
    const sealedTool = (store.getSnapshot().timelinesBySession["sess_a"] ?? []).find(
      (i) => i.kind === "tool" && i.callId === "hung_1",
    );
    expect(sealedTool?.kind === "tool" && sealedTool.status).toBe("error");
    expect(sealedTool?.kind === "tool" && sealedTool.output).toContain("[Interrupted]");
  });

  it("scopes queuedSteers and resetStreamCursors(sid) per session without wiping other sessions", () => {
    const store = new ChatStore();
    store.applyAuthoritativeState(makeAppState({ sessionId: "sess_a", timeline: [] }));
    store.setQueuedSteers([
      { id: "qa", sessionId: "sess_a", text: "steer A" },
      { id: "qb", sessionId: "sess_b", text: "steer B" },
    ]);
    store.applyServerEvent({ type: "text_delta", sessionId: "sess_a", delta: "A1" });
    store.applyServerEvent({ type: "text_delta", sessionId: "sess_b", delta: "B1" });

    store.markImmediateStop();
    expect(store.getSnapshot().queuedSteers).toEqual([{ id: "qb", sessionId: "sess_b", text: "steer B" }]);

    // Background sess_b cursor must survive sess_a reset
    store.applyServerEvent({ type: "text_delta", sessionId: "sess_b", delta: "B2" });
    const tlB = store.getSnapshot().timelinesBySession["sess_b"] ?? [];
    expect(tlB).toHaveLength(1);
    expect(tlB[0]?.kind === "assistant" && tlB[0].text).toBe("B1B2");

    expect(shallowEqual({ a: 1, b: "x" }, { a: 1, b: "x" })).toBe(true);
    expect(shallowEqual({ a: 1, b: "x" }, { a: 1, b: "y" })).toBe(false);
  });

  it("preserves live streaming timeline and recentMessages on light (?light=1) snapshots", () => {
    const store = new ChatStore();
    store.applyAuthoritativeState(
      makeAppState({
        sessionId: "sess_a",
        runningSessionId: "sess_a",
        recentMessages: [{ role: "user", content: "hello" }],
        timeline: [{ id: "u1", kind: "user", text: "hello" }],
      }),
      { forceHydrate: true },
    );
    store.applyServerEvent({ type: "text_delta", sessionId: "sess_a", delta: "流式回答..." });
    expect(store.getSnapshot().timelinesBySession["sess_a"]).toHaveLength(2);

    const light = makeAppState({ sessionId: "sess_a", runningSessionId: "sess_a", estimatedCostUsd: 0.08 });
    delete (light as Partial<AppState>).timeline;
    delete (light as Partial<AppState>).recentMessages;
    store.applyAuthoritativeState(light);

    expect(store.getSnapshot().timelinesBySession["sess_a"]).toHaveLength(2);
    expect(store.getSnapshot().appState?.estimatedCostUsd).toBe(0.08);
    expect(store.getSnapshot().appState?.recentMessages).toEqual([{ role: "user", content: "hello" }]);
  });
});
