import path from "node:path";
import { defaultTeamWorkbenchService, type LiveTeamContext } from "../../extensions/teamWorkbenchService.js";
import type { SharedTaskStatus } from "../../extensions/teamCollaboration.js";
import { resolveWorkspaceVerifyCommands } from "../../core/verificationGates.js";
import { readJsonBody, sendJson, type RouteContext } from "./routeContext.js";
import { handleTeamPlanRoutes } from "./teamPlanRoutes.js";

function buildLiveContext(ctx: RouteContext): LiveTeamContext {
  const sessionId = ctx.controller.getSessionId();
  return {
    sessionId,
    parentSessionDir: path.join(ctx.controller.config.sessionsDir, sessionId),
    model: ctx.controller.config.model,
    provider: ctx.controller.config.protocol,
    subagentRunner: ctx.controller.subagentRunner,
  };
}

/**
 * Multi-Agent Team Workbench routes (aligned 1:1 with cc-haha Agent Teams API):
 * - GET  /api/teams
 * - GET  /api/teams/current
 * - GET  /api/teams/:name/workbench
 * - GET  /api/teams/:name/members/:agentId/transcript
 * - POST /api/teams/:name/members/:agentId/message
 * - POST /api/teams/:name/broadcast
 * - POST /api/teams/:name/tasks
 * - PATCH /api/teams/:name/tasks/:taskId
 * - POST /api/teams/:name/stop
 */
