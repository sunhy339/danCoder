import { describe, expect, it } from "vitest";
import { buildResumePinnedMaps, resumeFingerprint, type ResumeTarget } from "../resume.js";
import type { AcpPipelineRunReport, AcpWorkflowNode } from "../types.js";

const node = (id: string, ...dependsOn: string[]): AcpWorkflowNode => ({
  id, dependsOn, name: id, agent: "dancoder", promptTemplate: id,
});
const target: ResumeTarget = {
  workflowId: "wf", goal: "review", inputs: { a: "1", b: "2" },
  nodes: [node("end", "mid"), node("mid", "start"), node("other"),
    { ...node("start"), kind: "http", httpHeadersJson: '{"Authorization":"secret"}' },
    { ...node("ref"), promptTemplate: "{{node.start.output}}" }],
};
const report: AcpPipelineRunReport = {
  ...target, workflowName: "demo", runId: "run", createdAt: 0, durationMs: 1, ok: true,
  resumeFingerprint: resumeFingerprint(target),
  nodes: target.nodes.map(n => ({ nodeId: n.id, name: n.id, agent: n.agent, status: "done",
    durationMs: 1, output: n.id, outputs: { text: n.id } })),
};

describe("classic resume", () => {
  it("stores only digests, ignores positions and object key ordering", () => {
    expect(JSON.stringify(report.resumeFingerprint)).not.toContain("secret");
    const plan = buildResumePinnedMaps(report, { ...target, inputs: { b: "2", a: "1" },
      nodes: target.nodes.map(n => ({ ...n, position: { x: 2, y: 1 } })) });
    expect(plan.completedNodeIds).toHaveLength(5);
  });
  it.each([{ goal: "new" }, { inputs: {} }, { workflowId: "other" }, { files: ["a"] }, { chatSummary: "new" }])(
    "refuses mismatched context %j", patch => {
      const plan = buildResumePinnedMaps(report, { ...target, ...patch });
      expect(plan.error).toBeTruthy();
      expect(plan.completedNodeIds).toEqual([]);
    });
  it("invalidates changed nodes, transitive consumers and template references but preserves siblings", () => {
    const nodes = target.nodes.map(n => n.id === "start" ? { ...n, httpHeadersJson: "{}" } : n);
    const plan = buildResumePinnedMaps(report, { ...target, nodes });
    expect(plan.pinnedOutputs).toEqual({ other: "other" });
    expect(plan.pinnedStructuredOutputs).toEqual({ other: { text: "other" } });
    expect(plan.confirmationRequired).toEqual(["end", "mid", "start", "ref"]);
  });
  it("only treats explicitly selected rerun closure as confirmed", () => {
    const plan = buildResumePinnedMaps(report, { ...target, rerunFromNodeId: "mid" });
    expect(plan.invalidatedNodeIds).toEqual(["end", "mid"]);
    expect(plan.confirmationRequired).toEqual([]);
    expect(plan.completedNodeIds).toEqual(["other", "start", "ref"]);
  });
  it("rejects unverifiable reports", () => {
    const plan = buildResumePinnedMaps({ ...report, resumeFingerprint: undefined }, target);
    expect(plan.error).toBeTruthy();
    expect(plan.completedNodeIds).toEqual([]);
  });
});
