import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ImageAttachment } from "../contracts/types.js";
import { buildFeishuApprovalCard } from "./feishuCardBuilder.js";
import {
  buildTelegramApprovalKeyboard,
  DEFAULT_IM_CONFIG,
  generateShortApprovalCode,
  getImConfigPath,
  ImChatMemory,
  ImMessageBuffer,
  maskSecret,
  parseImApprovalReply,
  type ImBotCallbacks,
  type ImBotConfig,
  type ImLogEntry,
  type ImOutboundAttachment,
  type ImStatusSnapshot,
} from "./imBotHelpers.js";
import { ImFeishuChannel } from "./imFeishuChannel.js";
import { ImTelegramChannel } from "./imTelegramChannel.js";
import { postDingTalkWebhook, postFeishuWebhook, postWeComWebhook } from "./imWebhookSender.js";

export {
  generateShortApprovalCode,
  ImMessageBuffer,
  parseImApprovalReply,
  type ImBotCallbacks,
  type ImBotConfig,
  type ImLogEntry,
  type ImStatusSnapshot,
};

/**
 * Multi-channel IM coordinator:
 * - Config persistence & secret masking
 * - Channel lifecycle delegation (Feishu WebSocket + Telegram long-polling)
 * - Shared slash command router, approval relay, and webhook broadcast
 */
export class ImBotManager {
  private config: ImBotConfig;
  private logs: ImLogEntry[] = [];
  private pendingRelayByCode = new Map<string, { callId: string; toolName: string; summary: string }>();
  private relayCodeByCallId = new Map<string, string>();
  private messageBuffer = new ImMessageBuffer(1200);
  private chatMemory = new ImChatMemory(24);
  private feishuChannel: ImFeishuChannel;
  private telegramChannel: ImTelegramChannel;

  constructor(private readonly callbacks: ImBotCallbacks) {
    this.config = this.loadConfig();
    this.feishuChannel = new ImFeishuChannel({
      getConfig: () => this.config.feishuApp,
      callbacks: this.callbacks,
      chatMemory: this.chatMemory,
      messageBuffer: this.messageBuffer,
      isFeishuAllowed: (chatId, openId) => this.isFeishuAllowed(chatId, openId),
      getPendingRelayEntry: (code) => this.pendingRelayByCode.get(code),
      tryHandleApprovalReply: (text, ch) => this.tryHandleApprovalReply(text, ch),
      handleCommonImCommand: (text, ch, reply, hint) => this.handleCommonImCommand(text, ch, reply, hint),
      pushLog: (ch, dir, s) => this.pushLog(ch, dir, s),
      markAutoStarted: () => {
        this.config.feishuApp.enabled = true;
        this.config.feishuApp.autoStart = true;
        this.saveConfig();
      },
    });
    this.telegramChannel = new ImTelegramChannel({
      getConfig: () => this.config.telegram,
      callbacks: this.callbacks,
      chatMemory: this.chatMemory,
      messageBuffer: this.messageBuffer,
      isChatAllowed: (chatId) => this.isChatAllowed(chatId),
      tryHandleApprovalReply: (text, ch) => this.tryHandleApprovalReply(text, ch),
      handleCommonImCommand: (text, ch, reply, hint) => this.handleCommonImCommand(text, ch, reply, hint),
      pushLog: (ch, dir, s) => this.pushLog(ch, dir, s),
      markAutoStarted: () => {
        this.config.telegram.enabled = true;
        this.config.telegram.autoStart = true;
        this.saveConfig();
      },
    });

    if (!process.env.VITEST) {
      if (this.config.telegram.enabled && this.config.telegram.autoStart && this.config.telegram.botToken) {
        void this.startTelegram().catch(() => {});
      }
      if (
        this.config.feishuApp.enabled &&
        this.config.feishuApp.autoStart &&
        this.config.feishuApp.appId &&
        this.config.feishuApp.appSecret
      ) {
        void this.startFeishuBot().catch(() => {});
      }
    }
  }

