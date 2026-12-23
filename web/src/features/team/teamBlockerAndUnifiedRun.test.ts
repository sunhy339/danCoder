import { describe, expect, it } from "vitest";
import { deriveTaskBlockerInfo, deriveTeamStage } from "./teamStateUtils";
import { useUnifiedRunStore } from "../../stores/unifiedRunStore";
import type { TeamMemberSnapshot, TeamWorkbenchSnapshot, TeamWorkbenchTask } from "./types";

const baseMembers: TeamMemberSnapshot[] = [
  {
    agentId: "backend",
    name: "backend",
    role: "general-purpose",
    status: "error",
    activity: "idle",
    model: "deepseek-chat",
    color: "blue",
    avatarSeed: 1,
    tokens: 1200,
    startedAt: 1,
  },
  {
    agentId: "frontend",
    name: "frontend",
    role: "general-purpose",
    status: "running",
    activity: "active",
    model: "deepseek-chat",
    color: "purple",
    avatarSeed: 2,
    tokens: 800,
    startedAt: 1,
  },
];

describe("P0 Tasks 07, 10, 11: Blocker Root Cause & Unified Run Store", () => {
  it("identifies upstream_failed root cause and points to failing upstream owner", () => {
    const tasks: TeamWorkbenchTask[] = [
      { id: "T1", subject: "修复后端接口", status: "blocked", owner: "backend", blockedBy: [], blocks: ["T2"], createdAt: 1, updatedAt: 2 },
      { id: "T2", subject: "运行联调测试", status: "pending", owner: "verifier", blockedBy: ["T1"], blocks: [], createdAt: 1, updatedAt: 2 },
    ];
    const info = deriveTaskBlockerInfo(tasks[1]!, tasks, baseMembers);
    expect(info?.category).toBe("upstream_failed");
    expect(info?.rootTaskId).toBe("T1");
    expect(info?.rootOwner).toBe("backend");
  });

  it("identifies agent_error when task owner errored directly", () => {
    const tasks: TeamWorkbenchTask[] = [
      { id: "T1", subject: "修复后端接口", status: "in_progress", owner: "backend", blockedBy: [], blocks: [], note: "编译失败", createdAt: 1, updatedAt: 2 },
    ];
    const info = deriveTaskBlockerInfo(tasks[0]!, tasks, baseMembers);
    expect(info?.category).toBe("agent_error");
    expect(info?.rootOwner).toBe("backend");
    expect(info?.reason).toContain("编译失败");
  });

  it("deduplicates out-of-order snapshots in useUnifiedRunStore and persists focus requests", () => {
    useUnifiedRunStore.getState().reset();
    const snap1 = { team: { name: "t1", members: [] }, tasks: [], messages: [], stats: {} } as unknown as TeamWorkbenchSnapshot;
    const snap2 = { team: { name: "t2", members: [] }, tasks: [], messages: [], stats: {} } as unknown as TeamWorkbenchSnapshot;

    useUnifiedRunStore.getState().syncTeamSnapshot(snap1, 5);
    expect(useUnifiedRunStore.getState().activeTeamSnapshot?.team.name).toBe("t1");

    // Stale seq <= 5 must be ignored
    useUnifiedRunStore.getState().syncTeamSnapshot(snap2, 3);
    expect(useUnifiedRunStore.getState().activeTeamSnapshot?.team.name).toBe("t1");

    // Newer seq updates store
    useUnifiedRunStore.getState().syncTeamSnapshot(snap2, 6);
    expect(useUnifiedRunStore.getState().activeTeamSnapshot?.team.name).toBe("t2");

    useUnifiedRunStore.getState().requestFocus({ view: "team", agentId: "backend", taskId: "T1" });
    expect(useUnifiedRunStore.getState().focusTarget?.agentId).toBe("backend");
  });

  it("reports stopped stage when all members stopped without active workers", () => {
    const stoppedSnapshot = {
      source: "live",
      team: {
        name: "review-team",
        title: "Review Team",
        createdAt: "2026-12-23T13:58:00Z",
        members: [
          {
            agentId: "redteam",
            name: "redteam",
            role: "Code-Reviewer",
            status: "idle",
            activity: "stopped",
            color: "blue",
            avatarSeed: 1,
          },
        ],
      },
      tasks: [
        { id: "T1", subject: "红队复核", status: "pending", owner: "redteam", blockedBy: [], blocks: [] },
      ],
      messages: [],
      stats: { totalMembers: 1, activeMembers: 0, isRunning: false },
    } as unknown as TeamWorkbenchSnapshot;

    const stage = deriveTeamStage(stoppedSnapshot);
    expect(stage.label).toBe("已停止");
    expect(stage.leadActivity).toBe("stopped");
  });
});
