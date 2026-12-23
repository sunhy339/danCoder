import crypto from "node:crypto";
import { proxyFetch } from "../core/proxyFetch.js";
import type { ImBotConfig, ImLogEntry } from "./imBotHelpers.js";

type LogFn = (channel: ImLogEntry["channel"], direction: ImLogEntry["direction"], summary: string) => void;

export async function postFeishuWebhook(
  cfg: ImBotConfig["feishu"],
  title: string,
  body: string,
  pushLog: LogFn,
): Promise<{ ok: boolean; error?: string }> {
  const url = cfg.webhookUrl.trim();
  if (!url) return { ok: false, error: "未配置飞书 Webhook 地址" };
  const payload: Record<string, unknown> = {
    msg_type: "text",
    content: { text: `${title}\n\n${body}` },
  };
  const secret = cfg.secret.trim();
  if (secret) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const strToSign = `${timestamp}\n${secret}`;
    payload.timestamp = timestamp;
    payload.sign = crypto.createHmac("sha256", strToSign).update("").digest("base64");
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
      pushLog("feishu", "error", `推送失败: ${err}`);
      return { ok: false, error: err };
    }
    pushLog("feishu", "out", `推送成功: ${title}`);
    return { ok: true };
  } catch (err) {
    const msg = (err as Error).message;
    pushLog("feishu", "error", `推送异常: ${msg}`);
    return { ok: false, error: msg };
  }
}

export async function postDingTalkWebhook(
  cfg: ImBotConfig["dingtalk"],
  title: string,
  body: string,
  pushLog: LogFn,
): Promise<{ ok: boolean; error?: string }> {
  let url = cfg.webhookUrl.trim();
  if (!url) return { ok: false, error: "未配置钉钉 Webhook 地址" };
  const secret = cfg.secret.trim();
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
      body: JSON.stringify({ msgtype: "markdown", markdown: { title, text: `### ${title}\n\n${body}` } }),
      signal: AbortSignal.timeout(8000),
    });
    const json = (await res.json().catch(() => ({}))) as { errcode?: number; errmsg?: string };
    const ok = res.ok && (json.errcode === 0 || json.errcode === undefined);
    if (!ok) {
      const err = json.errmsg || `HTTP ${res.status}`;
      pushLog("dingtalk", "error", `推送失败: ${err}`);
      return { ok: false, error: err };
    }
    pushLog("dingtalk", "out", `推送成功: ${title}`);
    return { ok: true };
  } catch (err) {
    const msg = (err as Error).message;
    pushLog("dingtalk", "error", `推送异常: ${msg}`);
    return { ok: false, error: msg };
  }
}

export async function postWeComWebhook(
  cfg: ImBotConfig["wecom"],
  title: string,
  body: string,
  pushLog: LogFn,
): Promise<{ ok: boolean; error?: string }> {
  const url = cfg.webhookUrl.trim();
  if (!url) return { ok: false, error: "未配置企业微信 Webhook 地址" };
  try {
    const res = await proxyFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ msgtype: "markdown", markdown: { content: `**${title}**\n\n${body}` } }),
      signal: AbortSignal.timeout(8000),
    });
    const json = (await res.json().catch(() => ({}))) as { errcode?: number; errmsg?: string };
    const ok = res.ok && (json.errcode === 0 || json.errcode === undefined);
    if (!ok) {
      const err = json.errmsg || `HTTP ${res.status}`;
      pushLog("wecom", "error", `推送失败: ${err}`);
      return { ok: false, error: err };
    }
    pushLog("wecom", "out", `推送成功: ${title}`);
    return { ok: true };
  } catch (err) {
    const msg = (err as Error).message;
    pushLog("wecom", "error", `推送异常: ${msg}`);
    return { ok: false, error: msg };
  }
}
