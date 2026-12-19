import { describe, expect, it } from "vitest";
import type { TimelineItem } from "../../types";
import { chatStore } from "../../stores/chatStore";
import {
  extractChatMeta,
  isSessionChatMetaEqual,
  readSessionTimelineSnapshot,
} from "./useSessionChatMeta";

describe("useSessionChatMeta streaming isolation", () => {
  it("keeps metadata equal across streamed text, thinking, and tool output deltas", () => {
    const t0: TimelineItem[] = [
      { id: "u1", kind: "user", text: "Fix the bug" },
      { id: "th1", kind: "thinking", text: "Checking...", streaming: true },
      { id: "tl1", kind: "tool", callId: "c1", toolName: "bash", args: { command: "npm test" }, status: "running", output: "" },
      { id: "a1", kind: "assistant", text: "Looking" },
    ];
    const t1: TimelineItem[] = [
      t0[0],
      { id: "th1", kind: "thinking", text: "Checking more files...", streaming: true },
      { id: "tl1", kind: "tool", callId: "c1", toolName: "bash", args: { command: "npm test" }, status: "running", output: "PASS 1/5\n" },
      { id: "a1", kind: "assistant", text: "Looking into the root cause now." },
    ];

    const m0 = extractChatMeta(t0);
    const m1 = extractChatMeta(t1);
    expect(m0.hasMessages).toBe(true);
    expect(m1.hasMessages).toBe(true);
    expect(isSessionChatMetaEqual(m0, m1)).toBe(true);
  });

  it("detects empty-to-non-empty transition", () => {
    const empty = extractChatMeta([]);
    const nonEmpty = extractChatMeta([{ id: "u1", kind: "user", text: "Hi" }]);
    expect(empty.hasMessages).toBe(false);
    expect(nonEmpty.hasMessages).toBe(true);
    expect(isSessionChatMetaEqual(empty, nonEmpty)).toBe(false);
  });

  it("detects pending approval, question, and continue additions and resolutions", () => {
    const base: TimelineItem[] = [{ id: "u1", kind: "user", text: "Run build" }];
    const pendingApproval: TimelineItem = {
      id: "ap1",
      kind: "approval",
      request: {
        callId: "c1",
        toolName: "bash",
        riskLevel: "high",
        summary: "Run rm -rf tmp",
        scopeRule: "bash(rm:*)",
      },
    };
    const resolvedApproval: TimelineItem = { ...pendingApproval, resolved: "allow" };

    const mBase = extractChatMeta(base);
    const mPending = extractChatMeta([...base, pendingApproval]);
    const mResolved = extractChatMeta([...base, resolvedApproval]);

    expect(mPending.pendingApprovals).toHaveLength(1);
    expect(isSessionChatMetaEqual(mBase, mPending)).toBe(false);
    expect(isSessionChatMetaEqual(mPending, mResolved)).toBe(false);
    expect(isSessionChatMetaEqual(mBase, mResolved)).toBe(true);

    const pendingQuestion: TimelineItem = {
      id: "q1",
      kind: "question",
      questionId: "q1",
      request: {
        question: "Proceed?",
        options: [{ label: "Yes" }, { label: "No" }],
      },
    };
    const mQuestion = extractChatMeta([...base, pendingQuestion]);
    expect(mQuestion.pendingQuestions).toHaveLength(1);
    expect(isSessionChatMetaEqual(mBase, mQuestion)).toBe(false);

    const pendingContinue: TimelineItem = {
      id: "cnt1",
      kind: "continue",
      continueId: "cnt1",
      reason: "Step budget reached",
      step: 12,
    };
    const mContinue = extractChatMeta([...base, pendingContinue]);
    expect(mContinue.pendingContinues).toHaveLength(1);
    expect(isSessionChatMetaEqual(mBase, mContinue)).toBe(false);
  });

  it("reads timeline snapshot lazily with prop override priority", () => {
    const propItems: TimelineItem[] = [{ id: "p1", kind: "user", text: "from prop" }];
    expect(readSessionTimelineSnapshot("nonexistent-session", propItems)).toBe(propItems);
    expect(readSessionTimelineSnapshot("nonexistent-session-xyz")).toEqual([]);
    expect(Array.isArray(readSessionTimelineSnapshot(chatStore.getSnapshot().appState?.sessionId ?? "default"))).toBe(true);
  });
});
