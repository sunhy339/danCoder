import type { ImageAttachment } from "../contracts/types.js";
import { proxyFetch } from "../core/proxyFetch.js";
import {
  bufferOrStreamToImageAttachment,
  buildTelegramWorkspacesKeyboard,
  ImChatMemory,
  ImMessageBuffer,
  maskSecret,
  shouldHandleImGroupMessage,
  type ImBotCallbacks,
  type ImBotConfig,
  type ImLogEntry,
} from "./imBotHelpers.js";

export interface TelegramChannelHost {
  getConfig(): ImBotConfig["telegram"];
  callbacks: ImBotCallbacks;
  chatMemory: ImChatMemory;
  messageBuffer: ImMessageBuffer;
  isChatAllowed(chatId: string): boolean;
  tryHandleApprovalReply(text: string, channel: "telegram"): { matched: true; reply: string } | { matched: false };
  handleCommonImCommand(
    text: string,
    channel: "telegram",
    sendReply: (msg: string) => Promise<void>,
    extraHint?: {
      chatId?: number;
      chatKey?: string;
      images?: ImageAttachment[];
      onBeforeAgent?: () => void;
      onAgentProgress?: (stage: string) => void;
    },
  ): Promise<boolean>;
  pushLog(channel: ImLogEntry["channel"], direction: ImLogEntry["direction"], summary: string): void;
  markAutoStarted(): void;
}

export class ImTelegramChannel {
  running = false;
  botUsername: string | null = null;
  lastError: string | null = null;
  activeChatId: number | null = null;
  private abortController: AbortController | null = null;
  private pollGen = 0;
  private offset = 0;

  constructor(private readonly host: TelegramChannelHost) {}

  private getProxy() {
    const url = this.host.getConfig().proxyUrl.trim();
    return url ? { proxyMode: "custom" as const, proxyUrl: url } : { proxyMode: "system" as const };
  }

