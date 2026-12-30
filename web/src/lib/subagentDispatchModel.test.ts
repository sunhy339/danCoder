import { describe, expect, it } from "vitest";
import type { AppState, TimelineItem } from "../types";
import { buildSubagentEntries, extractSubagentId, isSubagentDispatchTool } from "./subagentDispatchModel";

type ToolItem = Extract<TimelineItem, { kind: "tool" }>;

function makeTool(overrides: Partial<ToolItem> & Pick<ToolItem, "id" | "callId" | "toolName">): ToolItem {
  return {
    kind: "tool",
    args: {},
    status: "ok",
    output: "",
    ...overrides,
  };
}

describe("subagentDispatchModel", () => {
  it("keeps failed parallel subagent as error even when a sibling succeeds afterward", () => {
    const failed = makeTool({
      id: "t1",
      callId: "c1",
      toolName: "delegate_subagent",
      status: "error",
      args: { name: "alpha", role: "coder", task: "Edit alpha" },
      output: "Subagent failed: boom",
      durationMs: 120,
    });
    const succeeded = makeTool({
      id: "t2",
      callId: "c2",
      toolName: "delegate_subagent",
      status: "ok",
      args: { name: "beta", role: "coder", task: "Edit beta" },
      output: "[Subagent Report · coder (#beta) | model: gemini | tokens: 1200 | session: s2]\n\nAll green.",
      durationMs: 240,
    });

    const { entries, hasDelegate } = buildSubagentEntries([failed, succeeded]);
    expect(hasDelegate).toBe(true);
    expect(entries.map((e) => [e.agentId, e.status])).toEqual([
      ["alpha", "error"],
      ["beta", "completed"],
    ]);
  });

  it("extracts anchored protocol #id headers and ignores body PR refs, trace ids, and trailing dots", () => {
    const bgNoName = makeTool({
      id: "bg1",
      callId: "c-bg1",
      toolName: "delegate_subagent",
      args: { role: "Explore", task: "Scan repo", background: true },
      output:
        "Spawned background subagent #sub_a1b2c3 (Explore, model: gemini). It runs asynchronously and will auto-wake you via <task-notification> when finished.",
    });
    const checkHeartbeat = makeTool({
      id: "chk1",
      callId: "c-chk1",
      toolName: "check_subagent",
      args: {},
      output: "Subagent #core-2 (coder) | status=running | model=gemini | elapsed=12s | idle=1s | tokens=500 | trace_events=4",
    });
    const collidedDelegate = makeTool({
      id: "col1",
      callId: "c-col1",
      toolName: "delegate_subagent",
      args: { name: "core", role: "coder", task: "Second core worker", background: true },
      output: "Spawned background subagent #core-2. It runs asynchronously.",
    });
    const firstDelegate = makeTool({
      id: "col0",
      callId: "c-col0",
      toolName: "delegate_subagent",
      args: { name: "core", role: "coder", task: "First core worker", background: true },
      output: "Spawned background subagent #core (coder, model: gemini). It runs asynchronously.",
    });
    const errWithPr = makeTool({
      id: "err1",
      callId: "c-err1",
      toolName: "delegate_subagent",
      status: "error",
      args: { name: "alpha", role: "coder", task: "Check PR" },
      output: "Subagent failed: boom\n\nPartial output before failure:\nSee PR (#123) and [notes](#overview)",
    });
    const summaryWithTrace = makeTool({
      id: "sum1",
      callId: "c-sum1",
      toolName: "check_subagent",
      args: { agent_id: "core" },
      output: [
        "Subagent: core (coder)",
        "Status  : done | read-write | 4.2s | tokens: 1200",
        "Session : /tmp/session.jsonl",
        "Execution Trace:",
        '  send_subagent_message({"agent_id":"helper"})',
        "Latest Output Preview:",
        "Fixed issue (#42).",
      ].join("\n"),
    });

    expect(extractSubagentId(bgNoName)).toBe("sub_a1b2c3");
    expect(extractSubagentId(checkHeartbeat)).toBe("core-2");
    expect(extractSubagentId(collidedDelegate)).toBe("core-2");
    expect(extractSubagentId(errWithPr)).toBe("alpha");
    expect(extractSubagentId(summaryWithTrace)).toBe("core");

    const { entries } = buildSubagentEntries([firstDelegate, collidedDelegate]);
    expect(entries.map((e) => e.agentId)).toEqual(["core", "core-2"]);
  });

  it("treats background spawn ack as running without liveMatch and completed when liveMatch is done", () => {
    const bg = makeTool({
      id: "bg2",
      callId: "c-bg2",
      toolName: "delegate_subagent",
      status: "ok",
      args: { role: "Explore", task: "Inspect auth flow", background: true },
      output:
        "Spawned background subagent #sub_f00bar (Explore, model: gemini). It runs asynchronously.",
    });

    const withoutLive = buildSubagentEntries([bg]);
    expect(withoutLive.entries).toHaveLength(1);
    expect(withoutLive.entries[0].agentId).toBe("sub_f00bar");
    expect(withoutLive.entries[0].status).toBe("running");
    expect(withoutLive.entries[0].subtitle).toBe("Inspect auth flow");

    const doneLive: AppState["subagents"] = [
      {
        id: "sub_f00bar",
        role: "Explore",
        task: "Inspect auth flow",
        status: "done",
        startedAt: 1000,
        finishedAt: 5000,
        tokens: 800,
        readOnly: true,
        traceCount: 3,
      },
    ];
    const withDoneLive = buildSubagentEntries([bg], doneLive, 9999);
    expect(withDoneLive.entries[0].status).toBe("completed");
    expect(withDoneLive.entries[0].durationMs).toBe(4000);
    expect(withDoneLive.entries[0].tokens).toBe(800);
  });

  it("parses real formatSubagentTextSummary (double-space Status  :) and preserves delegateArgs on merge", () => {
    const delegate = makeTool({
      id: "d1",
      callId: "c-d1",
      toolName: "delegate_subagent",
      status: "ok",
      args: { name: "core", role: "coder", task: "Refactor parser", background: true },
      output: "Spawned background subagent #core (coder, model: gemini). It runs asynchronously.",
      durationMs: 30,
    });
    const checkDone = makeTool({
      id: "k1",
      callId: "c-k1",
      toolName: "check_subagent",
      status: "ok",
      args: { agent_id: "core", wait: true },
      output: [
        "Subagent: core (coder)",
        "Status  : done | read-write | 4.2s | tokens: 2400",
        "Session : /tmp/core/session.jsonl",
        "Execution Trace:",
        "  edit_file: parser.ts",
        "Latest Output Preview:",
        "[Subagent Report · coder (#core) | model: gemini | tokens: 2400 | session: s-core]\n\nParser refactored.",
      ].join("\n"),
      durationMs: 4200,
    });
    const checkErr = makeTool({
      id: "k2",
      callId: "c-k2",
      toolName: "check_subagent",
      status: "ok",
      args: { agent_id: "err-worker" },
      output: [
        "Subagent: err-worker (coder)",
        "Status  : error | read-write | 1.5s | tokens: 300",
        "Session : /tmp/err/session.jsonl",
        "Execution Trace:",
        "  run_shell: npm test",
        "Latest Output Preview:",
        "Subagent failed: boom",
      ].join("\n"),
    });
    const checkAbort = makeTool({
      id: "k3",
      callId: "c-k3",
      toolName: "check_subagent",
      status: "ok",
      args: { agent_id: "abort-worker" },
      output: [
        "Subagent: abort-worker (coder)",
        "Status  : aborted | read-write | 2.0s | tokens: 450",
        "Session : /tmp/abort/session.jsonl",
        "Execution Trace:",
        "  (no steps recorded yet)",
        "Latest Output Preview:",
        "  (still running or empty)",
      ].join("\n"),
    });

    const merged = buildSubagentEntries([delegate, checkDone]);
    expect(merged.entries).toHaveLength(1);
    expect(merged.entries[0].status).toBe("completed");
    expect(merged.entries[0].subtitle).toBe("Parser refactored.");
    expect(merged.entries[0].tokens).toBe(2400);
    expect(merged.entries[0].delegateArgs).toEqual({
      name: "core",
      role: "coder",
      task: "Refactor parser",
      background: true,
    });

    const terminal = buildSubagentEntries([checkErr, checkAbort]);
    expect(terminal.entries.map((e) => [e.agentId, e.status, e.subtitle])).toEqual([
      ["err-worker", "error", "Subagent failed: boom"],
      ["abort-worker", "aborted", "任务已中止"],
    ]);
  });

  it("does not inflate duration for restarted aborted liveMatch without finishedAt", () => {
    const item = makeTool({
      id: "ab1",
      callId: "c-ab1",
      toolName: "delegate_subagent",
      status: "ok",
      args: { name: "stale", role: "coder", task: "Old task", background: true },
      output: "Spawned background subagent #stale (coder, model: gemini).",
      durationMs: 250,
    });
    const live: AppState["subagents"] = [
      {
        id: "stale",
        role: "coder",
        task: "Old task",
        status: "aborted",
        startedAt: 1_000,
        tokens: 100,
        readOnly: false,
      },
    ];

    const { entries } = buildSubagentEntries([item], live, 100_001_000);
    expect(entries[0].status).toBe("aborted");
    expect(entries[0].durationMs).toBe(250);
  });

  it("lets a later background spawn override an earlier check_subagent not-found error", () => {
    const notFound = makeTool({
      id: "nf1",
      callId: "c-nf1",
      toolName: "check_subagent",
      status: "error",
      args: { agent_id: "core" },
      output: 'Subagent "core" not found.',
    });
    const spawn = makeTool({
      id: "sp1",
      callId: "c-sp1",
      toolName: "delegate_subagent",
      status: "ok",
      args: { name: "core", role: "coder", task: "Start core", background: true },
      output: "Spawned background subagent #core (coder, model: gemini).",
    });

    const { entries } = buildSubagentEntries([notFound, spawn]);
    expect(entries).toHaveLength(1);
    expect(entries[0].status).toBe("running");
    expect(entries[0].subtitle).toBe("Start core");
    expect(entries[0].delegateArgs).toEqual({
      name: "core",
      role: "coder",
      task: "Start core",
      background: true,
    });
  });

  it("recognizes restored-from-disk check_subagent status without falsely marking interrupted runs completed", () => {
    const restored = makeTool({
      id: "r1",
      callId: "c-r1",
      toolName: "check_subagent",
      status: "ok",
      args: { agent_id: "worker-1" },
      output:
        "Subagent #worker-1 (coder) [restored from disk]\nStatus: interrupted (previous session restarted) | Tokens: 900 | Steps: 3\nTask: Migrate store",
    });

    const { entries } = buildSubagentEntries([restored]);
    expect(entries).toHaveLength(1);
    expect(entries[0].agentId).toBe("worker-1");
    expect(entries[0].status).toBe("aborted");
  });

  it("unwraps deferred subagent dispatch tools", () => {
    const deferred = makeTool({
      id: "def1",
      callId: "c-def1",
      toolName: "call_deferred_tool",
      args: { name: "delegate_subagent", arguments: { role: "Explore", task: "Check" } },
    });
    expect(isSubagentDispatchTool(deferred)).toBe(true);
  });

  it("keeps entry.key stable across nameless running -> bg ack -> check_subagent merge", () => {
    const running = makeTool({
      id: "d-anon",
      callId: "c-anon",
      toolName: "delegate_subagent",
      status: "running",
      args: { role: "Explore", task: "Scan", background: true },
    });
    const bgAck = {
      ...running,
      status: "ok" as const,
      output: "Spawned background subagent #sub_xyz (Explore, model: gemini).",
    };
    const check = makeTool({
      id: "k-anon",
      callId: "c-kanon",
      toolName: "check_subagent",
      status: "ok",
      args: { agent_id: "sub_xyz" },
      output: [
        "Subagent: sub_xyz (Explore)",
        "Status  : done | read-only | 2.0s | tokens: 400",
        "Session : /tmp/s.jsonl",
        "Execution Trace:",
        "  list_dir: .",
        "Latest Output Preview:",
        "Scan complete.",
      ].join("\n"),
    });

    const keyWhileRunning = buildSubagentEntries([running]).entries[0].key;
    const keyAfterAck = buildSubagentEntries([bgAck]).entries[0].key;
    const keyAfterCheck = buildSubagentEntries([bgAck, check]).entries[0].key;
    expect(keyAfterAck).toBe(keyWhileRunning);
    expect(keyAfterCheck).toBe(keyWhileRunning);
  });

  it("marks historical background spawn without liveMatch as aborted when sessionBusy is false", () => {
    const bg = makeTool({
      id: "bg-hist",
      callId: "c-hist",
      toolName: "delegate_subagent",
      status: "ok",
      args: { role: "Explore", task: "", background: true },
      output: "Spawned background subagent #sub_old (Explore, model: gemini).",
    });

    const idle = buildSubagentEntries([bg], [], 5000, { sessionBusy: false });
    expect(idle.entries[0].status).toBe("aborted");
    expect(idle.entries[0].subtitle).toBe("历史后台派发（缺少运行状态快照）");

    const busy = buildSubagentEntries([bg], [], 5000, { sessionBusy: true });
    expect(busy.entries[0].status).toBe("running");
  });
});
