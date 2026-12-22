import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TimelineItem, VerificationEvidence, VerificationState } from "../../types";
import {
  attachTurnVerification,
  getActiveTurnId,
  getVerificationBadgeMeta,
  hasVerificationMetadataUpdate,
  trackTurnStreamEvent,
} from "../../lib/verificationUi";
import { VerificationBadge, VerificationEvidenceList } from "./VerificationBadge";

describe("VerificationBadge & verificationUi", () => {
  it("renders honest labels and tones for every VerificationState and omits not_run", () => {
    const cases: Array<[VerificationState, string]> = [
      ["empirical_passed", "实测通过"],
      ["review_passed", "仅静态审查"],
      ["reminder_exhausted", "未实测验证"],
      ["unavailable", "验收不可用"],
      ["blocked", "验收未通过"],
      ["malformed", "验收未通过"],
      ["aborted", "验收已中止"],
    ];
    for (const [state, label] of cases) {
      const html = renderToStaticMarkup(
        <VerificationBadge
          state={state}
          evidence={[{ kind: "command", command: "npm test", exitCode: 0, complete: true, truncated: false, summary: "ok" }]}
        />,
      );
      expect(html).toContain(label);
      expect(html).toContain("(1)");
    }
    expect(renderToStaticMarkup(<VerificationBadge state="not_run" />)).toBe("");
    expect(getVerificationBadgeMeta("not_run")).toBeNull();
  });

  it("renders evidence details including exitCode, timeout, partial coverage, and stale editEpoch", () => {
    const evidence: VerificationEvidence[] = [
      { kind: "command", command: "npm test", exitCode: 0, editEpoch: 1, complete: true, truncated: false, summary: "epoch-1 pass" },
      { kind: "command", command: "npm test", exitCode: 124, timedOut: true, editEpoch: 2, complete: false, truncated: false, summary: "timed out" },
    ];
    const html = renderToStaticMarkup(<VerificationEvidenceList evidence={evidence} />);
    expect(html).toContain("旧版本 #1");
    expect(html).toContain("超时");
    expect(html).toContain("exit=0");
    expect(html).toContain("exit=124");
    expect(html).toContain("部分覆盖");
    expect(html).toContain("$ npm test");

    const emptyHtml = renderToStaticMarkup(<VerificationEvidenceList evidence={[]} />);
    expect(emptyHtml).toContain("本回合未记录结构化验证命令或审查证据");

    // Stale epoch when latest editEpoch=2 has zero evidence (only epoch-1 pass exists)
    const staleOnlyHtml = renderToStaticMarkup(
      <VerificationEvidenceList
        currentEditEpoch={2}
        evidence={[{ kind: "command", command: "npm test", exitCode: 0, editEpoch: 1, complete: true, truncated: false, summary: "epoch-1 pass" }]}
      />,
    );
    expect(staleOnlyHtml).toContain("旧版本 #1");
  });

  it("detects same-length timeline verification metadata updates during state sync", () => {
    const existing: TimelineItem[] = [
      { id: "u1", kind: "user", text: "fix" },
      { id: "a1", kind: "assistant", text: "done", turnId: "t1" },
    ];
    const incoming: TimelineItem[] = [
      { id: "u1", kind: "user", text: "fix" },
      { id: "a1", kind: "assistant", text: "done", turnId: "t1", verificationState: "reminder_exhausted", verificationEditEpoch: 2 },
    ];
    expect(hasVerificationMetadataUpdate(existing, incoming)).toBe(true);
    expect(hasVerificationMetadataUpdate(incoming, incoming)).toBe(false);
  });

  it("aligns realtime verification strictly by turnId and never leaks onto earlier turns", () => {
    trackTurnStreamEvent("sess-1", { type: "turn_start", turnId: "turn_2" });
    expect(getActiveTurnId("sess-1")).toBe("turn_2");

    const timeline: TimelineItem[] = [
      { id: "u1", kind: "user", text: "first task" },
      { id: "a1", kind: "assistant", text: "first reply", turnId: "turn_1" },
      { id: "u2", kind: "user", text: "second task" },
      { id: "a2", kind: "assistant", text: "second reply", turnId: "turn_2" },
      { id: "n1", kind: "notice", text: "trailing notice" },
    ];
    const updated = attachTurnVerification(timeline, {
      turnId: "turn_2",
      verificationState: "empirical_passed",
      verificationEvidence: [{ kind: "command", command: "npm test", exitCode: 0, editEpoch: 1, complete: true, truncated: false, summary: "ok" }],
    });
    expect(updated[1]).not.toHaveProperty("verificationState");
    expect(updated[3]).toMatchObject({ kind: "assistant", verificationState: "empirical_passed" });

    // Aborted turn with no assistant reply must not overwrite previous turn's badge
    const abortedTimeline: TimelineItem[] = [
      { id: "u1", kind: "user", text: "first task" },
      { id: "a1", kind: "assistant", text: "first reply", turnId: "turn_1", verificationState: "empirical_passed" },
      { id: "u2", kind: "user", text: "aborted task" },
      { id: "n2", kind: "notice", text: "已停止" },
    ];
    const afterAbort = attachTurnVerification(abortedTimeline, {
      turnId: "turn_3",
      verificationState: "aborted",
      verificationEvidence: [],
    });
    expect(afterAbort[1]).toMatchObject({ verificationState: "empirical_passed" });

    trackTurnStreamEvent("sess-1", { type: "turn_end", turnId: "turn_2" });
    expect(getActiveTurnId("sess-1")).toBeUndefined();
  });
});
