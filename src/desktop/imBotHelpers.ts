import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { ImageAttachment } from "../contracts/types.js";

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

export interface ImChatTurn {
  role: "user" | "assistant";
  content: string;
  images?: ImageAttachment[];
}

export interface ImWorkspaceOption {
  id?: string;
  name: string;
  active: boolean;
}

export interface ImOutboundAttachment {
  kind: "image" | "file";
  filePath: string;
  fileName: string;
  caption?: string;
}

export interface ImBotCallbacks {
  getStatusText: () => string;
  interruptCurrent: () => void;
  startNewSession: () => string | Promise<string>;
  runPromptAndGetReply: (
    prompt: string,
    opts?: {
      history?: ImChatTurn[];
      images?: ImageAttachment[];
      onProgress?: (stage: string) => void;
      onTextDelta?: (accumulated: string) => void;
      onAttachment?: (attachment: ImOutboundAttachment) => void;
    },
  ) => Promise<string>;
  listWorkspaces?: () => ImWorkspaceOption[];
  listWorkspacesText?: () => string;
  switchWorkspace?: (target: string) => Promise<string> | string;
  runAgentSessionPrompt?: (
    prompt: string,
    opts?: {
      images?: ImageAttachment[];
      onProgress?: (stage: string) => void;
      onAttachment?: (attachment: ImOutboundAttachment) => void;
    },
  ) => Promise<string>;
  resolvePendingApproval?: (callId: string, decision: "allow" | "deny") => boolean;
  listModels?: () => Promise<{ current: string; models: string[] }> | { current: string; models: string[] };
  switchModel?: (model: string) => Promise<string> | string;
  getEffort?: () => string;
  switchEffort?: (effort: string) => Promise<string> | string;
  getPermissionMode?: () => string;
  switchPermissionMode?: (mode: string) => Promise<string> | string;
  compactSession?: (focus?: string) => Promise<string> | string;
  getCostText?: () => Promise<string> | string;
  toggleTeamMode?: (arg?: string) => Promise<string> | string;
}

export const DEFAULT_IM_CONFIG: ImBotConfig = {
  telegram: { enabled: false, botToken: "", allowedChatIds: "", proxyUrl: "", autoStart: true },
  feishu: { enabled: false, webhookUrl: "", secret: "" },
  feishuApp: { enabled: false, appId: "", appSecret: "", domain: "feishu", allowedChatIds: "", autoStart: true },
  dingtalk: { enabled: false, webhookUrl: "", secret: "" },
  wecom: { enabled: false, webhookUrl: "" },
  notifyOnTaskComplete: true,
};

export function getImConfigPath(): string {
  return path.join(os.homedir(), ".dancoder", "im-config.json");
}

export function maskSecret(val: string): string {
  if (!val || val.length <= 8) return val ? "••••" : "";
  return `${val.slice(0, 4)}••••${val.slice(-4)}`;
}

const APPROVAL_CODE_ALPHABET = "abcdefghijkmnopqrstuvwxyz"; // 25 letters (omits 'l')
const IM_APPROVAL_REPLY_RE = /^\s*(y|yes|approve|允许|同意|n|no|deny|拒绝)\s+([a-km-z]{5})\s*$/i;
const IM_SLASH_CMD_RE = /^\/(?:help|start|status|ws|projects|agent|new|clear|stop)\b/i;

export function generateShortApprovalCode(seed: string): string {
  const hash = crypto.createHash("sha256").update(seed).digest();
  let code = "";
  for (let i = 0; i < 5; i++) {
    code += APPROVAL_CODE_ALPHABET[hash[i]! % APPROVAL_CODE_ALPHABET.length];
  }
  return code;
}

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
 * Group chat noise filter:
 * - Private chats (p2p / private) always pass.
 * - Group chats only pass when explicitly @mentioned, replying to the bot, using a slash command,
 *   or replying with a structured approval code.
 */
