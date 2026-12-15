import { describe, expect, it, vi } from "vitest";
import { formatEstimatedPlanCost, hasKnownModelPricing } from "../../core/costEstimator.js";
import { recommendExecutionMode } from "../executionRouter.js";
import { TeamPlanStore } from "../teamPlanStore.js";

describe("P0 Tasks 01-04: Execution Router & Versioned Idempotent Team Plan Store", () => {
  it("E01: routes simple Q&A directly to single AI without requiring a plan", () => {
    const res = recommendExecutionMode("解释这段代码", { requestedMode: "auto" });
    expect(res.recommendedMode).toBe("single");
    expect(res.requiresPlan).toBe(false);
  });

  it("E02: recommends team plan with isolated copy for complex bugfix + regression test", () => {
    const prompt = "修复登录后刷新页面会退出的问题，补回归测试，先不要改我的原项目。";
    const res = recommendExecutionMode(prompt, { requestedMode: "auto" });
    expect(res.recommendedMode).toBe("team");
    expect(res.requiresPlan).toBe(true);
    expect(res.isolatedCopySuggested).toBe(true);
    expect(res.reason.length).toBeGreaterThan(4);
  });

  it("respects explicit user selection over auto recommendation", () => {
    const prompt = "修复登录后刷新页面会退出的问题，补回归测试，先不要改我的原项目。";
    const single = recommendExecutionMode(prompt, { requestedMode: "single" });
    expect(single.recommendedMode).toBe("single");
    expect(single.requiresPlan).toBe(false);

    const team = recommendExecutionMode("解释这段代码", { requestedMode: "team" });
    expect(team.recommendedMode).toBe("team");
    expect(team.requiresPlan).toBe(true);
  });

  it("displays '费用未知' instead of $0 for unknown/custom model pricing", () => {
    expect(hasKnownModelPricing("custom-local-llama-99b")).toBe(false);
    const est = formatEstimatedPlanCost("custom-local-llama-99b", 40_000);
    expect(est.known).toBe(false);
    expect(est.estimatedUsd).toBeNull();
    expect(est.display).toBe("费用未知");

    expect(hasKnownModelPricing("claude-3-7-sonnet")).toBe(true);
  });

  it("E02 full lifecycle: draft -> NL revise ('不要改后端') -> stale v1 rejected -> idempotent v2 double-click launches once", async () => {
    const store = new TeamPlanStore();
    const draft = store.createDraft({
      projectRoot: "/repo/demo",
      prompt: "修复登录后刷新页面会退出的问题，补回归测试，先不要改我的原项目。",
      model: "custom-unpriced-model",
    });

    expect(draft.version).toBe(1);
    expect(draft.isolatedCopy).toBe(true);
    expect(draft.costDisplay).toBe("费用未知");
    expect(draft.steps.some((s) => s.scope === "backend")).toBe(true);

    // Revise in natural language: exclude backend
    const revised = store.revise(draft.planId, "不要改后端");
    expect(revised.ok).toBe(true);
    if (!revised.ok) return;
    expect(revised.plan.version).toBe(2);
    expect(revised.plan.steps.some((s) => s.scope === "backend")).toBe(false);
    expect(revised.plan.excludedScopes).toContain("后端源码");
    expect(revised.plan.lastDiff?.removedSteps.length).toBeGreaterThan(0);
    expect(revised.plan.blockedNotice).toContain("后端");

    const launcher = vi.fn(async () => ({ createdIds: ["T1", "T2"], spawned: 1 }));

    // Stale v1 confirmation must be rejected (409)
    const stale = await store.confirmAndLaunch(
      draft.planId,
      { projectRoot: "/repo/demo", expectedVersion: 1, idempotencyKey: "k-v1" },
      launcher,
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) {
      expect(stale.code).toBe(409);
      expect(stale.reason).toBe("plan_version_stale");
    }
    expect(launcher).toHaveBeenCalledTimes(0);

    // Cross-project confirmation must be rejected (409)
    const wrongProj = await store.confirmAndLaunch(
      draft.planId,
      { projectRoot: "/repo/other", expectedVersion: 2, idempotencyKey: "k-v2" },
      launcher,
    );
    expect(wrongProj.ok).toBe(false);
    if (!wrongProj.ok) expect(wrongProj.reason).toBe("project_mismatch");

    // Concurrent double-click on v2 with same idempotencyKey launches strictly ONCE
    const [r1, r2] = await Promise.all([
      store.confirmAndLaunch(
        draft.planId,
        { projectRoot: "/repo/demo", expectedVersion: 2, idempotencyKey: "k-v2" },
        launcher,
      ),
      store.confirmAndLaunch(
        draft.planId,
        { projectRoot: "/repo/demo", expectedVersion: 2, idempotencyKey: "k-v2" },
        launcher,
      ),
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(launcher).toHaveBeenCalledTimes(1);
    if (r1.ok && r2.ok) {
      expect(r1.receipt.runId).toBe(r2.receipt.runId);
      expect(r2.receipt.deduplicated).toBe(true);
    }
  });

  it("cancelled draft cannot be launched and triggers zero side effects", async () => {
    const store = new TeamPlanStore();
    const draft = store.createDraft({
      projectRoot: "/repo/demo",
      prompt: "重构前后端权限模块并补回归测试",
      model: "deepseek-chat",
    });
    const cancelled = store.cancel(draft.planId);
    expect(cancelled.ok).toBe(true);
    const launcher = vi.fn(async () => ({ createdIds: [], spawned: 0 }));
    const confirm = await store.confirmAndLaunch(
      draft.planId,
      { projectRoot: "/repo/demo", expectedVersion: 1, idempotencyKey: "k-cancel" },
      launcher,
    );
    expect(confirm.ok).toBe(false);
    if (!confirm.ok) expect(confirm.reason).toBe("plan_cancelled");
    expect(launcher).toHaveBeenCalledTimes(0);
  });
});
