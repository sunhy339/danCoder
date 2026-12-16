import crypto from "node:crypto";
import http from "node:http";
import type { ProviderProtocol, ProxyMode } from "../../contracts/types.js";
import { proxyFetch } from "../proxyFetch.js";
import { runGitHubCopilotDeviceFlow, runQwenDeviceFlow } from "./oauthDeviceFlows.js";
import {
  OPENAI_AUTH_URL,
  OPENAI_CALLBACK_PATH,
  OPENAI_CALLBACK_PORT,
  OPENAI_CLIENT_ID,
  OPENAI_TOKEN_URL,
  OPENROUTER_AUTH_URL,
  OPENROUTER_EXCHANGE_URL,
} from "./oauthTokenRefresh.js";
import {
  defaultOAuthStore,
  makeOAuthApiKeyRef,
  type OAuthCredentialStore,
  type OfficialAuthProviderId,
} from "./oauthStore.js";

export interface OfficialAuthProviderMeta {
  id: OfficialAuthProviderId;
  name: string;
  subtitle: string;
  flowType: "pkce-loopback" | "device-code";
  protocol: ProviderProtocol;
  defaultBaseUrl: string;
  defaultModel: string;
  recommendedModels: string[];
  profileName: string;
}

export const OFFICIAL_AUTH_PROVIDERS: OfficialAuthProviderMeta[] = [
  {
    id: "chatgpt",
    name: "ChatGPT 官方",
    subtitle: "通过 ChatGPT 账号完成 OpenAI OAuth — 无需 API 密钥",
    flowType: "pkce-loopback",
    protocol: "openai-responses",
    defaultBaseUrl: "https://chatgpt.com/backend-api/codex",
    defaultModel: "gpt-5.3-codex",
    recommendedModels: ["gpt-5.3-codex", "gpt-5.2-codex", "gpt-5.1-codex", "gpt-5", "o4-mini"],
    profileName: "ChatGPT 官方",
  },
  {
    id: "github-copilot",
    name: "GitHub Copilot",
    subtitle: "通过 GitHub Device Flow 官方授权 — 一次登录可用 GPT / Gemini / Claude",
    flowType: "device-code",
    protocol: "openai",
    defaultBaseUrl: "https://api.githubcopilot.com",
    defaultModel: "gpt-4.1",
    recommendedModels: ["gpt-4.1", "gpt-4o", "claude-sonnet-4", "gemini-2.5-pro", "o3-mini"],
    profileName: "GitHub Copilot",
  },
  {
    id: "openrouter",
    name: "OpenRouter 官方",
    subtitle: "通过 OpenRouter PKCE OAuth 一键下发专属 Key — 聚合全网主流模型",
    flowType: "pkce-loopback",
    protocol: "openai",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "deepseek/deepseek-chat-v3-0324",
    recommendedModels: [
      "deepseek/deepseek-chat-v3-0324",
      "google/gemini-2.5-pro",
      "openai/gpt-4.1",
      "qwen/qwen3-coder",
      "anthropic/claude-sonnet-4",
    ],
    profileName: "OpenRouter 官方",
  },
];

export function getOfficialAuthMeta(id: OfficialAuthProviderId): OfficialAuthProviderMeta {
  const found = OFFICIAL_AUTH_PROVIDERS.find((p) => p.id === id);
  if (found) return found;
  if (id === "qwen") {
    return {
      id: "qwen",
      name: "Qwen 官方账号",
      subtitle: "Qwen OAuth Device Flow（已停止新登录，仅保留旧凭证兼容）",
      flowType: "device-code",
      protocol: "openai",
      defaultBaseUrl: "https://portal.qwen.ai/v1",
      defaultModel: "qwen3-coder-plus",
      recommendedModels: ["qwen3-coder-plus"],
      profileName: "Qwen 官方账号",
    };
  }
  throw new Error(`Unknown official auth provider: ${id}`);
}

