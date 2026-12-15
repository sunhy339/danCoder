import { describe, expect, it } from "vitest";
import { aggregatePendingItems } from "./pendingAggregator";
import type { TimelineItem } from "../../types";

describe("P0 Task 08: Unified Pending Center Aggregator", () => {
  it("deduplicates identical approvals and marks expired approvals non-actionable", () => {
    const ap1 = {
      kind: "approval",
      resolved: false,
      request: { callId: "call_1", toolName: "run_command", reason: "运行测试", expiresAt: 1000 },
    } as unknown as Extract<TimelineItem, { kind: "approval" }>;
    const apDup = { ...ap1 };
    const apLive = {
      kind: "approval",
      resolved: false,
      request: { callId: "call_2", toolName: "edit_file", reason: "修改组件", expiresAt: 5000 },
    } as unknown as Extract<TimelineItem, { kind: "approval" }>;

    const list = aggregatePendingItems({
      pendingApprovals: [ap1, apDup, apLive],
      pendingQuestions: [],
      workspaceRoot: "d:/py/dancoder",
      now: 2000,
    });

    expect(list.length).toBe(2);
    const expiredItem = list.find((i) => i.callId === "call_1");
    const liveItem = list.find((i) => i.callId === "call_2");
    expect(expiredItem?.expired).toBe(true);
    expect(liveItem?.expired).toBe(false);
    expect(liveItem?.directory).toBe("d:/py/dancoder");
  });
});
