import { createWorkflowWorktree, extractNodeContractResult, inspectWorktreeDiff } from "../../workflow/index.js";
import { readJsonBody, sendJson, type RouteContext } from "./routeContext.js";

/**
 * Handles Spatial Agent Workspace execution (/api/spatial/run):
 * runs any ACP agent inside an optional isolated Git worktree with automatic
 * upstream handoff context and structured result extraction.
 */
export async function handleSpatialWorkspaceRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, pathname, controller } = ctx;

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
      if (worktreePath) {
        effectiveCwd = worktreePath;
      } else {
        try {
          const wt = createWorkflowWorktree(workspaceRoot, "spatial", windowId);
          if (wt) {
            worktreePath = wt.worktreePath;
            worktreeBranch = wt.branch;
            effectiveCwd = wt.worktreePath;
          }
        } catch {
          // Non-git workspace falls back to workspaceRoot
        }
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

  return false;
}
