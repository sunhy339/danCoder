import type { ImageAttachment } from "../contracts/types.js";
import { proxyFetch } from "../core/proxyFetch.js";
import {
  buildFeishuApprovalCard,
  buildFeishuCard,
  buildFeishuCostCard,
  buildFeishuEffortCard,
  buildFeishuHelpCard,
  buildFeishuModeCard,
  buildFeishuModelCard,
  buildFeishuProgressCard,
  buildFeishuReplyCardForCommand,
  buildFeishuStatusCard,
  buildFeishuWorkspacesCard,
  type FeishuInteractiveCard,
} from "./feishuCardBuilder.js";
import {
  bufferOrStreamToImageAttachment,
  ImChatMemory,
  ImMessageBuffer,
  maskSecret,
  shouldHandleImGroupMessage,
  type ImBotCallbacks,
  type ImBotConfig,
  type ImLogEntry,
  type ImOutboundAttachment,
} from "./imBotHelpers.js";
import { sendFeishuOutboundAttachments, type FeishuMediaClientLike } from "./imFeishuMedia.js";

export interface FeishuChannelHost {
  getConfig(): ImBotConfig["feishuApp"];
  callbacks: ImBotCallbacks;
  chatMemory: ImChatMemory;
  messageBuffer: ImMessageBuffer;
  isFeishuAllowed(chatId: string, openId: string): boolean;
  getPendingRelayEntry(code: string): { callId: string; toolName: string; summary: string } | undefined;
  tryHandleApprovalReply(text: string, channel: "feishu"): { matched: true; reply: string } | { matched: false };
  handleCommonImCommand(
    text: string,
    channel: "feishu",
    sendReply: (msg: string) => Promise<void>,
    extraHint?: {
      chatKey?: string;
      images?: ImageAttachment[];
      onAgentProgress?: (stage: string) => void;
      onAttachment?: (attachment: ImOutboundAttachment) => void;
    },
  ): Promise<boolean>;
  pushLog(channel: ImLogEntry["channel"], direction: ImLogEntry["direction"], summary: string): void;
  markAutoStarted(): void;
}

type FeishuApiClientLike = {
  im: {
    v1: {
      message: {
        create: (args: {
          params: { receive_id_type: "chat_id" };
          data: { receive_id: string; msg_type: "text" | "interactive"; content: string };
        }) => Promise<unknown>;
      };
    };
  };
};

export class ImFeishuChannel {
  running = false;
  lastError: string | null = null;
  activeChatId: string | null = null;
  private wsClient: { close?: (params?: { force?: boolean }) => void } | null = null;
  private apiClient: FeishuApiClientLike | null = null;
  private seenMsgIds = new Set<string>();

  constructor(private readonly host: FeishuChannelHost) {}

