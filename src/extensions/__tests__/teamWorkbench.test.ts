import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TeamCollaborationHub } from "../teamCollaboration.js";
import { TeamWorkbenchService, type LiveTeamContext } from "../teamWorkbenchService.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeSubagentRunner(options?: {
  summaries?: Array<{
    id: string;
    role: string;
    task: string;
    status: string;
    startedAt: number;
    finishedAt?: number;
    tokens: number;
    readOnly: boolean;
    traceCount: number;
    lastStep?: string;
    branchName?: string;
  }>;
  hub?: TeamCollaborationHub;
}) {
  const hub = options?.hub ?? new TeamCollaborationHub();
  const summaries = options?.summaries ?? [];
  return {
    teamHub: hub,
    listSummaries: () => summaries,
    getDetail: (id: string) => {
      const found = summaries.find((s) => s.id === id);
      if (!found) return null;
      return {
        ...found,
        canFollowUp: true,
        trace: found.lastStep ? [found.lastStep] : [],
        lastOutput: "output text",
        messages: [
          { role: "user", content: found.task },
          { role: "assistant", content: "working on it" },
        ],
      };
    },
  } as unknown as LiveTeamContext["subagentRunner"];
}

describe("TeamWorkbenchService (cc-haha Agent Teams compatibility)", () => {
  let rootDir: string;
  let dancoderTeamsDir: string;
  let claudeTeamsDir: string;
  let claudeTasksDir: string;
  let service: TeamWorkbenchService;

  beforeEach(() => {
    rootDir = makeTempDir("dancoder-team-test-");
    dancoderTeamsDir = path.join(rootDir, "dancoder-teams");
    claudeTeamsDir = path.join(rootDir, "claude-teams");
    claudeTasksDir = path.join(rootDir, "claude-tasks");
    service = new TeamWorkbenchService({
      dancoderTeamsDir,
      claudeTeamsDir,
      claudeTasksDir,
    });
  });

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it("returns null for an empty session without subagents, tasks, or messages", () => {
    const runner = makeFakeSubagentRunner();
    const snap = service.buildLiveSnapshot({
      sessionId: "sess-empty",
      model: "deepseek-v4",
      subagentRunner: runner,
    });
    expect(snap).toBeNull();
  });

  it("projects live subagents, task dependencies, and mailbox messages and persists archive", () => {
    const hub = new TeamCollaborationHub();
    const t1 = hub.createTask({ title: "Design API schema", owner: "backend" });
    const t2 = hub.createTask({
      title: "Build UI against API",
      owner: "frontend",
      dependsOn: [t1.id],
    });
    hub.updateTask(t1.id, { status: "done", note: "schema merged" });
    hub.postMessage({ from: "backend", to: "frontend", body: "API is ready", topic: "handoff" });
    hub.postMessage({ from: "coordinator", to: "all", body: "Ship v1 today" });

    const now = Date.now();
    const runner = makeFakeSubagentRunner({
      hub,
      summaries: [
        {
          id: "sub-1",
          role: "backend",
          task: "Design API schema",
          status: "done",
          startedAt: now - 5000,
          finishedAt: now - 1000,
          tokens: 1200,
          readOnly: false,
          traceCount: 4,
          lastStep: "Created routes",
          branchName: "wt/backend",
        },
        {
          id: "sub-2",
          role: "frontend",
          task: "Build UI",
          status: "running",
          startedAt: now - 2000,
          tokens: 800,
          readOnly: false,
          traceCount: 2,
          lastStep: "Editing App.tsx",
        },
      ],
    });

    const liveCtx: LiveTeamContext = {
      sessionId: "sess-42",
      model: "gpt-5.4",
      subagentRunner: runner,
    };

    const snap = service.buildLiveSnapshot(liveCtx);
    expect(snap).not.toBeNull();
    expect(snap!.source).toBe("live");
    expect(snap!.stats.totalMembers).toBe(2);
    expect(snap!.stats.activeMembers).toBe(1);
    expect(snap!.stats.totalTasks).toBe(2);
    expect(snap!.stats.completedTasks).toBe(1);
    expect(snap!.stats.totalTokens).toBe(2000);
    expect(snap!.stats.isRunning).toBe(true);

    // Check blocks / blockedBy projection
    const projectedT1 = snap!.tasks.find((t) => t.id === t1.id)!;
    const projectedT2 = snap!.tasks.find((t) => t.id === t2.id)!;
    expect(projectedT1.status).toBe("completed");
    expect(projectedT1.blocks).toContain(t2.id);
    expect(projectedT2.blockedBy).toEqual([]); // T1 is done, so T2 is unblocked

    // Check mailbox broadcast/direct projection
    expect(snap!.messages).toHaveLength(2);
    expect(snap!.messages[0]!.kind).toBe("direct");
    expect(snap!.messages[1]!.kind).toBe("broadcast");
    expect(snap!.messages[1]!.to).toBe("*");

    // Check cc-haha-compatible persistence files exist
    const teamDir = path.join(dancoderTeamsDir, "session-sess-42");
    expect(fs.existsSync(path.join(teamDir, "config.json"))).toBe(true);
    expect(fs.existsSync(path.join(teamDir, "tasks.json"))).toBe(true);
    expect(fs.existsSync(path.join(teamDir, "inboxes", "team.history.jsonl"))).toBe(true);
    expect(fs.existsSync(path.join(teamDir, "archive.json"))).toBe(true);

    // Reading archived team without liveCtx marks stale running members as stopped
    const archived = service.getWorkbench("session-sess-42");
    expect(archived).not.toBeNull();
    expect(archived!.source).toBe("archive");
    expect(archived!.stats.isRunning).toBe(false);
    const archivedFrontend = archived!.team.members.find((m) => m.agentId === "sub-2")!;
    expect(archivedFrontend.activity).toBe("stopped");

    // Member transcript projection
    const tr = service.getMemberTranscript("session-sess-42", "sub-2", liveCtx);
    expect(tr).not.toBeNull();
    expect(tr!.messages).toHaveLength(2);
    expect(tr!.canFollowUp).toBe(true);
  });

  it("discovers and projects external cc-haha / Claude Code teams from ~/.claude/teams", () => {
    const extTeamDir = path.join(claudeTeamsDir, "blog-squad");
    const extInboxDir = path.join(extTeamDir, "inboxes");
    const extTaskDir = path.join(claudeTasksDir, "blog-squad");
    fs.mkdirSync(extInboxDir, { recursive: true });
    fs.mkdirSync(extTaskDir, { recursive: true });

    fs.writeFileSync(
      path.join(extTeamDir, "config.json"),
      JSON.stringify({
        name: "blog-squad",
        description: "Build fullstack blog",
        leadAgentId: "team-lead",
        createdAt: "2026-12-15T00:00:00.000Z",
        members: [
          { agentId: "fe-1", name: "frontend-dev", role: "frontend", color: "purple", model: "claude-sonnet-4" },
          { agentId: "be-1", name: "backend-dev", role: "backend", color: "green", model: "claude-sonnet-4" },
        ],
      }),
      "utf8",
    );

    fs.writeFileSync(
      path.join(extInboxDir, "frontend-dev.history.jsonl"),
      `${JSON.stringify({ id: "m1", from: "backend-dev", text: "POST /api/posts ready", timestamp: "2026-12-15T00:05:00.000Z" })}\n`,
      "utf8",
    );

    fs.writeFileSync(
      path.join(extTaskDir, "1.json"),
      JSON.stringify({
        id: "1",
        subject: "Implement Markdown renderer",
        owner: "frontend-dev",
        status: "completed",
        blocks: [],
        blockedBy: [],
      }),
      "utf8",
    );

    const list = service.listTeams();
    expect(list.some((t) => t.name === "claude:blog-squad" && t.source === "external-claude")).toBe(
      true,
    );

    const snap = service.getWorkbench("claude:blog-squad");
    expect(snap).not.toBeNull();
    expect(snap!.source).toBe("external-claude");
    expect(snap!.team.members).toHaveLength(2);
    expect(snap!.tasks).toHaveLength(1);
    expect(snap!.tasks[0]!.status).toBe("completed");
    expect(snap!.messages).toHaveLength(1);
    expect(snap!.messages[0]!.text).toContain("POST /api/posts ready");
  });

  it("derives readable teammate names from tasks/paths and maps owner & mailbox sender IDs", () => {
    const hub = new TeamCollaborationHub();
    const t1 = hub.createTask({ title: "调研 CardGame 目录与技术栈", owner: "sub_654cd9" });
    hub.postMessage({ from: "sub_654cd9", to: "coordinator", body: "CardGame done" });

    const now = Date.now();
    const runner = makeFakeSubagentRunner({
      hub,
      summaries: [
        {
          id: "sub_654cd9",
          role: "Explore",
          task: "执行 T1: 只读调研 D:\\java\\test-pro\\CardGame 的目录结构与技术栈",
          status: "done",
          startedAt: now - 3000,
          finishedAt: now,
          tokens: 500,
          readOnly: true,
          traceCount: 3,
        },
        {
          id: "sub_0337c0",
          role: "Explore",
          task: "执行 T2: 只读调研 D:\\java\\test-pro\\TaobaoMall 的目录结构与技术栈",
          status: "running",
          startedAt: now - 2000,
          tokens: 300,
          readOnly: true,
          traceCount: 2,
        },
      ],
    });

    const snap = service.buildLiveSnapshot({
      sessionId: "sess-readable",
      model: "gpt-6-luna",
      subagentRunner: runner,
    });
    expect(snap).not.toBeNull();
    expect(snap!.team.members.map((m) => m.name)).toEqual(["cardgame", "taobaomall"]);
    const mappedTask = snap!.tasks.find((t) => t.id === t1.id)!;
    expect(mappedTask.owner).toBe("cardgame");
    expect(snap!.messages[0]!.from).toBe("cardgame");
    expect(snap!.messages[0]!.to).toBe("team-lead");
  });

  it("records multi-frame timeline.jsonl snapshots for replay scrubbing", () => {
    const hub = new TeamCollaborationHub();
    const t1 = hub.createTask({ title: "Step 1" });
    const runner = makeFakeSubagentRunner({ hub });
    const ctx: LiveTeamContext = { sessionId: "sess-replay", subagentRunner: runner };

    // Frame 1: pending
    service.buildLiveSnapshot(ctx);
    // Frame 2: done + mailbox message
    hub.updateTask(t1.id, { status: "done" });
    hub.postMessage({ from: "coordinator", to: "all", body: "Step 1 finished" });
    service.buildLiveSnapshot(ctx);

    const timeline = service.getTimeline("session-sess-replay", ctx);
    expect(timeline).not.toBeNull();
    expect(timeline!.frames.length).toBeGreaterThanOrEqual(2);
    expect(timeline!.frames[0]!.snapshot.stats.completedTasks).toBe(0);
    expect(timeline!.frames[timeline!.frames.length - 1]!.snapshot.stats.completedTasks).toBe(1);
  });

  it("preserves archived tasks and mailbox messages after process restart when in-memory hub is empty", () => {
    const hub = new TeamCollaborationHub();
    const t1 = hub.createTask({ title: "Audit CardGame", owner: "sub_a" });
    hub.updateTask(t1.id, { status: "done" });
    hub.postMessage({ from: "sub_a", to: "coordinator", body: "Audit complete" });

    const now = Date.now();
    const liveRunner = makeFakeSubagentRunner({
      hub,
      summaries: [
        {
          id: "sub_a",
          role: "Explore",
          task: "Audit CardGame",
          status: "done",
          startedAt: now - 4000,
          finishedAt: now,
          tokens: 900,
          readOnly: true,
          traceCount: 2,
        },
      ],
    });
    service.buildLiveSnapshot({
      sessionId: "sess-restart",
      model: "gpt-6-luna",
      subagentRunner: liveRunner,
    });

    // Simulate process restart: new service + empty in-memory hub + persisted summary only (getDetail returns null)
    const restartedService = new TeamWorkbenchService({
      dancoderTeamsDir,
      claudeTeamsDir,
      claudeTasksDir,
    });
    const restartedRunner = {
      teamHub: new TeamCollaborationHub(),
      listSummaries: () => [
        {
          id: "sub_a",
          role: "Explore",
          task: "Audit CardGame",
          status: "done",
          startedAt: now - 4000,
          finishedAt: now,
          tokens: 900,
          readOnly: true,
          traceCount: 2,
        },
      ],
      getDetail: () => null,
    } as unknown as LiveTeamContext["subagentRunner"];

    const restored = restartedService.buildLiveSnapshot({
      sessionId: "sess-restart",
      model: "gpt-6-luna",
      subagentRunner: restartedRunner,
    });
    expect(restored).not.toBeNull();
    expect(restored!.tasks).toHaveLength(1);
    expect(restored!.tasks[0]!.id).toBe(t1.id);
    expect(restored!.messages).toHaveLength(1);
    expect(restored!.messages[0]!.text).toContain("Audit complete");
  });
});
