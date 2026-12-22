import { describe, expect, it } from "vitest";
import type { SessionRecord } from "../../contracts/types.js";
import { buildSessionTimeline } from "../sessionTimelineBuilder.js";

describe("buildSessionTimeline verification turnId alignment", () => {
  it("attaches persisted verification records to the exact turnId assistant item and isolates aborted turns", () => {
    const records: SessionRecord[] = [
      { type: "message", step: 1, timestamp: 1000, message: { role: "user", content: "Turn 1" } },
      { type: "message", step: 2, timestamp: 1001, message: { role: "assistant", content: "Turn 1 reply", turnId: "t1" } },
      {
        type: "verification",
        turnId: "t1",
        state: "empirical_passed",
        editEpoch: 1,
        evidence: [{ kind: "command", command: "npm test", exitCode: 0, editEpoch: 1, complete: true, truncated: false, summary: "ok" }],
        timestamp: 1002,
      },
      { type: "message", step: 3, timestamp: 2000, message: { role: "user", content: "Turn 2 aborted" } },
      { type: "notice", text: "已停止", isError: false, timestamp: 2001 },
      { type: "verification", turnId: "t2", state: "aborted", editEpoch: 0, evidence: [], timestamp: 2002 },
    ];

    const timeline = buildSessionTimeline(records);
    const assistants = timeline.filter((it) => it.kind === "assistant");
    expect(assistants).toHaveLength(1);
    expect(assistants[0]).toMatchObject({
      kind: "assistant",
      text: "Turn 1 reply",
      turnId: "t1",
      verificationState: "empirical_passed",
      verificationEditEpoch: 1,
    });
  });

  it("does not overwrite a prior turn badge when a skipAppendUserMessage retry aborts without assistant output", () => {
    const records: SessionRecord[] = [
      { type: "message", step: 1, timestamp: 1000, message: { role: "user", content: "Fix bug" } },
      { type: "message", step: 2, timestamp: 1001, message: { role: "assistant", content: "Fixed", turnId: "t1" } },
      {
        type: "verification",
        turnId: "t1",
        state: "empirical_passed",
        editEpoch: 1,
        evidence: [{ kind: "command", command: "npm test", exitCode: 0, editEpoch: 1, complete: true, truncated: false, summary: "ok" }],
        timestamp: 1002,
      },
      // Retry without a new user message aborts before assistant output
      { type: "notice", text: "已停止", isError: false, timestamp: 2001 },
      { type: "verification", turnId: "t2_retry", state: "aborted", editEpoch: 0, evidence: [], timestamp: 2002 },
    ];

    const timeline = buildSessionTimeline(records);
    const assistants = timeline.filter((it) => it.kind === "assistant");
    expect(assistants).toHaveLength(1);
    expect(assistants[0]).toMatchObject({
      turnId: "t1",
      verificationState: "empirical_passed",
      verificationEditEpoch: 1,
    });
  });
});
