import { describe, expect, it } from "vitest";
import { TeamCollaborationHub } from "../teamCollaboration.js";

describe("TeamCollaborationHub", () => {
  it("supports peer-to-peer messages, broadcasts, and unread tracking", () => {
    const hub = new TeamCollaborationHub();

    hub.postMessage({ from: "agent-a", to: "agent-b", topic: "api", body: "Schema ready" });
    hub.postMessage({ from: "coordinator", to: "all", body: "Freeze exports after tests pass" });

    const bUnread = hub.readInbox("agent-b", { unreadOnly: true });
    expect(bUnread).toHaveLength(2);
    expect(bUnread[0]?.body).toBe("Schema ready");
    expect(bUnread[1]?.body).toBe("Freeze exports after tests pass");

    // Second unread read should be empty because messages were marked read
    expect(hub.readInbox("agent-b", { unreadOnly: true })).toHaveLength(0);

    // Sender does not receive own broadcast; agent-a receives only coordinator's broadcast
    const aUnread = hub.readInbox("agent-a", { unreadOnly: true });
    expect(aUnread).toHaveLength(1);
    expect(aUnread[0]?.from).toBe("coordinator");
  });

  it("enforces dependency blocking and ownership conflict protection on shared task board", () => {
    const hub = new TeamCollaborationHub();
    const t1 = hub.createTask({ title: "Design API contract" });
    const t2 = hub.createTask({ title: "Implement UI consumer", dependsOn: [t1.id] });

    // T2 is blocked until T1 is done
    const blockedClaim = hub.claimTask(t2.id, "agent-ui");
    expect(blockedClaim.ok).toBe(false);
    if (!blockedClaim.ok) {
      expect(blockedClaim.error).toContain(t1.id);
    }

    // agent-api claims T1; agent-other cannot steal it while in_progress
    const claim1 = hub.claimTask(t1.id, "agent-api");
    expect(claim1.ok).toBe(true);
    const conflict = hub.claimTask(t1.id, "agent-other");
    expect(conflict.ok).toBe(false);

    // Completing T1 unblocks T2
    hub.updateTask(t1.id, { status: "done", note: "Contract merged" });
    const claim2 = hub.claimTask(t2.id, "agent-ui");
    expect(claim2.ok).toBe(true);
    if (claim2.ok) {
      expect(claim2.task.owner).toBe("agent-ui");
      expect(claim2.task.status).toBe("in_progress");
    }
  });

  it("exposes functional team coordination tools bound to an agent identity", async () => {
    const hub = new TeamCollaborationHub();
    const toolsA = hub.createTools("worker-1");
    const toolsB = hub.createTools("worker-2");

    const postA = toolsA.find((t) => t.name === "team_post_message")!;
    const readB = toolsB.find((t) => t.name === "team_read_messages")!;
    const boardA = toolsA.find((t) => t.name === "team_task_board")!;

    await postA.execute({ to: "worker-2", body: "Ready for handoff", topic: "handoff" }, {} as any);
    const inboxRes = await readB.execute({ unread_only: true }, {} as any);
    expect(inboxRes.output).toContain("Ready for handoff");
    expect(inboxRes.output).toContain("from=worker-1");

    const createRes = await boardA.execute({ action: "create", title: "Run integration checks" }, {} as any);
    expect(createRes.output).toContain("T1");
    const claimRes = await boardA.execute({ action: "claim", task_id: "T1" }, {} as any);
    expect(claimRes.output).toContain('Claimed T1');
  });
});
