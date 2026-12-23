import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";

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

export interface ImBotCallbacks {
  getStatusText: () => string;
  interruptCurrent: () => void;
  startNewSession: () => string | Promise<string>;
  runPromptAndGetReply: (prompt: string) => Promise<string>;
  /** Optional workspace listing & switching across all IM channels (`/ws` / `/projects`). */
  listWorkspacesText?: () => string;
  switchWorkspace?: (target: string) => Promise<string> | string;
  /** Optional full Agent session runner (tools + ReAct loop + IM permission relay). Triggered via `/agent <task>`. */
  runAgentSessionPrompt?: (prompt: string) => Promise<string>;
  /** Optional multi-source racing hook: resolves a pending tool approval from IM. Returns true if claimed. */
  resolvePendingApproval?: (callId: string, decision: "allow" | "deny") => boolean;
}

export const DEFAULT_IM_CONFIG: ImBotConfig = {
  telegram: {
    enabled: false,
    botToken: "",
    allowedChatIds: "",
    proxyUrl: "",
    autoStart: true,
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
    autoStart: true,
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

export function getImConfigPath(): string {
  return path.join(os.homedir(), ".dancoder", "im-config.json");
}

export function maskSecret(val: string): string {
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
 * Debounce buffer for rapid-fire IM messages on the same chat key.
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