  private pushLog(channel: ImLogEntry["channel"], direction: ImLogEntry["direction"], summary: string): void {
    this.logs.unshift({
      time: Date.now(),
      channel,
      direction,
      summary: summary.slice(0, 260),
    });
    if (this.logs.length > 40) this.logs.length = 40;
  }

  private loadConfig(): ImBotConfig {
    try {
      const file = getImConfigPath();
      if (!fs.existsSync(file)) return structuredClone(DEFAULT_IM_CONFIG);
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<ImBotConfig>;
      return {
        telegram: { ...DEFAULT_IM_CONFIG.telegram, ...(raw.telegram ?? {}) },
        feishu: { ...DEFAULT_IM_CONFIG.feishu, ...(raw.feishu ?? {}) },
        feishuApp: { ...DEFAULT_IM_CONFIG.feishuApp, ...(raw.feishuApp ?? {}) },
        dingtalk: { ...DEFAULT_IM_CONFIG.dingtalk, ...(raw.dingtalk ?? {}) },
        wecom: { ...DEFAULT_IM_CONFIG.wecom, ...(raw.wecom ?? {}) },
        notifyOnTaskComplete:
          typeof raw.notifyOnTaskComplete === "boolean"
            ? raw.notifyOnTaskComplete
            : DEFAULT_IM_CONFIG.notifyOnTaskComplete,
      };
    } catch {
      return structuredClone(DEFAULT_IM_CONFIG);
    }
  }

  private saveConfig(): void {
    const file = getImConfigPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  getStatus(): ImStatusSnapshot {
    const safeConfig = structuredClone(this.config);
    if (safeConfig.telegram.botToken) safeConfig.telegram.botToken = maskSecret(safeConfig.telegram.botToken);
    if (safeConfig.feishu.secret) safeConfig.feishu.secret = maskSecret(safeConfig.feishu.secret);
    if (safeConfig.feishuApp.appSecret) safeConfig.feishuApp.appSecret = maskSecret(safeConfig.feishuApp.appSecret);
    if (safeConfig.dingtalk.secret) safeConfig.dingtalk.secret = maskSecret(safeConfig.dingtalk.secret);
    return {
      config: safeConfig,
      telegramRunning: this.telegramChannel.running,
      telegramBotUsername: this.telegramChannel.botUsername,
      telegramLastError: this.telegramChannel.lastError,
      feishuBotRunning: this.feishuChannel.running,
      feishuBotLastError: this.feishuChannel.lastError,
      logs: [...this.logs],
    };
  }

  private keepIfMasked(incoming: string | undefined, existing: string): string {
    if (incoming === undefined) return existing;
    const trimmed = incoming.trim();
    if (!trimmed) return "";
    if (trimmed.includes("...") || trimmed.includes("••••") || /^\*+$/.test(trimmed) || (existing && trimmed === maskSecret(existing))) {
      return existing;
    }
    return incoming;
  }

  async updateConfig(patch: Partial<ImBotConfig>): Promise<ImStatusSnapshot> {
    const prevTgCred = `${this.config.telegram.botToken}|${this.config.telegram.proxyUrl}`;
    const prevFsCred = `${this.config.feishuApp.appId}|${this.config.feishuApp.appSecret}|${this.config.feishuApp.domain}`;
    if (patch.telegram) {
      this.config.telegram = {
        ...this.config.telegram,
        ...patch.telegram,
        botToken: this.keepIfMasked(patch.telegram.botToken, this.config.telegram.botToken),
      };
    }
    if (patch.feishu) {
      this.config.feishu = {
        ...this.config.feishu,
        ...patch.feishu,
        secret: this.keepIfMasked(patch.feishu.secret, this.config.feishu.secret),
      };
    }
    if (patch.feishuApp) {
      this.config.feishuApp = {
        ...this.config.feishuApp,
        ...patch.feishuApp,
        appSecret: this.keepIfMasked(patch.feishuApp.appSecret, this.config.feishuApp.appSecret),
      };
    }
    if (patch.dingtalk) {
      this.config.dingtalk = {
        ...this.config.dingtalk,
        ...patch.dingtalk,
        secret: this.keepIfMasked(patch.dingtalk.secret, this.config.dingtalk.secret),
      };
    }
    if (patch.wecom) this.config.wecom = { ...this.config.wecom, ...patch.wecom };
    if (typeof patch.notifyOnTaskComplete === "boolean") this.config.notifyOnTaskComplete = patch.notifyOnTaskComplete;
    this.saveConfig();

    const tgCredChanged = `${this.config.telegram.botToken}|${this.config.telegram.proxyUrl}` !== prevTgCred;
    if (this.config.telegram.enabled && this.config.telegram.botToken) {
      if (!this.telegramChannel.running || tgCredChanged) await this.startTelegram().catch(() => {});
    } else if (!this.config.telegram.enabled && this.telegramChannel.running) this.stopTelegram();

    const fsCredChanged = `${this.config.feishuApp.appId}|${this.config.feishuApp.appSecret}|${this.config.feishuApp.domain}` !== prevFsCred;
    if (this.config.feishuApp.enabled && this.config.feishuApp.appId && this.config.feishuApp.appSecret) {
      if (!this.feishuChannel.running || fsCredChanged) await this.startFeishuBot().catch(() => {});
    } else if (!this.config.feishuApp.enabled && this.feishuChannel.running) this.stopFeishuBot();
    return this.getStatus();
  }

  startFeishuBot(): Promise<{ ok: boolean; error?: string }> {
    return this.feishuChannel.start();
  }

  stopFeishuBot(): void {
    this.feishuChannel.stop();
  }

  startTelegram(): Promise<{ ok: boolean; username?: string; error?: string }> {
    return this.telegramChannel.start();
  }

  stopTelegram(): void {
    this.telegramChannel.stop();
  }

  private isChatAllowed(chatId: string): boolean {
    const raw = this.config.telegram.allowedChatIds.trim();
    if (!raw) return false;
    const allowSet = new Set(raw.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean));
    return allowSet.has(chatId);
  }

