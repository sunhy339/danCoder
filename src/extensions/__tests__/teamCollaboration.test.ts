import { describe, expect, it, vi } from "vitest";
import { TeamCollaborationHub } from "../teamCollaboration.js";
import { TeamAutonomousCoordinator } from "../teamAutonomousCoordinator.js";
import { resolveSubagentModelSpec, formatAvailableModelCatalog } from "../subagentLifecycle.js";
import { isBrowserVerificationTool } from "../../core/verificationGates.js";
import { normalizeToolArguments } from "../../tools/toolCallAdapter.js";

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

  it("auto-posts DAG handoff messages and infers specialized Verification role on downstream unlock", async () => {
    const hub = new TeamCollaborationHub();
    const spawnTeammate = vi.fn().mockResolvedValue(undefined);
    const coord = new TeamAutonomousCoordinator({
      teamHub: hub,
      isTeamModeEnabled: () => true,
      listActiveSummaries: () => [{ id: "backend", role: "general-purpose", status: "running" }],
      canWakeAgent: () => false,
      wakeAgent: async () => ({ ok: false }),
      spawnTeammate,
    });
    try {
      const t1 = hub.createTask({ title: "Build REST API", owner: "backend" });
      hub.createTask({ title: "Run E2E acceptance verification", owner: "acceptance", dependsOn: [t1.id] });
      hub.claimTask(t1.id, "backend");
      hub.updateTask(t1.id, { status: "done", note: "Endpoints /api/items ready on port 3000" }, "backend");

      const handoff = hub.listAllMessages().find((m) => m.topic === "handoff" && m.to === "acceptance");
      expect(handoff).toBeDefined();
      expect(handoff?.from).toBe("backend");
      expect(handoff?.body).toContain("Endpoints /api/items ready");
      expect(spawnTeammate).toHaveBeenCalledWith(
        expect.objectContaining({ name: "acceptance", role: "Verification" }),
      );
    } finally {
      coord.dispose();
    }
  });

  it("routes Verification & Code-Reviewer subagents to verifierModel automatically without hardcoded models", () => {
    const hub = new TeamCollaborationHub();
    const cfg = {
      model: "impl-model",
      fastModel: "fast-model",
      verifierModel: "review-model",
      verifierProvider: "audit-gw",
      reasoningEffort: "medium" as const,
      providers: [{ name: "audit-gw", baseUrl: "https://audit.invalid/v1", apiKey: "k", defaultModel: "review-model" }],
    } as any;

    const verifySpec = resolveSubagentModelSpec({
      agentId: "qa",
      matchedRole: { id: "verification", name: "Verification", description: "", systemPrompt: "", readOnly: false, tools: ["*"], builtIn: true, source: "built-in", model: "inherit", reasoningEffort: "inherit", color: "blue", enabled: true },
      config: cfg,
      teamHub: hub,
      readOnly: false,
    });
    expect(verifySpec.model).toBe("review-model");
    expect(verifySpec.profile?.name).toBe("audit-gw");
    expect(formatAvailableModelCatalog(cfg)).toContain("verifier=audit-gw:review-model");

    // Browser verification gate requires real screenshot (screenshot: false cannot bypass visual QA)
    expect(isBrowserVerificationTool("web_browser_snapshot", { screenshot: false }, false)).toBe(false);
    expect(isBrowserVerificationTool("web_browser_snapshot", { screenshot: true }, false)).toBe(true);
    expect(isBrowserVerificationTool("web_browser_snapshot", {}, false)).toBe(true);

    // web_browser_act strips empty OpenAI strict fields inside steps[] while preserving fill value=""
    expect(
      normalizeToolArguments("web_browser_act", {
        steps: [
          { action: "click", ref: "@e1", selector: "", key: "", value: "", ms: 0 },
          { action: "fill", ref: "", selector: "#q", value: "", ms: 0 },
        ],
      }),
    ).toEqual({
      steps: [
        { action: "click", ref: "@e1" },
        { action: "fill", selector: "#q", value: "" },
      ],
    });
  });
});