export async function handleTeamRoutes(ctx: RouteContext): Promise<boolean> {
  const { method, pathname, req, res, controller } = ctx;
  if (!pathname.startsWith("/api/teams")) return false;

  const liveCtx = buildLiveContext(ctx);
  if (await handleTeamPlanRoutes(ctx, liveCtx)) return true;
  const service = defaultTeamWorkbenchService;

  if (method === "GET" && pathname === "/api/teams") {
    const teams = service.listTeams(liveCtx);
    const current = service.buildLiveSnapshot(liveCtx);
    sendJson(res, 200, {
      teams,
      currentTeamName: current?.team.name ?? null,
    });
    return true;
  }

  if (method === "GET" && pathname === "/api/teams/current") {
    const snapshot = service.buildLiveSnapshot(liveCtx);
    const resolvedVerify = resolveWorkspaceVerifyCommands(
      controller.config.workspaceRoot,
      controller.config.verifyCommands,
    );
    sendJson(res, 200, {
      snapshot,
      defaultVerifyCommands: resolvedVerify.commands,
    });
    return true;
  }

  // GET /api/teams/events — Real-time SSE stream for Team Hub mutations & subagent lifecycle
  if (method === "GET" && pathname === "/api/teams/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    ctx.trackSseResponse?.(res);
    let closed = false;
    let pushTimer: ReturnType<typeof setTimeout> | null = null;
    const writeSnapshot = (reason: string) => {
      if (closed || res.writableEnded) return;
      try {
        const currentCtx = buildLiveContext(ctx);
        const snapshot = service.buildLiveSnapshot(currentCtx);
        res.write(`data: ${JSON.stringify({ type: "team_snapshot", reason, snapshot })}\n\n`);
      } catch {
        // ignore broken pipe
      }
    };
    const schedulePush = (reason: string) => {
      if (closed || pushTimer) return;
      pushTimer = setTimeout(() => {
        pushTimer = null;
        writeSnapshot(reason);
      }, 120);
    };
    writeSnapshot("init");
    const unsubHub = controller.subagentRunner.teamHub.subscribe((ev) => schedulePush(ev.type));
    const unsubBus = controller.eventBus.subscribe((ev) => {
      if (
        (ev.type === "system_notice" && ev.message.includes("[subagent:")) ||
        ev.type === "tool_start" ||
        ev.type === "tool_end" ||
        ev.type === "turn_end"
      ) {
        schedulePush(ev.type);
      }
    });
    const heartbeat = setInterval(() => {
      if (!closed && !res.writableEnded) {
        try { res.write(": keepalive\n\n"); } catch { /* ignore */ }
      }
    }, 20_000);
    heartbeat.unref?.();
    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (pushTimer) clearTimeout(pushTimer);
      clearInterval(heartbeat);
      unsubHub();
      unsubBus();
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
    return true;
  }

  // Match /api/teams/:name/workbench
  const workbenchMatch = pathname.match(/^\/api\/teams\/([^/]+)\/workbench$/);
  if (method === "GET" && workbenchMatch) {
    const teamName = decodeURIComponent(workbenchMatch[1]!);
    const snapshot = service.getWorkbench(teamName, liveCtx);
    if (!snapshot) {
      sendJson(res, 404, { error: `Team "${teamName}" not found` });
      return true;
    }
    sendJson(res, 200, { snapshot });
    return true;
  }

  // Match /api/teams/:name/timeline
  const timelineMatch = pathname.match(/^\/api\/teams\/([^/]+)\/timeline$/);
  if (method === "GET" && timelineMatch) {
    const teamName = decodeURIComponent(timelineMatch[1]!);
    const timeline = service.getTimeline(teamName, liveCtx);
    if (!timeline) {
      sendJson(res, 404, { error: `Timeline for team "${teamName}" not found` });
      return true;
    }
    sendJson(res, 200, timeline);
    return true;
  }

  // Match /api/teams/:name/tasks/:taskId/assign
  const assignTaskMatch = pathname.match(/^\/api\/teams\/([^/]+)\/tasks\/([^/]+)\/assign$/);
  if (method === "POST" && assignTaskMatch) {
    const teamName = decodeURIComponent(assignTaskMatch[1]!);
    const taskId = decodeURIComponent(assignTaskMatch[2]!);
    const liveName = service.getLiveTeamName(liveCtx.sessionId);
    if (teamName !== "current" && teamName !== liveName) {
      sendJson(res, 409, { error: "仅支持在当前活跃团队中分派任务" });
      return true;
    }
    const body = await readJsonBody(req);
    const agentId = String(body.agentId ?? "").trim();
    if (!agentId) {
      sendJson(res, 400, { error: "Target agentId is required" });
      return true;
    }
    const existing = controller.subagentRunner.teamHub.listTasks().find((t) => t.id === taskId);
    if (!existing) {
      sendJson(res, 404, { error: `Task "${taskId}" not found` });
      return true;
    }
    const dispatchPrompt =
      `[Team Task Assignment] 请负责执行共享任务 ${existing.id}「${existing.title}」` +
      (existing.description ? `\n任务说明：${existing.description}` : "") +
      `\n完成后请用 team_task_board 将 ${existing.id} 更新为 done，并用 team_post_message 向 coordinator 汇报结果。`;

    // Support spawning a fresh teammate on demand when agentId === "__new__"
    if (agentId === "__new__") {
      const delegateTool = controller.subagentRunner
        .createTools()
        .find((t) => t.name === "delegate_subagent");
      if (!delegateTool) {
        sendJson(res, 500, { error: "delegate_subagent tool unavailable" });
        return true;
      }
      const role = typeof body.role === "string" && body.role.trim() ? body.role.trim() : "general-purpose";
      const explicitName = typeof body.name === "string" && body.name.trim() ? body.name.trim() : undefined;
      const spawnRes = await delegateTool.execute(
        {
          role,
          name: explicitName,
          task: dispatchPrompt,
          background: true,
          read_only: false,
        },
        {
          workspaceRoot: controller.config.workspaceRoot,
          sessionId: liveCtx.sessionId,
          abortSignal: new AbortController().signal,
          sandbox: undefined as never,
        },
      );
      controller.subagentRunner.teamHub.updateTask(taskId, {
        status: "in_progress",
        note: `已拉起新成员 (${role}) 执行`,
      });
      const snapshot = service.buildLiveSnapshot(liveCtx);
      sendJson(res, 200, {
        ok: true,
        spawned: true,
        output: spawnRes.output,
        snapshot,
      });
      return true;
    }

    controller.subagentRunner.teamHub.updateTask(taskId, {
      owner: agentId,
      status: "in_progress",
      note: typeof body.note === "string" ? body.note : existing.note,
    });
    controller.subagentRunner.teamHub.postMessage({
      from: "coordinator",
      to: agentId,
      topic: `assign-${existing.id}`,
      body: dispatchPrompt,
    });
    const followUp = await controller.subagentRunner.sendFollowUp(agentId, dispatchPrompt, {
      background: true,
    });
    const snapshot = service.buildLiveSnapshot(liveCtx);
    sendJson(res, followUp.ok ? 200 : 202, {
      ok: followUp.ok,
      output: followUp.output,
      snapshot,
    });
    return true;
  }

  // Match /api/teams/:name/launch-plan — create dependency tasks & dispatch unblocked members in one shot
  const launchPlanMatch = pathname.match(/^\/api\/teams\/([^/]+)\/launch-plan$/);
  if (method === "POST" && launchPlanMatch) {
    const teamName = decodeURIComponent(launchPlanMatch[1]!);
    const liveName = service.getLiveTeamName(liveCtx.sessionId);
    if (teamName !== "current" && teamName !== liveName) {
      sendJson(res, 409, { error: "仅支持在当前活跃团队中启动编排计划" });
      return true;
    }
    const body = await readJsonBody(req);
    const items = Array.isArray(body.tasks) ? (body.tasks as Array<Record<string, unknown>>) : [];
    if (items.length === 0) {
      sendJson(res, 400, { error: "请至少提供一个编排任务" });
      return true;
    }
    const createdIds: string[] = [];
    for (const item of items) {
      const title = String(item.title ?? "").trim();
      if (!title) continue;
      const depIndices = Array.isArray(item.dependsOnIndices)
        ? (item.dependsOnIndices as number[]).filter((n) => Number.isInteger(n) && n >= 0 && n < createdIds.length)
        : [];
      const created = controller.subagentRunner.teamHub.createTask({
        title,
        description: typeof item.description === "string" ? item.description.trim() : undefined,
        owner: typeof item.owner === "string" && item.owner.trim() ? item.owner.trim() : undefined,
        dependsOn: depIndices.map((idx) => createdIds[idx]!),
      });
      createdIds.push(created.id);
    }
    const delegateTool = controller.subagentRunner
      .createTools()
      .find((t) => t.name === "delegate_subagent");
    const writableCount = items.filter((it) => String(it.role ?? "general-purpose").trim().toLowerCase() !== "explore").length;
    const useIsolatedWorktrees = body.isolatedCopy === true || (body.isolatedCopy !== false && writableCount >= 2);
    if (useIsolatedWorktrees) {
      controller.subagentRunner.teamHub.setTeamIsolatedCopy(liveName, true);
    }
    let spawned = 0;
    const spawnErrors: Array<{ owner: string; taskId: string; error: string }> = [];
    if (delegateTool) {
      for (let i = 0; i < items.length && i < createdIds.length; i += 1) {
        const item = items[i]!;
        const taskId = createdIds[i]!;
        const blockers = controller.subagentRunner.teamHub.getUnresolvedDependencies(taskId);
        if (blockers.length > 0) continue;
        const owner = typeof item.owner === "string" && item.owner.trim() ? item.owner.trim() : `worker-${i + 1}`;
        const role = typeof item.role === "string" && item.role.trim() ? item.role.trim() : "general-purpose";
        const isReadOnly = role.toLowerCase() === "explore";
        if (typeof item.model === "string" && item.model.trim()) {
          service.setMemberModelOverride(liveName, owner, item.model.trim());
          controller.subagentRunner.switchModel(owner, item.model.trim());
        }
        const prompt =
          `负责任务 ${taskId}「${String(item.title ?? "")}」` +
          (typeof item.description === "string" && item.description.trim() ? `\n说明：${item.description.trim()}` : "") +
          `\n完成后请用 team_task_board 将 ${taskId} 更新为 done，并用 team_post_message 向 coordinator 或下游队友汇报结果。`;
        const execRes = await delegateTool.execute(
          {
            role,
            name: owner,
            task: prompt,
            background: true,
            read_only: isReadOnly,
            use_worktree: !isReadOnly && useIsolatedWorktrees,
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
          spawnErrors.push({ owner, taskId, error: execRes.output || "delegate_subagent failed" });
        } else {
          spawned += 1;
        }
      }
    }
    const snapshot = service.buildLiveSnapshot(liveCtx);
    sendJson(res, 200, { ok: spawnErrors.length === 0, createdIds, spawned, spawnErrors, snapshot });
    return true;
  }

  // Match /api/teams/:name/members/:agentId/transcript
  const transcriptMatch = pathname.match(/^\/api\/teams\/([^/]+)\/members\/([^/]+)\/transcript$/);
  if (method === "GET" && transcriptMatch) {
    const teamName = decodeURIComponent(transcriptMatch[1]!);
    const agentId = decodeURIComponent(transcriptMatch[2]!);
    const transcript = service.getMemberTranscript(teamName, agentId, liveCtx);
    if (!transcript) {
      sendJson(res, 404, { error: `Member "${agentId}" not found in team "${teamName}"` });
      return true;
    }
    sendJson(res, 200, transcript);
    return true;
  }

  // Match /api/teams/:name/members/:agentId/message
  const memberMsgMatch = pathname.match(/^\/api\/teams\/([^/]+)\/members\/([^/]+)\/message$/);
  if (method === "POST" && memberMsgMatch) {
    const teamName = decodeURIComponent(memberMsgMatch[1]!);
    const agentId = decodeURIComponent(memberMsgMatch[2]!);
    const body = await readJsonBody(req);
    const text = String(body.text ?? "").trim();
    if (!text) {
      sendJson(res, 400, { error: "Message text is required" });
      return true;
    }
    const liveName = service.getLiveTeamName(liveCtx.sessionId);
    if (teamName !== "current" && teamName !== liveName) {
      sendJson(res, 409, { error: "仅支持向当前活跃团队成员发送纠偏指令（归档或外部团队为只读）" });
      return true;
    }
    // Always record into Mailbox so the timeline stays complete
    controller.subagentRunner.teamHub.postMessage({
      from: "coordinator",
      to: agentId,
      topic: typeof body.topic === "string" ? body.topic : "human-steer",
      body: text,
    });
    const followUp = await controller.subagentRunner.sendFollowUp(agentId, text, {
      background: true,
    });
    const snapshot = service.buildLiveSnapshot(liveCtx);
    sendJson(res, followUp.ok ? 200 : 202, {
      ok: followUp.ok,
      deliveredToMailbox: true,
      output: followUp.output,
      snapshot,
    });
    return true;
  }

  // Match /api/teams/:name/broadcast
  const broadcastMatch = pathname.match(/^\/api\/teams\/([^/]+)\/broadcast$/);
  if (method === "POST" && broadcastMatch) {
    const teamName = decodeURIComponent(broadcastMatch[1]!);
    const body = await readJsonBody(req);
    const text = String(body.text ?? "").trim();
    if (!text) {
      sendJson(res, 400, { error: "Broadcast text is required" });
      return true;
    }
    const liveName = service.getLiveTeamName(liveCtx.sessionId);
    if (teamName !== "current" && teamName !== liveName) {
      sendJson(res, 409, { error: "仅支持向当前活跃团队广播消息" });
      return true;
    }
    const msg = controller.subagentRunner.teamHub.postMessage({
      from: "coordinator",
      to: "all",
      topic: typeof body.topic === "string" ? body.topic : "broadcast",
      body: text,
    });
    const snapshot = service.buildLiveSnapshot(liveCtx);
    sendJson(res, 200, { ok: true, messageId: msg.id, snapshot });
    return true;
  }

  // Match /api/teams/:name/tasks
  const createTaskMatch = pathname.match(/^\/api\/teams\/([^/]+)\/tasks$/);
  if (method === "POST" && createTaskMatch) {
    const teamName = decodeURIComponent(createTaskMatch[1]!);
    const liveName = service.getLiveTeamName(liveCtx.sessionId);
    if (teamName !== "current" && teamName !== liveName) {
      sendJson(res, 409, { error: "仅支持修改当前活跃团队任务板" });
      return true;
    }
    const body = await readJsonBody(req);
    const title = String(body.subject ?? body.title ?? "").trim();
    if (!title) {
      sendJson(res, 400, { error: "Task subject is required" });
      return true;
    }
    const item = controller.subagentRunner.teamHub.createTask({
      title,
      description: typeof body.description === "string" ? body.description : undefined,
      owner: typeof body.owner === "string" ? body.owner : undefined,
      dependsOn: Array.isArray(body.dependsOn)
        ? body.dependsOn.map((d) => String(d))
        : undefined,
    });
    const snapshot = service.buildLiveSnapshot(liveCtx);
    sendJson(res, 200, { ok: true, task: item, snapshot });
    return true;
  }

  // Match /api/teams/:name/tasks/:taskId
  const updateTaskMatch = pathname.match(/^\/api\/teams\/([^/]+)\/tasks\/([^/]+)$/);
  if (method === "PATCH" && updateTaskMatch) {
    const teamName = decodeURIComponent(updateTaskMatch[1]!);
    const taskId = decodeURIComponent(updateTaskMatch[2]!);
    const liveName = service.getLiveTeamName(liveCtx.sessionId);
    if (teamName !== "current" && teamName !== liveName) {
      sendJson(res, 409, { error: "仅支持修改当前活跃团队任务板" });
      return true;
    }
    const body = await readJsonBody(req);
    const rawStatus = typeof body.status === "string" ? body.status : undefined;
    const mappedStatus: SharedTaskStatus | undefined =
      rawStatus === "completed" || rawStatus === "done"
        ? "done"
        : rawStatus === "in_progress" || rawStatus === "pending" || rawStatus === "blocked"
          ? rawStatus
          : undefined;
    const result = controller.subagentRunner.teamHub.updateTask(taskId, {
      status: mappedStatus,
      owner: typeof body.owner === "string" ? body.owner : undefined,
      note: typeof body.note === "string" ? body.note : undefined,
    });
    if (!result.ok) {
      sendJson(res, 404, { error: result.error });
      return true;
    }
    const snapshot = service.buildLiveSnapshot(liveCtx);
    sendJson(res, 200, { ok: true, task: result.task, snapshot });
    return true;
  }

  // Match /api/teams/:name/stop
  const stopMatch = pathname.match(/^\/api\/teams\/([^/]+)\/stop$/);
  if (method === "POST" && stopMatch) {
    const teamName = decodeURIComponent(stopMatch[1]!);
    const liveName = service.getLiveTeamName(liveCtx.sessionId);
    if (teamName !== "current" && teamName !== liveName) {
      sendJson(res, 409, { error: "仅支持停止当前活跃团队" });
      return true;
    }
    controller.subagentRunner.abortAll();
    const snapshot = service.buildLiveSnapshot(liveCtx);
    sendJson(res, 200, { ok: true, snapshot });
    return true;
  }

  // Match /api/teams/:name/resume — resume unfinished ready tasks across teammates
  const resumeMatch = pathname.match(/^\/api\/teams\/([^/]+)\/resume$/);
  if (method === "POST" && resumeMatch) {
    const teamName = decodeURIComponent(resumeMatch[1]!);
    const liveName = service.getLiveTeamName(liveCtx.sessionId);
    if (teamName !== "current" && teamName !== liveName) {
      sendJson(res, 409, { error: "仅支持恢复当前活跃团队" });
      return true;
    }
    const hubTasks = controller.subagentRunner.teamHub.listTasks();
    const readyTasks = hubTasks.filter(
      (t) => (t.status === "pending" || t.status === "in_progress") && t.blockedBy.length === 0,
    );
    const summaries = controller.subagentRunner.listSummaries();
    const resumedIds: string[] = [];
    const resumedSet = new Set<string>();

    for (const task of readyTasks) {
      const target =
        summaries.find((s) => s.id.toLowerCase() === (task.owner ?? "").toLowerCase()) ??
        summaries.find((s) => s.status !== "running" && !resumedSet.has(s.id));
      if (!target || resumedSet.has(target.id)) continue;
      resumedSet.add(target.id);
      const notice =
        `[Team runtime notice] 用户已恢复团队运行。请继续完成未完成任务 ${task.id}「${task.title}」，不要重复已完成工作，完成后更新 team_task_board 为 done 并通过 team_post_message 汇报给 coordinator。`;
      controller.subagentRunner.teamHub.postMessage(
        {
          from: "coordinator",
          to: target.id,
          topic: "runtime-resume",
          body: notice,
        },
        { noAutoWake: true },
      );
      const resFollow = await controller.subagentRunner.sendFollowUp(target.id, notice, {
        background: true,
      });
      if (resFollow.ok) resumedIds.push(target.id);
    }

    // Fallback: when subagents were spawned directly via delegate_subagent without explicit
    // team_task_board items (#M1/#M2/#M3 synthesized view), resume aborted/errored teammates directly.
    if (readyTasks.length === 0) {
      const stoppedSummaries = summaries.filter((s) => s.status === "aborted" || s.status === "error");
      for (const target of stoppedSummaries) {
        if (resumedSet.has(target.id)) continue;
        resumedSet.add(target.id);
        const notice =
          `[Team runtime notice] 用户已恢复你之前中断的子代理任务，请继续完成尚未结束的工作并产出完整交付报告（不要重复已完成部分）。`;
        controller.subagentRunner.teamHub.postMessage(
          {
            from: "coordinator",
            to: target.id,
            topic: "runtime-resume",
            body: notice,
          },
          { noAutoWake: true },
        );
        const resFollow = await controller.subagentRunner.sendFollowUp(target.id, notice, {
          background: true,
        });
        if (resFollow.ok) resumedIds.push(target.id);
      }
    }

    const snapshot = service.buildLiveSnapshot(liveCtx);
    sendJson(res, 200, {
      ok: true,
      resumedCount: resumedIds.length,
      resumedAgentIds: resumedIds,
      snapshot,
    });
    return true;
  }

  // Match /api/teams/:name/members/:agentId/model — update member model metadata
  const memberModelMatch = pathname.match(/^\/api\/teams\/([^/]+)\/members\/([^/]+)\/model$/);
  if (method === "PATCH" && memberModelMatch) {
    const teamName = decodeURIComponent(memberModelMatch[1]!);
    const agentId = decodeURIComponent(memberModelMatch[2]!);
    const body = await readJsonBody(req);
    const model = String(body.model ?? "").trim();
    if (!model) {
      sendJson(res, 400, { error: "Model name is required" });
      return true;
    }
    const resolvedName = teamName === "current" ? service.getLiveTeamName(liveCtx.sessionId) : teamName;
    service.setMemberModelOverride(resolvedName, agentId, model);
    const switched = controller.subagentRunner.switchModel(agentId, model);
    const snapshot = service.buildLiveSnapshot(liveCtx);
    sendJson(res, 200, { ok: true, agentId, model, liveUpdated: switched.liveUpdated, snapshot });
    return true;
  }

  // Match /api/teams/:name/members/:agentId/diff — inspect isolated worktree diff for a teammate
  const memberDiffMatch = pathname.match(/^\/api\/teams\/([^/]+)\/members\/([^/]+)\/diff$/);
  if (method === "GET" && memberDiffMatch) {
    const agentId = decodeURIComponent(memberDiffMatch[2]!);
    const diff = controller.subagentRunner.getWorktreeDiff(agentId);
    sendJson(res, 200, { ok: true, agentId, diff });
    return true;
  }

  // Match /api/teams/:name/members/:agentId/merge — merge teammate's isolated worktree branch
  const memberMergeMatch = pathname.match(/^\/api\/teams\/([^/]+)\/members\/([^/]+)\/merge$/);
  if (method === "POST" && memberMergeMatch) {
    const agentId = decodeURIComponent(memberMergeMatch[2]!);
    const result = controller.subagentRunner.mergeWorktree(agentId);
    const snapshot = service.buildLiveSnapshot(liveCtx);
    sendJson(res, result.ok ? 200 : 409, { ...result, snapshot });
    return true;
  }

  return false;
}
