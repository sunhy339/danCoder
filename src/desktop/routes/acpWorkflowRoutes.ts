import fs from "node:fs";
import { buildResumePreview, type ResumeTarget } from "../../workflow/resume.js";
import path from "node:path";
import { buildNodeTestOutputs, getWorkspaceGitSnapshot, previewNodePromptInput } from "../../workflow/index.js";
import { PayloadTooLargeError, readJsonBody, sendJson, type RouteContext } from "./routeContext.js";
import { safeDecodeURIComponent } from "../bridgeSecurity.js";

function checkResume(ctx: RouteContext, runId: string, target: ResumeTarget, confirmRerun: unknown) {
  const harness = ctx.controller.acpHarness;
  const prev = harness.getRunReport(runId);
  if (!prev || prev.runId !== runId) {
    sendJson(ctx.res, 404, { ok: false, error: "未找到原运行报告，不能续跑。" });
    return;
  }
  const plan = harness.buildResumePinnedMaps(prev, target);
  if (plan.error || (plan.confirmationRequired.length && confirmRerun !== true)) {
    sendJson(ctx.res, 409, {
      ok: false, error: plan.error ?? `以下已完成节点需要重新执行，可能重复产生副作用：${plan.confirmationRequired.join("、")}。请确认后再运行。`,
      reusedNodeIds: [], reusableNodeIds: plan.completedNodeIds, invalidatedNodeIds: plan.invalidatedNodeIds,
      confirmationRequired: plan.confirmationRequired,
    });
    return;
  }
  return plan;
}

/**
 * Handles all `/api/acp/*` routes (workflow CRUD, AI graph generation,
 * single-node test, file upload, SSE pipeline streaming, approval & cancel).
 */
