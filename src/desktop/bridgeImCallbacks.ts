import fs from "node:fs";
import path from "node:path";
import { SessionStore } from "../core/sessionStore.js";
import type { AgentController } from "../input/agentController.js";
import type { createBridgePendingPrompts } from "./bridgeStateBuilder.js";
import type { ImBotCallbacks } from "./imBotHelpers.js";
import type { PtyManager } from "./ptyManager.js";
import type { WorkspaceRegistry } from "./workspaceRegistry.js";

export interface BuildBridgeImCallbacksParams {
  controller: AgentController;
  workspaceRegistry: WorkspaceRegistry;
  ptyManager: PtyManager;
  pending: ReturnType<typeof createBridgePendingPrompts>;
  sessionContextTokens: Map<string, number>;
  clearPendingPrompts: (sessionId?: string) => void;
  buildStateSnapshot: () => Record<string, unknown>;
  broadcast: (payload: Record<string, unknown>) => void;
}

/**
 * Builds the IM (Feishu / Telegram) control & execution callbacks for DesktopBridgeServer:
 * - General Mode (default, zero local project access) with online search, image gen, and file delivery
 * - Project Mode (`/ws` + `/agent`) with live progress, approval relay, and deliverable attachment forwarding
 * - Remote session controls (`/model`, `/effort`, `/mode`, `/compact`, `/cost`, `/team`, `/new` / `/reset`)
 */
