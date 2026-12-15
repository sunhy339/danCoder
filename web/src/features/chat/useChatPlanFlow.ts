import { useCallback, useState } from "react";
import type { ChatExecutionMode, ChatWorkflowSummary } from "./ExecutionModeSelector";
import type { TeamPlanDraftView } from "../team/ChatPlanConfirmCard";

const STORAGE_KEY = "dc_chat_execution_mode";

function loadInitialMode(): ChatExecutionMode {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === "auto" || raw === "single" || raw === "team" || raw === "workflow" || raw === "custom") {
      return raw;
    }
    if (localStorage.getItem("dc_agent_team_enabled") === "1") return "team";
  } catch {
    // ignore
  }
  return "single";
}

export function useChatPlanFlow(options: {
  onSendSingle: (text?: string) => void;
  onSelectWorkflowById?: (workflowId: string) => void;
  onOpenWorkflowStudio?: () => void;
  onReportError: (msg: string) => void;
  onRefreshState: () => void;
}) {
  const [executionMode, setExecutionModeState] = useState<ChatExecutionMode>(loadInitialMode);
  const [draftPlan, setDraftPlan] = useState<TeamPlanDraftView | null>(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);

  const setExecutionMode = useCallback((next: ChatExecutionMode) => {
    setExecutionModeState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
      localStorage.setItem("dc_agent_team_enabled", next === "team" ? "1" : "0");
    } catch {
      // ignore
    }
  }, []);

  const routeAndDispatch = useCallback(
    async (
      rawText: string,
      workflows: ChatWorkflowSummary[],
      clearInput: () => void,
    ): Promise<boolean> => {
      const clean = rawText.trim();
      if (!clean || clean.startsWith("/")) {
        options.onSendSingle(rawText);
        return true;
      }

      if (executionMode === "single") {
        options.onSendSingle(rawText);
        return true;
      }

      if (executionMode === "custom") {
        options.onOpenWorkflowStudio?.();
        return false;
      }

      setPlanBusy(true);
      setPlanError(null);
      try {
        const routeRes = await fetch("/api/teams/route", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: clean,
            executionMode,
            availableWorkflows: workflows.map((w) => ({ id: w.id, name: w.name })),
          }),
        });
        if (!routeRes.ok) {
          options.onReportError("执行方式推荐失败，已保留你的输入内容，可直接重发或切换为「单个 AI」");
          return false;
        }
        const routeData = (await routeRes.json()) as {
          recommendation?: {
            recommendedMode: ChatExecutionMode;
            requiresPlan: boolean;
            reason: string;
            isolatedCopySuggested: boolean;
            matchedWorkflowId?: string;
          };
        };
        const rec = routeData.recommendation;
        if (!rec || !rec.requiresPlan) {
          if (rec?.recommendedMode === "workflow" && rec.matchedWorkflowId) {
            options.onSelectWorkflowById?.(rec.matchedWorkflowId);
          }
          options.onSendSingle(rawText);
          return true;
        }

        const draftRes = await fetch("/api/teams/plans/draft", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: clean,
            executionMode: rec.recommendedMode,
            recommendReason: rec.reason,
            isolatedCopy: rec.isolatedCopySuggested,
          }),
        });
        const draftData = (await draftRes.json()) as { ok?: boolean; plan?: TeamPlanDraftView; error?: string };
        if (!draftRes.ok || !draftData.plan) {
          options.onReportError(draftData.error || "生成执行计划失败，已保留你的输入内容");
          return false;
        }
        setDraftPlan(draftData.plan);
        clearInput();
        return true;
      } catch {
        options.onReportError("网络异常，无法生成执行计划，已保留你的输入内容");
        return false;
      } finally {
        setPlanBusy(false);
      }
    },
    [executionMode, options],
  );

  const revisePlan = useCallback(async (planId: string, instruction: string): Promise<boolean> => {
    setPlanError(null);
    try {
      const res = await fetch(`/api/teams/plans/${encodeURIComponent(planId)}/revise`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instruction }),
      });
      const data = (await res.json()) as { ok?: boolean; plan?: TeamPlanDraftView; error?: string };
      if (!res.ok || !data.plan) {
        setPlanError(data.error || "修改计划失败");
        return false;
      }
      setDraftPlan(data.plan);
      return true;
    } catch {
      setPlanError("网络异常，修改计划失败，已保留当前计划");
      return false;
    }
  }, []);

  const confirmPlan = useCallback(
    async (plan: TeamPlanDraftView, idempotencyKey: string): Promise<boolean> => {
      if (planBusy) return false;
      setPlanBusy(true);
      setPlanError(null);
      try {
        const res = await fetch(`/api/teams/plans/${encodeURIComponent(plan.planId)}/confirm`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expectedVersion: plan.version,
            idempotencyKey,
          }),
        });
        const data = (await res.json()) as { ok?: boolean; error?: string };
        if (!res.ok || !data.ok) {
          setPlanError(data.error || "启动计划失败");
          return false;
        }
        setDraftPlan(null);
        options.onRefreshState();
        return true;
      } catch {
        setPlanError("网络异常，确认启动失败");
        return false;
      } finally {
        setPlanBusy(false);
      }
    },
    [planBusy, options],
  );

  const cancelPlan = useCallback(async (planId: string) => {
    setPlanError(null);
    try {
      await fetch(`/api/teams/plans/${encodeURIComponent(planId)}/cancel`, { method: "POST" });
    } catch {
      // ignore network failure on cancel
    }
    setDraftPlan(null);
  }, []);

  const switchDraftToSingle = useCallback(
    async (goal: string) => {
      if (draftPlan) {
        await cancelPlan(draftPlan.planId);
      }
      options.onSendSingle(goal);
    },
    [draftPlan, cancelPlan, options],
  );

  return {
    executionMode,
    setExecutionMode,
    draftPlan,
    planBusy,
    planError,
    routeAndDispatch,
    revisePlan,
    confirmPlan,
    cancelPlan,
    switchDraftToSingle,
  };
}
