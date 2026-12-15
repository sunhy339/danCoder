import { recommendExecutionMode, type ExecutionMode } from "../../extensions/executionRouter.js";
import { defaultTeamPlanStore } from "../../extensions/teamPlanStore.js";
import { defaultTeamWorkbenchService, type LiveTeamContext } from "../../extensions/teamWorkbenchService.js";
import { readJsonBody, sendJson, type RouteContext } from "./routeContext.js";

export async function handleTeamPlanRoutes(ctx: RouteContext, liveCtx: LiveTeamContext): Promise<boolean> {
  const { method, pathname, req, res, controller } = ctx;

  // POST /api/teams/route — recommend execution mode for a user prompt
  if (method === "POST" && pathname === "/api/teams/route") {
    const body = await readJsonBody(req);
    const prompt = String(body.prompt ?? "");
    const requestedMode = (String(body.executionMode ?? "auto") as ExecutionMode) || "auto";
    const availableWorkflows = Array.isArray(body.availableWorkflows)
      ? (body.availableWorkflows as Array<{ id: string; name: string }>)
      : [];
    const recommendation = recommendExecutionMode(prompt, {
      requestedMode,
      availableWorkflows,
    });
    sendJson(res, 200, { ok: true, recommendation });
    return true;
  }

  // POST /api/teams/plans/draft — create a versioned draft plan (zero side effects)
  if (method === "POST" && pathname === "/api/teams/plans/draft") {
    const body = await readJsonBody(req);
    const prompt = String(body.prompt ?? "").trim();
    if (!prompt) {
      sendJson(res, 400, { error: "请输入任务需求" });
      return true;
    }
    const executionMode = (String(body.executionMode ?? "team") as ExecutionMode) || "team";
    const recommendReason = typeof body.recommendReason === "string" ? body.recommendReason : undefined;
    const isolatedCopy = typeof body.isolatedCopy === "boolean" ? body.isolatedCopy : undefined;
    const budgetLimitUsd = typeof body.budgetLimitUsd === "number" ? body.budgetLimitUsd : undefined;
    const plan = defaultTeamPlanStore.createDraft({
      projectRoot: controller.config.workspaceRoot,
      prompt,
      model: controller.config.model,
      executionMode,
      recommendReason,
      isolatedCopy,
      budgetLimitUsd,
    });
    sendJson(res, 200, { ok: true, plan });
    return true;
  }

  // GET /api/teams/plans/:planId
  const getPlanMatch = pathname.match(/^\/api\/teams\/plans\/([^/]+)$/);
  if (method === "GET" && getPlanMatch) {
    const planId = decodeURIComponent(getPlanMatch[1]!);
    const plan = defaultTeamPlanStore.get(planId);
    if (!plan) {
      sendJson(res, 404, { error: `计划 ${planId} 不存在` });
      return true;
    }
    sendJson(res, 200, { ok: true, plan });
    return true;
  }

  // POST /api/teams/plans/:planId/revise — natural language revision with diff & version bump
  const reviseMatch = pathname.match(/^\/api\/teams\/plans\/([^/]+)\/revise$/);
  if (method === "POST" && reviseMatch) {
    const planId = decodeURIComponent(reviseMatch[1]!);
    const body = await readJsonBody(req);
    const instruction = String(body.instruction ?? "").trim();
    const result = defaultTeamPlanStore.revise(planId, instruction);
    if (!result.ok) {
      sendJson(res, result.code, { error: result.error });
      return true;
    }
    sendJson(res, 200, { ok: true, plan: result.plan });
    return true;
  }

  // POST /api/teams/plans/:planId/cancel — cancel draft without creating tasks
  const cancelMatch = pathname.match(/^\/api\/teams\/plans\/([^/]+)\/cancel$/);
  if (method === "POST" && cancelMatch) {
    const planId = decodeURIComponent(cancelMatch[1]!);
    const result = defaultTeamPlanStore.cancel(planId);
    if (!result.ok) {
      sendJson(res, result.code, { error: result.error });
      return true;
    }
    sendJson(res, 200, { ok: true, plan: result.plan });
    return true;
  }

  // POST /api/teams/plans/:planId/confirm — idempotent, version-checked plan launch
  const confirmMatch = pathname.match(/^\/api\/teams\/plans\/([^/]+)\/confirm$/);
  if (method === "POST" && confirmMatch) {
    const planId = decodeURIComponent(confirmMatch[1]!);
    const body = await readJsonBody(req);
    const expectedVersion = Number(body.expectedVersion);
    const idempotencyKey = String(body.idempotencyKey ?? "").trim() || `launch_${planId}_v${expectedVersion}`;
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
      sendJson(res, 400, { error: "缺少有效的计划版本号 expectedVersion" });
      return true;
    }

    const service = defaultTeamWorkbenchService;
    const liveName = service.getLiveTeamName(liveCtx.sessionId);

    const result = await defaultTeamPlanStore.confirmAndLaunch(
      planId,
      {
        projectRoot: controller.config.workspaceRoot,
        expectedVersion,
        idempotencyKey,
      },
      async (plan) => {
        const idByStepId = new Map<string, string>();
        const createdIds: string[] = [];

        for (const step of plan.steps) {
          const depTaskIds = step.dependsOn
            .map((sid) => idByStepId.get(sid))
            .filter((tid): tid is string => Boolean(tid));
          const created = controller.subagentRunner.teamHub.createTask({
            title: step.title,
            description:
              step.description +
              (plan.excludedScopes.length > 0 ? `\n[写入限制] 禁止修改：${plan.excludedScopes.join("、")}` : ""),
            owner: step.owner,
            dependsOn: depTaskIds,
          });
          idByStepId.set(step.id, created.id);
          createdIds.push(created.id);
        }

        const delegateTool = controller.subagentRunner
          .createTools()
          .find((t) => t.name === "delegate_subagent");
        let spawned = 0;

        if (delegateTool) {
          for (let i = 0; i < plan.steps.length; i += 1) {
            const step = plan.steps[i]!;
            const taskId = createdIds[i]!;
            const blockers = controller.subagentRunner.teamHub.getUnresolvedDependencies(taskId);
            if (blockers.length > 0) continue;
            if (step.model) {
              service.setMemberModelOverride(liveName, step.owner, step.model);
              controller.subagentRunner.teamHub.setMemberModel(step.owner, step.model);
            }
            const scopeNote =
              plan.excludedScopes.length > 0
                ? `\n严格遵守写入范围限制：禁止修改 ${plan.excludedScopes.join("、")}。如发现必须修改被排除范围，请说明阻塞原因并汇报。`
                : "";
            const prompt =
              `负责任务 ${taskId}「${step.title}」\n说明：${step.description}${scopeNote}` +
              `\n完成后请用 team_task_board 将 ${taskId} 更新为 done，并用 team_post_message 汇报结果。`;
            await delegateTool.execute(
              {
                role: step.role || "general-purpose",
                name: step.owner,
                task: prompt,
                background: true,
                read_only: step.role === "explore",
                isolate_worktree: plan.isolatedCopy && step.role !== "explore",
              },
              {
                workspaceRoot: controller.config.workspaceRoot,
                sessionId: liveCtx.sessionId,
                abortSignal: new AbortController().signal,
                sandbox: undefined as never,
              },
            );
            spawned += 1;
          }
        }
        return { createdIds, spawned };
      },
    );

    if (!result.ok) {
      sendJson(res, result.code, { error: result.error, reason: result.reason });
      return true;
    }

    const snapshot = service.buildLiveSnapshot(liveCtx);
    sendJson(res, 200, {
      ok: true,
      receipt: result.receipt,
      plan: result.plan,
      snapshot,
    });
    return true;
  }

  return false;
}
