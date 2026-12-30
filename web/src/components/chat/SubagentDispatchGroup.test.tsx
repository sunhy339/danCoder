import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SubagentDispatchGroup } from "./SubagentDispatchGroup";
import { SubagentReportCard } from "./SubagentReportCard";
import type { AppState, TimelineItem } from "../../types";

type ToolItem = Extract<TimelineItem, { kind: "tool" }>;

function makeTool(overrides: Partial<ToolItem> & Pick<ToolItem, "id" | "callId" | "toolName">): ToolItem {
  return {
    kind: "tool",
    args: {},
    status: "ok",
    output: "",
    ...overrides,
  };
}

describe("SubagentDispatchGroup & SubagentReportCard rendering", () => {
  it("uses semantic --dc-info tokens (no sky-*) and accessible button markup for running state", () => {
    const bg = makeTool({
      id: "t1",
      callId: "c1",
      toolName: "delegate_subagent",
      status: "ok",
      args: { role: "Explore", task: "Scan repo", background: true },
      output: "Spawned background subagent #sub_abc (Explore, model: gemini).",
    });

    const html = renderToStaticMarkup(<SubagentDispatchGroup groupId="g-run" items={[bg]} />);
    expect(html).toContain("进行中");
    expect(html).toContain("var(--dc-info-soft)");
    expect(html).toContain("var(--dc-info-ink)");
    expect(html).not.toContain("sky-");
    expect(html).toContain('role="button"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-expanded="false"');
  });

  it("renders 完成 (not 进行中) when a background spawn has liveMatch status=done", () => {
    const bg = makeTool({
      id: "t2",
      callId: "c2",
      toolName: "delegate_subagent",
      status: "ok",
      args: { role: "Explore", task: "Scan repo", background: true },
      output: "Spawned background subagent #sub_done (Explore, model: gemini).",
    });
    const live: AppState["subagents"] = [
      {
        id: "sub_done",
        role: "Explore",
        task: "Scan repo",
        status: "done",
        startedAt: 1000,
        finishedAt: 3500,
        tokens: 600,
        readOnly: true,
        traceCount: 2,
      },
    ];

    const html = renderToStaticMarkup(
      <SubagentDispatchGroup groupId="g-done" items={[bg]} subagents={live} />,
    );
    expect(html).toContain("完成");
    expect(html).not.toContain("进行中");
    expect(html).toContain("2 次调用");
  });

  it("renders 失败 pill when one parallel subagent fails and a sibling succeeds", () => {
    const failed = makeTool({
      id: "f1",
      callId: "cf1",
      toolName: "delegate_subagent",
      status: "error",
      args: { name: "alpha", role: "coder", task: "Edit alpha" },
      output: "Subagent failed: boom",
    });
    const ok = makeTool({
      id: "f2",
      callId: "cf2",
      toolName: "delegate_subagent",
      status: "ok",
      args: { name: "beta", role: "coder", task: "Edit beta" },
      output: "[Subagent Report · coder (#beta) | model: gemini | tokens: 500 | session: s2]\n\nDone.",
    });

    const html = renderToStaticMarkup(
      <SubagentDispatchGroup groupId="g-mix" items={[failed, ok]} />,
    );
    expect(html).toContain("派遣了 2 个子代理");
    expect(html).toContain("失败");
  });

  it("aligns SubagentReportCard badge with statusOverride instead of defaulting to 已完成", () => {
    const runningHtml = renderToStaticMarkup(
      <SubagentReportCard
        output="Spawned background subagent #sub_abc."
        isError={false}
        severity="none"
        args={{ role: "Explore", task: "Scan" }}
        statusOverride="running"
      />,
    );
    const abortedHtml = renderToStaticMarkup(
      <SubagentReportCard
        output="Subagent #w1 (coder) [restored from disk]"
        isError={false}
        severity="none"
        args={{ agent_id: "w1" }}
        statusOverride="aborted"
      />,
    );
    const errorHtml = renderToStaticMarkup(
      <SubagentReportCard
        output="Subagent: w2 (coder)\nStatus  : error | read-write | 1s | tokens: 100"
        isError={false}
        severity="none"
        args={{ agent_id: "w2" }}
        statusOverride="error"
      />,
    );

    expect(runningHtml).toContain("进行中");
    expect(runningHtml).not.toContain("已完成");
    expect(abortedHtml).toContain("已中止");
    expect(abortedHtml).not.toContain("已完成");
    expect(errorHtml).toContain("执行失败");
    expect(errorHtml).not.toContain("已完成");
  });

  it("renders 已中止 instead of 进行中 for historical bgAck when sessionBusy is false and liveMatch is absent", () => {
    const bg = makeTool({
      id: "t-hist",
      callId: "c-hist",
      toolName: "delegate_subagent",
      status: "ok",
      args: { role: "Explore", task: "Scan repo", background: true },
      output: "Spawned background subagent #sub_hist (Explore, model: gemini).",
    });

    const html = renderToStaticMarkup(
      <SubagentDispatchGroup groupId="g-hist" items={[bg]} subagents={[]} sessionBusy={false} />,
    );
    expect(html).toContain("已中止");
    expect(html).not.toContain("进行中");
  });
});
