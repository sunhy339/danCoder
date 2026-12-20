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

  // POST /api/teams/plans/draft — create a versioned draft plan via real LLM (fallback to heuristics offline)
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
    const llmDeps =
      controller.config.apiKey
        ? { provider: controller.getProvider(), model: controller.config.fastModel || controller.config.model }
        : undefined;
    const plan = await defaultTeamPlanStore.createDraftAsync(
      {
        projectRoot: controller.config.workspaceRoot,
        prompt,
        model: controller.config.model,
        executionMode,
        recommendReason,
        isolatedCopy,
        budgetLimitUsd,
      },
      llmDeps,
    );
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

  // POST /api/teams/plans/:planId/revise — natural language revision via real LLM (fallback to heuristics offline)
  const reviseMatch = pathname.match(/^\/api\/teams\/plans\/([^/]+)\/revise$/);
  if (method === "POST" && reviseMatch) {
    const planId = decodeURIComponent(reviseMatch[1]!);
    const body = await readJsonBody(req);
    const instruction = String(body.instruction ?? "").trim();
    const llmDeps =
      controller.config.apiKey
        ? { provider: controller.getProvider(), model: controller.config.fastModel || controller.config.model }
        : undefined;
    const result = await defaultTeamPlanStore.reviseAsync(planId, instruction, llmDeps);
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
        const writableStepCount = plan.steps.filter((s) => s.role !== "explore").length;
        const useIsolated = Boolean(plan.isolatedCopy) || writableStepCount >= 2;
        controller.subagentRunner.teamHub.setTeamIsolatedCopy(liveName, useIsolated);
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
        const spawnErrors: Array<{ owner: string; taskId: string; error: string }> = [];

        if (delegateTool) {
          for (let i = 0; i < plan.steps.length; i += 1) {
            const step = plan.steps[i]!;
            const taskId = createdIds[i]!;
            const blockers = controller.subagentRunner.teamHub.getUnresolvedDependencies(taskId);
            if (blockers.length > 0) continue;
            if (step.model) {
              service.setMemberModelOverride(liveName, step.owner, step.model);
              controller.subagentRunner.switchModel(step.owner, step.model);
            }
            const scopeNote =
              plan.excludedScopes.length > 0
                ? `\n严格遵守写入范围限制：禁止修改 ${plan.excludedScopes.join("、")}。如发现必须修改被排除范围，请说明阻塞原因并汇报。`
                : "";
            const prompt =
              `负责任务 ${taskId}「${step.title}」\n说明：${step.description}${scopeNote}` +
              `\n完成后请用 team_task_board 将 ${taskId} 更新为 done，并用 team_post_message 汇报结果。`;
            const execRes = await delegateTool.execute(
              {
                role: step.role || "general-purpose",
                name: step.owner,
                task: prompt,
                background: true,
                read_only: step.role === "explore",
                use_worktree: useIsolated && step.role !== "explore",
                fork_context: true,
              },
              {
                workspaceRoot: controller.config.workspaceRoot,
                sessionId: liveCtx.sessionId,
                abortSignal: new AbortController().signal,
                sandbox: undefined as never,
              },
            );
            if (execRes?.isError) {
              spawnErrors.push({ owner: step.owner, taskId, error: execRes.output || "delegate_subagent failed" });
            } else {
              spawned += 1;
            }
          }
        }
        return { createdIds, spawned, spawnErrors };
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

  // POST /api/teams/:name/steer-or-replan — P0 Task 09: distinguish lightweight message vs plan change
  const steerMatch = pathname.match(/^\/api\/teams\/([^/]+)\/steer-or-replan$/);
  if (method === "POST" && steerMatch) {
    const body = await readJsonBody(req);
    const mode = body.mode === "replan" ? "replan" : "message";
    const target = String(body.target ?? "team").trim() || "team";
    const content = String(body.content ?? "").trim();
    const dryRun = body.dryRun !== false;
    if (!content) {
      sendJson(res, 400, { error: "请输入补充要求或消息内容" });
      return true;
    }

    const hub = controller.subagentRunner.teamHub;
    if (mode === "message") {
      const normalizedTarget = target === "team" ? "*" : target.replace(/^@/, "");
      const records = controller.subagentRunner.listSummaries();
      const targetRec =
        normalizedTarget !== "*"
          ? records.find((r) => r.id === normalizedTarget || r.id.toLowerCase() === normalizedTarget.toLowerCase())
          : undefined;
      const isStopped = Boolean(targetRec && targetRec.status !== "running");

      // Record mailbox message without auto-restarting already stopped members
      const msg = hub.postMessage(
        {
          from: "coordinator",
          to: normalizedTarget,
          topic: "human-steer",
          body: content,
        },
        { noAutoWake: true },
      );
      if (!isStopped && targetRec) {
        await controller.subagentRunner.sendFollowUp(targetRec.id, `[补充指示] ${content}`).catch(() => {});
      }
      sendJson(res, 200, {
        ok: true,
        mode: "message",
        messageId: msg.id,
        target: normalizedTarget,
        restartedStoppedMember: false,
        note: isStopped ? "已记录到收件箱；该成员已停止，不会因旧消息自动重启" : "已发送给指定范围成员",
      });
      return true;
    }

    // mode === "replan": preview or apply additive task without rerunning unrelated completed/running tasks
    const existingTasks = hub.listTasks();
    const unaffectedTasks = existingTasks.filter((t) => t.status === "done" || t.status === "in_progress");
    const affectedTasks = existingTasks.filter((t) => t.status === "pending" || t.status === "blocked");
    if (dryRun) {
      sendJson(res, 200, {
        ok: true,
        mode: "replan",
        dryRun: true,
        unaffectedCount: unaffectedTasks.length,
        affectedTaskIds: affectedTasks.map((t) => t.id),
        proposedNewTask: {
          title: content.slice(0, 32),
          owner: target === "team" || target === "coordinator" ? undefined : target.replace(/^@/, ""),
        },
        summary: `保留 ${unaffectedTasks.length} 个无关/已完成任务不重跑，追加 1 项补充任务`,
      });
      return true;
    }

    const created = hub.createTask({
      title: content.slice(0, 40),
      description: content,
      owner: target === "team" || target === "coordinator" ? undefined : target.replace(/^@/, ""),
    });
    const snapshot = defaultTeamWorkbenchService.buildLiveSnapshot(liveCtx);
    sendJson(res, 200, {
      ok: true,
      mode: "replan",
      dryRun: false,
      createdTaskId: created.id,
      unaffectedCount: unaffectedTasks.length,
      snapshot,
    });
    return true;
  }

  return false;
}
