import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createWorkflowWorktree, extractNodeContractResult, inspectWorktreeDiff } from "../../workflow/index.js";
import { readJsonBody, sendJson, type RouteContext } from "./routeContext.js";

/**
 * Handles Spatial Agent Workspace execution (/api/spatial/run):
 * runs any ACP agent inside an optional isolated Git worktree with automatic
 * upstream handoff context and structured result extraction.
 */
export async function handleSpatialWorkspaceRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, pathname, controller } = ctx;

  if (pathname === '/api/spatial/scene' && (method === 'GET' || method === 'POST')) {
    const { workspaceRoot, sessionsDir } = controller.config;
    const id = createHash('sha256').update(workspaceRoot).digest('hex');
    const dir = path.join(sessionsDir, '..', 'spatial');
    const file = path.join(dir, `${id}.json`);
    if (ctx.parsedUrl.searchParams.get('root') !== workspaceRoot) {
      sendJson(res, 409, { error: '项目已切换' });
      return true;
    }
    if (method === 'GET') {
      try {
        sendJson(res, 200, { scene: JSON.parse(await fs.readFile(file, 'utf8')) });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        sendJson(res, 200, { scene: null });
      }
      return true;
    }
    const { windows, edges } = await readJsonBody(req);
    if (!Array.isArray(windows) || !Array.isArray(edges)) {
      sendJson(res, 400, { error: '画布数据无效' });
      return true;
    }
    await fs.mkdir(dir, { recursive: true });
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temp, JSON.stringify({ windows, edges }), { flag: 'wx', mode: 0o600 });
      await fs.rename(temp, file);
    } finally {
      await fs.rm(temp, { force: true });
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (method === "POST" && pathname === "/api/spatial/run") {
    const body = await readJsonBody(req);
    const windowId = String(body.windowId ?? "win").trim() || "win";
    const agent = String(body.agent ?? "dancoder").trim() || "dancoder";
    const prompt = String(body.prompt ?? "").trim();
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
        const wt = createWorkflowWorktree(workspaceRoot, "spatial", windowId);
        if (!wt) throw new Error("当前目录不是 Git 工作区");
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

    try {
      const result = await controller.acpHarness.runAgent(agent, fullPrompt, {
        cwd: effectiveCwd,
        provider,
        model,
        permissionMode: "workspace-write",
      });
      const diffSnap = inspectWorktreeDiff(effectiveCwd);
      const contract = extractNodeContractResult(result.text);
      sendJson(res, 200, {
        ok: true,
        output: result.text,
        sessionId: result.sessionId,
        worktreePath,
        worktreeBranch: worktreeBranch || diffSnap.branch || undefined,
        changedFilesCount: diffSnap.changedFiles.length,
        diffStat: diffSnap.diffStat,
        contractOutcome: contract?.outcome,
        stuckReason: contract?.stuckReason,
        durationMs: Date.now() - startedAt,
      });
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        error: (err as Error).message || String(err),
        worktreePath,
        worktreeBranch,
        durationMs: Date.now() - startedAt,
      });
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
      ? body.availableAgents.map((a) => String(a)).filter(Boolean)
      : ["dancoder", "antigravity", "codex", "gemini"];
    const fallbackTasks = [
      {
        title: "方案与接口设计",
        agent: availableAgents.includes("antigravity") ? "antigravity" : "dancoder",
        prompt: `请先梳理整体实现方案、模块边界与关键数据结构：\n${goal}`,
        isolateWorktree: false,
      },
      {
        title: "核心逻辑实现",
        agent: availableAgents.includes("codex") ? "codex" : "dancoder",
        prompt: `请完成核心业务逻辑与代码实现：\n${goal}`,
        isolateWorktree: true,
      },
      {
        title: "测试与验收审查",
        agent: "dancoder",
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
      const match = raw.match(/\[[\s\S]*\]/);
      if (match) {
        const parsed = JSON.parse(match[0]) as Array<Record<string, unknown>>;
        if (Array.isArray(parsed) && parsed.length >= 2) {
          const tasks = parsed.slice(0, 4).map((item, idx) => {
            const rawAgent = String(item.agent ?? "dancoder").trim();
            return {
              title: String(item.title ?? `子任务 ${idx + 1}`).trim().slice(0, 24),
              agent: availableAgents.includes(rawAgent) ? rawAgent : "dancoder",
              prompt: String(item.prompt ?? goal).trim(),
              isolateWorktree: item.isolateWorktree !== false,
            };
          });
          sendJson(res, 200, { ok: true, tasks });
          return true;
        }
      }
    } catch {
      // Fall back deterministically when side-question model is unavailable
    }

    sendJson(res, 200, { ok: true, tasks: fallbackTasks, fallback: true });
    return true;
  }

  return false;
}