export async function handleAcpWorkflowRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, pathname, controller } = ctx;
  if (!pathname.startsWith("/api/acp/")) return false;

  if (method === "GET" && pathname === "/api/acp/workspace-hints") {
    const root = controller.config.workspaceRoot;
    const scripts: Array<{ label: string; command: string }> = [];
    try {
      const pkgPath = path.join(root, "package.json");
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> };
        for (const key of Object.keys(pkg.scripts ?? {})) {
          scripts.push({
            label: `npm run ${key}`,
            command: key === "test" ? "npm test" : `npm run ${key}`,
          });
        }
      }
    } catch {
      // ignore unreadable package.json
    }
    scripts.push(
      { label: "git status", command: "git status --short" },
      { label: "git diff --stat", command: "git diff --stat" },
    );

    const dirs: string[] = [""];
    const skip = new Set(["node_modules", ".git", "dist", "release", ".dancoder", ".next", "coverage"]);
    try {
      for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
        if (!ent.isDirectory() || skip.has(ent.name) || ent.name.startsWith(".")) continue;
        dirs.push(ent.name);
        const subRoot = path.join(root, ent.name);
        try {
          for (const sub of fs.readdirSync(subRoot, { withFileTypes: true })) {
            if (!sub.isDirectory() || skip.has(sub.name) || sub.name.startsWith(".")) continue;
            dirs.push(`${ent.name}/${sub.name}`);
            if (dirs.length >= 40) break;
          }
        } catch {
          // ignore
        }
        if (dirs.length >= 40) break;
      }
    } catch {
      // ignore
    }

    sendJson(res, 200, { workspaceRoot: root, scripts: scripts.slice(0, 20), dirs });
    return true;
  }

  if (method === "GET" && pathname === "/api/acp/runs") {
    sendJson(res, 200, { runs: controller.acpHarness.listRunHistory(25) });
    return true;
  }

  if (method === "GET" && pathname === "/api/acp/agents") {
    const models: Array<{ providerId: string; providerName: string; model: string }> = [];
    for (const p of controller.config.providers ?? []) {
      const m = (p.defaultModel || "").trim();
      if (p.name && m) {
        models.push({ providerId: p.name, providerName: p.name, model: m });
      }
    }
    sendJson(res, 200, {
      agents: controller.acpHarness.listAgents(),
      models,
      tools: controller.listAvailableToolsForWorkflow(),
      defaultModel: controller.config.model,
    });
    return true;
  }

  if (method === "GET" && pathname === "/api/acp/workflows") {
    sendJson(res, 200, { workflows: controller.acpHarness.listWorkflows() });
    return true;
  }

  if (method === "POST" && pathname === "/api/acp/workflows/generate") {
    try {
      const body = await readJsonBody(req);
      const description = String(body.description ?? "").trim();
      const result = await controller.acpHarness.generateWorkflowFromDescription(
        description,
        controller.getProvider(),
        controller.config.model,
      );
      sendJson(res, result.ok ? 200 : 400, result);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { ok: false, error: "单个上传文件过大，超出请求体上限" });
        return true;
      }
      sendJson(res, 500, { ok: false, error: (err as Error).message });
    }
    return true;
  }

  if (method === "DELETE" && pathname.startsWith("/api/acp/workflows/")) {
    const wfId = safeDecodeURIComponent(pathname.slice("/api/acp/workflows/".length));
    if (wfId === null) {
      sendJson(res, 400, { ok: false, error: "Invalid workflow id encoding" });
      return true;
    }
    const result = controller.acpHarness.deleteWorkflow(wfId);
    sendJson(res, result.ok ? 200 : 400, {
      ...result,
      workflows: controller.acpHarness.listWorkflows(),
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/acp/workflows") {
    const body = await readJsonBody(req);
    const saved = controller.acpHarness.saveWorkflow(body as any);
    sendJson(res, saved.ok ? 200 : 400, {
      ...saved,
      workflows: controller.acpHarness.listWorkflows(),
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/acp/run") {
    try {
      const body = await readJsonBody(req);
      const agent = String(body.agent ?? "").trim();
      const prompt = String(body.prompt ?? "").trim();
      if (!agent || !prompt) {
        sendJson(res, 400, { ok: false, error: "agent and prompt are required" });
        return true;
      }
      const result = await controller.acpHarness.runAgent(agent, prompt, {
        reuseSession: Boolean(body.reuseSession),
      });
      sendJson(res, 200, { ok: true, result });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { ok: false, error: "单个上传文件过大，超出请求体上限" });
        return true;
      }
      sendJson(res, 500, { ok: false, error: (err as Error).message });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/acp/pipeline/approve") {
    const body = await readJsonBody(req);
    const runId = String(body.runId ?? "").trim();
    const nodeId = String(body.nodeId ?? "").trim();
    const approved = Boolean(body.approved);
    const note = typeof body.note === "string" ? body.note.trim() : undefined;
    if (!runId || !nodeId) {
      sendJson(res, 400, { ok: false, error: "runId and nodeId are required" });
      return true;
    }
    const ok = controller.acpHarness.resolveApproval(runId, nodeId, approved, note);
    sendJson(res, ok ? 200 : 404, { ok, error: ok ? undefined : "No pending approval for this node" });
    return true;
  }

  if (method === "POST" && pathname === "/api/acp/pipeline/cancel") {
    const body = await readJsonBody(req).catch(() => ({}));
    const runId =
      typeof (body as Record<string, unknown>).runId === "string"
        ? String((body as Record<string, unknown>).runId).trim()
        : undefined;
    const cancelled = controller.acpHarness.cancelActiveRuns(runId || undefined);
    sendJson(res, 200, { ok: true, cancelled });
    return true;
  }

  if (method === "POST" && pathname === "/api/acp/node/preview") {
    try {
      const body = await readJsonBody(req);
      const node = body.node as any;
      const goal = String(body.goal ?? "").trim() || "单步试跑测试目标";
      const inputs = body.inputs && typeof body.inputs === "object" ? (body.inputs as Record<string, string>) : undefined;
      const mockUpstream = typeof body.mockUpstream === "string" ? body.mockUpstream : undefined;
      const mockUpstreamByNode =
        body.mockUpstreamByNode && typeof body.mockUpstreamByNode === "object"
          ? (body.mockUpstreamByNode as Record<string, string>)
          : undefined;
      const mockStructuredByNode =
        body.mockStructuredByNode && typeof body.mockStructuredByNode === "object"
          ? (body.mockStructuredByNode as Record<string, Record<string, unknown>>)
          : undefined;
      if (!node || !node.id) {
        sendJson(res, 400, { ok: false, error: "node with id is required" });
        return true;
      }
      const { outputs, structuredOutputs } = buildNodeTestOutputs({
        dependsOn: node.dependsOn,
        mockUpstream,
        mockUpstreamByNode,
        mockStructuredByNode,
      });
      const root = controller.config.workspaceRoot;
      const gitSnap = getWorkspaceGitSnapshot(root);
      const preview = previewNodePromptInput({
        node,
        goal,
        outputsById: outputs,
        structuredOutputsById: structuredOutputs,
        inputs,
        sysContext: { workspace: root, branch: gitSnap.branch, changedFiles: gitSnap.changedFiles },
      });
      sendJson(res, 200, { ok: true, preview });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: (err as Error).message });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/acp/run/resume") {
    try {
      const body = await readJsonBody(req);
      const runId = String(body.runId ?? "").trim();
      if (!runId) {
        sendJson(res, 400, { ok: false, error: "runId is required" });
        return true;
      }
      const prev = controller.acpHarness.getRunReport(runId);
      if (!prev) {
        sendJson(res, 404, { ok: false, error: `Run report "${runId}" not found.` });
        return true;
      }
      const wfId = String(body.workflowId ?? prev.workflowId ?? "").trim();
      const wf = wfId ? controller.acpHarness.listWorkflows().find((w) => w.id === wfId) : undefined;
      const nodes = Array.isArray(body.nodes) && body.nodes.length > 0 ? body.nodes : wf?.nodes;
      if (!nodes || nodes.length === 0) {
        sendJson(res, 400, { ok: false, error: "Cannot resolve workflow nodes for resume (pass nodes or valid workflowId)." });
        return true;
      }
      const goal = String(body.goal ?? prev.goal ?? "").trim();
      const inputs = (body.inputs && typeof body.inputs === "object" ? body.inputs : prev.inputs) as Record<string, string> | undefined;
      const target = { workflowId: wfId || undefined, goal, inputs, nodes,
        files: Array.isArray(body.files) ? body.files.map(String) : undefined,
        chatSummary: typeof body.chatSummary === "string" ? body.chatSummary : undefined };
      const resumeMaps = checkResume(ctx, runId, target, body.confirmRerun);
      if (!resumeMaps) return true;
      const report = await controller.acpHarness.runPipeline({
        ...target,
        workflowName: wf?.name ?? prev.workflowName,
        pinnedOutputs: resumeMaps.pinnedOutputs,
        pinnedStructuredOutputs: resumeMaps.pinnedStructuredOutputs,
        onProgress: (ev) => ctx.broadcast?.({ type: "acp_pipeline_event", event: ev }),
      });
      sendJson(res, 200, { ok: report.ok, resumedFromRunId: runId, reusedNodeIds: report.nodes.filter(n => n.pinned).map(n => n.nodeId), invalidatedNodeIds: resumeMaps.invalidatedNodeIds, report });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: (err as Error).message });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/acp/run/resume/preview") {
    try {
      const body = await readJsonBody(req);
      const runId = String(body.runId ?? "").trim();
      const prev = runId ? controller.acpHarness.getRunReport(runId) : null;
      if (!prev) {
        sendJson(res, 404, { ok: false, error: `Run report "${runId}" not found.` });
        return true;
      }
      const wfId = String(body.workflowId ?? prev.workflowId ?? "").trim();
      const wf = wfId ? controller.acpHarness.listWorkflows().find((w) => w.id === wfId) : undefined;
      const nodes = Array.isArray(body.nodes) && body.nodes.length > 0 ? body.nodes : wf?.nodes;
      if (!nodes || nodes.length === 0) {
        sendJson(res, 400, { ok: false, error: "Cannot resolve workflow nodes for resume preview." });
        return true;
      }
      const goal = String(body.goal ?? prev.goal ?? "").trim();
      const inputs = (body.inputs && typeof body.inputs === "object" ? body.inputs : prev.inputs) as Record<string, string> | undefined;
      const target: ResumeTarget = {
        workflowId: wfId || undefined,
        goal,
        inputs,
        nodes,
        files: Array.isArray(body.files) ? body.files.map(String) : undefined,
        chatSummary: typeof body.chatSummary === "string" ? body.chatSummary : undefined,
        rerunFromNodeId: typeof body.rerunFromNodeId === "string" ? body.rerunFromNodeId : undefined,
      };
      const preview = buildResumePreview(prev, target);
      sendJson(res, preview.ok ? 200 : 409, preview);
    } catch (err) {
      sendJson(res, 500, { ok: false, error: (err as Error).message });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/acp/node/test") {
    try {
      const body = await readJsonBody(req);
      const node = body.node as any;
      const goal = String(body.goal ?? "").trim() || "单步试跑测试目标";
      const inputs = body.inputs && typeof body.inputs === "object" ? (body.inputs as Record<string, string>) : undefined;
      const mockUpstream = typeof body.mockUpstream === "string" ? body.mockUpstream : undefined;
      const mockUpstreamByNode =
        body.mockUpstreamByNode && typeof body.mockUpstreamByNode === "object"
          ? (body.mockUpstreamByNode as Record<string, string>)
          : undefined;
      const mockStructuredByNode =
        body.mockStructuredByNode && typeof body.mockStructuredByNode === "object"
          ? (body.mockStructuredByNode as Record<string, Record<string, unknown>>)
          : undefined;
      if (!node || !node.id) {
        sendJson(res, 400, { ok: false, error: "node with id is required" });
        return true;
      }
      const result = await controller.acpHarness.testNode({
        node,
        goal,
        inputs,
        mockUpstream,
        mockUpstreamByNode,
        mockStructuredByNode,
      });
      sendJson(res, 200, { ok: result.status === "done", result });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { ok: false, error: "单个上传文件过大，超出请求体上限" });
        return true;
      }
      sendJson(res, 500, { ok: false, error: (err as Error).message });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/acp/upload") {
    try {
      const body = await readJsonBody(req);
      const rawName = String(body.name ?? "").trim();
      const dataBase64 = String(body.dataBase64 ?? "").trim();
      const mimeType = typeof body.mimeType === "string" ? body.mimeType : "application/octet-stream";
      if (!rawName || !dataBase64) {
        sendJson(res, 400, { ok: false, error: "name and dataBase64 are required" });
        return true;
      }
      const cleanB64 = dataBase64.includes(",") ? dataBase64.slice(dataBase64.indexOf(",") + 1) : dataBase64;
      const buf = Buffer.from(cleanB64, "base64");
      if (buf.length > 15 * 1024 * 1024) {
        sendJson(res, 413, { ok: false, error: "单个上传文件不能超过 15 MB" });
        return true;
      }
      const baseName = path.basename(rawName).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim() || "upload.bin";
      const uploadDir = path.join(controller.config.workspaceRoot, ".dancoder", "uploads");
      fs.mkdirSync(uploadDir, { recursive: true });
      const stampedName = `${Date.now()}_${baseName}`;
      const absPath = path.join(uploadDir, stampedName);
      fs.writeFileSync(absPath, buf);
      const relPath = path.relative(controller.config.workspaceRoot, absPath).replace(/\\/g, "/");
      sendJson(res, 200, { ok: true, path: relPath, absPath, name: baseName, size: buf.length, mimeType });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { ok: false, error: "单个上传文件过大，超出请求体上限" });
        return true;
      }
      sendJson(res, 500, { ok: false, error: (err as Error).message });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/acp/pipeline/stream") {
    const body = await readJsonBody(req);
    const goal = String(body.goal ?? "").trim();
    const inputs = body.inputs && typeof body.inputs === "object" ? (body.inputs as Record<string, string>) : undefined;
    const pinnedOutputs =
      body.pinnedOutputs && typeof body.pinnedOutputs === "object"
        ? (body.pinnedOutputs as Record<string, string>)
        : undefined;
    const pinnedStructuredOutputs =
      body.pinnedStructuredOutputs && typeof body.pinnedStructuredOutputs === "object"
        ? (body.pinnedStructuredOutputs as Record<string, Record<string, unknown>>)
        : undefined;
    const chatSummary = typeof body.chatSummary === "string" ? body.chatSummary : undefined;
    const files = Array.isArray(body.files)
      ? (body.files as unknown[]).map((f) => String(f || "").trim()).filter(Boolean)
      : undefined;
    const workflowId = typeof body.workflowId === "string" ? body.workflowId.trim() : "";
    let nodes = Array.isArray(body.nodes) ? body.nodes : null;
    let workflowName = typeof body.workflowName === "string" ? body.workflowName : workflowId || "custom-pipeline";
    if (!nodes && workflowId) {
      const wf = controller.acpHarness.listWorkflows().find((w) => w.id === workflowId);
      if (wf) {
        nodes = wf.nodes;
        workflowName = wf.name;
      }
    }
    if (!goal || !nodes || nodes.length === 0) {
      sendJson(res, 400, { ok: false, error: "goal and nodes (or valid workflowId) are required" });
      return true;
    }
    let resumeMaps;
    if (body.resumeFromRunId !== undefined) {
      const rerunFromNodeId =
        typeof body.rerunFromNodeId === "string" && body.rerunFromNodeId.trim()
          ? body.rerunFromNodeId.trim()
          : undefined;
      resumeMaps = checkResume(ctx, String(body.resumeFromRunId), {
        workflowId: workflowId || undefined, goal, inputs, nodes, files, chatSummary,
        rerunFromNodeId,
      }, body.confirmRerun);
      if (!resumeMaps) return true;
    }
    ctx.trackSseResponse?.(res);
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    const ac = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) ac.abort();
    });
    const writeEvent = (payload: unknown) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }
    };
    try {
      await controller.acpHarness.runPipeline({
        workflowId: workflowId || undefined,
        workflowName,
        goal,
        inputs,
        pinnedOutputs: resumeMaps?.pinnedOutputs ?? pinnedOutputs,
        pinnedStructuredOutputs: resumeMaps?.pinnedStructuredOutputs ?? pinnedStructuredOutputs,
        files,
        chatSummary,
        nodes,
        abortSignal: ac.signal,
        onProgress: (ev) => writeEvent(ev),
      });
    } catch (err) {
      writeEvent({ type: "pipeline_error", error: (err as Error).message });
    } finally {
      if (!res.writableEnded) res.end();
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/acp/pipeline") {
    try {
      const body = await readJsonBody(req);
      const goal = String(body.goal ?? "").trim();
      const workflowId = typeof body.workflowId === "string" ? body.workflowId.trim() : "";
      let nodes = Array.isArray(body.nodes) ? body.nodes : null;
      let workflowName = typeof body.workflowName === "string" ? body.workflowName : workflowId || "custom-pipeline";
      if (!nodes && workflowId) {
        const wf = controller.acpHarness.listWorkflows().find((w) => w.id === workflowId);
        if (!wf) {
          sendJson(res, 404, { ok: false, error: `Workflow "${workflowId}" not found` });
          return true;
        }
        nodes = wf.nodes;
        workflowName = wf.name;
      }
      if (!goal || !nodes || nodes.length === 0) {
        sendJson(res, 400, { ok: false, error: "goal and nodes (or valid workflowId) are required" });
        return true;
      }
      const report = await controller.acpHarness.runPipeline({ workflowName, goal, nodes });
      sendJson(res, 200, { ok: report.ok, report });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { ok: false, error: "单个上传文件过大，超出请求体上限" });
        return true;
      }
      sendJson(res, 500, { ok: false, error: (err as Error).message });
    }
    return true;
  }

  return false;
}
