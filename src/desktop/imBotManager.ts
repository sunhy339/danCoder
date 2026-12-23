import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ImageAttachment } from "../contracts/types.js";
import { proxyFetch } from "../core/proxyFetch.js";
import {
  buildFeishuApprovalCard,
  buildFeishuCard,
  buildFeishuHelpCard,
  buildFeishuProgressCard,
  buildFeishuReplyCardForCommand,
  buildFeishuStatusCard,
  buildFeishuWorkspacesCard,
  type FeishuInteractiveCard,
} from "./feishuCardBuilder.js";
import {
  bufferOrStreamToImageAttachment,
  buildTelegramApprovalKeyboard,
  buildTelegramWorkspacesKeyboard,
  DEFAULT_IM_CONFIG,
  generateShortApprovalCode,
  getImConfigPath,
  ImChatMemory,
  ImMessageBuffer,
  maskSecret,
  parseImApprovalReply,
  shouldHandleImGroupMessage,
  type ImBotCallbacks,
  type ImBotConfig,
  type ImLogEntry,
  type ImStatusSnapshot,
} from "./imBotHelpers.js";

import {
  postDingTalkWebhook,
  postFeishuWebhook,
  postWeComWebhook,
} from "./imWebhookSender.js";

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
 * Multi-channel IM integration manager:
 * - Telegram Bot (native long-polling via getUpdates, supports custom HTTP proxy)
 * - Feishu / DingTalk / WeCom Webhook push notifications (with HMAC signing)
 */
export class ImBotManager {
  private config: ImBotConfig;
  private telegramRunning = false;
  private telegramBotUsername: string | null = null;
  private telegramLastError: string | null = null;
  private telegramAbort: AbortController | null = null;
  private telegramPollGen = 0;
  private telegramOffset = 0;
  private feishuBotRunning = false;
  private feishuBotLastError: string | null = null;
  private feishuWsClient: { close?: (params?: { force?: boolean }) => void } | null = null;
  private feishuApiClient: { im: { v1: { message: { create: (args: { params: { receive_id_type: "chat_id" }; data: { receive_id: string; msg_type: "text" | "interactive"; content: string } }) => Promise<unknown> } } } } | null = null;
  private activeFeishuChatId: string | null = null;
  private feishuSeenMsgIds = new Set<string>();
  private logs: ImLogEntry[] = [];
  private activeTelegramChatId: number | null = null;
  private pendingRelayByCode = new Map<string, { callId: string; toolName: string; summary: string }>();
  private relayCodeByCallId = new Map<string, string>();
  private messageBuffer = new ImMessageBuffer(1200);
  private chatMemory = new ImChatMemory(24);

