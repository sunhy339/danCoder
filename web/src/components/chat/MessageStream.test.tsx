import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MessageStream } from "./MessageStream";
import type { TimelineItem } from "../../types";

function renderHistory(turns: number, busy: boolean, extra?: TimelineItem) {
  const timeline: TimelineItem[] = [];
  for (let i = 0; i < turns; i++) {
    timeline.push({ kind: "user", id: `u${i}`, text: `question-${i}` },
      { kind: "assistant", id: `a${i}`, text: `**answer-${i}**` });
  }
  if (extra) timeline.push(extra);
  const noop = () => {};
  return renderToStaticMarkup(<MessageStream timeline={timeline} sessionId="test" wsName="test"
    busy={busy} elapsedSec={0} agentStatus={{ state: "running", step: 1 }} pendingApprovalCallIds={new Set()}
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
