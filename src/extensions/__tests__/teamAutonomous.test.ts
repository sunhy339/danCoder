import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TeamAutonomousCoordinator } from "../teamAutonomousCoordinator.js";
import { TeamCollaborationHub } from "../teamCollaboration.js";
import { TeamWorkbenchService, type LiveTeamContext } from "../teamWorkbenchService.js";

describe("TeamAutonomousCoordinator (cc-haha autonomous teammate loop)", () => {
  it("emits idle_notification when a turn ends with empty inbox and no unlocked tasks", async () => {
    const hub = new TeamCollaborationHub();
    const woken: Array<{ id: string; prompt: string }> = [];
    const coord = new TeamAutonomousCoordinator({
      teamHub: hub,
      isTeamModeEnabled: () => true,
      listActiveSummaries: () => [{ id: "sub_1", role: "Explore", status: "done" }],
      canWakeAgent: () => true,
      wakeAgent: async (id, prompt) => {
        woken.push({ id, prompt });
        return { ok: true };
      },
    });

    await coord.onTurnFinished({
      agentId: "sub_1",
      role: "Explore",
      status: "done",
      lastOutput: "Finished scanning CardGame.",
    });

    expect(woken).toHaveLength(0);
    const msgs = hub.listAllMessages();
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.protocolType).toBe("idle_notification");
    expect(msgs[0]!.from).toBe("sub_1");
    expect(msgs[0]!.to).toBe("coordinator");
    coord.dispose();
  });

  it("auto-claims newly unlocked downstream task and wakes idle teammate", async () => {
    const hub = new TeamCollaborationHub();
    const t1 = hub.createTask({ title: "Inspect API", owner: "sub_1" });
    const t2 = hub.createTask({ title: "Write summary", dependsOn: [t1.id] });

    const woken: Array<{ id: string; prompt: string }> = [];
    const coord = new TeamAutonomousCoordinator({
      teamHub: hub,
      isTeamModeEnabled: () => true,
      listActiveSummaries: () => [{ id: "sub_1", role: "Explore", status: "done" }],
      canWakeAgent: () => true,
      wakeAgent: async (id, prompt) => {
        woken.push({ id, prompt });
        return { ok: true };
      },
    });

    // Completing T1 unlocks T2 -> reactive listener immediately claims T2 and wakes sub_1
    const res = hub.updateTask(t1.id, { status: "done" }, "sub_1");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.newlyUnlocked.map((t) => t.id)).toEqual([t2.id]);
    }
    await new Promise((r) => setTimeout(r, 10));

    expect(woken).toHaveLength(1);
    expect(woken[0]!.id).toBe("sub_1");
    expect(woken[0]!.prompt).toContain(t2.id);
    const updatedT2 = hub.listTasks().find((t) => t.id === t2.id)!;
    expect(updatedT2.status).toBe("in_progress");
    expect(updatedT2.owner).toBe("sub_1");
    coord.dispose();
  });

  it("delivers shutdown_request with highest priority and marks agent exited on shutdown_approved", async () => {
    const hub = new TeamCollaborationHub();
    const woken: Array<{ id: string; prompt: string }> = [];
    const coord = new TeamAutonomousCoordinator({
      teamHub: hub,
      isTeamModeEnabled: () => true,
      listActiveSummaries: () => [{ id: "sub_1", role: "Explore", status: "done" }],
      canWakeAgent: () => true,
      wakeAgent: async (id, prompt) => {
        woken.push({ id, prompt });
        return { ok: true };
      },
    });

    hub.postMessage({
      from: "coordinator",
      to: "sub_1",
      protocolType: "shutdown_request",
      body: "All tasks complete, please wrap up.",
    });
    await new Promise((r) => setTimeout(r, 10));

    expect(woken).toHaveLength(1);
    expect(woken[0]!.prompt).toContain('protocol="shutdown_request"');

    // Teammate approves shutdown -> marked exited, subsequent messages do not wake it
    hub.postMessage({
      from: "sub_1",
      to: "coordinator",
      protocolType: "shutdown_approved",
      body: "Approved shutdown.",
    });
    expect(coord.isAgentExited("sub_1")).toBe(true);

    hub.postMessage({ from: "coordinator", to: "sub_1", body: "Ping after exit" });
    await new Promise((r) => setTimeout(r, 10));
    expect(woken).toHaveLength(1);
    coord.dispose();
  });

  it("restores full subagent transcript from disk session.jsonl after process restart", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-disk-tr-"));
    try {
      const parentSessionDir = path.join(root, "sessions", "sess-disk");
      const subDir = path.join(parentSessionDir, "subagents", "sub_disk_1");
      fs.mkdirSync(subDir, { recursive: true });
      fs.writeFileSync(
        path.join(subDir, "session.jsonl"),
        [
          JSON.stringify({ type: "message", role: "user", content: "Inspect CardGame", timestamp: Date.now() - 2000 }),
          JSON.stringify({ type: "message", role: "tool", toolName: "glob", content: "scenes/Main.tscn", timestamp: Date.now() - 1000 }),
          JSON.stringify({ type: "message", role: "assistant", content: "CardGame uses Godot 4.7.2.", timestamp: Date.now() }),
        ].join("\n") + "\n",
        "utf8",
      );

      const service = new TeamWorkbenchService({
        dancoderTeamsDir: path.join(root, "teams"),
        claudeTeamsDir: path.join(root, "claude-teams"),
        claudeTasksDir: path.join(root, "claude-tasks"),
      });
      const fakeRunner = {
        teamHub: new TeamCollaborationHub(),
        listSummaries: () => [
          {
            id: "sub_disk_1",
            sessionId: "sub_disk_1",
            role: "Explore",
            task: "Inspect CardGame",
            status: "done",
            startedAt: Date.now() - 2000,
            finishedAt: Date.now(),
            tokens: 400,
            readOnly: true,
            traceCount: 1,
          },
        ],
        getDetail: () => null, // simulates process restart (not in memory)
      } as unknown as LiveTeamContext["subagentRunner"];

      const tr = service.getMemberTranscript("current", "sub_disk_1", {
        sessionId: "sess-disk",
        parentSessionDir,
        subagentRunner: fakeRunner,
      });
      expect(tr).not.toBeNull();
      expect(tr!.messages).toHaveLength(3);
      expect(tr!.messages[1]!.role).toBe("tool");
      expect(tr!.messages[2]!.content).toContain("Godot 4.7.2");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("auto-binds matching pending task to in_progress on teammate dispatch and preserves explicit agent name", () => {
    const hub = new TeamCollaborationHub();
    const t1 = hub.createTask({ title: "核心计时逻辑与单元测试", owner: "agent_core" });
    const t2 = hub.createTask({ title: "前端页面与样式" });

    const bound1 = hub.bindDispatchedTask("agent_core", "负责核心计时逻辑");
    expect(bound1?.id).toBe(t1.id);
    expect(bound1?.status).toBe("in_progress");
    expect(bound1?.owner).toBe("agent_core");

    const bound2 = hub.bindDispatchedTask("agent_ui", "请负责实现任务 T2 的前端页面与样式");
    expect(bound2?.id).toBe(t2.id);
    expect(bound2?.status).toBe("in_progress");
    expect(bound2?.owner).toBe("agent_ui");

    // Explicit task ID mention overrides pre-filled placeholder owner when task is still pending
    const t3 = hub.createTask({ title: "集成测试", owner: "placeholder_qa" });
    const bound3 = hub.bindDispatchedTask("verifier", "执行 #T3 集成验证");
    expect(bound3?.id).toBe(t3.id);
    expect(bound3?.owner).toBe("verifier");
    expect(bound3?.status).toBe("in_progress");
  });

  it("auto-syncs owned in_progress tasks on teammate turn completion/error/abort", async () => {
    const hub = new TeamCollaborationHub();
    const t1 = hub.createTask({ title: "上游实现", owner: "worker-1" });
    const t2 = hub.createTask({ title: "下游集成", dependsOn: [t1.id] });
    hub.claimTask(t1.id, "worker-1");

    const coord = new TeamAutonomousCoordinator({
      teamHub: hub,
      isTeamModeEnabled: () => true,
      listActiveSummaries: () => [{ id: "worker-1", role: "worker", status: "done" }],
      canWakeAgent: () => false,
      wakeAgent: async () => ({ ok: false }),
    });

    await coord.onTurnFinished({ agentId: "worker-1", role: "worker", status: "done", lastOutput: "实现完成" });
    const tasksAfterDone = hub.listTasks();
    expect(tasksAfterDone.find((t) => t.id === t1.id)?.status).toBe("done");
    expect(tasksAfterDone.find((t) => t.id === t2.id)?.blockedBy).toEqual([]);

    // Error marks owned in_progress task as blocked; abort resets to pending
    const t3 = hub.createTask({ title: "出错任务" });
    hub.claimTask(t3.id, "worker-err");
    await coord.onTurnFinished({ agentId: "worker-err", role: "worker", status: "error", lastOutput: "权限拒绝" });
    expect(hub.listTasks().find((t) => t.id === t3.id)?.status).toBe("blocked");

    const t4 = hub.createTask({ title: "中止任务" });
    hub.claimTask(t4.id, "worker-abort");
    await coord.onTurnFinished({ agentId: "worker-abort", role: "worker", status: "aborted" });
    expect(hub.listTasks().find((t) => t.id === t4.id)?.status).toBe("pending");
    coord.dispose();
  });

  it("supports peer-to-peer @mention messaging, case-insensitive wakeup, and roster visibility", async () => {
    const hub = new TeamCollaborationHub();
    const woke: Array<{ agentId: string; prompt: string }> = [];
    const coord = new TeamAutonomousCoordinator({
      teamHub: hub,
      isTeamModeEnabled: () => true,
      listActiveSummaries: () => [
        { id: "backend-fix", role: "backend", status: "done" },
        { id: "verifier", role: "qa", status: "done" },
      ],
      canWakeAgent: () => true,
      wakeAgent: async (agentId, prompt) => {
        woke.push({ agentId, prompt });
        return { ok: true };
      },
    });

    // Dynamic roster appears in board summary for peer discovery
    expect(hub.formatBoardSummary()).toContain("Active teammates: coordinator, backend-fix (backend, done), verifier (qa, done)");

    // Peer-to-peer message with leading @ and mixed case still wakes `verifier`
    hub.postMessage({ from: "backend-fix", to: "@Verifier", body: "修复完成，请验收" });
    await new Promise((r) => setTimeout(r, 10));
    expect(woke).toHaveLength(1);
    expect(woke[0]!.agentId).toBe("verifier");
    expect(woke[0]!.prompt).toContain('teammate_id="backend-fix"');
    coord.dispose();
  });

  it("auto-spawns designated owner with unread peer messages when downstream task unlocks", async () => {
    const hub = new TeamCollaborationHub();
    const t1 = hub.createTask({ title: "后端实现", owner: "backend" });
    const t2 = hub.createTask({ title: "前端实现", owner: "frontend" });
    const t3 = hub.createTask({ title: "汇总验收", owner: "verifier", dependsOn: [t1.id, t2.id] });
    const spawned: Array<{ name: string; role: string; task: string }> = [];

    const coord = new TeamAutonomousCoordinator({
      teamHub: hub,
      isTeamModeEnabled: () => true,
      listActiveSummaries: () => [
        { id: "backend", role: "explore", status: "done" },
        { id: "frontend", role: "explore", status: "done" },
      ],
      canWakeAgent: () => false,
      wakeAgent: async () => ({ ok: false }),
      spawnTeammate: async (opts) => { spawned.push(opts); },
    });

    hub.postMessage({ from: "backend", to: "verifier", body: "后端 17 个文件" });
    hub.updateTask(t1.id, { status: "done" }, "backend");
    expect(spawned).toHaveLength(0); // still waiting on t2

    hub.postMessage({ from: "frontend", to: "verifier", body: "前端 16 个文件" });
    hub.updateTask(t2.id, { status: "done" }, "frontend");
    await new Promise((r) => setTimeout(r, 10));

    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.name).toBe("verifier");
    expect(spawned[0]!.task).toContain(t3.id);
    expect(spawned[0]!.task).toContain("后端 17 个文件");
    expect(spawned[0]!.task).toContain("前端 16 个文件");

    // Member model override normalizes @mention & case
    hub.setMemberModel("@Verifier", "gpt-6-fast");
    expect(hub.getMemberModel("verifier")).toBe("gpt-6-fast");

    // Case-insensitive owner match syncs in_progress task to done on turn finish
    const mixedTask = hub.createTask({ title: "Case check", owner: "RedTeam" });
    hub.updateTask(mixedTask.id, { status: "in_progress" }, "RedTeam");
    await coord.onTurnFinished({ agentId: "redteam", role: "Code-Reviewer", status: "done", lastOutput: "All good." });
    expect(hub.listTasks().find((t) => t.id === mixedTask.id)?.status).toBe("done");
    expect(coord.hasPendingActivity()).toBe(false);
    coord.dispose();
  });
});