export function shouldHandleImGroupMessage(opts: {
  isGroup: boolean;
  text: string;
  mentionedBot: boolean;
  isReplyToBot?: boolean;
}): boolean {
  if (!opts.isGroup) return true;
  if (opts.mentionedBot || opts.isReplyToBot) return true;
  const trimmed = opts.text.trim();
  if (IM_SLASH_CMD_RE.test(trimmed)) return true;
  if (parseImApprovalReply(trimmed)) return true;
  return false;
}

/**
 * Per-chat rolling multi-turn conversation memory for lightweight IM chats.
 */
export class ImChatMemory {
  private sessions = new Map<string, ImChatTurn[]>();

  constructor(private readonly maxMessages = 24, private readonly maxChats = 64) {}

  getHistory(chatKey: string): ImChatTurn[] {
    return [...(this.sessions.get(chatKey) ?? [])];
  }

  recordTurn(chatKey: string, userText: string, assistantText: string): void {
    const cur = this.sessions.get(chatKey) ?? [];
    cur.push({ role: "user", content: userText.slice(0, 4000) });
    cur.push({ role: "assistant", content: assistantText.slice(0, 4000) });
    if (cur.length > this.maxMessages) cur.splice(0, cur.length - this.maxMessages);
    this.sessions.set(chatKey, cur);
    if (this.sessions.size > this.maxChats) {
      const oldest = this.sessions.keys().next().value;
      if (oldest) this.sessions.delete(oldest);
    }
  }

  clear(chatKey: string): void {
    this.sessions.delete(chatKey);
  }

  clearAll(): void {
    this.sessions.clear();
  }
}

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

export function buildTelegramApprovalKeyboard(code: string): {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
} {
  return {
    inline_keyboard: [[
      { text: "✅ 允许执行", callback_data: `approval:allow:${code}` },
      { text: "❌ 拒绝", callback_data: `approval:deny:${code}` },
    ]],
  };
}

export function buildTelegramWorkspacesKeyboard(workspaces: ImWorkspaceOption[]): {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
} {
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  const slice = workspaces.slice(0, 8);
  for (let i = 0; i < slice.length; i += 2) {
    const pair = slice.slice(i, i + 2).map((w, offset) => ({
      text: `${w.active ? "✓ " : ""}${w.name.slice(0, 20)}`,
      callback_data: `ws:${w.id ?? String(i + offset + 1)}`,
    }));
    rows.push(pair);
  }
  return { inline_keyboard: rows };
}

const MAX_IM_IMAGE_BYTES = 6 * 1024 * 1024;

export async function bufferOrStreamToImageAttachment(
  source: unknown,
  fallbackName: string,
  mimeType = "image/png",
): Promise<ImageAttachment | null> {
  try {
    let buf: Buffer | null = null;
    if (Buffer.isBuffer(source)) {
      buf = source;
    } else if (source instanceof ArrayBuffer) {
      buf = Buffer.from(source);
    } else if (source && typeof (source as { getReadableStream?: () => NodeJS.ReadableStream }).getReadableStream === "function") {
      const stream = (source as { getReadableStream: () => NodeJS.ReadableStream }).getReadableStream();
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of stream) {
        const b = Buffer.isBuffer(chunk) ? chunk : typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk as Uint8Array);
        total += b.length;
        if (total > MAX_IM_IMAGE_BYTES) return null;
        chunks.push(b);
      }
      buf = Buffer.concat(chunks);
    }
    if (!buf || buf.length === 0 || buf.length > MAX_IM_IMAGE_BYTES) return null;
    const detectedMime =
      buf[0] === 0xff && buf[1] === 0xd8
        ? "image/jpeg"
        : buf[0] === 0x89 && buf[1] === 0x50
          ? "image/png"
          : buf[0] === 0x47 && buf[1] === 0x49
            ? "image/gif"
            : buf[0] === 0x52 && buf[1] === 0x49
              ? "image/webp"
              : mimeType;
    return {
      path: fallbackName,
      mimeType: detectedMime,
      dataUrl: `data:${detectedMime};base64,${buf.toString("base64")}`,
    };
  } catch {
    return null;
  }
}