export function buildBridgeImCallbacks(params: BuildBridgeImCallbacksParams): ImBotCallbacks {
  const {
    controller,
    workspaceRegistry,
    ptyManager,
    pending,
    sessionContextTokens,
    clearPendingPrompts,
    buildStateSnapshot,
    broadcast,
  } = params;

  // IM defaults to General Mode (not bound to any local project until user picks one via /ws)
  let imBoundProjectPath: string | null = null;

  return {
    getStatusText: () => {
      const onlineTools = controller.listOnlineGeneralTools();
      const mcpCount = onlineTools.filter((n) => n.startsWith("mcp__")).length;
      const capBase =
        mcpCount > 0
          ? `多轮对话 · 看图分析 · 生图/出图 · 生成文件 · 联网检索 · 在线 MCP (${mcpCount} 个工具)`
          : "多轮对话 · 看图分析 · 生图/出图 · 生成文件 · 联网检索";
      const modelLine = `当前模型: ${controller.config.model}（思考强度: ${controller.config.reasoningEffort || "medium"} · 权限: ${controller.permissionGate.getMode()}）`;
      if (!imBoundProjectPath) {
        return `运行模式: 通用模式（未绑定本地项目）\n可用能力: ${capBase}\n${modelLine}\n状态: ${controller.isRunning() ? "任务执行中" : "空闲就绪"}\n提示: 直接发消息或图片即可对话、生图、造文件与联网检索；发 /model 切模型，/ws 绑定项目。`;
      }
      const projectName = path.basename(imBoundProjectPath) || "workspace";
      return `运行模式: 项目模式 · ${projectName}\n可用能力: 项目完整工具链 (/agent) · ${capBase}\n${modelLine}\n状态: ${controller.isRunning() ? "任务执行中" : "空闲就绪"}\n提示: 发送 /ws 0 可退回通用模式，发送 /agent <任务> 在「${projectName}」中执行操作。`;
    },
    listWorkspaces: () => {
      const list = workspaceRegistry.list();
      const boundNorm = imBoundProjectPath ? path.resolve(imBoundProjectPath).toLowerCase() : null;
      return [
        { id: "0", name: "通用模式（不绑项目）", active: !boundNorm },
        ...list.map((w, idx) => ({
          id: String(idx + 1),
          name: w.name,
          active: boundNorm !== null && path.resolve(w.path).toLowerCase() === boundNorm,
        })),
      ];
    },
    listWorkspacesText: () => {
      const list = workspaceRegistry.list();
      const boundNorm = imBoundProjectPath ? path.resolve(imBoundProjectPath).toLowerCase() : null;
      const lines = [
        `0. 通用模式（不绑项目）${!boundNorm ? " (当前)" : ""}`,
        ...list.map((w, idx) => {
          const isCurrent = boundNorm !== null && path.resolve(w.path).toLowerCase() === boundNorm;
          return `${idx + 1}. ${w.name}${isCurrent ? " (当前)" : ""}`;
        }),
      ];
      return `可用模式与项目列表：\n${lines.join("\n")}\n\n发送 /ws 0 切回通用模式，或 /ws <序号或项目名> 绑定项目。`;
    },
    switchWorkspace: async (target: string) => {
      const q = target.trim();
      if (/^(?:0|off|none|general|通用|退出|解绑)$/i.test(q)) {
        imBoundProjectPath = null;
        return "已切回「通用模式」（未绑定本地项目），直接发消息即可多轮对话、生图、造文件与联网/MCP 检索。";
      }
      if (controller.isRunning()) {
        return "当前有任务正在运行，请先发送 /stop 中断后再切换项目。";
      }
      const list = workspaceRegistry.list();
      let matched = /^\d+$/.test(q) ? list[Number(q) - 1] : undefined;
      if (!matched) {
        const lower = q.toLowerCase();
        matched =
          list.find((w) => w.name.toLowerCase() === lower) ??
          list.find((w) => w.name.toLowerCase().includes(lower));
      }
      if (!matched) {
        return `未找到匹配的项目「${q}」，请先发送 /ws 查看列表（/ws 0 切回通用模式）。`;
      }
      imBoundProjectPath = matched.path;
      clearPendingPrompts();
      await SessionStore.flushAll();
      controller.switchWorkspace(matched.path);
      ptyManager.setCwd(matched.path);
      sessionContextTokens.delete(controller.getSessionId());
      workspaceRegistry.add(matched.path, { touch: false });
      broadcast({ type: "state_snapshot", state: buildStateSnapshot(), forceHydrate: true });
      return `已绑定项目「${matched.name}」，现在可以用 /agent <任务> 在该项目中执行操作（发送 /ws 0 可随时退回通用模式）。`;
    },
    interruptCurrent: () => controller.interrupt(),
    startNewSession: async () => {
      await controller.submitInput("/clear");
      broadcast({ type: "state_snapshot", state: buildStateSnapshot(), forceHydrate: true });
      return controller.getSessionId();
    },
    runPromptAndGetReply: (prompt, opts) => {
      const history = (opts?.history ?? []).map((m) => ({ role: m.role, content: m.content }));
      const messages = [...history, { role: "user" as const, content: prompt, images: opts?.images }];
      return controller.runOnlineAssistantChat(messages, {
        reasoningEffort: controller.config.reasoningEffort || "low",
        onProgress: opts?.onProgress,
        onTextDelta: opts?.onTextDelta,
        onAttachment: opts?.onAttachment,
        systemPrompt: [
          "You are DanCoder, a general-purpose AI assistant responding via IM (Feishu / Telegram).",
          "You can assist with everyday Q&A, writing, brainstorming, research, product/project planning, image analysis, web search, online MCP tools, generating real images, generating downloadable files, and software/engineering questions.",
          "IMPORTANT: You are currently in General Online Mode with access ONLY to safe online & isolated artifact tools (`web_search`, `web_fetch`, `generate_image`, `render_visual_image`, `create_file`, and connected online MCP tools). You have NO access to local user projects or shell commands.",
          "- IMAGE GENERATION: When the user asks you to generate/draw/create an image, avatar, poster, chart, diagram, card, or illustration, NEVER refuse or only output a text prompt. Call `generate_image` first (for AI photography/illustrations, passing optional `model` if user specifies a model name) or `render_visual_image` (for crisp SVG/HTML posters, avatars, charts, icons, diagrams). If `generate_image` reports AI image generation is not enabled in settings yet, IMMEDIATELY fall back to `render_visual_image` with richly crafted layered SVG/HTML art so the user still receives a real high-res PNG image directly in chat, and briefly note they can enable AI image generation in DanCoder「设置 → 模型与运行时 → 编辑模型供应商」for diffusion/photorealistic models.",
          "- FILE GENERATION: When the user asks for a file (e.g., Markdown report, CSV, JSON, HTML page, SVG, code snippet as file, document), call `create_file` so the real file is uploaded and sent directly as a chat attachment.",
          "- Use web_search / web_fetch / connected MCP tools whenever fresh external information or documentation is helpful.",
          "- Never claim you can read/edit the user's local project files or run local commands in this mode; if they want to work on a local project, tell them to pick a project with `/ws` and run `/agent <任务>`.",
          "- Never mention or expose raw local filesystem paths.",
          "- Be concise, clear, and well-structured.",
        ].join("\n"),
      });
    },
    runAgentSessionPrompt: async (prompt, opts) => {
      if (!imBoundProjectPath) {
        return "当前处于「通用模式」（未绑定本地项目），暂不操作本机文件。\n请先发送 /ws 查看项目列表并点击绑定目标项目，再发送 /agent <任务>。";
      }
      if (controller.isRunning()) {
        return "当前有另一个任务正在执行中，请等待完成或先发送 /stop 中断后再发起新任务。";
      }
      const boundNorm = path.resolve(imBoundProjectPath).toLowerCase();
      const curNorm = path.resolve(controller.config.workspaceRoot).toLowerCase();
      if (boundNorm !== curNorm) {
        clearPendingPrompts();
        await SessionStore.flushAll();
        controller.switchWorkspace(imBoundProjectPath);
        ptyManager.setCwd(imBoundProjectPath);
        sessionContextTokens.delete(controller.getSessionId());
        broadcast({ type: "state_snapshot", state: buildStateSnapshot(), forceHydrate: true });
      }
      let finalReply = "";
      let turnAborted = false;
      const wantsFileDelivery = /(发给我|发到飞书|发回飞书|传给我|生成.*(?:图|文件|报告|文档|表格|csv|pdf|md|html)|导出)/i.test(prompt);
      const writtenCandidates = new Map<string, "image" | "file">();
      const unsub = controller.eventBus.subscribe((ev) => {
        if (ev.type === "tool_start") {
          opts?.onProgress?.(`正在执行工具：${ev.toolName}`);
          const rawPath =
            typeof ev.args?.output_path === "string"
              ? ev.args.output_path
              : typeof ev.args?.path === "string"
                ? ev.args.path
                : "";
          if (rawPath && (ev.toolName === "generate_image" || ev.toolName === "write_file")) {
            const abs = path.isAbsolute(rawPath) ? rawPath : path.resolve(controller.config.workspaceRoot, rawPath);
            const ext = path.extname(abs).toLowerCase();
            if ([".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(ext)) {
              writtenCandidates.set(abs, "image");
            } else if (
              wantsFileDelivery &&
              [".pdf", ".md", ".csv", ".xlsx", ".docx", ".pptx", ".html", ".svg", ".txt", ".json", ".zip"].includes(ext)
            ) {
              writtenCandidates.set(abs, "file");
            }
          }
        } else if (ev.type === "thinking_delta") {
          opts?.onProgress?.("正在深度思考与规划...");
        } else if (ev.type === "turn_end") {
          if (ev.aborted) turnAborted = true;
          if (typeof ev.finalText === "string" && ev.finalText.trim()) {
            finalReply = ev.finalText.trim();
          }
        }
      });
      try {
        broadcast({ type: "state_snapshot", state: buildStateSnapshot(), forceHydrate: true });
        await controller.submitInput(prompt, opts?.images);
        if (opts?.onAttachment && writtenCandidates.size > 0) {
          let emitted = 0;
          for (const [absPath, kind] of writtenCandidates) {
            if (emitted >= 3) break;
            if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
              opts.onAttachment({ kind, filePath: absPath, fileName: path.basename(absPath) });
              emitted += 1;
            }
          }
        }
        if (turnAborted) {
          return finalReply
            ? `${finalReply}\n\n⚠️ （任务中途被中断，以上为中止前输出）`
            : "⚠️ 任务已被中断（例如通过 /stop 或桌面端停止），尚未生成最终报告。";
        }
        return finalReply || "任务已执行完成（无文本输出）。";
      } finally {
        unsub();
        broadcast({ type: "state_snapshot", state: buildStateSnapshot(), forceHydrate: true });
      }
    },
    resolvePendingApproval: (callId: string, decision: "allow" | "deny") => {
      const entry = pending.approvals.get(callId);
      if (!entry) return false;
      pending.approvals.delete(callId);
      entry.resolve({
        callId,
        decision,
        decisionSource: "im_relay",
        reason: decision === "deny" ? "Denied via IM permission relay" : undefined,
      });
      broadcast({ type: "state_snapshot", state: buildStateSnapshot() });
      return true;
    },
    listModels: async () => {
      const models = await controller.listAvailableModels(false).catch(() => [controller.config.model]);
      return { current: controller.config.model, models: models.length > 0 ? models : [controller.config.model] };
    },
    switchModel: async (target: string) => {
      const raw = target.trim();
      const models = await controller.listAvailableModels(false).catch(() => [controller.config.model]);
      const resolved = /^\d+$/.test(raw) && models[Number(raw) - 1] ? models[Number(raw) - 1]! : raw;
      await controller.submitInput(`/model ${resolved}`);
      broadcast({ type: "state_snapshot", state: buildStateSnapshot() });
      return `已切换模型为：${controller.config.model}`;
    },
    getEffort: () => controller.config.reasoningEffort || "medium",
    switchEffort: async (target: string) => {
      const val = target.trim().toLowerCase();
      if (!["none", "low", "medium", "high", "xhigh", "max"].includes(val)) {
        return `无效的推理强度「${target}」，可选值：none | low | medium | high | xhigh`;
      }
      await controller.submitInput(`/effort ${val}`);
      broadcast({ type: "state_snapshot", state: buildStateSnapshot() });
      return `已切换推理强度为：${controller.config.reasoningEffort}`;
    },
    getPermissionMode: () => controller.permissionGate.getMode(),
    switchPermissionMode: async (target: string) => {
      const val = target.trim();
      if (!["default", "auto-edit", "plan", "dontAsk", "bypass"].includes(val)) {
        return `无效的权限模式「${target}」，可选值：default | auto-edit | plan | bypass`;
      }
      await controller.submitInput(`/mode ${val}`);
      broadcast({ type: "state_snapshot", state: buildStateSnapshot() });
      return `已切换执行权限模式为：${controller.permissionGate.getMode()}`;
    },
    compactSession: async (focus?: string) => {
      if (controller.isRunning()) return "当前有任务正在运行，请等待完成或先发送 /stop 后再执行 /compact。";
      let notice = "";
      const unsub = controller.eventBus.subscribe((ev) => {
        if (ev.type === "system_notice" && ev.message) notice = ev.message;
      });
      try {
        await controller.submitInput(focus ? `/compact ${focus}` : "/compact");
        broadcast({ type: "state_snapshot", state: buildStateSnapshot(), forceHydrate: true });
        return notice || "上下文压缩完成。";
      } finally {
        unsub();
      }
    },
    getCostText: async () => {
      let notice = "";
      const unsub = controller.eventBus.subscribe((ev) => {
        if (ev.type === "system_notice" && ev.message) notice = ev.message;
      });
      try {
        await controller.submitInput("/cost");
        return notice || `当前模型：${controller.config.model}\n暂无用量统计。`;
      } finally {
        unsub();
      }
    },
    toggleTeamMode: async (arg?: string) => {
      const cur = controller.isAgentTeamEnabled();
      const next =
        arg && /^(on|true|1|开启|开)$/i.test(arg)
          ? true
          : arg && /^(off|false|0|关闭|关)$/i.test(arg)
            ? false
            : !cur;
      controller.setAgentTeamEnabled(next);
      broadcast({ type: "state_snapshot", state: buildStateSnapshot() });
      return next
        ? "已开启智能体团队并行协作模式（复杂项目任务将自动拆解并行子代理并独立验收）。"
        : "已关闭智能体团队模式（恢复默认单代理按需协作）。";
    },
  };
}
