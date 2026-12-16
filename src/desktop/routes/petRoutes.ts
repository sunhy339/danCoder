import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChatMessage } from "../../contracts/types.js";
import {
  PayloadTooLargeError,
  readJsonBody,
  sendJson,
  validateImageAttachments,
  type RouteContext,
} from "./routeContext.js";

export interface DesktopPetConfig {
  enabled: boolean;
  skinType: "orange-cat" | "sprite" | "custom";
  skinPath?: string;
  skinName?: string;
  model?: string;
  hotkey: string;
  pomodoroMinutes: number;
  x?: number;
  y?: number;
  pinnedWorkflowId?: string;
}

const DEFAULT_PET_CONFIG: DesktopPetConfig = {
  enabled: false,
  skinType: "orange-cat",
  hotkey: "Alt+Space",
  pomodoroMinutes: 25,
};

const ALLOWED_SKIN_EXTS: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

const MAX_SKIN_BYTES = 10 * 1024 * 1024;

export function getPetConfigPath(): string {
  return path.join(os.homedir(), ".dancoder", "pet.json");
}

export function getPetSkinsDir(): string {
  return path.join(os.homedir(), ".dancoder", "pet-skins");
}

function sanitizeSkinPath(rawPath: string | undefined): string | undefined {
  if (!rawPath) return undefined;
  const trimmed = rawPath.trim();
  if (!trimmed) return undefined;
  if (trimmed.includes("\0") || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed)) {
    throw new Error("Invalid skinPath: path traversal is not allowed");
  }
  const ext = path.extname(trimmed).toLowerCase();
  if (!ALLOWED_SKIN_EXTS[ext]) {
    throw new Error("Invalid skinPath: only PNG/JPG/GIF/WebP/SVG image files are allowed");
  }
  const resolved = path.resolve(trimmed);
  if (fs.existsSync(resolved) && !fs.statSync(resolved).isFile()) {
    throw new Error("Invalid skinPath: target is not a file");
  }
  return resolved;
}

export function loadPetConfig(): DesktopPetConfig {
  const filePath = getPetConfigPath();
  try {
    if (!fs.existsSync(filePath)) return { ...DEFAULT_PET_CONFIG };
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<DesktopPetConfig>;
    return {
      enabled: Boolean(parsed.enabled),
      skinType:
        parsed.skinType === "custom"
          ? "custom"
          : parsed.skinType === "sprite"
            ? "sprite"
            : "orange-cat",
      skinPath: typeof parsed.skinPath === "string" && parsed.skinPath.trim() ? parsed.skinPath.trim() : undefined,
      skinName: typeof parsed.skinName === "string" && parsed.skinName.trim() ? parsed.skinName.trim() : undefined,
      model: typeof parsed.model === "string" && parsed.model.trim() ? parsed.model.trim() : undefined,
      hotkey: typeof parsed.hotkey === "string" && parsed.hotkey.trim() ? parsed.hotkey.trim() : "Alt+Space",
      pomodoroMinutes:
        typeof parsed.pomodoroMinutes === "number" && Number.isFinite(parsed.pomodoroMinutes)
          ? Math.min(120, Math.max(1, Math.round(parsed.pomodoroMinutes)))
          : 25,
      x: typeof parsed.x === "number" && Number.isFinite(parsed.x) ? Math.round(parsed.x) : undefined,
      y: typeof parsed.y === "number" && Number.isFinite(parsed.y) ? Math.round(parsed.y) : undefined,
      pinnedWorkflowId:
        typeof parsed.pinnedWorkflowId === "string" && parsed.pinnedWorkflowId.trim()
          ? parsed.pinnedWorkflowId.trim()
          : undefined,
    };
  } catch {
    return { ...DEFAULT_PET_CONFIG };
  }
}

