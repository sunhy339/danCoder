import {
  createWorkflowWorktree,
  extractNodeContractResult,
  initWorkspaceGitRepo,
  inspectWorktreeDiff,
  loadSpatialWorkspaceDiskState,
  saveSpatialWorkspaceDiskState,
} from "../../workflow/index.js";
import path from "node:path";
import { readJsonBody, sendJson, type RouteContext } from "./routeContext.js";
import { estimateUsageCostUsd } from "../../core/costEstimator.js";
import { recordUsageEntry } from "../../core/usageLedger.js";
import { runSpatialFullAgentTurn, type SpatialToolStep } from "../../extensions/spatialSessionRuntime.js";
import { parseSpatialLeadPlan } from "./spatialLeadPlan.js";

/**
 * Handles Spatial Agent Workspace execution (/api/spatial/run):
 * runs any ACP agent inside an optional isolated Git worktree with automatic
 * upstream handoff context and structured result extraction.
 */
export async function handleSpatialWorkspaceRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, pathname, controller } = ctx;

  const workspace = controller.config.workspaceRoot;
  const checkProject = (requested: unknown) => {
    if (typeof requested === "string" && path.isAbsolute(requested) && path.relative(workspace, requested) === "" &&
        workspace === controller.config.workspaceRoot) return true;
    sendJson(res, 409, { ok: false, error: "项目已切换或路径不匹配，请返回原项目重试。" });
    return false;
  };

  if (method === "GET" && pathname === "/api/spatial/state") {
    const params = ctx.parsedUrl.searchParams;
    if (!checkProject(params.get('workspaceRoot') ?? params.get('root'))) return true;
    if (params.has('root') && !checkProject(params.get('root'))) return true;
    const loaded = loadSpatialWorkspaceDiskState(workspace);
    sendJson(res, loaded.error ? 500 : 200, { ok: !loaded.error, workspaceRoot: workspace, ...loaded });
    return true;
  }

  if (method === "PUT" && pathname === "/api/spatial/state") {
    try {
      const body = await readJsonBody(req);
      const root = ctx.parsedUrl.searchParams.get('root');
      if (root !== null && !checkProject(root)) return true;
      if (!checkProject(body.workspaceRoot ?? root)) return true;
      const { windows, edges, expectedUpdatedAt = root !== null ? 0 : undefined } = body;
      if (!Array.isArray(windows) || !Array.isArray(edges) || typeof expectedUpdatedAt !== "number" ||
          !Number.isSafeInteger(expectedUpdatedAt) || expectedUpdatedAt < 0 ||
          windows.some(w => !w || typeof w.id !== "string" || !w.id.trim()) ||
          new Set(windows.map(w => w.id)).size !== windows.length ||
          edges.some(e => !e || typeof e.source !== "string" || typeof e.target !== "string")) {
        sendJson(res, 400, { ok: false, error: "画布内容或版本无效" });
        return true;
      }
      const saved = saveSpatialWorkspaceDiskState(workspace, windows, edges, expectedUpdatedAt);
      if (!saved.ok) {
        sendJson(res, saved.conflict ? 409 : 500, { ok: false, error: saved.error });
        return true;
      }
      sendJson(res, 200, { ok: true, updatedAt: saved.updatedAt });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: (err as Error).message });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/spatial/run") {
    const body = await readJsonBody(req);
    if (!checkProject(body.workspaceRoot)) return true;
    const windowId = String(body.windowId ?? "win").trim() || "win";
    const agent = String(body.agent ?? "dancoder").trim() || "dancoder";
    const prompt = String(body.prompt ?? "").trim();
    const runId = typeof body.runId === "string" && body.runId.trim() ? body.runId.trim() : `sp_${windowId}_${Date.now().toString(36)}`;
    const attempt = typeof body.attempt === "number" && Number.isFinite(body.attempt) && body.attempt >= 1 ? Math.floor(body.attempt) : 1;
    const upstreamContext = typeof body.upstreamContext === "string" ? body.upstreamContext.trim() : "";
    const isolateWorktree = Boolean(body.isolateWorktree);
    const existingWorktreePath = typeof body.worktreePath === "string" ? body.worktreePath.trim() : "";
    const existingWorktreeBranch = typeof body.worktreeBranch === "string" ? body.worktreeBranch.trim() : "";
    const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : undefined;
    const provider = typeof body.provider === "string" && body.provider.trim() ? body.provider.trim() : undefined;

    if (!prompt) {
      sendJson(res, 400, { ok: false, error: "请输入任务指令" });
      return true;
    }

    const startedAt = Date.now();
    const workspaceRoot = controller.config.workspaceRoot;
    let effectiveCwd = workspaceRoot;
    let worktreePath = existingWorktreePath || undefined;
    let worktreeBranch = existingWorktreeBranch || undefined;

    if (isolateWorktree) {
      try {
        let wt = createWorkflowWorktree(workspaceRoot, "spatial", windowId);
        if (!wt) {
          const init = initWorkspaceGitRepo(workspaceRoot);
          if (!init.ok) throw new Error(init.error || "当前目录不是 Git 工作区");
          wt = createWorkflowWorktree(workspaceRoot, "spatial", windowId);
        }
        if (!wt) throw new Error("当前目录无法创建独立工作副本");
        if ((worktreePath && worktreePath !== wt.worktreePath) || (worktreeBranch && worktreeBranch !== wt.branch)) {
          throw new Error("工作树与当前项目或窗口不匹配");
        }
        effectiveCwd = worktreePath = wt.worktreePath;
        worktreeBranch = wt.branch;
      } catch (err) {
        sendJson(res, 409, { ok: false, error: `无法隔离，已停止执行：${(err as Error).message}` });
        return true;
      }
    }

    const fullPrompt = upstreamContext
      ? `<upstream_handoff>\n${upstreamContext.slice(0, 14_000)}\n</upstream_handoff>\n\n${prompt}`
      : prompt;

    const toolLogs: string[] = [];
    let toolSteps: SpatialToolStep[] = [];
    let reasoning = "";
    const ac = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) ac.abort();
    };
    res.on("close", onClose);
    try {
      const useFullNativeAgent = agent === "dancoder" && !provider;
      const skillPrompt = controller.skillLoader?.buildPromptSection?.() ?? "";
      const extraTools = useFullNativeAgent
        ? [
            ...(controller.skillLoader ? [controller.skillLoader.createTool()] : []),
            ...(controller.pluginLoader?.getTools?.() ?? []),
            ...(controller.mcpClient?.createToolDefinitions?.() ?? []),
          ]
        : [];
      const result = useFullNativeAgent
        ? await runSpatialFullAgentTurn({
            baseConfig: controller.config,
            provider: controller.getProvider(),
            workspaceRoot,
            effectiveCwd,
            windowId,
            prompt: fullPrompt,
            model,
            isolateWorktree,
            extraTools,
            extraStableSections: skillPrompt ? [skillPrompt] : undefined,
            abortSignal: ac.signal,
            onEvent: (ev) => {
              if (ev.kind === "progress") {
                toolLogs.push(ev.line);
                if (toolLogs.length > 60) toolLogs.shift();
                ctx.broadcast?.({ type: "spatial_progress", windowId, runId, line: ev.line, at: Date.now() });
              } else {
                ctx.broadcast?.({ type: "spatial_stream", windowId, runId, event: ev, at: Date.now() });
              }
            },
          })
        : await controller.acpHarness.runAgent(agent, fullPrompt, {
            cwd: effectiveCwd,
            provider,
            model,
            permissionMode: isolateWorktree ? "auto" : "workspace-write",
            onProgress: (line) => {
              const clean = String(line ?? "").trim();
              if (!clean) return;
              toolLogs.push(clean);
              if (toolLogs.length > 60) toolLogs.shift();
              ctx.broadcast?.({
                type: "spatial_progress",
                windowId,
                runId,
                line: clean,
                at: Date.now(),
              });
            },
          });
      if ("toolSteps" in result && Array.isArray(result.toolSteps)) toolSteps = result.toolSteps;
      if ("reasoning" in result && typeof result.reasoning === "string") reasoning = result.reasoning;
      const diffSnap = inspectWorktreeDiff(effectiveCwd);
      const contract = extractNodeContractResult(result.text);
      const durationMs = Date.now() - startedAt;
      const costUsd = result.usage
        ? Number(estimateUsageCostUsd(result.model || model || "unknown", result.usage).toFixed(6))
        : undefined;
      if (result.usage && result.usage.totalTokens > 0) {
        recordUsageEntry({
          source: "spatial",
          provider: result.provider || provider || agent,
          model: result.model || model || agent,
          promptTokens: result.usage.promptTokens,
          completionTokens: result.usage.completionTokens,
          cachedTokens: result.usage.cachedTokens ?? 0,
          totalTokens: result.usage.totalTokens,
          costUsd,
          ttftMs: result.ttftMs,
          durationMs,
          steps: result.steps,
          toolCalls: result.toolCalls,
          toolErrors: result.toolErrors,
          ok: true,
          runId,
          nodeId: windowId,
          workspace: workspaceRoot,
        });
      }
      sendJson(res, 200, {
        ok: true,
        runId,
        attempt,
        output: result.text,
        sessionId: result.sessionId,
        worktreePath,
        worktreeBranch: worktreeBranch || diffSnap.branch || undefined,
        changedFilesCount: diffSnap.changedFiles.length,
        diffStat: diffSnap.diffStat,
        contractOutcome: contract?.outcome,
        stuckReason: contract?.stuckReason,
        usage: result.usage,
        costUsd,
        steps: result.steps,
        toolCalls: result.toolCalls,
        toolErrors: result.toolErrors,
        toolLogs,
        toolSteps,
        reasoning: reasoning || undefined,
        model: result.model,
        ttftMs: result.ttftMs,
        durationMs,
      });
    } catch (err) {
      if (!res.writableEnded) {
        sendJson(res, 500, {
          ok: false,
          runId,
          attempt,
          error: (err as Error).message || String(err),
          worktreePath,
          worktreeBranch,
          durationMs: Date.now() - startedAt,
        });
      }
    } finally {
      res.off("close", onClose);
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/spatial/decompose") {
    const body = await readJsonBody(req);
    const goal = String(body.goal ?? "").trim();
    if (!goal) {
      sendJson(res, 400, { ok: false, error: "请输入需要拆解的总需求" });
      return true;
    }
    const availableAgents = Array.isArray(body.availableAgents)
      ? body.availableAgents.filter((a): a is string => typeof a === "string" && !!a.trim()).map((a) => a.trim())
      : ["dancoder", "antigravity", "codex", "gemini"];
    if (!availableAgents.length) {
      sendJson(res, 400, { ok: false, error: "没有可用引擎，请配置后重试。" });
      return true;
    }
    const defaultAgent = availableAgents.includes("dancoder") ? "dancoder" : availableAgents[0];
    const fallbackTasks = [
      {
        title: "方案与接口设计",
        agent: availableAgents.includes("antigravity") ? "antigravity" : defaultAgent,
        prompt: `请先梳理整体实现方案、模块边界与关键数据结构：\n${goal}`,
        isolateWorktree: false,
      },
      {
        title: "核心逻辑实现",
        agent: availableAgents.includes("codex") ? "codex" : defaultAgent,
        prompt: `请完成核心业务逻辑与代码实现：\n${goal}`,
        isolateWorktree: true,
      },
      {
        title: "测试与验收审查",
        agent: defaultAgent,
        prompt: `请补充自动化测试、审查边界条件并输出最终交付总结：\n${goal}`,
        isolateWorktree: true,
      },
    ];

    try {
      const prompt = [
        `你是一个多 Agent 工程总控（Lead）。请把下面用户的研发需求拆解为 2 到 4 个清晰的子任务，用于在空间工作台上生成并行/协作 Agent 窗口。`,
        `可用引擎列表：${availableAgents.join(", ")}。`,
        `严格只输出一个 JSON 数组（不要任何其他说明文字），每项包含：title (4-10字中文标题), agent (必须是可用引擎之一), prompt (给该窗口的具体任务指令), isolateWorktree (是否需要独立 Git Worktree 写代码，布尔值)。`,
        `用户需求：\n${goal}`,
      ].join("\n\n");
      const raw = await controller.askSideQuestion(prompt);
      const tasks = parseSpatialLeadPlan(raw, availableAgents);
      sendJson(res, 200, tasks
        ? { ok: true, tasks, fallback: false }
        : { ok: true, tasks: fallbackTasks, fallback: true, fallbackReason: "invalid_response" });
    } catch {
      sendJson(res, 200, { ok: true, tasks: fallbackTasks, fallback: true, fallbackReason: "model_unavailable" });
    }
    return true;
  }

  return false;
}
