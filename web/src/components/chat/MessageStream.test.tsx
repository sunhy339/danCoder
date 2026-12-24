import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MessageStream } from "./MessageStream";
import type { TimelineItem } from "../../types";

function renderHistory(turns: number, busy: boolean, extra?: TimelineItem, withCheckpoint = false) {
  const timeline: TimelineItem[] = [];
  for (let i = 0; i < turns; i++) {
    timeline.push({ kind: "user", id: `u${i}`, text: `question-${i}` },
      { kind: "assistant", id: `a${i}`, text: `**answer-${i}**` });
  }
  if (extra) timeline.push(extra);
  const noop = () => {};
  return renderToStaticMarkup(<MessageStream timeline={timeline} sessionId="test" wsName="test"
    busy={busy} elapsedSec={0} agentStatus={{ state: "running", step: 1 }} pendingApprovalCallIds={new Set()}
    latestCheckpoint={withCheckpoint ? { id: "cp1", turnIndex: 1, promptPreview: "edit", files: { "a.ts": {} } } : undefined}
    onSend={noop} onRetry={noop} onEditUserMessage={noop} onQuickCommand={noop}
    onResolveApproval={noop} onResolveQuestion={noop} onResolvePlan={noop} />);
}

it.each([false, true])("mounts only the latest history window (busy=%s)", busy => {
  const html = renderHistory(250, busy);
  expect(html).toContain("answer-249");
  expect(html).not.toContain("answer-0");
  expect(html.match(/answer-/g)!.length).toBeLessThan(40);
});

it.each([false, true])("keeps long model text intact without parsing Markdown (busy=%s)", busy => {
  const text = "**start**" + "中文".repeat(9000) + "**end**";
  const html = renderHistory(0, busy, { kind: "assistant", id: "large", text });
  expect(html).toContain(text);
  expect(html).toContain("复制原文");
});

it("retains diff lines past the default preview", () => {
  const text = "diff --git a/x b/x\n" + "+x\n".repeat(220) + "+last";
  expect(renderHistory(0, false, { kind: "notice", id: "diff", text })).toContain(text);
});

it("keeps short history formatted at the virtualization threshold", () => {
  expect(renderHistory(20, false)).toContain("<strong>answer-0</strong>");
});

it("collapses /compact notices (both new Chinese header and legacy Compacted session) into a 1-line divider by default", () => {
  const legacyText =
    "Compacted session:\n1. Primary Request & Intent\nLong internal summary...\n=== Durable Progress Anchor (Authoritative) ===\n[Subagent State Awareness]\nFull pre-compaction transcript on disk: C:\\tmp\\session.jsonl";
  const legacyHtml = renderHistory(0, false, { kind: "notice", id: "cmp1", text: legacyText });
  expect(legacyHtml).toContain("上下文已压缩（点击查看摘要）");
  expect(legacyHtml).not.toContain("Primary Request");
  expect(legacyHtml).not.toContain("Durable Progress Anchor");

  const nextText =
    "上下文压缩完成：32,000 → 4,800 tokens（释放约 85% 窗口）\n1. Primary Request & Intent\nSummary body";
  const nextHtml = renderHistory(0, false, { kind: "notice", id: "cmp2", text: nextText });
  expect(nextHtml).toContain("上下文压缩完成：32,000 → 4,800 tokens（释放约 85% 窗口）");
  expect(nextHtml).not.toContain("Primary Request");
});

it("shows undo and continue recovery buttons alongside latest stopped notice when a checkpoint exists", () => {
  const stoppedWithCp = renderHistory(1, false, { kind: "notice", id: "st1", text: "已停止" }, true);
  expect(stoppedWithCp).toContain("已停止");
  expect(stoppedWithCp).toContain("撤回本轮 (/undo)");
  expect(stoppedWithCp).toContain("继续");

  const stoppedNoCp = renderHistory(1, false, { kind: "notice", id: "st2", text: "已停止" }, false);
  expect(stoppedNoCp).not.toContain("撤回本轮 (/undo)");
  expect(stoppedNoCp).toContain("继续");
});

it.skipIf(!process.env.CHAT_BENCH)("measures chat first render", () => {
  for (const turns of [10, 250]) {
    const samples: number[] = [];
    for (let n = -3; n < 20; n++) {
      const start = performance.now();
      const html = renderHistory(turns, true);
      if (n >= 0) samples.push(performance.now() - start);
      expect(html).toContain(`answer-${turns - 1}`);
    }
    samples.sort((a, b) => a - b);
    console.log({ turns, median: samples[9], p95: samples[18], max: samples[19] });
  }
}, 60000);
