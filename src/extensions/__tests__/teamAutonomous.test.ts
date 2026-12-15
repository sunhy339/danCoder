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
  });
});