export function savePetConfig(patch: Partial<DesktopPetConfig>): DesktopPetConfig {
  const cur = loadPetConfig();
  const next: DesktopPetConfig = {
    ...cur,
    ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}),
    ...(patch.skinType === "orange-cat" || patch.skinType === "sprite" || patch.skinType === "custom"
      ? { skinType: patch.skinType }
      : {}),
    ...(patch.skinPath !== undefined ? { skinPath: sanitizeSkinPath(patch.skinPath) } : {}),
    ...(patch.skinName !== undefined ? { skinName: patch.skinName?.trim() || undefined } : {}),
    ...(patch.model !== undefined ? { model: patch.model?.trim() || undefined } : {}),
    ...(typeof patch.hotkey === "string" && patch.hotkey.trim() ? { hotkey: patch.hotkey.trim() } : {}),
    ...(typeof patch.pomodoroMinutes === "number" && Number.isFinite(patch.pomodoroMinutes)
      ? { pomodoroMinutes: Math.min(120, Math.max(1, Math.round(patch.pomodoroMinutes))) }
      : {}),
    ...(typeof patch.x === "number" && Number.isFinite(patch.x) ? { x: Math.round(patch.x) } : {}),
    ...(typeof patch.y === "number" && Number.isFinite(patch.y) ? { y: Math.round(patch.y) } : {}),
    ...(patch.pinnedWorkflowId !== undefined
      ? { pinnedWorkflowId: patch.pinnedWorkflowId?.trim() || undefined }
      : {}),
  };
  const filePath = getPetConfigPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(next, null, 2), "utf8");
  return next;
}

type PetQuickMode = "ask" | "translate" | "explain_error" | "summarize" | "polish" | "ocr";

function buildPetSystemPrompt(mode: PetQuickMode): string {
  switch (mode) {
    case "translate":
      return "你是极速翻译助手。若输入为英文则准确自然地译为中文；若输入为中文则译为地道英文。直接输出译文，不要寒暄或多余解释。";
    case "explain_error":
      return "你是资深排错助手。用最简洁的中文分 2-3 点指出报错原因与直接修复命令/代码，避免长篇大论。";
    case "summarize":
      return "你是精炼总结助手。用 3-5 条简短中文要点提炼核心信息与结论，直奔主题。";
    case "polish":
      return "你是中文/英文写作润色助手。保持原意，将输入改写得更清晰、自然、专业。直接输出改写后的版本。";
    case "ocr":
      return "你是图片文字提取与解析助手。准确提取图片中的文字、代码或关键信息，按原结构简洁呈现。";
    default:
      return "你是 DanCoder 桌面小助手。回答务必简洁、直接、实用，优先给出结论或可直接复制的答案，不要寒暄。";
  }
}

