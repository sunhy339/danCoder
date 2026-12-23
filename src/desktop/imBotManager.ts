import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { proxyFetch } from "../core/proxyFetch.js";

export interface ImBotConfig {
  telegram: {
    enabled: boolean;
    botToken: string;
    allowedChatIds: string;
    proxyUrl: string;
    autoStart: boolean;
  };
  feishu: {
    enabled: boolean;
    webhookUrl: string;
    secret: string;
  };
  feishuApp: {
    enabled: boolean;
    appId: string;
    appSecret: string;
    domain: "feishu" | "lark";
    allowedChatIds?: string;
    autoStart: boolean;
  };
  dingtalk: {
    enabled: boolean;
    webhookUrl: string;
    secret: string;
  };
  wecom: {
    enabled: boolean;
    webhookUrl: string;
  };
  notifyOnTaskComplete: boolean;
}

export interface ImLogEntry {
  time: number;
  channel: "telegram" | "feishu" | "dingtalk" | "wecom" | "system";
  direction: "in" | "out" | "info" | "error";
  summary: string;
}

export interface ImStatusSnapshot {
  config: ImBotConfig;
  telegramRunning: boolean;
  telegramBotUsername: string | null;
  telegramLastError: string | null;
  feishuBotRunning: boolean;
  feishuBotLastError: string | null;
  logs: ImLogEntry[];
}

const DEFAULT_IM_CONFIG: ImBotConfig = {
  telegram: {
    enabled: false,
    botToken: "",
    allowedChatIds: "",
    proxyUrl: "",
    autoStart: false,
  },
  feishu: {
    enabled: false,
    webhookUrl: "",
    secret: "",
  },
  feishuApp: {
    enabled: false,
    appId: "",
    appSecret: "",
    domain: "feishu",
    allowedChatIds: "",
    autoStart: false,
  },
  dingtalk: {
    enabled: false,
    webhookUrl: "",
    secret: "",
  },
  wecom: {
    enabled: false,
    webhookUrl: "",
  },
  notifyOnTaskComplete: true,
};

function getConfigPath(): string {
  return path.join(os.homedir(), ".dancoder", "im-config.json");
}

function maskSecret(val: string): string {
  if (!val || val.length <= 8) return val ? "••••" : "";
  return `${val.slice(0, 4)}••••${val.slice(-4)}`;
}

const APPROVAL_CODE_ALPHABET = "abcdefghijkmnopqrstuvwxyz"; // 25 letters (omits 'l' to avoid 1/I confusion)
const IM_APPROVAL_REPLY_RE = /^\s*(y|yes|approve|允许|同意|n|no|deny|拒绝)\s+([a-km-z]{5})\s*$/i;

/**
 * Generates a deterministic 5-letter lowercase phone-friendly approval code (omits 'l').
 */
export function generateShortApprovalCode(seed: string): string {
  const hash = crypto.createHash("sha256").update(seed).digest();
  let code = "";
  for (let i = 0; i < 5; i++) {
    code += APPROVAL_CODE_ALPHABET[hash[i]! % APPROVAL_CODE_ALPHABET.length];
  }
  return code;
}

/**
 * Strictly parses an IM permission approval reply (`yes <5-letter-code>` or `no <5-letter-code>`).
 * Returns null for ordinary chat messages so casual conversation never accidentally triggers approvals.
 */
export function parseImApprovalReply(
  text: string,
): { behavior: "allow" | "deny"; code: string } | null {
  const m = IM_APPROVAL_REPLY_RE.exec(text || "");
  if (!m) return null;
  const verb = m[1]!.toLowerCase();
  const code = m[2]!.toLowerCase();
  const allow = verb === "y" || verb === "yes" || verb === "approve" || verb === "允许" || verb === "同意";
  return { behavior: allow ? "allow" : "deny", code };
}

/**
 * Debounce buffer for rapid-fire IM messages on the same chat key:
 * coalesces bursts sent within `windowMs` into a single newline-joined prompt.
 */
export class ImMessageBuffer {
  private buckets = new Map<string, { texts: string[]; onFlush: (merged: string) => void; timer: NodeJS.Timeout }>();

  constructor(private readonly windowMs = 1200) {}

