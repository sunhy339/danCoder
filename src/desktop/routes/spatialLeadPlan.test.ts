import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { parseSpatialLeadPlan } from "./spatialLeadPlan.js";
import { handleSpatialWorkspaceRoutes } from "./spatialWorkspaceRoutes.js";
import type { RouteContext } from "./routeContext.js";

const task = { title: "接口设计", agent: "codex", prompt: '检查 "]" 和 \\[a[b]]', isolateWorktree: false };
const tasks = [task, { ...task, title: "代码实现", isolateWorktree: true }];

async function decompose(askSideQuestion: () => Promise<string>) {
  const end = vi.fn();
  await handleSpatialWorkspaceRoutes({
    method: "POST", pathname: "/api/spatial/decompose",
    req: Readable.from([Buffer.from(JSON.stringify({ goal: "开发", availableAgents: ["codex"] }))]),
    res: { writeHead: vi.fn(), end }, controller: { config: { workspaceRoot: "/workspace" }, askSideQuestion },
  } as unknown as RouteContext);
  expect(end).toHaveBeenCalledTimes(1);
  return JSON.parse(end.mock.calls[0][0]);
}

describe("Lead decomposition", () => {
  it("skips examples and citations around fenced JSON with escapes and nested brackets", async () => {
    const raw = JSON.stringify([{ ...task, extra: [[1], [2]] }, tasks[1]]);
    const response = await decompose(async () => `[说明] [{bad}] [{}]\n\`\`\`json\n${raw}\n\`\`\`\n[1]`);
    expect(response).toEqual({ ok: true, tasks, fallback: false });
  });

  it("rejects an entire invalid plan rather than coercing or truncating it", () => {
    for (const item of [null, [], {}, { ...task, title: 1 }, { ...task, prompt: "  " },
      { ...task, agent: "unknown" }, { ...task, isolateWorktree: "false" }]) {
      expect(parseSpatialLeadPlan(JSON.stringify([task, item]), ["codex"])).toBeNull();
    }
    for (const count of [1, 5]) {
      expect(parseSpatialLeadPlan(JSON.stringify(Array(count).fill(task)), ["codex"])).toBeNull();
    }
  });

  it("distinguishes invalid output from model failure and respects the available agents", async () => {
    const invalid = await decompose(async () => "not a plan");
    expect(invalid).toMatchObject({ fallback: true, fallbackReason: "invalid_response" });
    expect(invalid.tasks.map((t: typeof task) => t.agent)).toEqual(["codex", "codex", "codex"]);
    const failed = await decompose(async () => { throw new Error("offline"); });
    expect(failed).toEqual({ ...invalid, fallbackReason: "model_unavailable" });
  });
});
