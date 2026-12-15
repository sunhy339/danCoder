import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { LeadPlanPreviewModal } from "./LeadPlanPreviewModal";
import { requestLeadPlan } from "./requestLeadPlan";

it("labels fallback and model previews separately without applying or running either", async () => {
  const onConfirm = vi.fn();
  const task = { title: "接口设计", agent: "codex", prompt: "设计", isolateWorktree: false };
  const fetchPlan = vi.fn().mockImplementation(async () => Response.json({
    ok: true, tasks: [task, { ...task, title: "实现" }], fallback: fetchPlan.mock.calls.length === 1,
    fallbackReason: "invalid_response",
  }));
  vi.stubGlobal("fetch", fetchPlan);
  try {
    const preview = async () => {
      const plan = await requestLeadPlan("开发", ["codex"]);
      return renderToStaticMarkup(<LeadPlanPreviewModal goal={plan.goal} initialTasks={plan.tasks}
        initialFallback={plan.fallbackMessage} agentOptions={[{ value: "codex", label: "Codex" }]}
        existingWindowCount={0} hasRunningWindows={false} onConfirm={onConfirm} onCancel={vi.fn()} />);
    };
    const fallback = await preview();
    expect(fallback).toContain("预设模板，非模型生成");
    expect(fallback).toContain("重试模型拆解");
    expect(fallback).toContain("确认前不会执行任何任务");
    const generated = await preview();
    expect(generated).toContain("规划来源：Lead 模型生成");
    expect(generated).not.toContain("重试模型拆解");
    expect(onConfirm).not.toHaveBeenCalled();
    expect(fetchPlan.mock.calls.map(([url]) => url)).toEqual(Array(2).fill("/api/spatial/decompose"));
  } finally {
    vi.unstubAllGlobals();
  }
});
