import { describe, expect, it } from "vitest";
import { TeamCollaborationHub } from "../teamCollaboration.js";
import type { SubagentRecord } from "../subagentRunner.js";
import {
  buildSubagentDynamicReminders,
  formatSubagentHeartbeat,
  resolveEffectiveUpstreamAgentIds,
  waitForUpstreamContracts,
} from "../subagentCoordinationHelpers.js";
import { normalizeToolArguments } from "../../tools/toolCallAdapter.js";

function makeStubRecord(overrides: Partial<SubagentRecord> & { id: string; role: string }): SubagentRecord {
  return {
    task: "stub task",
    readOnly: true,
    status: "running",
    startedAt: Date.now() - 15_000,
    lastTraceAt: Date.now() - 5_000,
    tokens: 12_000,
    trace: ["[tool] read_file(src/app.ts)"],
    lastOutput: "",
    childConfig: { model: "test-model" } as any,
    session: {} as any,
    loop: {} as any,
    abortController: new AbortController(),
    activePromise: null,
    ...overrides,
  };
}

describe("Subagent coordination: depends_on contract handoff, heartbeat & runaway guard", () => {
  it("auto-links a running Plan agent when a writable worktree subagent omits depends_on", () => {
    const agents = new Map<string, SubagentRecord>([
      ["design", makeStubRecord({ id: "design", role: "Plan", status: "running" })],
      ["backend", makeStubRecord({ id: "backend", role: "general-purpose", status: "running" })],
    ]);

    const auto = resolveEffectiveUpstreamAgentIds({ useWorktree: true, selfId: "frontend", agents });
    expect(auto).toEqual({ ids: ["design"], autoLinkedPlan: true });

    const explicit = resolveEffectiveUpstreamAgentIds({
      explicitDependsOn: ["design", "backend", "frontend"],
      useWorktree: true,
      selfId: "frontend",
      agents,
    });
    expect(explicit).toEqual({ ids: ["design", "backend"], autoLinkedPlan: false });
  });

  it("awaits upstream contract completion, injects XML block, and records contract-handoff in teamHub", async () => {
    const hub = new TeamCollaborationHub();
    let resolveDesign!: (v: string) => void;
    const designPromise = new Promise<string>((r) => { resolveDesign = r; });
    const designRec = makeStubRecord({ id: "design", role: "Plan", status: "running", activePromise: designPromise });
    const agents = new Map<string, SubagentRecord>([["design", designRec]]);

    const waitTask = waitForUpstreamContracts({
      upstreamIds: ["design"],
      agents,
      teamHub: hub,
      downstreamId: "frontend",
      abortSignal: new AbortController().signal,
      timeoutMs: 5000,
    });

    designRec.status = "done";
    designRec.lastOutput = "API Contract: GET /api/tasks, POST /api/sessions (no /api/reviews)";
    resolveDesign(designRec.lastOutput);

    const res = await waitTask;
    expect(res.waitedIds).toEqual(["design"]);
    expect(res.timedOutIds).toEqual([]);
    expect(res.contractBlock).toContain("<upstream-contracts>");
    expect(res.contractBlock).toContain("GET /api/tasks");
    const handoff = hub.listAllMessages().find((m) => m.topic === "contract-handoff" && m.to === "frontend");
    expect(handoff?.from).toBe("design");
  });

  it("surfaces stall & runaway token warnings in heartbeat and injects dynamic wrap-up reminder", () => {
    const now = Date.now();
    const rec = makeStubRecord({
      id: "frontend",
      role: "general-purpose",
      status: "running",
      startedAt: now - 190_000,
      lastTraceAt: now - 75_000,
      tokens: 720_000,
      branchName: "dancoder-sub-frontend",
      dependsOn: ["design"],
      trace: ["[tool] read_file(src/App.tsx)", "[ok 12ms] read_file: ok"],
    });

    const hb = formatSubagentHeartbeat(rec, { header: "Wait timeout after 180s.", nowMs: now });
    expect(hb).toContain("Wait timeout after 180s.");
    expect(hb).toContain("STALL WARNING");
    expect(hb).toContain("TOKEN BUDGET WARNING");
    expect(hb).toContain("dancoder-sub-frontend");
    expect(hb).toContain("Depends on: design");

    expect(buildSubagentDynamicReminders(rec)[0]).toContain("SUBAGENT-BUDGET");
    expect(buildSubagentDynamicReminders({ tokens: 100_000, role: "Explore" })).toEqual([]);

    expect(normalizeToolArguments("delegate_subagent", { role: "general-purpose", task: "x", depends_on: ["design", "", "  "] })).toEqual({
      role: "general-purpose",
      task: "x",
      depends_on: ["design"],
    });
    expect(normalizeToolArguments("delegate_subagent", { role: "general-purpose", task: "x", depends_on: [""] })).toEqual({
      role: "general-purpose",
      task: "x",
    });
  });
});