  private isFeishuAllowed(chatId: string, openId: string): boolean {
    const raw = (this.config.feishuApp.allowedChatIds ?? "").trim();
    if (!raw) return false;
    const allowSet = new Set(raw.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean));
    return Boolean((chatId && allowSet.has(chatId)) || (openId && allowSet.has(openId)));
  }

  async handleCommonImCommand(
    text: string,
    channel: "telegram" | "feishu",
    sendReply: (msg: string) => Promise<void>,
    extraHint?: {
      chatId?: number;
      chatKey?: string;
      images?: ImageAttachment[];
      onBeforeAgent?: () => void;
      onAgentProgress?: (stage: string) => void;
      onAttachment?: (attachment: ImOutboundAttachment) => void;
    },
  ): Promise<boolean> {
    const relayRes = this.tryHandleApprovalReply(text, channel);
    if (relayRes.matched) { await sendReply(relayRes.reply); return true; }
    if (text === "/start" || text === "/help") {
      const idLine = extraHint?.chatId !== undefined ? `你的 Chat ID: ${extraHint.chatId}\n\n` : "";
      await sendReply(
        `DanCoder 远程助手已就绪（默认通用模式）。\n${idLine}可用指令：\n/model [模型名] - 查看或切换当前 AI 模型\n/effort [none|low|medium|high|xhigh] - 查看或切换思考强度\n/mode [default|auto-edit|plan|bypass] - 查看或切换执行权限模式\n/team [on|off] - 开关智能体团队并行协作模式\n/cost - 查看当前会话 Token、缓存命中率与费用\n/compact - 压缩当前会话上下文释放窗口\n/status - 查看当前运行模式、可用能力与模型状态\n/ws - 切换「通用模式（不绑项目）」或绑定本地项目（/ws 0 退回通用模式）\n/agent <任务> - 在已绑定的项目中运行完整工具链（支持远程审批、进度刷新与文件回传）\n/new（或 /reset）- 清空多轮记忆并开启新会话\n/stop - 中断当前任务\n直接发消息或图片即可多轮对话、生成图片、生成并回传文档/表格/代码文件、联网搜索及调用在线 MCP 工具（不触碰本机项目）。`,
      );
      return true;
    }
    if (text === "/status") { await sendReply(this.callbacks.getStatusText()); return true; }
    if (text === "/model" || text.startsWith("/model ")) {
      const target = text.slice(6).trim();
      if (!target) {
        if (this.callbacks.listModels) {
          const info = await this.callbacks.listModels();
          const lines = info.models.slice(0, 12).map((m, i) => `${i + 1}. ${m}${m === info.current ? " (当前)" : ""}`);
          await sendReply(`当前模型：${info.current}\n${lines.length ? `可用模型：\n${lines.join("\n")}\n` : ""}发送 /model <模型名> 即可切换。`);
        } else {
          await sendReply("当前未启用远程模型切换。");
        }
        return true;
      }
      if (!this.callbacks.switchModel) { await sendReply("当前未启用远程模型切换。"); return true; }
      const msg = await this.callbacks.switchModel(target);
      await sendReply(msg);
      this.pushLog(channel, "info", msg);
      return true;
    }
    if (text === "/effort" || text.startsWith("/effort ")) {
      const target = text.slice(7).trim();
      if (!target) {
        const cur = this.callbacks.getEffort ? this.callbacks.getEffort() : "medium";
        await sendReply(`当前推理强度：${cur}\n可选档位：none | low | medium | high | xhigh\n发送 /effort <档位> 切换。`);
        return true;
      }
      if (!this.callbacks.switchEffort) { await sendReply("当前未启用远程推理强度切换。"); return true; }
      const msg = await this.callbacks.switchEffort(target);
      await sendReply(msg);
      this.pushLog(channel, "info", msg);
      return true;
    }
    if (text === "/mode" || text.startsWith("/mode ")) {
      const target = text.slice(5).trim();
      if (!target) {
        const cur = this.callbacks.getPermissionMode ? this.callbacks.getPermissionMode() : "default";
        await sendReply(`当前权限模式：${cur}\n可选：default（询问）| auto-edit（自动编辑）| plan（计划）| bypass（跳过）\n发送 /mode <模式> 切换。`);
        return true;
      }
      if (!this.callbacks.switchPermissionMode) { await sendReply("当前未启用远程权限模式切换。"); return true; }
      const msg = await this.callbacks.switchPermissionMode(target);
      await sendReply(msg);
      this.pushLog(channel, "info", msg);
      return true;
    }
    if (text === "/cost") {
      const msg = this.callbacks.getCostText ? await this.callbacks.getCostText() : "当前未启用费用统计。";
      await sendReply(msg);
      return true;
    }
    if (text === "/compact" || text.startsWith("/compact ")) {
      if (!this.callbacks.compactSession) { await sendReply("当前未启用远程上下文压缩。"); return true; }
      const focus = text.slice(8).trim() || undefined;
      const msg = await this.callbacks.compactSession(focus);
      await sendReply(msg);
      this.pushLog(channel, "info", "已通过 IM 执行上下文压缩");
      return true;
    }
    if (text === "/team" || text.startsWith("/team ")) {
      if (!this.callbacks.toggleTeamMode) { await sendReply("当前未启用远程团队模式开关。"); return true; }
      const arg = text.slice(5).trim() || undefined;
      const msg = await this.callbacks.toggleTeamMode(arg);
      await sendReply(msg);
      this.pushLog(channel, "info", msg);
      return true;
    }
    if (text === "/ws" || text === "/projects") {
      await sendReply(this.callbacks.listWorkspacesText ? this.callbacks.listWorkspacesText() : "当前未启用多项目切换。");
      return true;
    }
    if (text.startsWith("/ws ") || text.startsWith("/projects ")) {
      const target = text.replace(/^\/(?:ws|projects)\s+/i, "").trim();
      if (!target) { await sendReply(this.callbacks.listWorkspacesText?.() ?? "用法: /ws <项目序号或名称>"); return true; }
      if (!this.callbacks.switchWorkspace) { await sendReply("当前未启用远程项目切换。"); return true; }
      const resMsg = await this.callbacks.switchWorkspace(target);
      await sendReply(resMsg);
      this.pushLog(channel, "info", resMsg);
      return true;
    }
    if (text === "/stop") { this.callbacks.interruptCurrent(); await sendReply("已发送中断信号。"); return true; }
    if (text === "/new" || text === "/clear" || text === "/reset") {
      if (extraHint?.chatKey) this.chatMemory.clear(extraHint.chatKey);
      const sid = await this.callbacks.startNewSession();
      await sendReply(`已清空多轮记忆并新建会话: ${sid}`);
      return true;
    }
    if (text === "/agent" || text.startsWith("/agent ")) {
      const task = text.slice(6).trim();
      if (!task) {
        await sendReply("用法: /agent <任务描述>（将在当前选定项目中运行完整工具链与权限审批中继，可先用 /ws 切换项目）");
        return true;
      }
      extraHint?.onBeforeAgent?.();
      const reply = this.callbacks.runAgentSessionPrompt
        ? await this.callbacks.runAgentSessionPrompt(task, {
            images: extraHint?.images,
            onProgress: extraHint?.onAgentProgress,
            onAttachment: extraHint?.onAttachment,
          })
        : await this.callbacks.runPromptAndGetReply(task, {
            images: extraHint?.images,
            onAttachment: extraHint?.onAttachment,
          });
      await sendReply(reply);
      this.pushLog(channel, "out", `已回复 Agent 任务 (${reply.length} 字)`);
      return true;
    }
    return false;
  }

  async sendFeishu(title: string, body: string): Promise<{ ok: boolean; error?: string }> {
    return postFeishuWebhook(this.config.feishu, title, body, (c, d, s) => this.pushLog(c, d, s));
  }

  async sendDingTalk(title: string, body: string): Promise<{ ok: boolean; error?: string }> {
    return postDingTalkWebhook(this.config.dingtalk, title, body, (c, d, s) => this.pushLog(c, d, s));
  }

  async sendWeCom(title: string, body: string): Promise<{ ok: boolean; error?: string }> {
    return postWeComWebhook(this.config.wecom, title, body, (c, d, s) => this.pushLog(c, d, s));
  }

  async testChannel(
    channel: "telegram" | "feishu" | "feishu-bot" | "dingtalk" | "wecom",
  ): Promise<{ ok: boolean; message?: string; error?: string }> {
    if (channel === "telegram") {
      const r = await this.startTelegram();
      return r.ok ? { ok: true, message: `Telegram Bot @${r.username} 已连接并启动监听` } : { ok: false, error: r.error };
    }
    if (channel === "feishu-bot") {
      const r = await this.startFeishuBot();
      return r.ok ? { ok: true, message: "飞书双向长连接机器人已连接并开始监听消息" } : { ok: false, error: r.error };
    }
    const title = "DanCoder 测试通知";
    const body = `连接成功！当前时间：${new Date().toLocaleString("zh-CN")}`;
    if (channel === "feishu") return this.sendFeishu(title, body);
    if (channel === "dingtalk") return this.sendDingTalk(title, body);
    return this.sendWeCom(title, body);
  }

  async broadcastTaskNotification(title: string, body: string): Promise<void> {
    if (!this.config.notifyOnTaskComplete) return;
    const tasks: Array<Promise<unknown>> = [];
    if (this.config.feishu.enabled && this.config.feishu.webhookUrl) tasks.push(this.sendFeishu(title, body));
    if (this.config.dingtalk.enabled && this.config.dingtalk.webhookUrl) tasks.push(this.sendDingTalk(title, body));
    if (this.config.wecom.enabled && this.config.wecom.webhookUrl) tasks.push(this.sendWeCom(title, body));
    if (this.telegramChannel.running && this.telegramChannel.activeChatId !== null) {
      tasks.push(this.telegramChannel.sendText(this.telegramChannel.activeChatId, `${title}\n${body}`));
    }
    if (this.feishuChannel.running && this.feishuChannel.activeChatId) {
      tasks.push(this.feishuChannel.sendChatText(this.feishuChannel.activeChatId, `${title}\n${body}`));
    }
    if (tasks.length > 0) await Promise.allSettled(tasks);
  }

  relayApprovalRequest(req: { callId: string; toolName: string; summary: string; riskLevel?: string }): string {
    const existing = this.relayCodeByCallId.get(req.callId);
    if (existing) return existing;

    let code = generateShortApprovalCode(req.callId);
    for (let salt = 1; this.pendingRelayByCode.has(code) && salt <= 10; salt++) {
      code = generateShortApprovalCode(`${req.callId}:${salt}`);
    }
    this.pendingRelayByCode.set(code, { callId: req.callId, toolName: req.toolName, summary: req.summary });
    this.relayCodeByCallId.set(req.callId, code);

    const riskTag = req.riskLevel ? ` [${req.riskLevel}]` : "";
    const promptText = `⚠️ DanCoder 权限审批请求${riskTag}\n工具: ${req.toolName}\n详情: ${req.summary.slice(0, 240)}\n\n回复 "yes ${code}" 允许，或 "no ${code}" 拒绝。`;

    if (this.telegramChannel.running && this.config.telegram.botToken) {
      const targets = this.telegramChannel.activeChatId !== null
        ? [String(this.telegramChannel.activeChatId)]
        : this.config.telegram.allowedChatIds.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
      const tgKb = buildTelegramApprovalKeyboard(code);
      for (const cid of new Set(targets)) void this.telegramChannel.sendText(cid, promptText, tgKb).catch(() => {});
    }
    if (this.feishuChannel.running && this.feishuChannel.hasApiClient()) {
      const targets = this.feishuChannel.activeChatId
        ? [this.feishuChannel.activeChatId]
        : (this.config.feishuApp.allowedChatIds ?? "").split(/[\s,;]+/).map((s) => s.trim()).filter((s) => s.startsWith("oc_"));
      const approvalCard = buildFeishuApprovalCard({ toolName: req.toolName, summary: req.summary, riskLevel: req.riskLevel, code });
      for (const cid of new Set(targets)) void this.feishuChannel.sendChatCard(cid, approvalCard, promptText).catch(() => {});
    }
    this.pushLog("system", "out", `已转发审批请求 ${req.toolName} (code=${code})`);
    return code;
  }

  clearRelayedApproval(callId: string): void {
    const code = this.relayCodeByCallId.get(callId);
    if (!code) return;
    this.relayCodeByCallId.delete(callId);
    this.pendingRelayByCode.delete(code);
  }

  tryHandleApprovalReply(
    text: string,
    channel: "telegram" | "feishu",
  ): { matched: true; reply: string } | { matched: false } {
    const parsed = parseImApprovalReply(text);
    if (!parsed) return { matched: false };
    const entry = this.pendingRelayByCode.get(parsed.code);
    if (!entry) return { matched: true, reply: `审批码 "${parsed.code}" 不存在或已被其他终端处理。` };
    this.clearRelayedApproval(entry.callId);
    const claimed = this.callbacks.resolvePendingApproval?.(entry.callId, parsed.behavior) ?? false;
    if (!claimed) return { matched: true, reply: `审批 [${entry.toolName}] (${parsed.code}) 已被其他终端处理。` };
    const actionLabel = parsed.behavior === "allow" ? "已允许" : "已拒绝";
    this.pushLog(channel, "in", `远程审批 ${actionLabel}: ${entry.toolName} (${parsed.code})`);
    return { matched: true, reply: `✅ ${actionLabel}工具调用: ${entry.toolName} (${parsed.code})` };
  }

  dispose(): void {
    this.stopTelegram();
    this.stopFeishuBot();
    this.messageBuffer.clear();
    this.chatMemory.clearAll();
    this.pendingRelayByCode.clear();
    this.relayCodeByCallId.clear();
  }
}
