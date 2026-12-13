import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PlanTracker } from "../planTracker.js";
import { CheckpointManager } from "../checkpointManager.js";
import { BackgroundTaskManager } from "../backgroundTaskManager.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { SessionStore } from "../../core/sessionStore.js";
import { ContextManager } from "../../core/contextManager.js";
import {
  ReActLoop,
  computeTaskReminderTurnCounts,
  TASK_REMINDER_TURN_INTERVAL,
} from "../../core/reactLoop.js";
import type { DanCoderConfig, LLMProvider, LLMRequestPayload, StreamChunk } from "../../contracts/types.js";

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-plan-test-"));
}

function makeMinimalConfig(workspaceRoot: string, sessionsDir: string): DanCoderConfig {
  return {
    workspaceRoot,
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
}

describe("Block 1: Living Task System & Plan Guards", () => {
  it("supports incremental task_create, dependency blocking, deletion cleanup, and monotonic IDs", async () => {
    const dir = makeTempDir();
    const bus = new AgentEventBus();
    const tracker = new PlanTracker(dir, bus);
    const tools = tracker.createTaskTools();
    const createTool = tools.find((t) => t.name === "task_create")!;
    const updateTool = tools.find((t) => t.name === "task_update")!;
    const listTool = tools.find((t) => t.name === "task_list")!;
    const dummyCtx = {
      workspaceRoot: dir,
      sessionId: "test",
      sandbox: {} as any,
      abortSignal: new AbortController().signal,
    };

    const r1 = await createTool.execute({ title: "Design database schema", goal: "Build CRM" }, dummyCtx);
    expect(r1.output).toContain("s1");

    const r2 = await createTool.execute({ title: "Implement backend API", blocked_by: ["s1"] }, dummyCtx);
    expect(r2.output).toContain("s2");

    // Attempting to complete s2 while s1 is pending must be blocked
    const blocked = await updateTool.execute({ task_id: "s2", status: "done" }, dummyCtx);
    expect(blocked.isError).toBe(true);
    expect(blocked.output).toContain("blocked by unfinished prerequisite(s): s1");

    // Completing s1 unblocks s2
    const done1 = await updateTool.execute({ task_id: "s1", status: "done" }, dummyCtx);
    expect(done1.isError).toBeFalsy();

    const listOut = await listTool.execute({}, dummyCtx);
    expect(listOut.output).toContain("s2: Implement backend API [ready]");

    // Deleting s1 removes it and subsequent create gets s3 (no ID collision)
    const r3 = await createTool.execute({ title: "Write tests", blocked_by: ["s2"] }, dummyCtx);
    expect(r3.output).toContain("s3");

    const del2 = await updateTool.execute({ task_id: "s2", status: "deleted" }, dummyCtx);
    expect(del2.isError).toBeFalsy();
    expect(tracker.getPlan()?.steps.find((s) => s.id === "s3")?.blockedBy).toBeUndefined();

    const r4 = await createTool.execute({ title: "Deploy service" }, dummyCtx);
    expect(r4.output).toContain("s4");
  });

  it("emits a structural verification nudge when closing 3+ tasks with no verification step", async () => {
    const dir = makeTempDir();
    const tracker = new PlanTracker(dir, new AgentEventBus());
    tracker.addStep({ title: "Create schema", goal: "Deliver app" });
    tracker.addStep({ title: "Implement controller" });
    tracker.addStep({ title: "Build React UI" });

    expect(tracker.updateStep({ taskId: "s1", status: "done" }).verificationNudge).toBeUndefined();
    expect(tracker.updateStep({ taskId: "s2", status: "done" }).verificationNudge).toBeUndefined();
    const finalRes = tracker.updateStep({ taskId: "s3", status: "done" });
    expect(finalRes.ok).toBe(true);
    expect(finalRes.verificationNudge).toContain("no dedicated verification step");

    // When a verification step exists, no redundant nudge is emitted
    const dir2 = makeTempDir();
    const tracker2 = new PlanTracker(dir2, new AgentEventBus());
    tracker2.addStep({ title: "Create schema", goal: "Deliver app" });
    tracker2.addStep({ title: "Implement controller" });
    tracker2.addStep({ title: "Run end-to-end tests" });
    tracker2.updateStep({ taskId: "s1", status: "done" });
    tracker2.updateStep({ taskId: "s2", status: "done" });
    expect(tracker2.updateStep({ taskId: "s3", status: "done" }).verificationNudge).toBeUndefined();
  });

  it("accurately counts turns since last task op and last reminder", () => {
    const msgs = [
      { role: "user", content: "start" },
      { role: "assistant", content: "", toolCalls: [{ name: "task_create" }] },
      { role: "tool", content: "ok" },
      { role: "assistant", content: "", toolCalls: [{ name: "read_file" }] },
      { role: "assistant", content: "", toolCalls: [{ name: "edit_file" }] },
      { role: "assistant", content: "", toolCalls: [{ name: "run_shell" }] },
    ];
    const counts = computeTaskReminderTurnCounts(msgs);
    expect(counts.turnsSinceLastTaskOp).toBe(3);
    expect(counts.turnsSinceLastReminder).toBe(4);

    const withReminder = [
      ...msgs,
      { role: "user", content: "<system-reminder>\nTask List Reminder: ...\n</system-reminder>" },
      { role: "assistant", content: "", toolCalls: [{ name: "read_file" }] },
    ];
    const counts2 = computeTaskReminderTurnCounts(withReminder);
    expect(counts2.turnsSinceLastTaskOp).toBe(4);
    expect(counts2.turnsSinceLastReminder).toBe(1);
    expect(TASK_REMINDER_TURN_INTERVAL).toBe(10);
  });

  it("enforces Plan Completion Gate in ReActLoop when finishing with incomplete tasks", async () => {
    const root = makeTempDir();
    const sessionsDir = path.join(root, "sessions");
    const bus = new AgentEventBus();
    const session = new SessionStore(sessionsDir, root, "test-model");
    const tracker = new PlanTracker(session.sessionDir, bus);
    tracker.addStep({ title: "Build backend", goal: "Full-stack app" });
    tracker.addStep({ title: "Wire frontend" });
    tracker.updateStep({ taskId: "s1", status: "done" });

    const cfg = makeMinimalConfig(root, sessionsDir);
    const cm = new ContextManager(cfg);

    let callCount = 0;
    const seenPayloads: LLMRequestPayload[] = [];
    const mockProvider: LLMProvider = {
      name: "mock",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        callCount += 1;
        seenPayloads.push(payload);
        if (callCount === 1) {
          // Premature finish attempt while s2 is still pending
          yield { type: "text_delta", delta: "All done!" };
          yield { type: "usage", usage: { promptTokens: 50, completionTokens: 5, totalTokens: 55 } };
          yield { type: "done", finishReason: "stop" };
        } else if (callCount === 2) {
          // After gate nudge, finish s2 via tool call
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "tc_1",
            name: "task_update",
            argumentsDelta: JSON.stringify({ task_id: "s2", status: "done" }),
          };
          yield { type: "usage", usage: { promptTokens: 80, completionTokens: 10, totalTokens: 90 } };
          yield { type: "done", finishReason: "tool_calls" };
        } else {
          yield { type: "text_delta", delta: "Now genuinely complete." };
          yield { type: "usage", usage: { promptTokens: 90, completionTokens: 8, totalTokens: 98 } };
          yield { type: "done", finishReason: "stop" };
        }
      },
    };

    const taskTools = tracker.createTaskTools();
    const updateTool = taskTools.find((t) => t.name === "task_update")!;
    const mockPipeline = {
      getToolSchemas: () => [],
      executeBatch: async (batch: { turnId: string; step: number; calls: Array<{ id: string; name: string; arguments: any }> }) => {
        const results = [];
        for (const c of batch.calls) {
          const out = await updateTool.execute(c.arguments, {
            workspaceRoot: root,
            sessionId: session.sessionId,
            sandbox: {} as any,
            abortSignal: new AbortController().signal,
          });
          results.push({ callId: c.id, toolName: c.name, content: out.output, isError: Boolean(out.isError), durationMs: 1 });
        }
        return { turnId: batch.turnId, step: batch.step, results };
      },
    };

    const loop = new ReActLoop(
      cfg,
      cm,
      mockProvider,
      mockPipeline,
      bus,
      () => [],
      () => 0,
      undefined,
      undefined,
      undefined,
      undefined,
      () => {
        const inc = tracker.getIncompleteSteps();
        if (inc.length === 0) return null;
        return {
          incompleteCount: inc.length,
          snapshot: tracker.formatSnapshot(),
          incompleteSummary: inc.map((s) => `- [${s.id}] (${s.status}) ${s.title}`).join("\n"),
        };
      },
    );

    const res = await loop.runTurn(session, "Finish the app", new AbortController().signal);
    expect(callCount).toBe(3);
    expect(res.finalText).toBe("Now genuinely complete.");
    expect(tracker.getIncompleteSteps().length).toBe(0);
    // Verify second LLM call received the Plan Completion Gate reminder
    const hasGateMsg = seenPayloads[1].messages.some(
      (m) => m.role === "user" && m.content.includes("Plan Completion Gate") && m.content.includes("[s2]"),
    );
    expect(hasGateMsg).toBe(true);
  });

  it("hardens PlanTracker cycles/clear/metadata, SessionStore corrupt-line resilience, CheckpointManager orphan cleanup, and BackgroundTaskManager tree stop (File #18)", async () => {
    const root = makeTempDir();
    const sessionsDir = path.join(root, "sessions");
    const bus = new AgentEventBus();

    // 1. PlanTracker: transitive cycle detection, update_plan metadata preservation, clear() disk cleanup
    const planDir = path.join(root, "plan-session");
    const tracker = new PlanTracker(planDir, bus);
    tracker.addStep({ title: "Step 1", description: "Core DB", goal: "Ship v2" });
    tracker.addStep({ title: "Step 2", description: "API layer", blockedBy: ["s1"] });
    const cycleRes = tracker.updateStep({ taskId: "s1", addBlockedBy: ["s2"] });
    expect(cycleRes.ok).toBe(false);
    expect(cycleRes.error).toContain("circular dependency");

    const updatePlanTool = tracker.createTool();
    await updatePlanTool.execute(
      {
        goal: "Ship v2",
        steps: [
          { id: "s1", title: "Step 1", status: "done" },
          { id: "s2", title: "Step 2", status: "in_progress" },
        ],
      },
      { workspaceRoot: root, sessionId: "s", sandbox: {} as any, abortSignal: new AbortController().signal },
    );
    expect(tracker.getPlan()?.steps[1].description).toBe("API layer");
    expect(tracker.getPlan()?.steps[1].blockedBy).toEqual(["s1"]);

    tracker.clear();
    expect(fs.existsSync(path.join(planDir, "plan.json"))).toBe(false);
    expect(fs.existsSync(path.join(planDir, "plan.md"))).toBe(false);
    const reloaded = new PlanTracker(planDir, bus);
    expect(reloaded.getPlan()).toBeNull();

    // 2. SessionStore.listSessions: survives corrupt trailing JSONL line & strips injected tags
    const store = new SessionStore(sessionsDir, root, "test-model");
    store.appendMessage({
      role: "user",
      content: "<relevant-memories>mem</relevant-memories>\n<hook-context>ctx</hook-context>\nFix the login bug",
    });
    store.appendMessage({ role: "assistant", content: "Done." });
    fs.appendFileSync(store.jsonlPath, "{\"type\":\"message\",\"truncated\":", "utf8");
    const listed = SessionStore.listSessions(sessionsDir);
    expect(listed.length).toBe(1);
    expect(listed[0].preview).toBe("Fix the login bug");
    expect(listed[0].messageCount).toBe(2);

    store.truncateToRecordCount(2);
    expect(store.getRecordCount()).toBe(2);

    // 3. CheckpointManager: cleans up orphaned .bak snapshots & strips preview tags & blocks outside-workspace paths
    const wsFile = path.join(root, "app.ts");
    fs.writeFileSync(wsFile, "v1", "utf8");
    const outsideFile = path.join(os.tmpdir(), `dancoder-outside-${Date.now()}.txt`);
    fs.writeFileSync(outsideFile, "keep-me", "utf8");

    const cpMgr = new CheckpointManager(root, store.sessionDir);
    const cp = cpMgr.beginTurn("<system-reminder>x</system-reminder>Refactor app.ts", 2);
    expect(cp.promptPreview).toBe("Refactor app.ts");
    cpMgr.snapshotFileBeforeMutation(wsFile);
    cpMgr.snapshotFileBeforeMutation(outsideFile);
    fs.writeFileSync(wsFile, "v2", "utf8");

    const snapsDir = path.join(store.sessionDir, "checkpoints");
    expect(fs.readdirSync(snapsDir).length).toBe(1);
    const rw = cpMgr.rewindTo(cp.id);
    expect(rw?.restoredFiles).toEqual(["app.ts"]);
    expect(fs.readFileSync(wsFile, "utf8")).toBe("v1");
    expect(fs.readdirSync(snapsDir).length).toBe(0);
    expect(fs.existsSync(outsideFile)).toBe(true);
    fs.unlinkSync(outsideFile);

    // 4. BackgroundTaskManager: line buffering & clean stop
    const bgMgr = new BackgroundTaskManager(root);
    const rec = bgMgr.startTask(
      process.platform === "win32"
        ? "Write-Output 'hello-bg'; Start-Sleep -Seconds 10"
        : "echo 'hello-bg'; sleep 10",
      "bg-test",
    );
    try {
      await vi.waitFor(() => {
        expect(bgMgr.getTaskOutput(rec.id)?.output).toContain("hello-bg");
      }, { timeout: 5000 });
      expect(bgMgr.getTaskOutput(rec.id)?.status).toBe("running");
    } finally {
      expect(bgMgr.stopTask(rec.id)).toBe(true);
    }
    await vi.waitFor(() => {
      expect(bgMgr.getTaskOutput(rec.id)?.status).toBe("exited");
    }, { timeout: 3000 });
    expect(bgMgr.getTaskOutput(rec.id)?.output).toContain("hello-bg");
  });
});
