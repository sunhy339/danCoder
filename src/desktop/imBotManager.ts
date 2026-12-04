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

export interface ImBotCallbacks {
  getStatusText: () => string;
  interruptCurrent: () => void;
  startNewSession: () => string;
  runPromptAndGetReply: (prompt: string) => Promise<string>;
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
  private telegramOffset = 0;
  private logs: ImLogEntry[] = [];

  constructor(private readonly callbacks: ImBotCallbacks) {
    this.config = this.loadConfig();
    if (this.config.telegram.enabled && this.config.telegram.autoStart && this.config.telegram.botToken) {
      void this.startTelegram().catch(() => {});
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
    fs.writeFileSync(file, JSON.stringify(this.config, null, 2), "utf8");
  }

  getStatus(): ImStatusSnapshot {
    return {
      config: structuredClone(this.config),
      telegramRunning: this.telegramRunning,
      telegramBotUsername: this.telegramBotUsername,
      telegramLastError: this.telegramLastError,
      logs: [...this.logs],
    };
  }

  async updateConfig(patch: Partial<ImBotConfig>): Promise<ImStatusSnapshot> {
    if (patch.telegram) {
      this.config.telegram = { ...this.config.telegram, ...patch.telegram };
    }
    if (patch.feishu) {
      this.config.feishu = { ...this.config.feishu, ...patch.feishu };
    }
    if (patch.dingtalk) {
      this.config.dingtalk = { ...this.config.dingtalk, ...patch.dingtalk };
    }
    if (patch.wecom) {
      this.config.wecom = { ...this.config.wecom, ...patch.wecom };
    }
    if (typeof patch.notifyOnTaskComplete === "boolean") {
      this.config.notifyOnTaskComplete = patch.notifyOnTaskComplete;
    }
    this.saveConfig();

    if (this.config.telegram.enabled && this.config.telegram.botToken) {
      if (!this.telegramRunning) {
        await this.startTelegram().catch(() => {});
      }
    } else if (!this.config.telegram.enabled && this.telegramRunning) {
      this.stopTelegram();
    }
    return this.getStatus();
  }

  private getTelegramProxy() {
    const url = this.config.telegram.proxyUrl.trim();
    return url ? { proxyMode: "custom" as const, proxyUrl: url } : { proxyMode: "system" as const };
  }

  private async tgCall<T = unknown>(
    method: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; result?: T; description?: string }> {
    const token = this.config.telegram.botToken.trim();
    const url = `https://api.telegram.org/bot${token}/${method}`;
    const res = await proxyFetch(
      url,
      {
        method: body ? "POST" : "GET",
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: signal ?? AbortSignal.timeout(15000),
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
      this.config.telegram.enabled = true;
      this.saveConfig();
      this.pushLog("telegram", "info", `已连接 @${this.telegramBotUsername} (${maskSecret(token)})`);
      void this.pollTelegramLoop();
      return { ok: true, username: this.telegramBotUsername };
    } catch (err) {
      this.telegramLastError = (err as Error).message;
      this.pushLog("telegram", "error", `连接异常: ${this.telegramLastError}`);
      return { ok: false, error: this.telegramLastError };
    }
  }

  stopTelegram(): void {
    this.telegramRunning = false;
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
    if (!raw) return true;
    const allowSet = new Set(
      raw
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    );
    return allowSet.has(chatId);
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

  private async pollTelegramLoop(): Promise<void> {
    while (this.telegramRunning) {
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
        );
        if (!this.telegramRunning) break;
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
    try {
      if (text === "/start" || text === "/help") {
        await this.sendTelegramText(
          chatId,
          `DanCoder 远程助手已就绪。\n你的 Chat ID: ${chatId}\n\n可用指令：\n/status - 查看工作区与模型状态\n/new - 开启新会话\n/stop - 中断当前任务\n直接发送消息即可让 DanCoder 执行代码与问答任务。`,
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
        const sid = this.callbacks.startNewSession();
        await this.sendTelegramText(chatId, `已新建会话: ${sid}`);
        return;
      }

      void this.tgCall("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
      const reply = await this.callbacks.runPromptAndGetReply(text);
      await this.sendTelegramText(chatId, reply);
      this.pushLog("telegram", "out", `[${chatId}] 已回复 (${reply.length} 字)`);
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

  async testChannel(channel: "telegram" | "feishu" | "dingtalk" | "wecom"): Promise<{ ok: boolean; message?: string; error?: string }> {
    if (channel === "telegram") {
      const r = await this.startTelegram();
      return r.ok ? { ok: true, message: `Telegram Bot @${r.username} 已连接并启动监听` } : { ok: false, error: r.error };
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
    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
  }

  dispose(): void {
    this.stopTelegram();
  }
}
