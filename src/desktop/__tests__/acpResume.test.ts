import { Readable } from "node:stream";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { AcpHarnessManager } from "../../extensions/acpHarnessManager.js";
import { WorkflowStore } from "../../workflow/workflowStore.js";
import type { ResumeTarget } from "../../workflow/resume.js";
import { handleAcpWorkflowRoutes } from "../routes/acpWorkflowRoutes.js";
import type { RouteContext } from "../routes/routeContext.js";

it("verifies checkpoints and final reports before executing JSON or Studio streaming resumes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "classic-resume-"));
  const persist = vi.spyOn(WorkflowStore.prototype, "persistRunReport");
  try {
    const harness = new AcpHarnessManager(dir);
    const target: ResumeTarget = { workflowId: "wf", goal: "demo", nodes: [
      { id: "start", name: "start", agent: "dancoder", kind: "start", promptTemplate: "",
        inputSchema: [{ key: "key", label: "key", type: "text", defaultValue: "default" }] },
      { id: "end", name: "end", agent: "dancoder", kind: "end", promptTemplate: "{{goal}}", dependsOn: ["start"] },
    ] };
    const report = await harness.runPipeline(target);
    expect(report.ok).toBe(true);
    const checkpoint = persist.mock.calls.find(([r]) => r.inProgress)?.[0];
    expect(checkpoint?.resumeFingerprint).toBeDefined();
    expect(checkpoint?.resumeFingerprint).toEqual(report.resumeFingerprint);
    expect(harness.buildResumePinnedMaps(checkpoint!, target).completedNodeIds).toEqual(["start"]);
    const run = vi.spyOn(harness, "runPipeline");
    const post = async (patch: object, stream = false) => {
      const body = { ...target, runId: report.runId, ...(stream ? {
        resumeFromRunId: report.runId, rerunFromNodeId: "end", pinnedOutputs: { end: "untrusted" },
      } : {}), ...patch };
      const res = { writeHead: vi.fn(), end: vi.fn(), on: vi.fn(), write: vi.fn() };
      await handleAcpWorkflowRoutes({ method: "POST", pathname: stream ? "/api/acp/pipeline/stream" : "/api/acp/run/resume",
        req: Readable.from([Buffer.from(JSON.stringify(body))]), res, controller: { acpHarness: harness },
      } as unknown as RouteContext);
      return { status: res.writeHead.mock.calls[0][0], data: JSON.parse(res.end.mock.calls[0][0] ?? "{}") };
    };
    expect((await post({ goal: "other", confirmRerun: true })).status).toBe(409);
    expect((await post({ workflowId: "unknown" })).status).toBe(409);
    expect((await post({ inputs: { key: "other" } }, true)).status).toBe(409);
    const nodes = [{ ...target.nodes[0], promptTemplate: "changed" }, target.nodes[1]];
    expect((await post({ nodes }, true)).data.confirmationRequired).toEqual(["start"]);
    expect(run).not.toHaveBeenCalled();
    expect((await post({})).data.reusedNodeIds).toEqual(["start", "end"]);
    expect((await post({}, true)).status).toBe(200);
    expect(Object.keys(run.mock.calls.at(-1)![0].pinnedOutputs!)).toEqual(["start"]);
    expect((await post({ nodes, confirmRerun: true }, true)).status).toBe(200);
    expect(run.mock.calls.at(-1)![0].pinnedOutputs).toEqual({});
    new WorkflowStore(dir).persistRunReport({ ...report, resumeFingerprint: undefined });
    expect((await post({ confirmRerun: true })).status).toBe(409);
    expect(run).toHaveBeenCalledTimes(3);
  } finally {
    persist.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});