  push(key: string, text: string, onFlush: (merged: string) => void): void {
    const existing = this.buckets.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      existing.texts.push(text);
      existing.onFlush = onFlush;
      existing.timer = setTimeout(() => { this.buckets.delete(key); existing.onFlush(existing.texts.join("\n")); }, this.windowMs);
      return;
    }
    const entry = {
      texts: [text],
      onFlush,
      timer: setTimeout(() => { this.buckets.delete(key); entry.onFlush(entry.texts.join("\n")); }, this.windowMs),
    };
    this.buckets.set(key, entry);
  }

  clear(): void {
    for (const b of this.buckets.values()) clearTimeout(b.timer);
    this.buckets.clear();
  }
}

export interface ImBotCallbacks {
  getStatusText: () => string;
  interruptCurrent: () => void;
  startNewSession: () => string | Promise<string>;
  runPromptAndGetReply: (prompt: string) => Promise<string>;
  /** Optional full Agent session runner (tools + ReAct loop + IM permission relay). Triggered via `/agent <task>`. */
  runAgentSessionPrompt?: (prompt: string) => Promise<string>;
  /** Optional multi-source racing hook: resolves a pending tool approval from IM. Returns true if claimed. */
  resolvePendingApproval?: (callId: string, decision: "allow" | "deny") => boolean;
}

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
  private feishuApiClient: { im: { v1: { message: { create: (args: { params: { receive_id_type: "chat_id" }; data: { receive_id: string; msg_type: "text"; content: string } }) => Promise<unknown> } } } } | null = null;
  private activeFeishuChatId: string | null = null;
  private feishuSeenMsgIds = new Set<string>();
  private logs: ImLogEntry[] = [];
  private activeTelegramChatId: number | null = null;
  private pendingRelayByCode = new Map<string, { callId: string; toolName: string; summary: string }>();
  private relayCodeByCallId = new Map<string, string>();
  private messageBuffer = new ImMessageBuffer(1200);

  constructor(private readonly callbacks: ImBotCallbacks) {
    this.config = this.loadConfig();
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
      const file = getConfigPath();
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
    const file = getConfigPath();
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
            data: {
              msg_type: "text",
              content: JSON.stringify({ text: clean.slice(i, i + 3500) }),
            },
          });
        }
      };

      const dispatcher = new lark.EventDispatcher({}).register({
        "im.message.receive_v1": async (data: {
          message?: { message_id?: string; chat_id?: string; message_type?: string; content?: string };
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
          if (msg.message_type !== "text" || !msg.content) return;
          let text = "";
          try {
            const parsed = JSON.parse(msg.content) as { text?: string };
            text = String(parsed.text ?? "").replace(/@_user_\d+\s*/g, "").trim();
          } catch {
            return;
          }
          if (!text) return;
          this.pushLog("feishu", "in", text);

          if (!this.isFeishuAllowed(chatId, openId)) {
            void replyText(
              msgId,
              `未授权的飞书会话，已按安全策略拒绝执行。\n请在 DanCoder 设置 → IM 接入 → 飞书白名单中填入以下 ID 之一：\nchat_id: ${chatId || "(未知)"}\nopen_id: ${openId || "(未知)"}`,
            ).catch(() => {});
            this.pushLog("feishu", "info", `已拦截未授权飞书消息 (chat=${chatId}, open=${openId})`);
            return;
          }
          if (chatId) this.activeFeishuChatId = chatId;

          void (async () => {
            try {
              const relayRes = this.tryHandleApprovalReply(text, "feishu");
              if (relayRes.matched) {
                await replyText(msgId, relayRes.reply);
                return;
              }
              if (text === "/help" || text === "/start") {
                await replyText(
                  msgId,
                  "DanCoder 飞书远程助手已就绪。\n可用指令：\n/status - 查看工作区与模型状态\n/agent <任务> - 在主会话运行完整工具链（支持远程审批）\n/new - 开启新会话\n/stop - 中断当前任务\n直接发消息即可让 DanCoder 轻量问答。",
                );
                return;
              }
              if (text === "/status") {
                await replyText(msgId, this.callbacks.getStatusText());
                return;
              }
              if (text === "/stop") {
                this.callbacks.interruptCurrent();
                await replyText(msgId, "已发送中断信号。");
                return;
              }
              if (text === "/new") {
                const sid = await this.callbacks.startNewSession();
                await replyText(msgId, `已新建会话: ${sid}`);
                return;
              }
              if (text.startsWith("/agent ")) {
                const task = text.slice(7).trim();
                if (!task) {
                  await replyText(msgId, "用法: /agent <任务描述>（将在主会话中运行完整工具链与权限审批中继）");
                  return;
                }
                const runner = this.callbacks.runAgentSessionPrompt ?? this.callbacks.runPromptAndGetReply;
                const reply = await runner(task);
                await replyText(msgId, reply);
                this.pushLog("feishu", "out", `已回复飞书 Agent 任务 (${reply.length} 字)`);
                return;
              }
              const bucketKey = `feishu:${chatId || openId || msgId}`;
              this.messageBuffer.push(bucketKey, text, (merged) => {
                void (async () => {
                  try {
                    const reply = await this.callbacks.runPromptAndGetReply(merged);
                    await replyText(msgId, reply);
                    this.pushLog("feishu", "out", `已回复飞书消息 (${reply.length} 字)`);
                  } catch (err) {
                    const errMsg = (err as Error).message || String(err);
                    this.pushLog("feishu", "error", `回复失败: ${errMsg}`);
                    await replyText(msgId, `执行失败: ${errMsg}`).catch(() => {});
                  }
                })();
              });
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

  private async sendTelegramText(chatId: string | number, text: string): Promise<void> {
    const chunks: string[] = [];
    const clean = text.trim() || "(空回复)";
    for (let i = 0; i < clean.length; i += 3800) {
      chunks.push(clean.slice(i, i + 3800));
    }
    for (const chunk of chunks) {
      await this.tgCall("sendMessage", {
        chat_id: chatId,
        text: chunk,
      });
    }
  }

  private async pollTelegramLoop(pollGen: number): Promise<void> {
    while (this.telegramRunning && this.telegramPollGen === pollGen) {
      const ac = new AbortController();
      this.telegramAbort = ac;
      try {
        const res = await this.tgCall<
          Array<{
            update_id: number;
            message?: { chat?: { id: number }; text?: string; from?: { username?: string } };
          }>
        >(
          "getUpdates",
          { offset: this.telegramOffset, timeout: 25, allowed_updates: ["message"] },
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
          const msg = upd.message;
          const chatId = msg?.chat?.id;
          const text = msg?.text?.trim();
          if (!chatId || !text) continue;

          if (!this.isChatAllowed(String(chatId))) {
            this.pushLog("telegram", "info", `已拦截未授权 Chat ID: ${chatId}`);
            await this.sendTelegramText(chatId, `未授权的 Chat ID (${chatId})，请在 DanCoder 设置 → IM 接入中将其加入白名单。`);
            continue;
          }

          this.pushLog("telegram", "in", `[${chatId}] ${text}`);
          void this.handleTelegramMessage(chatId, text);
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

  private async handleTelegramMessage(chatId: number, text: string): Promise<void> {
    this.activeTelegramChatId = chatId;
    try {
      const relayRes = this.tryHandleApprovalReply(text, "telegram");
      if (relayRes.matched) {
        await this.sendTelegramText(chatId, relayRes.reply);
        return;
      }
      if (text === "/start" || text === "/help") {
        await this.sendTelegramText(
          chatId,
          `DanCoder 远程助手已就绪。\n你的 Chat ID: ${chatId}\n\n可用指令：\n/status - 查看工作区与模型状态\n/agent <任务> - 在主会话运行完整工具链（支持远程审批）\n/new - 开启新会话\n/stop - 中断当前任务\n直接发送消息即可让 DanCoder 轻量问答。`,
        );
        return;
      }
      if (text === "/status") {
        await this.sendTelegramText(chatId, this.callbacks.getStatusText());
        return;
      }
      if (text === "/stop") {
        this.callbacks.interruptCurrent();
        await this.sendTelegramText(chatId, "已发送中断信号。");
        return;
      }
      if (text === "/new") {
        const sid = await this.callbacks.startNewSession();
        await this.sendTelegramText(chatId, `已新建会话: ${sid}`);
        return;
      }
      if (text.startsWith("/agent ")) {
        const task = text.slice(7).trim();
        if (!task) {
          await this.sendTelegramText(chatId, "用法: /agent <任务描述>（将在主会话中运行完整工具链与权限审批中继）");
          return;
        }
        void this.tgCall("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
        const runner = this.callbacks.runAgentSessionPrompt ?? this.callbacks.runPromptAndGetReply;
        const reply = await runner(task);
        await this.sendTelegramText(chatId, reply);
        this.pushLog("telegram", "out", `[${chatId}] 已回复 Agent 任务 (${reply.length} 字)`);
        return;
      }

      this.messageBuffer.push(`tg:${chatId}`, text, (merged) => {
        void (async () => {
          try {
            void this.tgCall("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
            const reply = await this.callbacks.runPromptAndGetReply(merged);
            await this.sendTelegramText(chatId, reply);
            this.pushLog("telegram", "out", `[${chatId}] 已回复 (${reply.length} 字)`);
          } catch (err) {
            const msg = (err as Error).message || String(err);
            this.pushLog("telegram", "error", `处理失败: ${msg}`);
            await this.sendTelegramText(chatId, `执行失败: ${msg}`).catch(() => {});
          }
        })();
      });
    } catch (err) {
      const msg = (err as Error).message || String(err);
      this.pushLog("telegram", "error", `处理失败: ${msg}`);
      await this.sendTelegramText(chatId, `执行失败: ${msg}`).catch(() => {});
    }
  }

  async sendFeishu(title: string, body: string): Promise<{ ok: boolean; error?: string }> {
    const url = this.config.feishu.webhookUrl.trim();
    if (!url) return { ok: false, error: "未配置飞书 Webhook 地址" };
    const payload: Record<string, unknown> = {
      msg_type: "text",
      content: { text: `${title}\n\n${body}` },
    };
    const secret = this.config.feishu.secret.trim();
    if (secret) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const strToSign = `${timestamp}\n${secret}`;
      const sign = crypto.createHmac("sha256", strToSign).update("").digest("base64");
      payload.timestamp = timestamp;
      payload.sign = sign;
    }
    try {
      const res = await proxyFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });
      const json = (await res.json().catch(() => ({}))) as { code?: number; StatusCode?: number; msg?: string };
      const ok = res.ok && (json.code === 0 || json.StatusCode === 0 || (json.code === undefined && json.StatusCode === undefined));
      if (!ok) {
        const err = json.msg || `HTTP ${res.status}`;
        this.pushLog("feishu", "error", `推送失败: ${err}`);
        return { ok: false, error: err };
      }
      this.pushLog("feishu", "out", `推送成功: ${title}`);
      return { ok: true };
    } catch (err) {
      const msg = (err as Error).message;
      this.pushLog("feishu", "error", `推送异常: ${msg}`);
      return { ok: false, error: msg };
    }
  }

  async sendDingTalk(title: string, body: string): Promise<{ ok: boolean; error?: string }> {
    let url = this.config.dingtalk.webhookUrl.trim();
    if (!url) return { ok: false, error: "未配置钉钉 Webhook 地址" };
    const secret = this.config.dingtalk.secret.trim();
    if (secret) {
      const timestamp = Date.now();
      const sign = encodeURIComponent(
        crypto.createHmac("sha256", secret).update(`${timestamp}\n${secret}`).digest("base64"),
      );
      url += `${url.includes("?") ? "&" : "?"}timestamp=${timestamp}&sign=${sign}`;
    }
    try {
      const res = await proxyFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          msgtype: "markdown",
          markdown: { title, text: `### ${title}\n\n${body}` },
        }),
        signal: AbortSignal.timeout(8000),
      });
      const json = (await res.json().catch(() => ({}))) as { errcode?: number; errmsg?: string };
      const ok = res.ok && (json.errcode === 0 || json.errcode === undefined);
      if (!ok) {
        const err = json.errmsg || `HTTP ${res.status}`;
        this.pushLog("dingtalk", "error", `推送失败: ${err}`);
        return { ok: false, error: err };
      }
      this.pushLog("dingtalk", "out", `推送成功: ${title}`);
      return { ok: true };
    } catch (err) {
      const msg = (err as Error).message;
      this.pushLog("dingtalk", "error", `推送异常: ${msg}`);
      return { ok: false, error: msg };
    }
  }

  async sendWeCom(title: string, body: string): Promise<{ ok: boolean; error?: string }> {
    const url = this.config.wecom.webhookUrl.trim();
    if (!url) return { ok: false, error: "未配置企业微信 Webhook 地址" };
    try {
      const res = await proxyFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          msgtype: "markdown",
          markdown: { content: `**${title}**\n\n${body}` },
        }),
        signal: AbortSignal.timeout(8000),
      });
      const json = (await res.json().catch(() => ({}))) as { errcode?: number; errmsg?: string };
      const ok = res.ok && (json.errcode === 0 || json.errcode === undefined);
      if (!ok) {
        const err = json.errmsg || `HTTP ${res.status}`;
        this.pushLog("wecom", "error", `推送失败: ${err}`);
        return { ok: false, error: err };
      }
      this.pushLog("wecom", "out", `推送成功: ${title}`);
      return { ok: true };
    } catch (err) {
      const msg = (err as Error).message;
      this.pushLog("wecom", "error", `推送异常: ${msg}`);
      return { ok: false, error: msg };
    }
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
  relayApprovalRequest(req: {
    callId: string;
    toolName: string;
    summary: string;
    riskLevel?: string;
  }): string {
    const existing = this.relayCodeByCallId.get(req.callId);
    if (existing) return existing;

    let code = generateShortApprovalCode(req.callId);
    let salt = 0;
    while (this.pendingRelayByCode.has(code) && salt < 10) {
      salt += 1;
      code = generateShortApprovalCode(`${req.callId}:${salt}`);
    }
    this.pendingRelayByCode.set(code, {
      callId: req.callId,
      toolName: req.toolName,
      summary: req.summary,
    });
    this.relayCodeByCallId.set(req.callId, code);

    const riskTag = req.riskLevel ? ` [${req.riskLevel}]` : "";
    const promptText =
      `⚠️ DanCoder 权限审批请求${riskTag}\n` +
      `工具: ${req.toolName}\n` +
      `详情: ${req.summary.slice(0, 240)}\n\n` +
      `回复 "yes ${code}" 允许，或 "no ${code}" 拒绝。`;

    if (this.telegramRunning && this.config.telegram.botToken) {
      const targetChatIds = new Set<string>();
      if (this.activeTelegramChatId !== null) {
        targetChatIds.add(String(this.activeTelegramChatId));
      } else {
        for (const id of this.config.telegram.allowedChatIds.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean)) {
          targetChatIds.add(id);
        }
      }
      for (const cid of targetChatIds) {
        void this.sendTelegramText(cid, promptText).catch(() => {});
      }
    }
    if (this.feishuBotRunning && this.feishuApiClient) {
      const feishuTargets = new Set<string>();
      if (this.activeFeishuChatId) {
        feishuTargets.add(this.activeFeishuChatId);
      } else {
        for (const id of (this.config.feishuApp.allowedChatIds ?? "")
          .split(/[\s,;]+/)
          .map((s) => s.trim())
          .filter((s) => s.startsWith("oc_"))) {
          feishuTargets.add(id);
        }
      }
      for (const cid of feishuTargets) {
        void this.sendFeishuChatText(cid, promptText).catch(() => {});
      }
    }
    this.pushLog("system", "out", `已转发审批请求 ${req.toolName} (code=${code})`);
    return code;
  }

  /**
   * Clears a relayed approval code once resolved by local UI, abort, or another channel.
   */
  clearRelayedApproval(callId: string): void {
    const code = this.relayCodeByCallId.get(callId);
    if (!code) return;
    this.relayCodeByCallId.delete(callId);
    this.pendingRelayByCode.delete(code);
  }

  /**
   * Checks whether an inbound IM message is a structured permission reply (`yes <code>` / `no <code>`)
   * and claims the pending approval via `callbacks.resolvePendingApproval`.
   */
  tryHandleApprovalReply(
    text: string,
    channel: "telegram" | "feishu",
  ): { matched: true; reply: string } | { matched: false } {
    const parsed = parseImApprovalReply(text);
    if (!parsed) return { matched: false };

    const entry = this.pendingRelayByCode.get(parsed.code);
    if (!entry) {
      return {
        matched: true,
        reply: `审批码 "${parsed.code}" 不存在或已被其他终端处理。`,
      };
    }

    this.clearRelayedApproval(entry.callId);
    const claimed = this.callbacks.resolvePendingApproval?.(entry.callId, parsed.behavior) ?? false;
    if (!claimed) {
      return {
        matched: true,
        reply: `审批 [${entry.toolName}] (${parsed.code}) 已被其他终端处理。`,
      };
    }
    const actionLabel = parsed.behavior === "allow" ? "已允许" : "已拒绝";
    this.pushLog(channel, "in", `远程审批 ${actionLabel}: ${entry.toolName} (${parsed.code})`);
    return {
      matched: true,
      reply: `✅ ${actionLabel}工具调用: ${entry.toolName} (${parsed.code})`,
    };
  }

  dispose(): void {
    this.stopTelegram();
    this.stopFeishuBot();
    this.messageBuffer.clear();
    this.pendingRelayByCode.clear();
    this.relayCodeByCallId.clear();
  }
}
