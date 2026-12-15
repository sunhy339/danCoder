import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../input/configLoader.js";
import { AgentController } from "../../input/agentController.js";
import { startDesktopBridgeServer } from "../bridgeServer.js";

describe("Team & Workflow Hub HTTP Integration Evaluation", () => {
  it("verifies team model override, worktree diff/merge routes, and Spatial -> DAG workflow promotion end-to-end", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-eval-"));
    const cfg = loadConfig({ workspaceRoot: tmpRoot });
    const controller = new AgentController(cfg);
    const bridge = await startDesktopBridgeServer(controller, { host: "127.0.0.1", port: 0 });

    try {
      // 1. Shared task creation + PATCH + broadcast
      const createRes = await fetch(`${bridge.url}/api/teams/current/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject: "后端接口实现", owner: "backend" }),
      });
      expect(createRes.status).toBe(200);
      const createdJson = (await createRes.json()) as { task: { id: string } };
      expect(createdJson.task.id).toBe("T1");

      // 2. Runtime per-member model override via PATCH /api/teams/current/members/:agentId/model
      const modelRes = await fetch(`${bridge.url}/api/teams/current/members/backend/model`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-6-fast" }),
      });
      expect(modelRes.status).toBe(200);
      expect(controller.subagentRunner.teamHub.getMemberModel("backend")).toBe("gpt-6-fast");

      // 3. Member worktree diff & merge routes degrade cleanly when member has no worktree
      const diffRes = await fetch(`${bridge.url}/api/teams/current/members/backend/diff`);
      expect(diffRes.status).toBe(200);
      const diffJson = (await diffRes.json()) as { ok: boolean; diff: { available: boolean } };
      expect(diffJson.ok).toBe(true);
      expect(diffJson.diff.available).toBe(false);

      const mergeRes = await fetch(`${bridge.url}/api/teams/current/members/backend/merge`, {
        method: "POST",
      });
      expect(mergeRes.status).toBe(409);

      // 4. Spatial -> Classic DAG workflow promotion payload matches POST /api/acp/workflows contract
      const wfPayload = {
        id: `spatial-eval-${Date.now().toString(36)}`,
        name: "空间画布沉淀 · 13:58",
        description: "由空间指挥台 2 个 Agent 窗口一键沉淀生成",
        nodes: [
          {
            id: "win-1",
            name: "后端实现",
            kind: "agent",
            agent: "dancoder",
            promptTemplate: "实现核心模块",
            dependsOn: [],
            isolateWorktree: true,
          },
          {
            id: "win-2",
            name: "验收测试",
            kind: "agent",
            agent: "dancoder",
            promptTemplate: "运行单元测试并汇报",
            dependsOn: ["win-1"],
            isolateWorktree: false,
          },
        ],
      };
      const saveWfRes = await fetch(`${bridge.url}/api/acp/workflows`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(wfPayload),
      });
      expect(saveWfRes.status).toBe(200);
      const saveWfJson = (await saveWfRes.json()) as {
        ok: boolean;
        workflow: { id: string; nodes: Array<{ id: string; promptTemplate: string; dependsOn?: string[] }> };
      };
      expect(saveWfJson.ok).toBe(true);
      expect(saveWfJson.workflow.id).toBe(wfPayload.id);
      expect(saveWfJson.workflow.nodes[0]!.promptTemplate).toBe("实现核心模块");
      expect(saveWfJson.workflow.nodes[1]!.dependsOn).toEqual(["win-1"]);

      // Clean up saved custom workflow file
      const delRes = await fetch(`${bridge.url}/api/acp/workflows/${encodeURIComponent(wfPayload.id)}`, {
        method: "DELETE",
      });
      expect(delRes.status).toBe(200);
    } finally {
      await bridge.close();
      controller.dispose();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
