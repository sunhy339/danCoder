import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const CMD_AVAIL_TTL_MS = 30_000;
const cmdAvailCache = new Map<string, { ok: boolean; expiresAt: number }>();

export function isCommandAvailable(command: string): boolean {
  if (!command) return false;
  if (path.isAbsolute(command)) {
    return fs.existsSync(command);
  }
  const now = Date.now();
  const cached = cmdAvailCache.get(command);
  if (cached && cached.expiresAt > now) {
    return cached.ok;
  }
  let ok = false;
  try {
    const checker = process.platform === "win32" ? "where" : "which";
    execFileSync(checker, [command], {
      stdio: ["ignore", "ignore", "ignore"],
      timeout: 1500,
      windowsHide: true,
    });
    ok = true;
  } catch {
    ok = false;
  }
  cmdAvailCache.set(command, { ok, expiresAt: now + CMD_AVAIL_TTL_MS });
  return ok;
}

export function buildExternalAcpByokEnv(
  agentId: string,
  creds: { apiKey: string; baseUrl: string; model?: string; protocol?: string },
): Record<string, string> {
  const cleanUrl = (creds.baseUrl || "").trim().replace(/\/+$/, "");
  const anthropicBase = cleanUrl.replace(/\/v1$/i, "");
  const model = (creds.model || "").trim();
  const key = (creds.apiKey || "").trim();
  const env: Record<string, string> = {};
  if (!key) return env;

  if (agentId === "claude-code") {
    env.ANTHROPIC_API_KEY = key;
    if (anthropicBase) env.ANTHROPIC_BASE_URL = anthropicBase;
    if (model) {
      env.ANTHROPIC_MODEL = model;
      env.ANTHROPIC_DEFAULT_OPUS_MODEL = model;
      env.ANTHROPIC_DEFAULT_SONNET_MODEL = model;
      env.ANTHROPIC_DEFAULT_HAIKU_MODEL = model;
      env.ANTHROPIC_SMALL_FAST_MODEL = model;
    }
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
    return env;
  }
  if (agentId === "codex") {
    env.OPENAI_API_KEY = key;
    if (cleanUrl) env.OPENAI_BASE_URL = cleanUrl;
    if (model) env.CODEX_MODEL = model;
    return env;
  }
  if (agentId === "gemini") {
    env.GEMINI_API_KEY = key;
    const geminiBase = cleanUrl.replace(/\/(?:v1beta|v1)$/i, "");
    if (geminiBase && !/generativelanguage\.googleapis\.com/i.test(geminiBase)) {
      env.GOOGLE_GEMINI_BASE_URL = geminiBase;
    }
    if (model) env.GEMINI_MODEL = model;
    return env;
  }
  // Custom external ACP agent: expose ONLY the key matching creds.protocol (avoid leaking across unrelated providers)
  const proto = (creds.protocol || "openai").toLowerCase();
  if (proto === "anthropic") {
    env.ANTHROPIC_API_KEY = key;
    if (anthropicBase) env.ANTHROPIC_BASE_URL = anthropicBase;
  } else if (proto === "gemini") {
    env.GEMINI_API_KEY = key;
    const geminiBase = cleanUrl.replace(/\/(?:v1beta|v1)$/i, "");
    if (geminiBase && !/generativelanguage\.googleapis\.com/i.test(geminiBase)) {
      env.GOOGLE_GEMINI_BASE_URL = geminiBase;
    }
  } else {
    env.OPENAI_API_KEY = key;
    if (cleanUrl) env.OPENAI_BASE_URL = cleanUrl;
  }
  if (model) env.DANCODER_ACP_MODEL = model;
  return env;
}