  private async tgCall<T = unknown>(
    method: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs = 15_000,
  ): Promise<{ ok: boolean; result?: T; description?: string }> {
    const token = this.host.getConfig().botToken.trim();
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
      this.getProxy(),
    );
    return (await res.json()) as { ok: boolean; result?: T; description?: string };
  }

  async start(): Promise<{ ok: boolean; username?: string; error?: string }> {
    const token = this.host.getConfig().botToken.trim();
    if (!token) {
      this.lastError = "请先填写 Telegram Bot Token";
      return { ok: false, error: this.lastError };
    }
    this.stop();
    try {
      const me = await this.tgCall<{ username?: string; first_name?: string }>("getMe");
      if (!me.ok || !me.result) {
        this.lastError = me.description || "Bot Token 校验失败";
        this.host.pushLog("telegram", "error", `连接失败: ${this.lastError}`);
        return { ok: false, error: this.lastError };
      }
      this.botUsername = me.result.username || me.result.first_name || "bot";
      this.lastError = null;
      this.running = true;
      const pollGen = ++this.pollGen;
      this.host.markAutoStarted();
      this.host.pushLog("telegram", "info", `已连接 @${this.botUsername} (${maskSecret(token)})`);
      void this.pollLoop(pollGen);
      return { ok: true, username: this.botUsername };
    } catch (err) {
      this.lastError = (err as Error).message;
      this.host.pushLog("telegram", "error", `连接异常: ${this.lastError}`);
      return { ok: false, error: this.lastError };
    }
  }

  stop(): void {
    this.running = false;
    this.pollGen++;
    if (this.abortController) {
      try { this.abortController.abort(); } catch { /* ignore */ }
      this.abortController = null;
    }
  }

  async sendText(chatId: string | number, text: string, replyMarkup?: Record<string, unknown>): Promise<number | null> {
    const chunks: string[] = [];
    const clean = text.trim() || "(空回复)";
    for (let i = 0; i < clean.length; i += 3800) chunks.push(clean.slice(i, i + 3800));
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

  async editText(chatId: string | number, messageId: number | null, text: string): Promise<void> {
    if (!messageId) return;
    await this.tgCall("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text: (text.trim() || "(空回复)").slice(0, 3900),
    }).catch(() => {});
  }

  private async downloadPhoto(fileId: string): Promise<ImageAttachment | null> {
    const fileRes = await this.tgCall<{ file_path?: string }>("getFile", { file_id: fileId });
    const filePath = fileRes.result?.file_path;
    if (!filePath) return null;
    const token = this.host.getConfig().botToken.trim();
    const res = await proxyFetch(
      `https://api.telegram.org/file/bot${token}/${filePath}`,
      { signal: AbortSignal.timeout(15_000) },
      this.getProxy(),
    );
    if (!res.ok) return null;
    return bufferOrStreamToImageAttachment(await res.arrayBuffer(), `tg-${fileId}.jpg`, "image/jpeg");
  }

  private async pollLoop(pollGen: number): Promise<void> {
    while (this.running && this.pollGen === pollGen) {
      const ac = new AbortController();
      this.abortController = ac;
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
        >("getUpdates", { offset: this.offset, timeout: 25, allowed_updates: ["message", "callback_query"] }, ac.signal, 40_000);
        if (!this.running || this.pollGen !== pollGen) break;
        if (!res.ok) {
          this.lastError = res.description || "getUpdates 返回错误";
          await new Promise((r) => setTimeout(r, 4000));
          continue;
        }
        this.lastError = null;
        for (const upd of res.result ?? []) {
          this.offset = Math.max(this.offset, upd.update_id + 1);
          if (upd.callback_query) {
            void this.handleCallback(upd.callback_query);
            continue;
          }
          const msg = upd.message;
          const chatId = msg?.chat?.id;
          const photo = msg?.photo?.[msg.photo.length - 1];
          const rawText = (msg?.text ?? msg?.caption ?? "").trim();
          const text = rawText || (photo ? "请分析这张图片的内容，并指出关键信息或问题。" : "");
          if (!chatId || !text) continue;
          const isGroup = msg?.chat?.type === "group" || msg?.chat?.type === "supergroup";
          const botTag = this.botUsername ? `@${this.botUsername.toLowerCase()}` : "";
          const mentionedBot = Boolean(botTag && rawText.toLowerCase().includes(botTag));
          const isReplyToBot = Boolean(
            this.botUsername && msg?.reply_to_message?.from?.username?.toLowerCase() === this.botUsername.toLowerCase(),
          );
          if (!shouldHandleImGroupMessage({ isGroup, text, mentionedBot, isReplyToBot })) continue;
          const cleanText = botTag ? text.replace(new RegExp(`@${this.botUsername}\\b`, "gi"), "").trim() : text;
          if (!this.host.isChatAllowed(String(chatId))) {
            this.host.pushLog("telegram", "info", `已拦截未授权 Chat ID: ${chatId}`);
            await this.sendText(chatId, `未授权的 Chat ID (${chatId})，请在 DanCoder 设置 → IM 接入中将其加入白名单。`);
            continue;
          }
          this.host.pushLog("telegram", "in", `[${chatId}] ${photo ? "[图片] " : ""}${cleanText}`);
          void this.handleMessage(chatId, cleanText, photo?.file_id);
        }
      } catch (err) {
        if (!this.running) break;
        const msg = (err as Error).message || String(err);
        if (!/abort/i.test(msg)) {
          this.lastError = msg;
          this.host.pushLog("telegram", "error", `轮询异常: ${msg}`);
        }
        await new Promise((r) => setTimeout(r, 3500));
      }
    }
  }

  private async handleCallback(cb: { id: string; data?: string; message?: { message_id: number; chat?: { id: number } } }): Promise<void> {
    const chatId = cb.message?.chat?.id;
    const msgId = cb.message?.message_id ?? null;
    if (!chatId || !this.host.isChatAllowed(String(chatId))) {
      await this.tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "未授权操作" }).catch(() => {});
      return;
    }
    const data = cb.data ?? "";
    if (data.startsWith("approval:")) {
      const [, behavior, code] = data.split(":");
      const res = this.host.tryHandleApprovalReply(`${behavior === "allow" ? "yes" : "no"} ${code}`, "telegram");
      const msg = res.matched ? res.reply : "审批已处理";
      await this.tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: msg.slice(0, 120) }).catch(() => {});
      await this.editText(chatId, msgId, msg);
      return;
    }
    if (data.startsWith("ws:") && this.host.callbacks.switchWorkspace) {
      const target = data.slice(3);
      const msg = await this.host.callbacks.switchWorkspace(target);
      await this.tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: msg.slice(0, 120) }).catch(() => {});
      await this.editText(chatId, msgId, msg);
      return;
    }
    await this.tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "已收到" }).catch(() => {});
  }

  private async handleMessage(chatId: number, text: string, photoFileId?: string): Promise<void> {
    this.activeChatId = chatId;
    const chatKey = `tg:${chatId}`;
    try {
      const images = photoFileId ? await this.downloadPhoto(photoFileId).then((a) => (a ? [a] : undefined)) : undefined;
      let progressMsgId: number | null = null;
      let lastEditAt = 0;
      const pushTgProgress = (stage: string, partial?: string) => {
        const now = Date.now();
        if (!progressMsgId || now - lastEditAt < 1500) return;
        lastEditAt = now;
        const body = partial?.trim() ? `${partial.trim().slice(-3200)}\n\n⏳ ${stage}` : `⏳ ${stage}`;
        void this.editText(chatId, progressMsgId, body);
      };
      if (text.startsWith("/agent ")) {
        progressMsgId = await this.sendText(chatId, "⏳ 已接收任务，正在执行...");
      }
      const handled = await this.host.handleCommonImCommand(
        text,
        "telegram",
        async (reply) => {
          if (text === "/ws" || text === "/projects") {
            const ws = this.host.callbacks.listWorkspaces?.();
            await this.sendText(chatId, reply, ws && ws.length > 0 ? buildTelegramWorkspacesKeyboard(ws) : undefined);
          } else if (progressMsgId && reply.length <= 3800) {
            await this.editText(chatId, progressMsgId, reply);
          } else {
            await this.sendText(chatId, reply);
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
          progressMsgId = await this.sendText(chatId, images ? "⏳ 正在解析图片并思考..." : "⏳ 正在思考...");
          const history = this.host.chatMemory.getHistory(chatKey);
          const reply = await this.host.callbacks.runPromptAndGetReply(promptText, {
            history,
            images,
            onProgress: (stage) => pushTgProgress(stage),
            onTextDelta: (acc) => pushTgProgress("正在生成回复...", acc),
          });
          this.host.chatMemory.recordTurn(chatKey, promptText, reply);
          if (progressMsgId && reply.length <= 3800) await this.editText(chatId, progressMsgId, reply);
          else await this.sendText(chatId, reply);
          this.host.pushLog("telegram", "out", `[${chatId}] 已回复 (${reply.length} 字)`);
        } catch (err) {
          const msg = (err as Error).message || String(err);
          this.host.pushLog("telegram", "error", `处理失败: ${msg}`);
          if (progressMsgId) await this.editText(chatId, progressMsgId, `执行失败: ${msg}`);
          else await this.sendText(chatId, `执行失败: ${msg}`).catch(() => {});
        }
      };
      if (images) await runTgChat(text);
      else this.host.messageBuffer.push(chatKey, text, (merged) => { void runTgChat(merged); });
    } catch (err) {
      const msg = (err as Error).message || String(err);
      this.host.pushLog("telegram", "error", `处理失败: ${msg}`);
      await this.sendText(chatId, `执行失败: ${msg}`).catch(() => {});
    }
  }
}