  async start(): Promise<{ ok: boolean; error?: string }> {
    const cfg = this.host.getConfig();
    const appId = cfg.appId.trim();
    const appSecret = cfg.appSecret.trim();
    if (!appId || !appSecret) {
      this.lastError = "请先填写飞书 App ID 和 App Secret";
      return { ok: false, error: this.lastError };
    }
    this.stop();
    try {
      const apiHost = cfg.domain === "lark" ? "https://open.larksuite.com" : "https://open.feishu.cn";
      const tokenRes = await proxyFetch(`${apiHost}/open-apis/auth/v3/tenant_access_token/internal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
        signal: AbortSignal.timeout(8000),
      });
      const tokenJson = (await tokenRes.json().catch(() => ({}))) as { code?: number; msg?: string };
      if (!tokenRes.ok || tokenJson.code !== 0) {
        this.lastError = tokenJson.msg || `飞书凭据校验失败 (HTTP ${tokenRes.status})`;
        this.host.pushLog("feishu", "error", `长连接校验失败: ${this.lastError}`);
        return { ok: false, error: this.lastError };
      }

      const lark = await import("@larksuiteoapi/node-sdk");
      const domain = cfg.domain === "lark" ? lark.Domain.Lark : lark.Domain.Feishu;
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
          if (!this.host.isFeishuAllowed(chatId, openId)) {
            return { toast: { type: "error", content: "未授权操作" } };
          }
          if (chatId) this.activeChatId = chatId;
          const chatKey = `feishu:${chatId || openId}`;
          if (val.kind === "approval" && val.code && (val.behavior === "allow" || val.behavior === "deny")) {
            const entry = this.host.getPendingRelayEntry(val.code);
            const res = this.host.tryHandleApprovalReply(`${val.behavior === "allow" ? "yes" : "no"} ${val.code}`, "feishu");
            const card = entry
              ? buildFeishuApprovalCard({ toolName: entry.toolName, summary: entry.summary, code: val.code, resolved: val.behavior })
              : buildFeishuCard({ title: "权限审批", markdown: res.matched ? res.reply : "审批已处理", template: "grey" });
            return { toast: { type: "success", content: res.matched ? res.reply : "已处理" }, card: { type: "raw", data: card } };
          }
          if (val.kind === "switch_ws" && val.target && this.host.callbacks.switchWorkspace) {
            const msg = await this.host.callbacks.switchWorkspace(val.target);
            const wsCard = buildFeishuWorkspacesCard(this.host.callbacks.listWorkspacesText?.() ?? msg, this.host.callbacks.listWorkspaces?.());
            return { toast: { type: "success", content: msg.slice(0, 60) }, card: { type: "raw", data: wsCard } };
          }
          if (val.kind === "switch_model" && val.target && this.host.callbacks.switchModel) {
            const msg = await this.host.callbacks.switchModel(val.target);
            const info = this.host.callbacks.listModels ? await this.host.callbacks.listModels() : { current: val.target, models: [val.target] };
            return { toast: { type: "success", content: msg.slice(0, 60) }, card: { type: "raw", data: buildFeishuModelCard(info.current, info.models) } };
          }
          if (val.kind === "switch_effort" && val.target && this.host.callbacks.switchEffort) {
            const msg = await this.host.callbacks.switchEffort(val.target);
            const cur = this.host.callbacks.getEffort?.() ?? val.target;
            return { toast: { type: "success", content: msg.slice(0, 60) }, card: { type: "raw", data: buildFeishuEffortCard(cur) } };
          }
          if (val.kind === "switch_mode" && val.target && this.host.callbacks.switchPermissionMode) {
            const msg = await this.host.callbacks.switchPermissionMode(val.target);
            const cur = this.host.callbacks.getPermissionMode?.() ?? val.target;
            return { toast: { type: "success", content: msg.slice(0, 60) }, card: { type: "raw", data: buildFeishuModeCard(cur) } };
          }
          if (val.kind === "cmd" && val.cmd) {
            if (val.cmd === "/status") return { card: { type: "raw", data: buildFeishuStatusCard(this.host.callbacks.getStatusText()) } };
            if (val.cmd === "/ws") {
              return { card: { type: "raw", data: buildFeishuWorkspacesCard(this.host.callbacks.listWorkspacesText?.() ?? "", this.host.callbacks.listWorkspaces?.()) } };
            }
            if (val.cmd === "/model" && this.host.callbacks.listModels) {
              const info = await Promise.race([
                Promise.resolve(this.host.callbacks.listModels()),
                new Promise<{ current: string; models: string[] }>((resolve) =>
                  setTimeout(() => resolve({ current: "", models: [] }), 1500),
                ),
              ]);
              if (info.current || info.models.length > 0) {
                return { card: { type: "raw", data: buildFeishuModelCard(info.current, info.models) } };
              }
              return { toast: { type: "info", content: "模型列表拉取较慢，请直接发送 /model 查看" } };
            }
            if (val.cmd === "/effort") {
              return { card: { type: "raw", data: buildFeishuEffortCard(this.host.callbacks.getEffort?.() ?? "medium") } };
            }
            if (val.cmd === "/mode") {
              return { card: { type: "raw", data: buildFeishuModeCard(this.host.callbacks.getPermissionMode?.() ?? "default") } };
            }
            if (val.cmd === "/cost") {
              const costText = this.host.callbacks.getCostText ? await this.host.callbacks.getCostText() : "暂无费用统计。";
              return { card: { type: "raw", data: buildFeishuCostCard(costText) } };
            }
            if (val.cmd === "/compact" && this.host.callbacks.compactSession) {
              // Feishu card.action.trigger must return within 3s; run LLM compaction async and push result card.
              void Promise.resolve(this.host.callbacks.compactSession())
                .then((msg) =>
                  chatId
                    ? this.sendChatCard(chatId, buildFeishuCard({ title: "上下文压缩", markdown: msg, template: "green" }), msg)
                    : undefined,
                )
                .catch((err: unknown) => {
                  const errMsg = `上下文压缩失败: ${(err as Error).message || String(err)}`;
                  this.host.pushLog("feishu", "error", errMsg);
                  if (chatId) {
                    void this.sendChatCard(chatId, buildFeishuCard({ title: "上下文压缩失败", markdown: errMsg, template: "red" }), errMsg);
                  }
                });
              return { toast: { type: "info", content: "正在后台压缩上下文，完成后将发送结果卡片" } };
            }
            if (val.cmd === "/help") return { card: { type: "raw", data: buildFeishuHelpCard() } };
            if (val.cmd === "/new") {
              this.host.chatMemory.clear(chatKey);
              const sid = await this.host.callbacks.startNewSession();
              return {
                toast: { type: "success", content: "已清空多轮记忆并新建会话" },
                card: { type: "raw", data: buildFeishuCard({ title: "已开启新会话", markdown: `会话 ID：\`${sid}\`\n多轮上下文记忆已重置。`, template: "grey" }) },
              };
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
          if (!msgId || this.seenMsgIds.has(msgId)) return;
          this.seenMsgIds.add(msgId);
          if (this.seenMsgIds.size > 200) {
            const first = this.seenMsgIds.values().next().value;
            if (first) this.seenMsgIds.delete(first);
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
          this.host.pushLog("feishu", "in", imageKey ? `[图片] ${text}` : text);

          if (!this.host.isFeishuAllowed(chatId, openId)) {
            void replyText(
              msgId,
              `未授权的飞书会话，已按安全策略拒绝执行。\n请在 DanCoder 设置 → IM 接入 → 飞书白名单中填入以下 ID 之一：\nchat_id: ${chatId || "(未知)"}\nopen_id: ${openId || "(未知)"}`,
            ).catch(() => {});
            this.host.pushLog("feishu", "info", `已拦截未授权飞书消息 (chat=${chatId}, open=${openId})`);
            return;
          }
          if (chatId) this.activeChatId = chatId;
          const chatKey = `feishu:${chatId || openId || msgId}`;

          void (async () => {
            try {
              let images: ImageAttachment[] | undefined;
              if (imageKey) {
                const rawRes = await client.im.v1.messageResource.get({ path: { message_id: msgId, file_key: imageKey }, params: { type: "image" } }).catch(() => null);
                const att = await bufferOrStreamToImageAttachment(rawRes, `feishu-${imageKey}.png`);
                if (att) images = [att];
              }
              const lowerText = text.trim().toLowerCase();
              const isAgentCmd = lowerText.startsWith("/agent ");
              const isCompactCmd = lowerText === "/compact" || lowerText.startsWith("/compact ");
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
                  const trimmedCmd = cmdForCard.trim().toLowerCase();
                  const modelExtra =
                    trimmedCmd === "/model" && this.host.callbacks.listModels
                      ? await this.host.callbacks.listModels()
                      : undefined;
                  const card = buildFeishuReplyCardForCommand(cmdForCard, reply, this.host.callbacks.listWorkspaces?.(), {
                    models: modelExtra,
                    effort: trimmedCmd === "/effort" ? (this.host.callbacks.getEffort?.() ?? "medium") : undefined,
                    permissionMode: trimmedCmd === "/mode" ? (this.host.callbacks.getPermissionMode?.() ?? "default") : undefined,
                  });
                  if (progressId) await patchCard(progressId, card);
                  else await replyCard(msgId, card, reply);
                } else {
                  if (progressId) {
                    await patchCard(progressId, buildFeishuCard({ title: "DanCoder", markdown: `${reply.slice(0, 3100)}\n\n…（完整内容见下方补充消息）`, template: "wathet" }));
                  }
                  await replyText(msgId, reply);
                }
              };

              if (isAgentCmd) {
                progressId = await replyCard(msgId, buildFeishuProgressCard({ stage: "已接收任务，正在启动执行...", isAgent: true }), "⏳ 正在执行任务...");
              } else if (isCompactCmd) {
                progressId = await replyCard(msgId, buildFeishuProgressCard({ stage: "正在压缩当前会话上下文..." }), "⏳ 正在压缩上下文...");
              }
              const agentAttachments: ImOutboundAttachment[] = [];
              const handled = await this.host.handleCommonImCommand(text, "feishu", (reply) => sendFinal(reply, text), {
                chatKey,
                images,
                onAgentProgress: (stage) => pushProgress(stage),
                onAttachment: (att) => agentAttachments.push(att),
              });
              if (handled) {
                if (agentAttachments.length > 0) {
                  await sendFeishuOutboundAttachments(client as unknown as FeishuMediaClientLike, {
                    replyToMessageId: msgId,
                    chatId,
                    attachments: agentAttachments,
                    pushLog: (ch, dir, s) => this.host.pushLog(ch, dir, s),
                    onUploadWarning: (w) => replyText(msgId, w),
                  });
                }
                return;
              }

              const runChatTurn = async (promptText: string) => {
                try {
                  progressId = await replyCard(msgId, buildFeishuProgressCard({ stage: images ? "正在解析图片并思考..." : "正在思考..." }), "⏳ 正在思考...");
                  const history = this.host.chatMemory.getHistory(chatKey);
                  const outboundAttachments: ImOutboundAttachment[] = [];
                  const reply = await this.host.callbacks.runPromptAndGetReply(promptText, {
                    history,
                    images,
                    onProgress: (stage) => pushProgress(stage),
                    onTextDelta: (acc) => pushProgress("正在生成回复...", acc),
                    onAttachment: (att) => outboundAttachments.push(att),
                  });
                  this.host.chatMemory.recordTurn(chatKey, promptText, reply);
                  await sendFinal(reply, "");
                  if (outboundAttachments.length > 0) {
                    await sendFeishuOutboundAttachments(client as unknown as FeishuMediaClientLike, {
                      replyToMessageId: msgId,
                      chatId,
                      attachments: outboundAttachments,
                      pushLog: (ch, dir, s) => this.host.pushLog(ch, dir, s),
                      onUploadWarning: (w) => replyText(msgId, w),
                    });
                  }
                  this.host.pushLog("feishu", "out", `已回复飞书消息 (${reply.length} 字${outboundAttachments.length > 0 ? ` · ${outboundAttachments.length} 附件` : ""})`);
                } catch (err) {
                  const errMsg = (err as Error).message || String(err);
                  this.host.pushLog("feishu", "error", `回复失败: ${errMsg}`);
                  const errCard = buildFeishuCard({ title: "执行失败", markdown: errMsg, template: "red" });
                  if (progressId) await patchCard(progressId, errCard);
                  else await replyText(msgId, `执行失败: ${errMsg}`).catch(() => {});
                }
              };
              if (images) await runChatTurn(text);
              else this.host.messageBuffer.push(chatKey, text, (merged) => { void runChatTurn(merged); });
            } catch (err) {
              const errMsg = (err as Error).message || String(err);
              this.host.pushLog("feishu", "error", `回复失败: ${errMsg}`);
              await replyText(msgId, `执行失败: ${errMsg}`).catch(() => {});
            }
          })();
        },
      });

      Promise.resolve(wsClient.start({ eventDispatcher: dispatcher })).catch((err: unknown) => {
        if (this.wsClient === (wsClient as unknown)) {
          this.running = false;
          this.wsClient = null;
          this.apiClient = null;
          this.lastError = (err as Error)?.message || String(err);
          this.host.pushLog("feishu", "error", `长连接异常中断: ${this.lastError}`);
        }
      });
      this.wsClient = wsClient as unknown as { close?: (params?: { force?: boolean }) => void };
      this.apiClient = client as unknown as FeishuApiClientLike;
      this.running = true;
      this.lastError = null;
      this.host.markAutoStarted();
      this.host.pushLog("feishu", "info", `飞书双向长连接已启动 (${maskSecret(appId)})`);
      return { ok: true };
    } catch (err) {
      this.lastError = (err as Error).message || String(err);
      this.host.pushLog("feishu", "error", `长连接启动失败: ${this.lastError}`);
      return { ok: false, error: this.lastError };
    }
  }

  stop(): void {
    this.running = false;
    this.apiClient = null;
    this.activeChatId = null;
    if (this.wsClient) {
      try { this.wsClient.close?.({ force: true }); } catch { /* ignore */ }
      this.wsClient = null;
    }
  }

  hasApiClient(): boolean {
    return this.apiClient !== null;
  }

  async sendChatCard(chatId: string, card: FeishuInteractiveCard, fallbackText: string): Promise<void> {
    if (!this.apiClient || !chatId) return;
    try {
      await this.apiClient.im.v1.message.create({
        params: { receive_id_type: "chat_id" },
        data: { receive_id: chatId, msg_type: "interactive", content: JSON.stringify(card) },
      });
    } catch {
      await this.sendChatText(chatId, fallbackText);
    }
  }

  async sendChatText(chatId: string, text: string): Promise<void> {
    if (!this.apiClient || !chatId) return;
    const clean = text.trim() || "(空回复)";
    await this.apiClient.im.v1.message.create({
      params: { receive_id_type: "chat_id" },
      data: { receive_id: chatId, msg_type: "text", content: JSON.stringify({ text: clean.slice(0, 3500) }) },
    });
  }
}
