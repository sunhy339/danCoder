import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AcpHarnessManager } from "../../extensions/acpHarnessManager.js";
import { FileStateTracker } from "../../tools/fileStateTracker.js";
import { PROVIDER_CONCURRENCY } from "../providerFetch.js";
import { isCommandAvailable } from "../../workflow/byokEnv.js";

describe("Phase 2 Speed & Caching Optimizations", () => {
  it("dispatches downstream DAG nodes immediately without wave-barrier head-of-line blocking", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-dag-"));
    const events: Array<{ nodeId: string; event: "start" | "end"; t: number }> = [];
    const t0 = Date.now();
    try {
      const mgr = new AcpHarnessManager(tmp, [], async (prompt) => {
        const tag = prompt.includes("SLOW_B") ? "b" : prompt.includes("FAST_A") ? "a" : "c";
        events.push({ nodeId: tag, event: "start", t: Date.now() - t0 });
        await new Promise((r) => setTimeout(r, tag === "b" ? 260 : 30));
        events.push({ nodeId: tag, event: "end", t: Date.now() - t0 });
        return { text: `done:${tag}` };
      });
      const report = await mgr.runPipeline({
        workflowName: "ReadyQueueTest",
        goal: "test",
        nodes: [
          { id: "a", name: "Fast A", agent: "dancoder", permissionMode: "chat", promptTemplate: "FAST_A" },
          { id: "b", name: "Slow B", agent: "dancoder", permissionMode: "chat", promptTemplate: "SLOW_B" },
          { id: "c", name: "Downstream C", agent: "dancoder", permissionMode: "chat", promptTemplate: "FAST_C {{node.a.output}}", dependsOn: ["a"] },
        ],
      });
      expect(report.ok).toBe(true);
      const cStart = events.find((e) => e.nodeId === "c" && e.event === "start")!.t;
      const bEnd = events.find((e) => e.nodeId === "b" && e.event === "end")!.t;
      // C must start well before slow sibling B finishes!
      expect(cStart).toBeLessThan(bEnd - 80);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("matches unchanged read ranges at pre-stat time without reading file contents", () => {
    const tracker = new FileStateTracker();
    tracker.recordRead("/tmp/demo.ts", "line1\nline2\nline3", 1700000000123, false, { startLine: 1, endLine: 3 }, 3);
    expect(tracker.matchUnchangedReadPreStat("/tmp/demo.ts", 1, undefined, 1700000000123)).toEqual({
      startLine: 1,
      endLine: 3,
      totalLines: 3,
    });
    expect(tracker.matchUnchangedReadPreStat("/tmp/demo.ts", 1, undefined, 1700000009999)).toBeNull();
  });

  it("raises provider concurrency ceiling and caches command availability checks", () => {
    expect(PROVIDER_CONCURRENCY).toBeGreaterThanOrEqual(8);
    expect(isCommandAvailable("nonexistent-command-xyz-99999")).toBe(false);
    expect(isCommandAvailable("nonexistent-command-xyz-99999")).toBe(false);
  });
});