export interface PendingOAuthSession {
  providerId: OfficialAuthProviderId;
  flowType: "pkce-loopback" | "device-code";
  status: "pending" | "completed" | "failed" | "cancelled";
  authUrl: string;
  userCode?: string;
  verificationUri?: string;
  startedAt: number;
  expiresAt: number;
  error?: string;
}

export interface OfficialAuthStatusItem {
  meta: OfficialAuthProviderMeta;
  connected: boolean;
  accountLabel?: string;
  expiresAt?: number;
  resourceUrl?: string;
  apiKeyRef: string;
  pending?: PendingOAuthSession;
}

function generatePkce(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

function decodeJwtEmail(token: string): string | undefined {
  try {
    const parts = token.split(".");
    if (parts.length < 2) return undefined;
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<string, unknown>;
    const profile = payload["https://api.openai.com/profile"] as Record<string, unknown> | undefined;
    const email = profile?.email ?? payload.email ?? payload.preferred_username ?? payload.sub;
    return typeof email === "string" && email.trim() ? email.trim() : undefined;
  } catch {
    return undefined;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderCallbackHtml(ok: boolean, providerName: string, message: string): string {
  const safeProvider = escapeHtml(providerName);
  const safeMessage = escapeHtml(message);
  const title = ok ? `${safeProvider} 登录成功` : `${safeProvider} 登录失败`;
  const color = ok ? "#059669" : "#dc2626";
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>
<body style="font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#fafafa;color:#18181b;">
  <div style="max-width:420px;padding:28px 32px;border-radius:16px;background:#fff;border:1px solid #e4e4e7;text-align:center;box-shadow:0 4px 20px rgba(0,0,0,0.05);">
    <div style="font-size:18px;font-weight:600;color:${color};margin-bottom:8px;">${title}</div>
    <div style="font-size:13px;color:#52525b;line-height:1.6;">${safeMessage}</div>
    <div style="margin-top:16px;font-size:12px;color:#a1a1aa;">可以关闭此页面并返回 DanCoder</div>
  </div>
</body></html>`;
}

export class OfficialAuthManager {
  private readonly activeFlows = new Map<
    OfficialAuthProviderId,
    { session: PendingOAuthSession; cancel: () => void }
  >();

  constructor(private readonly store: OAuthCredentialStore = defaultOAuthStore) {}

  getStatuses(): OfficialAuthStatusItem[] {
    return OFFICIAL_AUTH_PROVIDERS.map((meta) => {
      const cred = this.store.get(meta.id);
      const active = this.activeFlows.get(meta.id);
      return {
        meta,
        connected: Boolean(cred?.accessToken),
        accountLabel: cred?.accountLabel,
        expiresAt: cred?.expiresAt,
        resourceUrl: cred?.resourceUrl,
        apiKeyRef: makeOAuthApiKeyRef(meta.id),
        pending: active ? { ...active.session } : undefined,
      };
    });
  }

  cancelLogin(providerId: OfficialAuthProviderId): boolean {
    const entry = this.activeFlows.get(providerId);
    if (!entry) return false;
    entry.cancel();
    this.activeFlows.delete(providerId);
    return true;
  }

  logout(providerId: OfficialAuthProviderId): boolean {
    this.cancelLogin(providerId);
    return this.store.remove(providerId);
  }

  async startLogin(
    providerId: OfficialAuthProviderId,
    proxy?: { proxyMode?: ProxyMode; proxyUrl?: string },
    onComplete?: (providerId: OfficialAuthProviderId, ok: boolean, error?: string) => void,
  ): Promise<PendingOAuthSession> {
    this.cancelLogin(providerId);
    const deviceCtx = {
      store: this.store,
      defaultQwenBaseUrl: "https://portal.qwen.ai/v1",
      registerActive: (id: OfficialAuthProviderId, session: PendingOAuthSession, cancel: () => void) => {
        this.activeFlows.set(id, { session, cancel });
      },
      clearActive: (id: OfficialAuthProviderId) => {
        this.activeFlows.delete(id);
      },
      proxy,
      onComplete,
    };
    switch (providerId) {
      case "chatgpt":
        return this.startChatGptPkce(proxy, onComplete);
      case "openrouter":
        return this.startOpenRouterPkce(proxy, onComplete);
      case "github-copilot":
        return runGitHubCopilotDeviceFlow(deviceCtx);
      case "qwen":
        return runQwenDeviceFlow(deviceCtx);
    }
  }

  private async startChatGptPkce(
    proxy?: { proxyMode?: ProxyMode; proxyUrl?: string },
    onComplete?: (providerId: OfficialAuthProviderId, ok: boolean, error?: string) => void,
  ): Promise<PendingOAuthSession> {
    const { verifier, challenge } = generatePkce();
    const state = crypto.randomBytes(16).toString("hex");
    const redirectUri = `http://localhost:${OPENAI_CALLBACK_PORT}${OPENAI_CALLBACK_PATH}`;
    const authUrl = new URL(OPENAI_AUTH_URL);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", OPENAI_CLIENT_ID);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("scope", "openid profile email offline_access");
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("id_token_add_organizations", "true");
    authUrl.searchParams.set("codex_cli_simplified_flow", "true");

    return this.startLoopbackServer({
      providerId: "chatgpt",
      providerName: "ChatGPT 官方",
      port: OPENAI_CALLBACK_PORT,
      callbackPath: OPENAI_CALLBACK_PATH,
      expectedState: state,
      authUrl: authUrl.toString(),
      onCode: async (code) => {
        const body = new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          client_id: OPENAI_CLIENT_ID,
          code_verifier: verifier,
        });
        const res = await proxyFetch(
          OPENAI_TOKEN_URL,
          {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: body.toString(),
          },
          proxy,
        );
        if (!res.ok) {
          throw new Error(`OpenAI Token 换取失败 (${res.status}): ${(await res.text()).slice(0, 200)}`);
        }
        const json = (await res.json()) as {
          access_token?: string;
          refresh_token?: string;
          id_token?: string;
          expires_in?: number;
        };
        if (!json.access_token) throw new Error("OpenAI 未返回 access_token");
        const expiresAt = json.expires_in ? Date.now() + json.expires_in * 1000 : undefined;
        const accountLabel = decodeJwtEmail(json.id_token || json.access_token) ?? "ChatGPT 账号";
        this.store.save({
          providerId: "chatgpt",
          accessToken: json.access_token,
          refreshToken: json.refresh_token,
          expiresAt,
          accountLabel,
          resourceUrl: getOfficialAuthMeta("chatgpt").defaultBaseUrl,
          obtainedAt: Date.now(),
        });
      },
      onComplete,
    });
  }

  private async startOpenRouterPkce(
    proxy?: { proxyMode?: ProxyMode; proxyUrl?: string },
    onComplete?: (providerId: OfficialAuthProviderId, ok: boolean, error?: string) => void,
  ): Promise<PendingOAuthSession> {
    const { verifier, challenge } = generatePkce();
    const state = crypto.randomBytes(16).toString("hex");
    return this.startLoopbackServer({
      providerId: "openrouter",
      providerName: "OpenRouter 官方",
      port: 0,
      callbackPath: "/oauth/openrouter/callback",
      expectedState: state,
      buildAuthUrl: (actualPort) => {
        const cb = new URL(`http://127.0.0.1:${actualPort}/oauth/openrouter/callback`);
        cb.searchParams.set("state", state);
        const u = new URL(OPENROUTER_AUTH_URL);
        u.searchParams.set("callback_url", cb.toString());
        u.searchParams.set("code_challenge", challenge);
        u.searchParams.set("code_challenge_method", "S256");
        return u.toString();
      },
      onCode: async (code) => {
        const res = await proxyFetch(
          OPENROUTER_EXCHANGE_URL,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }),
          },
          proxy,
        );
        if (!res.ok) {
          throw new Error(`OpenRouter 换取 Key 失败 (${res.status}): ${(await res.text()).slice(0, 200)}`);
        }
        const json = (await res.json()) as { key?: string; user_id?: string };
        if (!json.key) throw new Error("OpenRouter 未返回 API Key");
        this.store.save({
          providerId: "openrouter",
          accessToken: json.key,
          accountLabel: json.user_id ? `OpenRouter (${json.user_id})` : "OpenRouter 已授权",
          resourceUrl: "https://openrouter.ai/api/v1",
          obtainedAt: Date.now(),
        });
      },
      onComplete,
    });
  }

  private async startLoopbackServer(opts: {
    providerId: OfficialAuthProviderId;
    providerName: string;
    port: number;
    callbackPath: string;
    expectedState?: string;
    authUrl?: string;
    buildAuthUrl?: (actualPort: number) => string;
    onCode: (code: string) => Promise<void>;
    onComplete?: (providerId: OfficialAuthProviderId, ok: boolean, error?: string) => void;
  }): Promise<PendingOAuthSession> {
    let settled = false;
    let handling = false;
    const closeServer = () => {
      try {
        server.close();
        server.closeAllConnections?.();
      } catch {
        // ignore
      }
    };
    const server = http.createServer(async (req, res) => {
      if (settled) {
        res.writeHead(410, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("OAuth flow already completed.");
        return;
      }
      try {
        const parsed = new URL(req.url ?? "/", "http://localhost");
        if (parsed.pathname !== opts.callbackPath) {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        if (handling) {
          res.writeHead(409, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("OAuth callback already in progress.");
          return;
        }
        handling = true;
        const errParam = parsed.searchParams.get("error");
        const code = parsed.searchParams.get("code");
        const state = parsed.searchParams.get("state");
        if (errParam) throw new Error(parsed.searchParams.get("error_description") || errParam);
        if (opts.expectedState && state !== opts.expectedState) throw new Error("OAuth state 校验失败，请重试");
        if (!code) throw new Error("回调中缺少授权码 code");
        await opts.onCode(code);
        if (settled) {
          res.writeHead(410, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("OAuth flow already cancelled or timed out.");
          return;
        }
        settled = true;
        clearTimeout(timeoutId);
        this.activeFlows.delete(opts.providerId);
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderCallbackHtml(true, opts.providerName, "账号授权已完成，DanCoder 已保存凭证并可直接使用。"));
        setTimeout(closeServer, 300).unref?.();
        opts.onComplete?.(opts.providerId, true);
      } catch (err) {
        if (settled) return;
        const msg = (err as Error).message || String(err);
        settled = true;
        clearTimeout(timeoutId);
        const cur = this.activeFlows.get(opts.providerId);
        if (cur) {
          cur.session.status = "failed";
          cur.session.error = msg;
        }
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderCallbackHtml(false, opts.providerName, msg));
        setTimeout(closeServer, 300).unref?.();
        opts.onComplete?.(opts.providerId, false, msg);
      }
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(opts.port, "127.0.0.1", () => resolve());
    });

    const addr = server.address();
    const actualPort = typeof addr === "object" && addr ? addr.port : opts.port;
    const finalAuthUrl = opts.authUrl ?? opts.buildAuthUrl?.(actualPort) ?? "";
    const now = Date.now();
    const session: PendingOAuthSession = {
      providerId: opts.providerId,
      flowType: "pkce-loopback",
      status: "pending",
      authUrl: finalAuthUrl,
      startedAt: now,
      expiresAt: now + 5 * 60 * 1000,
    };

    const timeoutId = setTimeout(() => {
      if (settled) return;
      settled = true;
      closeServer();
      this.activeFlows.delete(opts.providerId);
      opts.onComplete?.(opts.providerId, false, "登录超时（5 分钟未完成回调）");
    }, 5 * 60 * 1000);
    timeoutId.unref?.();

    this.activeFlows.set(opts.providerId, {
      session,
      cancel: () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        session.status = "cancelled";
        closeServer();
      },
    });
    return { ...session };
  }
}

export const defaultOfficialAuthManager = new OfficialAuthManager();