  constructor(private readonly callbacks: ImBotCallbacks) {
    this.config = this.loadConfig();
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
      telegramRunning: this.telegramRunning,
      telegramBotUsername: this.telegramBotUsername,
      telegramLastError: this.telegramLastError,
      feishuBotRunning: this.feishuBotRunning,
      feishuBotLastError: this.feishuBotLastError,
      logs: [...this.logs],
    };
  }

  private keepIfMasked(incoming: string | undefined, existing: string): string {
    if (incoming === undefined) return existing;
    const trimmed = incoming.trim();
    if (!trimmed) return "";
    if (trimmed.includes("...") || trimmed.includes("••••") || /^\*+$/.test(trimmed) || (existing && trimmed === maskSecret(existing))) return existing;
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
    if (patch.wecom) {
      this.config.wecom = { ...this.config.wecom, ...patch.wecom };
    }
    if (typeof patch.notifyOnTaskComplete === "boolean") {
      this.config.notifyOnTaskComplete = patch.notifyOnTaskComplete;
    }
    this.saveConfig();

    const tgCredChanged = `${this.config.telegram.botToken}|${this.config.telegram.proxyUrl}` !== prevTgCred;
    if (this.config.telegram.enabled && this.config.telegram.botToken) {
      if (!this.telegramRunning || tgCredChanged) await this.startTelegram().catch(() => {});
    } else if (!this.config.telegram.enabled && this.telegramRunning) this.stopTelegram();
    const fsCredChanged = `${this.config.feishuApp.appId}|${this.config.feishuApp.appSecret}|${this.config.feishuApp.domain}` !== prevFsCred;
    if (this.config.feishuApp.enabled && this.config.feishuApp.appId && this.config.feishuApp.appSecret) {
      if (!this.feishuBotRunning || fsCredChanged) await this.startFeishuBot().catch(() => {});
    } else if (!this.config.feishuApp.enabled && this.feishuBotRunning) this.stopFeishuBot();
    return this.getStatus();
  }

  async startFeishuBot(): Promise<{ ok: boolean; error?: string }> {
    const appId = this.config.feishuApp.appId.trim();
    const appSecret = this.config.feishuApp.appSecret.trim();
    if (!appId || !appSecret) {
      this.feishuBotLastError = "请先填写飞书 App ID 和 App Secret";
      return { ok: false, error: this.feishuBotLastError };
    }
    this.stopFeishuBot();
    try {
      // Quick credential verification before opening WebSocket long connection
      const apiHost =
        this.config.feishuApp.domain === "lark"
          ? "https://open.larksuite.com"
          : "https://open.feishu.cn";
      const tokenRes = await proxyFetch(`${apiHost}/open-apis/auth/v3/tenant_access_token/internal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
        signal: AbortSignal.timeout(8000),
      });
      const tokenJson = (await tokenRes.json().catch(() => ({}))) as { code?: number; msg?: string };
      if (!tokenRes.ok || tokenJson.code !== 0) {
        this.feishuBotLastError = tokenJson.msg || `飞书凭据校验失败 (HTTP ${tokenRes.status})`;
        this.pushLog("feishu", "error", `长连接校验失败: ${this.feishuBotLastError}`);
        return { ok: false, error: this.feishuBotLastError };
      }

      const lark = await import("@larksuiteoapi/node-sdk");
      const domain = this.config.feishuApp.domain === "lark" ? lark.Domain.Lark : lark.Domain.Feishu;
      const client = new lark.Client({ appId, appSecret, domain });
      const wsClient = new lark.WSClient({
        appId,
        appSecret,
        domain,
        loggerLevel: lark.LoggerLevel.error,
      });

      const replyText = async (messageId: string, text: string) => {
        const clean = text.trim() || "(空回复)";
        for (let i = 0; i < clean.length; i += 3500) {
          await client.im.v1.message.reply({
            path: { message_id: messageId },
            data: { msg_type: "text", content: JSON.stringify({ text: clean.slice(i, i + 3500) }) },
          });
        }
      };

      const replyCard = async (messageId: string, card: FeishuInteractiveCard, fallbackText: string): Promise<string | null> => {
        try {
          const resp = (await client.im.v1.message.reply({
            path: { message_id: messageId },
            data: { msg_type: "interactive", content: JSON.stringify(card) },
          })) as { data?: { message_id?: string } };
          return resp?.data?.message_id ?? null;
        } catch {
          await replyText(messageId, fallbackText);
          return null;
        }
      };

      const patchCard = async (cardMessageId: string | null, card: FeishuInteractiveCard): Promise<void> => {
        if (!cardMessageId) return;
        try {
          await client.im.v1.message.patch({
            path: { message_id: cardMessageId },
            data: { content: JSON.stringify(card) },
          });
        } catch {
          // ignore transient rate limits
        }
      };

      const dispatcher = new lark.EventDispatcher({}).register({
        "card.action.trigger": async (data: {
          operator?: { open_id?: string };
          context?: { open_chat_id?: string };
          action?: { value?: Record<string, string> };
        }) => {
          const openId = data?.operator?.open_id || "";
          const chatId = data?.context?.open_chat_id || "";
          const val = data?.action?.value ?? {};
          if (!this.isFeishuAllowed(chatId, openId)) {
            return { toast: { type: "error", content: "未授权操作" } };
          }
          if (chatId) this.activeFeishuChatId = chatId;
          const chatKey = `feishu:${chatId || openId}`;
          if (val.kind === "approval" && val.code && (val.behavior === "allow" || val.behavior === "deny")) {
            const entry = this.pendingRelayByCode.get(val.code);
            const res = this.tryHandleApprovalReply(`${val.behavior === "allow" ? "yes" : "no"} ${val.code}`, "feishu");
            const card = entry
              ? buildFeishuApprovalCard({ toolName: entry.toolName, summary: entry.summary, code: val.code, resolved: val.behavior })
              : buildFeishuCard({ title: "权限审批", markdown: res.matched ? res.reply : "审批已处理", template: "grey" });
            return { toast: { type: "success", content: res.matched ? res.reply : "已处理" }, card: { type: "raw", data: card } };
          }
          if (val.kind === "switch_ws" && val.target && this.callbacks.switchWorkspace) {
            const msg = await this.callbacks.switchWorkspace(val.target);
            const wsCard = buildFeishuWorkspacesCard(this.callbacks.listWorkspacesText?.() ?? msg, this.callbacks.listWorkspaces?.());
            return { toast: { type: "success", content: msg.slice(0, 60) }, card: { type: "raw", data: wsCard } };
          }
          if (val.kind === "cmd" && val.cmd) {
            if (val.cmd === "/status") return { card: { type: "raw", data: buildFeishuStatusCard(this.callbacks.getStatusText()) } };
            if (val.cmd === "/ws") return { card: { type: "raw", data: buildFeishuWorkspacesCard(this.callbacks.listWorkspacesText?.() ?? "", this.callbacks.listWorkspaces?.()) } };
            if (val.cmd === "/help") return { card: { type: "raw", data: buildFeishuHelpCard() } };
            if (val.cmd === "/new") {
              this.chatMemory.clear(chatKey);
              const sid = await this.callbacks.startNewSession();
              return { toast: { type: "success", content: "已清空多轮记忆并新建会话" }, card: { type: "raw", data: buildFeishuCard({ title: "已开启新会话", markdown: `会话 ID：\`${sid}\`\n多轮上下文记忆已重置。`, template: "grey" }) } };
            }
          }
          return { toast: { type: "info", content: "已收到交互" } };
        },
        "im.message.receive_v1": async (data: {
          message?: { message_id?: string; chat_id?: string; chat_type?: string; message_type?: string; content?: string; mentions?: Array<{ key?: string }> };
          sender?: { sender_id?: { open_id?: string } };
        }) => {
          const msg = data?.message;
          const msgId = msg?.message_id;
          const chatId = msg?.chat_id || "";
          const openId = data?.sender?.sender_id?.open_id || "";
          if (!msgId || this.feishuSeenMsgIds.has(msgId)) return;
          this.feishuSeenMsgIds.add(msgId);
          if (this.feishuSeenMsgIds.size > 200) {
            const first = this.feishuSeenMsgIds.values().next().value;
            if (first) this.feishuSeenMsgIds.delete(first);
          }
          if (!msg.content || (msg.message_type !== "text" && msg.message_type !== "image")) return;
          let text = "";
          let imageKey = "";
          try {
            const parsed = JSON.parse(msg.content) as { text?: string; image_key?: string };
            if (msg.message_type === "image") {
              imageKey = String(parsed.image_key ?? "").trim();
              text = "请分析这张图片的内容，并指出关键信息或问题。";
            } else {
              text = String(parsed.text ?? "").replace(/@_user_\d+\s*/g, "").trim();
            }
          } catch {
            return;
          }
          if (!text && !imageKey) return;
          if (!shouldHandleImGroupMessage({ isGroup: msg.chat_type === "group", text, mentionedBot: Boolean(msg.mentions?.length) })) return;
          this.pushLog("feishu", "in", imageKey ? `[图片] ${text}` : text);

          if (!this.isFeishuAllowed(chatId, openId)) {
            void replyText(
              msgId,
              `未授权的飞书会话，已按安全策略拒绝执行。\n请在 DanCoder 设置 → IM 接入 → 飞书白名单中填入以下 ID 之一：\nchat_id: ${chatId || "(未知)"}\nopen_id: ${openId || "(未知)"}`,
            ).catch(() => {});
            this.pushLog("feishu", "info", `已拦截未授权飞书消息 (chat=${chatId}, open=${openId})`);
            return;
          }
          if (chatId) this.activeFeishuChatId = chatId;
          const chatKey = `feishu:${chatId || openId || msgId}`;

          void (async () => {
            try {
              let images: ImageAttachment[] | undefined;
              if (imageKey) {
                const rawRes = await client.im.v1.messageResource.get({ path: { message_id: msgId, file_key: imageKey }, params: { type: "image" } }).catch(() => null);
                const att = await bufferOrStreamToImageAttachment(rawRes, `feishu-${imageKey}.png`);
                if (att) images = [att];
              }
              const isAgentCmd = text.startsWith("/agent ");
              const startedAt = Date.now();
              let progressId: string | null = null;
              let lastPatchAt = 0;
              const pushProgress = (stage: string, partial?: string) => {
                const now = Date.now();
                if (!progressId || now - lastPatchAt < 1400) return;
                lastPatchAt = now;
                void patchCard(progressId, buildFeishuProgressCard({ stage, partial, elapsedSec: Math.round((now - startedAt) / 1000), isAgent: isAgentCmd }));
              };
              const sendFinal = async (reply: string, cmdForCard: string) => {
                if (reply.length <= 3200) {
                  const card = buildFeishuReplyCardForCommand(cmdForCard, reply, this.callbacks.listWorkspaces?.());
                  if (progressId) await patchCard(progressId, card);
                  else await replyCard(msgId, card, reply);
                } else {
                  if (progressId) await patchCard(progressId, buildFeishuCard({ title: "DanCoder", markdown: `${reply.slice(0, 3100)}\n\n…（完整内容见下方补充消息）`, template: "wathet" }));
                  await replyText(msgId, reply);
                }
              };

              if (isAgentCmd) {
                progressId = await replyCard(msgId, buildFeishuProgressCard({ stage: "已接收任务，正在启动执行...", isAgent: true }), "⏳ 正在执行任务...");
              }
              const handled = await this.handleCommonImCommand(text, "feishu", (reply) => sendFinal(reply, text), {
                chatKey,
                images,
                onAgentProgress: (stage) => pushProgress(stage),
              });
              if (handled) return;

              const runChatTurn = async (promptText: string) => {
                try {
                  progressId = await replyCard(msgId, buildFeishuProgressCard({ stage: images ? "正在解析图片并思考..." : "正在思考..." }), "⏳ 正在思考...");
                  const history = this.chatMemory.getHistory(chatKey);
                  const reply = await this.callbacks.runPromptAndGetReply(promptText, {
                    history,
                    images,
                    onProgress: (stage) => pushProgress(stage),
                    onTextDelta: (acc) => pushProgress("正在生成回复...", acc),
                  });
                  this.chatMemory.recordTurn(chatKey, promptText, reply);
                  await sendFinal(reply, "");
                  this.pushLog("feishu", "out", `已回复飞书消息 (${reply.length} 字)`);
                } catch (err) {
                  const errMsg = (err as Error).message || String(err);
                  this.pushLog("feishu", "error", `回复失败: ${errMsg}`);
                  const errCard = buildFeishuCard({ title: "执行失败", markdown: errMsg, template: "red" });
                  if (progressId) await patchCard(progressId, errCard);
                  else await replyText(msgId, `执行失败: ${errMsg}`).catch(() => {});
                }
              };
              if (images) await runChatTurn(text);
              else this.messageBuffer.push(chatKey, text, (merged) => { void runChatTurn(merged); });
            } catch (err) {
              const errMsg = (err as Error).message || String(err);
              this.pushLog("feishu", "error", `回复失败: ${errMsg}`);
              await replyText(msgId, `执行失败: ${errMsg}`).catch(() => {});
            }
          })();
        },
      });

      Promise.resolve(wsClient.start({ eventDispatcher: dispatcher })).catch((err: unknown) => {
        if (this.feishuWsClient === (wsClient as unknown)) {
          this.feishuBotRunning = false;
          this.feishuWsClient = null;
          this.feishuApiClient = null;
          this.feishuBotLastError = (err as Error)?.message || String(err);
          this.pushLog("feishu", "error", `长连接异常中断: ${this.feishuBotLastError}`);
        }
      });
      this.feishuWsClient = wsClient as unknown as { close?: (params?: { force?: boolean }) => void };
      this.feishuApiClient = client as unknown as typeof this.feishuApiClient;
      this.feishuBotRunning = true;
      this.feishuBotLastError = null;
      this.config.feishuApp.enabled = true;
      this.config.feishuApp.autoStart = true;
      this.saveConfig();
      this.pushLog("feishu", "info", `飞书双向长连接已启动 (${maskSecret(appId)})`);
      return { ok: true };
    } catch (err) {
      this.feishuBotLastError = (err as Error).message || String(err);
      this.pushLog("feishu", "error", `长连接启动失败: ${this.feishuBotLastError}`);
      return { ok: false, error: this.feishuBotLastError };
    }
  }

  stopFeishuBot(): void {
    this.feishuBotRunning = false;
    this.feishuApiClient = null;
    this.activeFeishuChatId = null;
    if (this.feishuWsClient) {
      try { this.feishuWsClient.close?.({ force: true }); } catch { /* ignore */ }
      this.feishuWsClient = null;
    }
  }

  private getTelegramProxy() {
    const url = this.config.telegram.proxyUrl.trim();
    return url ? { proxyMode: "custom" as const, proxyUrl: url } : { proxyMode: "system" as const };
  }

  private async tgCall<T = unknown>(
    method: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs = 15_000,
  ): Promise<{ ok: boolean; result?: T; description?: string }> {
    const token = this.config.telegram.botToken.trim();
    const url = `https://api.telegram.org/bot${token}/${method}`;
    const timeoutSig = AbortSignal.timeout(timeoutMs);
    const effectiveSignal = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
    const res = await proxyFetch(
      url,
      {
        method: body ? "POST" : "GET",
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: effectiveSignal,
      },
      this.getTelegramProxy(),
    );
    return (await res.json()) as { ok: boolean; result?: T; description?: string };
  }

  async startTelegram(): Promise<{ ok: boolean; username?: string; error?: string }> {
    const token = this.config.telegram.botToken.trim();
    if (!token) {
      this.telegramLastError = "请先填写 Telegram Bot Token";
      return { ok: false, error: this.telegramLastError };
    }
    this.stopTelegram();
    try {
      const me = await this.tgCall<{ username?: string; first_name?: string }>("getMe");
      if (!me.ok || !me.result) {
        this.telegramLastError = me.description || "Bot Token 校验失败";
        this.pushLog("telegram", "error", `连接失败: ${this.telegramLastError}`);
        return { ok: false, error: this.telegramLastError };
      }
      this.telegramBotUsername = me.result.username || me.result.first_name || "bot";
      this.telegramLastError = null;
      this.telegramRunning = true;
      const pollGen = ++this.telegramPollGen;
      this.config.telegram.enabled = true;
      this.config.telegram.autoStart = true;
      this.saveConfig();
      this.pushLog("telegram", "info", `已连接 @${this.telegramBotUsername} (${maskSecret(token)})`);
      void this.pollTelegramLoop(pollGen);
      return { ok: true, username: this.telegramBotUsername };
    } catch (err) {
      this.telegramLastError = (err as Error).message;
      this.pushLog("telegram", "error", `连接异常: ${this.telegramLastError}`);
      return { ok: false, error: this.telegramLastError };
    }
  }

  stopTelegram(): void {
    this.telegramRunning = false;
    this.telegramPollGen++;
    if (this.telegramAbort) {
      try {
        this.telegramAbort.abort();
      } catch {
        // ignore
      }
      this.telegramAbort = null;
    }
  }

  private isChatAllowed(chatId: string): boolean {
    const raw = this.config.telegram.allowedChatIds.trim();
    if (!raw) return false;
    const allowSet = new Set(
      raw
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    );
    return allowSet.has(chatId);
  }

  private isFeishuAllowed(chatId: string, openId: string): boolean {
    const raw = (this.config.feishuApp.allowedChatIds ?? "").trim();
    if (!raw) return false;
    const allowSet = new Set(
      raw
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    );
    return Boolean((chatId && allowSet.has(chatId)) || (openId && allowSet.has(openId)));
  }

  private async sendFeishuChatCard(chatId: string, card: FeishuInteractiveCard, fallbackText: string): Promise<void> {
    if (!this.feishuApiClient || !chatId) return;
    try {
      await this.feishuApiClient.im.v1.message.create({
        params: { receive_id_type: "chat_id" },
        data: { receive_id: chatId, msg_type: "interactive", content: JSON.stringify(card) },
      });
    } catch {
      await this.sendFeishuChatText(chatId, fallbackText);
    }
  }

  private async sendFeishuChatText(chatId: string, text: string): Promise<void> {
    if (!this.feishuApiClient || !chatId) return;
    const clean = text.trim() || "(空回复)";
    await this.feishuApiClient.im.v1.message.create({
      params: { receive_id_type: "chat_id" },
      data: {
        receive_id: chatId,
        msg_type: "text",
        content: JSON.stringify({ text: clean.slice(0, 3500) }),
      },
    });
  }

  private async sendTelegramText(
    chatId: string | number,
    text: string,
    replyMarkup?: Record<string, unknown>,
  ): Promise<number | null> {
    const chunks: string[] = [];
    const clean = text.trim() || "(空回复)";
    for (let i = 0; i < clean.length; i += 3800) {
      chunks.push(clean.slice(i, i + 3800));
    }
    let firstMsgId: number | null = null;
    for (let i = 0; i < chunks.length; i++) {
      const r = await this.tgCall<{ message_id?: number }>("sendMessage", {
        chat_id: chatId,
        text: chunks[i],
        ...(i === chunks.length - 1 && replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
      if (firstMsgId === null && r.result?.message_id) firstMsgId = r.result.message_id;
    }
    return firstMsgId;
  }

  private async editTelegramText(chatId: string | number, messageId: number | null, text: string): Promise<void> {
    if (!messageId) return;
    await this.tgCall("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text: (text.trim() || "(空回复)").slice(0, 3900),
    }).catch(() => {});
  }

  private async downloadTelegramPhoto(fileId: string): Promise<ImageAttachment | null> {
    const fileRes = await this.tgCall<{ file_path?: string }>("getFile", { file_id: fileId });
    const filePath = fileRes.result?.file_path;
    if (!filePath) return null;
    const token = this.config.telegram.botToken.trim();
    const res = await proxyFetch(
      `https://api.telegram.org/file/bot${token}/${filePath}`,
      { signal: AbortSignal.timeout(15_000) },
      this.getTelegramProxy(),
    );
    if (!res.ok) return null;
    return bufferOrStreamToImageAttachment(await res.arrayBuffer(), `tg-${fileId}.jpg`, "image/jpeg");
  }

  private async pollTelegramLoop(pollGen: number): Promise<void> {
    while (this.telegramRunning && this.telegramPollGen === pollGen) {
      const ac = new AbortController();
      this.telegramAbort = ac;
      try {
        const res = await this.tgCall<
          Array<{
            update_id: number;
            callback_query?: { id: string; data?: string; message?: { message_id: number; chat?: { id: number } } };
            message?: {
              chat?: { id: number; type?: string };
              text?: string;
              caption?: string;
              photo?: Array<{ file_id: string }>;
              reply_to_message?: { from?: { username?: string } };
              from?: { username?: string };
            };
          }>
        >(
          "getUpdates",
          { offset: this.telegramOffset, timeout: 25, allowed_updates: ["message", "callback_query"] },
          ac.signal,
          40_000,
        );
        if (!this.telegramRunning || this.telegramPollGen !== pollGen) break;
        if (!res.ok) {
          this.telegramLastError = res.description || "getUpdates 返回错误";
          await new Promise((r) => setTimeout(r, 4000));
          continue;
        }
        this.telegramLastError = null;
        for (const upd of res.result ?? []) {
          this.telegramOffset = Math.max(this.telegramOffset, upd.update_id + 1);
          if (upd.callback_query) {
            void this.handleTelegramCallback(upd.callback_query);
            continue;
          }
          const msg = upd.message;
          const chatId = msg?.chat?.id;
          const photo = msg?.photo?.[msg.photo.length - 1];
          const rawText = (msg?.text ?? msg?.caption ?? "").trim();
          const text = rawText || (photo ? "请分析这张图片的内容，并指出关键信息或问题。" : "");
          if (!chatId || !text) continue;
          const isGroup = msg?.chat?.type === "group" || msg?.chat?.type === "supergroup";
          const botTag = this.telegramBotUsername ? `@${this.telegramBotUsername.toLowerCase()}` : "";
          const mentionedBot = Boolean(botTag && rawText.toLowerCase().includes(botTag));
          const isReplyToBot = Boolean(
            this.telegramBotUsername &&
            msg?.reply_to_message?.from?.username?.toLowerCase() === this.telegramBotUsername.toLowerCase(),
          );
          if (!shouldHandleImGroupMessage({ isGroup, text, mentionedBot, isReplyToBot })) continue;
          const cleanText = botTag ? text.replace(new RegExp(`@${this.telegramBotUsername}\\b`, "gi"), "").trim() : text;
          if (!this.isChatAllowed(String(chatId))) {
            this.pushLog("telegram", "info", `已拦截未授权 Chat ID: ${chatId}`);
            await this.sendTelegramText(chatId, `未授权的 Chat ID (${chatId})，请在 DanCoder 设置 → IM 接入中将其加入白名单。`);
            continue;
          }
          this.pushLog("telegram", "in", `[${chatId}] ${photo ? "[图片] " : ""}${cleanText}`);
          void this.handleTelegramMessage(chatId, cleanText, photo?.file_id);
        }
      } catch (err) {
        if (!this.telegramRunning) break;
        const msg = (err as Error).message || String(err);
        if (!/abort/i.test(msg)) {
          this.telegramLastError = msg;
          this.pushLog("telegram", "error", `轮询异常: ${msg}`);
        }
        await new Promise((r) => setTimeout(r, 3500));
      }
    }
  }

  private async handleTelegramCallback(cb: { id: string; data?: string; message?: { message_id: number; chat?: { id: number } } }): Promise<void> {
    const chatId = cb.message?.chat?.id;
    const msgId = cb.message?.message_id ?? null;
    if (!chatId || !this.isChatAllowed(String(chatId))) {
      await this.tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "未授权操作" }).catch(() => {});
      return;
    }
    const data = cb.data ?? "";
    if (data.startsWith("approval:")) {
      const [, behavior, code] = data.split(":");
      const res = this.tryHandleApprovalReply(`${behavior === "allow" ? "yes" : "no"} ${code}`, "telegram");
      const msg = res.matched ? res.reply : "审批已处理";
      await this.tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: msg.slice(0, 120) }).catch(() => {});
      await this.editTelegramText(chatId, msgId, msg);
      return;
    }
    if (data.startsWith("ws:") && this.callbacks.switchWorkspace) {
      const target = data.slice(3);
      const msg = await this.callbacks.switchWorkspace(target);
      await this.tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: msg.slice(0, 120) }).catch(() => {});
      await this.editTelegramText(chatId, msgId, msg);
      return;
    }
    await this.tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "已收到" }).catch(() => {});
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
    },
  ): Promise<boolean> {
    const relayRes = this.tryHandleApprovalReply(text, channel);
    if (relayRes.matched) { await sendReply(relayRes.reply); return true; }
    if (text === "/start" || text === "/help") {
      const idLine = extraHint?.chatId !== undefined ? `你的 Chat ID: ${extraHint.chatId}\n\n` : "";
      await sendReply(`DanCoder 远程助手已就绪（默认通用模式）。\n${idLine}可用指令：\n/status - 查看当前运行模式、可用能力与模型状态\n/ws - 切换「通用模式（不绑项目）」或绑定本地项目（/ws 0 退回通用模式）\n/agent <任务> - 在已绑定的项目中运行完整工具链（支持远程审批与进度刷新）\n/new - 清空多轮记忆并开启新会话\n/stop - 中断当前任务\n直接发消息或图片即可多轮对话、联网搜索/抓取及调用在线 MCP 工具（不触碰本机文件）。`);
      return true;
    }
    if (text === "/status") { await sendReply(this.callbacks.getStatusText()); return true; }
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
    if (text === "/new" || text === "/clear") {
      if (extraHint?.chatKey) this.chatMemory.clear(extraHint.chatKey);
      const sid = await this.callbacks.startNewSession();
      await sendReply(`已清空多轮记忆并新建会话: ${sid}`);
      return true;
    }
    if (text === "/agent" || text.startsWith("/agent ")) {
      const task = text.slice(6).trim();
      if (!task) { await sendReply("用法: /agent <任务描述>（将在当前选定项目中运行完整工具链与权限审批中继，可先用 /ws 切换项目）"); return true; }
      extraHint?.onBeforeAgent?.();
      const reply = this.callbacks.runAgentSessionPrompt
        ? await this.callbacks.runAgentSessionPrompt(task, { images: extraHint?.images, onProgress: extraHint?.onAgentProgress })
        : await this.callbacks.runPromptAndGetReply(task, { images: extraHint?.images });
      await sendReply(reply);
      this.pushLog(channel, "out", `已回复 Agent 任务 (${reply.length} 字)`);
      return true;
    }
    return false;
  }

  private async handleTelegramMessage(chatId: number, text: string, photoFileId?: string): Promise<void> {
    this.activeTelegramChatId = chatId;
    const chatKey = `tg:${chatId}`;
    try {
      const images = photoFileId ? await this.downloadTelegramPhoto(photoFileId).then((a) => (a ? [a] : undefined)) : undefined;
      let progressMsgId: number | null = null;
      let lastEditAt = 0;
      const pushTgProgress = (stage: string, partial?: string) => {
        const now = Date.now();
        if (!progressMsgId || now - lastEditAt < 1500) return;
        lastEditAt = now;
        const body = partial?.trim() ? `${partial.trim().slice(-3200)}\n\n⏳ ${stage}` : `⏳ ${stage}`;
        void this.editTelegramText(chatId, progressMsgId, body);
      };
      if (text.startsWith("/agent ")) {
        progressMsgId = await this.sendTelegramText(chatId, "⏳ 已接收任务，正在执行...");
      }
      const handled = await this.handleCommonImCommand(
        text,
        "telegram",
        async (reply) => {
          if (text === "/ws" || text === "/projects") {
            const ws = this.callbacks.listWorkspaces?.();
            await this.sendTelegramText(chatId, reply, ws && ws.length > 0 ? buildTelegramWorkspacesKeyboard(ws) : undefined);
          } else if (progressMsgId && reply.length <= 3800) {
            await this.editTelegramText(chatId, progressMsgId, reply);
          } else {
            await this.sendTelegramText(chatId, reply);
          }
        },
        {
          chatId,
          chatKey,
          images,
          onBeforeAgent: () => { void this.tgCall("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {}); },
          onAgentProgress: (stage) => pushTgProgress(stage),
        },
      );
      if (handled) return;

      const runTgChat = async (promptText: string) => {
        try {
          void this.tgCall("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
          progressMsgId = await this.sendTelegramText(chatId, images ? "⏳ 正在解析图片并思考..." : "⏳ 正在思考...");
          const history = this.chatMemory.getHistory(chatKey);
          const reply = await this.callbacks.runPromptAndGetReply(promptText, {
            history,
            images,
            onProgress: (stage) => pushTgProgress(stage),
            onTextDelta: (acc) => pushTgProgress("正在生成回复...", acc),
          });
          this.chatMemory.recordTurn(chatKey, promptText, reply);
          if (progressMsgId && reply.length <= 3800) await this.editTelegramText(chatId, progressMsgId, reply);
          else await this.sendTelegramText(chatId, reply);
          this.pushLog("telegram", "out", `[${chatId}] 已回复 (${reply.length} 字)`);
        } catch (err) {
          const msg = (err as Error).message || String(err);
          this.pushLog("telegram", "error", `处理失败: ${msg}`);
          if (progressMsgId) await this.editTelegramText(chatId, progressMsgId, `执行失败: ${msg}`);
          else await this.sendTelegramText(chatId, `执行失败: ${msg}`).catch(() => {});
        }
      };
      if (images) await runTgChat(text);
      else this.messageBuffer.push(chatKey, text, (merged) => { void runTgChat(merged); });
    } catch (err) {
      const msg = (err as Error).message || String(err);
      this.pushLog("telegram", "error", `处理失败: ${msg}`);
      await this.sendTelegramText(chatId, `执行失败: ${msg}`).catch(() => {});
    }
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
    if (this.config.feishu.enabled && this.config.feishu.webhookUrl) {
      tasks.push(this.sendFeishu(title, body));
    }
    if (this.config.dingtalk.enabled && this.config.dingtalk.webhookUrl) {
      tasks.push(this.sendDingTalk(title, body));
    }
    if (this.config.wecom.enabled && this.config.wecom.webhookUrl) {
      tasks.push(this.sendWeCom(title, body));
    }
    if (this.telegramRunning && this.activeTelegramChatId !== null) {
      tasks.push(this.sendTelegramText(this.activeTelegramChatId, `${title}\n${body}`));
    }
    if (this.feishuBotRunning && this.activeFeishuChatId) {
      tasks.push(this.sendFeishuChatText(this.activeFeishuChatId, `${title}\n${body}`));
    }
    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
  }

  /**
   * Registers a pending tool approval request for IM remote approval and pushes a short-code prompt
   * to any connected Telegram chat. Returns the generated 5-letter short code.
   */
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

    if (this.telegramRunning && this.config.telegram.botToken) {
      const targets = this.activeTelegramChatId !== null
        ? [String(this.activeTelegramChatId)]
        : this.config.telegram.allowedChatIds.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
      const tgKb = buildTelegramApprovalKeyboard(code);
      for (const cid of new Set(targets)) void this.sendTelegramText(cid, promptText, tgKb).catch(() => {});
    }
    if (this.feishuBotRunning && this.feishuApiClient) {
      const targets = this.activeFeishuChatId
        ? [this.activeFeishuChatId]
        : (this.config.feishuApp.allowedChatIds ?? "").split(/[\s,;]+/).map((s) => s.trim()).filter((s) => s.startsWith("oc_"));
      const approvalCard = buildFeishuApprovalCard({ toolName: req.toolName, summary: req.summary, riskLevel: req.riskLevel, code });
      for (const cid of new Set(targets)) void this.sendFeishuChatCard(cid, approvalCard, promptText).catch(() => {});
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