export async function handlePetRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, pathname, controller } = ctx;

  if (method === "GET" && pathname === "/api/pet/config") {
    const cfg = loadPetConfig();
    const modelSet = new Set<string>();
    if (controller.config.model) modelSet.add(controller.config.model);
    if (controller.config.fastModel) modelSet.add(controller.config.fastModel);
    if (cfg.model) modelSet.add(cfg.model);
    for (const p of controller.config.providers ?? []) {
      if (p.defaultModel) modelSet.add(p.defaultModel);
      const extra = (p as unknown as { cachedModels?: string[]; models?: string[] });
      for (const m of extra.cachedModels ?? extra.models ?? []) {
        if (m) modelSet.add(m);
      }
    }
    const effectiveModel = cfg.model || controller.config.model || controller.config.fastModel || "";
    sendJson(res, 200, {
      ok: true,
      config: cfg,
      fastModel: effectiveModel,
      defaultModel: controller.config.model,
      availableModels: [...modelSet],
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/pet/config") {
    try {
      const body = await readJsonBody(req);
      const next = savePetConfig(body as Partial<DesktopPetConfig>);
      sendJson(res, 200, { ok: true, config: next });
    } catch (err) {
      const code = err instanceof PayloadTooLargeError ? err.statusCode : 400;
      sendJson(res, code, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  if (method === "GET" && pathname === "/api/pet/skin") {
    const cfg = loadPetConfig();
    let skinPath: string | undefined;
    try {
      skinPath = sanitizeSkinPath(cfg.skinPath);
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Invalid custom pet skin path.");
      return true;
    }
    if (!skinPath || !fs.existsSync(skinPath)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("No custom pet skin configured.");
      return true;
    }
    const ext = path.extname(skinPath).toLowerCase();
    const mime = ALLOWED_SKIN_EXTS[ext];
    if (!mime) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Unsupported skin file type.");
      return true;
    }
    try {
      const st = fs.statSync(skinPath);
      if (!st.isFile() || st.size > MAX_SKIN_BYTES) {
        res.writeHead(413, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Skin file too large or invalid.");
        return true;
      }
      res.writeHead(200, {
        "Content-Type": mime,
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Content-Type-Options": "nosniff",
      });
      const stream = fs.createReadStream(skinPath);
      stream.on("error", () => {
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        }
        try { res.end(); } catch { /* ignore */ }
      });
      stream.pipe(res);
    } catch (err) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(err instanceof Error ? err.message : String(err));
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/pet/skin") {
    try {
      const body = await readJsonBody(req);
      const rawName = String(body.name ?? "skin.png").trim();
      const dataBase64 = String(body.dataBase64 ?? "").trim();
      if (!dataBase64) {
        sendJson(res, 400, { ok: false, error: "dataBase64 is required" });
        return true;
      }
      const ext = path.extname(rawName).toLowerCase();
      if (!ALLOWED_SKIN_EXTS[ext]) {
        sendJson(res, 400, { ok: false, error: "仅支持 PNG / JPG / GIF / WebP / SVG 格式皮肤图片" });
        return true;
      }
      const cleanB64 = dataBase64.includes(",") ? dataBase64.slice(dataBase64.indexOf(",") + 1) : dataBase64;
      const buf = Buffer.from(cleanB64, "base64");
      if (buf.length === 0 || buf.length > MAX_SKIN_BYTES) {
        sendJson(res, 413, { ok: false, error: "皮肤图片不能超过 10 MB" });
        return true;
      }
      const dir = getPetSkinsDir();
      fs.mkdirSync(dir, { recursive: true });
      const safeName = `pet-skin-${Date.now()}${ext}`;
      const absPath = path.join(dir, safeName);
      fs.writeFileSync(absPath, buf);
      const next = savePetConfig({
        skinType: "custom",
        skinPath: absPath,
        skinName: path.basename(rawName),
      });
      sendJson(res, 200, { ok: true, config: next });
    } catch (err) {
      const code = err instanceof PayloadTooLargeError ? err.statusCode : 500;
      sendJson(res, code, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  // L0: Local instant memo -> DanCoder global memory (0 LLM overhead, < 30ms)
  if (method === "POST" && pathname === "/api/pet/memo") {
    try {
      const body = await readJsonBody(req);
      const text = String(body.text ?? "").trim();
      const tag = String(body.tag ?? "").trim();
      if (!text) {
        sendJson(res, 400, { ok: false, error: "备忘内容不能为空" });
        return true;
      }
      const now = new Date();
      const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      const line = `- [${stamp}]${tag ? ` #${tag}` : ""} ${text}`;
      const existing = controller.memoryStore.readTopic("pet-memos") ?? "# 桌面备忘与灵感\n";
      const nextBody = `${existing.trimEnd()}\n${line}\n`;
      controller.memoryStore.writeTopic("pet-memos", "通过桌面宠物快速记录的备忘与灵感", nextBody, true);
      sendJson(res, 200, { ok: true, topic: "pet-memos", entry: line });
    } catch (err) {
      const code = err instanceof PayloadTooLargeError ? err.statusCode : 500;
      sendJson(res, code, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  // L2: Asynchronous dispatch to main Harness, single ACP Agent, or Workflow (returns immediately)
  if (method === "POST" && pathname === "/api/pet/dispatch") {
    try {
      const body = await readJsonBody(req);
      const rawText = String(body.text ?? "").trim();
      const workflowId = typeof body.workflowId === "string" ? body.workflowId.trim() : "";
      const agentId = typeof body.agentId === "string" ? body.agentId.trim() : "";
      const images = validateImageAttachments(body.images);
      let finalInput = rawText;
      if (workflowId) {
        finalInput = `/wf ${workflowId} ${rawText || "请处理附加内容"}`;
      } else if (agentId && agentId !== "dancoder") {
        finalInput = `/acp run ${agentId} ${rawText || "请处理附加内容"}`;
      }
      if (!finalInput && (!images || images.length === 0)) {
        sendJson(res, 400, { ok: false, error: "text, agentId or workflowId is required" });
        return true;
      }
      void controller.submitInput(finalInput || "请分析图片内容", images).catch(() => {
        // errors are already broadcast to main SSE stream
      });
      sendJson(res, 200, { ok: true, dispatched: finalInput });
    } catch (err) {
      const code = err instanceof PayloadTooLargeError ? err.statusCode : 500;
      sendJson(res, code, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  // L1: Ultra-fast streaming LLM path (bypasses RepoMap, full tools & main session history)
  if (method === "POST" && pathname === "/api/pet/quick") {
    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      const code = err instanceof PayloadTooLargeError ? err.statusCode : 400;
      sendJson(res, code, { ok: false, error: err instanceof Error ? err.message : String(err) });
      return true;
    }

    const prompt = String(body.prompt ?? "").trim();
    const rawMode = String(body.mode ?? "ask").trim() as PetQuickMode;
    const mode: PetQuickMode =
      rawMode === "translate" ||
      rawMode === "explain_error" ||
      rawMode === "summarize" ||
      rawMode === "polish" ||
      rawMode === "ocr"
        ? rawMode
        : "ask";
    const images = validateImageAttachments(body.images);
    if (!prompt && (!images || images.length === 0)) {
      sendJson(res, 400, { ok: false, error: "请输入问题或附带图片" });
      return true;
    }

    const petCfg = loadPetConfig();
    const requestedModel = typeof body.model === "string" && body.model.trim() ? body.model.trim() : "";
    const effectiveModel = requestedModel || petCfg.model || controller.config.model || controller.config.fastModel;
    if (!effectiveModel) {
      sendJson(res, 400, { ok: false, error: "尚未配置可用模型，请先在「设置 → 模型配置」中绑定模型" });
      return true;
    }
    const provider = controller.getProvider();
    const abortCtrl = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) abortCtrl.abort();
    });

    ctx.trackSseResponse?.(res);
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const emit = (event: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const startedAt = Date.now();
    emit("meta", { model: effectiveModel, mode });

    const messages: ChatMessage[] = [];
    if (Array.isArray(body.history)) {
      for (const h of body.history.slice(-4)) {
        if (!h || typeof h !== "object") continue;
        const rec = h as Record<string, unknown>;
        const role = rec.role === "assistant" ? "assistant" : rec.role === "user" ? "user" : null;
        const content = typeof rec.content === "string" ? rec.content.trim() : "";
        if (role && content) {
          messages.push({ role, content: content.slice(0, 1500) });
        }
      }
    }
    messages.push({
      role: "user",
      content: prompt || (mode === "ocr" ? "请提取并整理这张图片中的文字与关键信息。" : "请简要说明这张图片的内容。"),
      ...(images && images.length > 0 ? { images } : {}),
    });

    try {
      let fullText = "";
      let lastThinkEmit = 0;
      for await (const chunk of provider.stream({
        model: effectiveModel,
        reasoningEffort: "low",
        stablePrefix: buildPetSystemPrompt(mode),
        messages,
        tools: [],
        abortSignal: abortCtrl.signal,
      })) {
        if (abortCtrl.signal.aborted) break;
        if (chunk.type === "thinking_delta" && chunk.delta) {
          const now = Date.now();
          if (now - lastThinkEmit > 350) {
            lastThinkEmit = now;
            emit("thinking", { elapsedMs: now - startedAt });
          }
        }
        if (chunk.type === "text_delta" && chunk.delta) {
          fullText += chunk.delta;
          emit("delta", { text: chunk.delta });
        }
      }
      if (!fullText.trim() && !abortCtrl.signal.aborted) {
        emit("error", { message: `模型 ${effectiveModel} 返回了空响应，请尝试切换模型或重试` });
      } else {
        emit("done", { text: fullText, durationMs: Date.now() - startedAt, model: effectiveModel });
      }
    } catch (err) {
      if (!abortCtrl.signal.aborted) {
        const rawErr = err instanceof Error ? err.message : String(err);
        const hint = /401|403|unauthorized|api key/i.test(rawErr)
          ? `模型鉴权失败，请检查 API Key（${rawErr.slice(0, 120)}）`
          : /429|rate limit/i.test(rawErr)
            ? `请求触发限流，请稍后再试或换一个模型`
            : rawErr;
        emit("error", { message: hint });
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
    return true;
  }

  return false;
}
