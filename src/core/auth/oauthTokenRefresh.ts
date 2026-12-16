import type { ProxyMode } from "../../contracts/types.js";
import { proxyFetch } from "../proxyFetch.js";
import {
  defaultOAuthStore,
  type OAuthCredentialStore,
  type OfficialAuthCredential,
  type OfficialAuthProviderId,
} from "./oauthStore.js";

export const OPENAI_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
export const OPENAI_AUTH_URL = "https://auth.openai.com/oauth/authorize";
export const OPENAI_TOKEN_URL = "https://auth.openai.com/oauth/token";
export const OPENAI_CALLBACK_PORT = 1455;
export const OPENAI_CALLBACK_PATH = "/auth/callback";

export const GITHUB_COPILOT_CLIENT_ID = "Iv1.b507a08c87ecfe98";
export const GITHUB_DEVICE_CODE_URL = "https://github.com/login/device/code";
export const GITHUB_ACCESS_TOKEN_URL = "https://github.com/login/oauth/access_token";
export const GITHUB_COPILOT_TOKEN_URL = "https://api.github.com/copilot_internal/v2/token";

export const QWEN_CLIENT_ID = "f0304373b74a44d2b584a3fb70ca9e56";
export const QWEN_DEVICE_CODE_URL = "https://chat.qwen.ai/api/v1/oauth2/device/code";
export const QWEN_TOKEN_URL = "https://chat.qwen.ai/api/v1/oauth2/token";

export const OPENROUTER_AUTH_URL = "https://openrouter.ai/auth";
export const OPENROUTER_EXCHANGE_URL = "https://openrouter.ai/api/v1/auth/keys";

const COPILOT_EXTRA_HEADERS: Record<string, string> = {
  "Editor-Version": "vscode/1.99.0",
  "Editor-Plugin-Version": "copilot-chat/0.26.0",
  "Copilot-Integration-Id": "vscode-chat",
};

const DEFAULT_BASE_URLS: Record<OfficialAuthProviderId, string> = {
  chatgpt: "https://chatgpt.com/backend-api/codex",
  "github-copilot": "https://api.githubcopilot.com",
  qwen: "https://portal.qwen.ai/v1",
  openrouter: "https://openrouter.ai/api/v1",
};

const DISPLAY_NAMES: Record<OfficialAuthProviderId, string> = {
  chatgpt: "ChatGPT 官方",
  "github-copilot": "GitHub Copilot",
  qwen: "Qwen 官方账号",
  openrouter: "OpenRouter 官方",
};

export async function exchangeCopilotSessionToken(
  githubAccessToken: string,
  proxy?: { proxyMode?: ProxyMode; proxyUrl?: string },
): Promise<{ token: string; expiresAt: number; endpoint: string }> {
  const res = await proxyFetch(
    GITHUB_COPILOT_TOKEN_URL,
    {
      method: "GET",
      headers: {
        Authorization: `token ${githubAccessToken}`,
        Accept: "application/json",
        "Editor-Version": "vscode/1.99.0",
        "Editor-Plugin-Version": "copilot-chat/0.26.0",
        "User-Agent": "GitHubCopilotChat/0.26.0",
      },
    },
    proxy,
  );
  if (!res.ok) {
    throw new Error(
      `换取 GitHub Copilot 会话令牌失败 (${res.status})，请确认账号已开通 Copilot：${(await res.text()).slice(0, 180)}`,
    );
  }
  const data = (await res.json()) as {
    token?: string;
    expires_at?: number;
    endpoints?: { api?: string };
  };
  if (!data.token) throw new Error("GitHub Copilot 未返回会话令牌");
  return {
    token: data.token,
    expiresAt: data.expires_at ? data.expires_at * 1000 : Date.now() + 25 * 60 * 1000,
    endpoint: data.endpoints?.api?.replace(/\/+$/, "") || DEFAULT_BASE_URLS["github-copilot"],
  };
}

export async function fetchGitHubLogin(
  githubAccessToken: string,
  proxy?: { proxyMode?: ProxyMode; proxyUrl?: string },
): Promise<string | undefined> {
  try {
    const res = await proxyFetch(
      "https://api.github.com/user",
      {
        headers: {
          Authorization: `Bearer ${githubAccessToken}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "DanCoder/0.1.0",
        },
      },
      proxy,
    );
    if (!res.ok) return undefined;
    const data = (await res.json()) as { login?: string };
    return data.login ? `@${data.login}` : undefined;
  } catch {
    return undefined;
  }
}

type ResolvedOfficialToken = { token: string; baseUrl: string; extraHeaders?: Record<string, string> };

/** Per-store single-flight refresh lock to prevent concurrent refresh-token rotation races. */
const inFlightRefreshes = new WeakMap<
  OAuthCredentialStore,
  Map<OfficialAuthProviderId, Promise<ResolvedOfficialToken>>
>();

function getStoreRefreshMap(
  store: OAuthCredentialStore,
): Map<OfficialAuthProviderId, Promise<ResolvedOfficialToken>> {
  let map = inFlightRefreshes.get(store);
  if (!map) {
    map = new Map();
    inFlightRefreshes.set(store, map);
  }
  return map;
}

/**
 * Resolves a fresh bearer token + baseUrl for an OfficialAuthProviderId,
 * proactively refreshing expired OAuth or Copilot session tokens with single-flight locking.
 */
export async function resolveFreshOfficialToken(
  providerId: OfficialAuthProviderId,
  store: OAuthCredentialStore = defaultOAuthStore,
  proxy?: { proxyMode?: ProxyMode; proxyUrl?: string },
): Promise<ResolvedOfficialToken> {
  const lockMap = getStoreRefreshMap(store);
  const existing = lockMap.get(providerId);
  if (existing) return existing;

  const task = resolveFreshOfficialTokenUncached(providerId, store, proxy).finally(() => {
    if (lockMap.get(providerId) === task) {
      lockMap.delete(providerId);
    }
  });
  lockMap.set(providerId, task);
  return task;
}

async function resolveFreshOfficialTokenUncached(
  providerId: OfficialAuthProviderId,
  store: OAuthCredentialStore,
  proxy?: { proxyMode?: ProxyMode; proxyUrl?: string },
): Promise<ResolvedOfficialToken> {
  const cred = store.get(providerId);
  if (!cred?.accessToken) {
    throw new Error(`尚未登录 ${DISPLAY_NAMES[providerId]}，请先在「设置 → 官方账号」中完成授权。`);
  }
  const marginMs = 90_000;
  const now = Date.now();

  if (providerId === "github-copilot") {
    if (!cred.sessionToken || !cred.sessionExpiresAt || cred.sessionExpiresAt - now < marginMs) {
      const fresh = await exchangeCopilotSessionToken(cred.accessToken, proxy);
      store.save({
        ...cred,
        sessionToken: fresh.token,
        sessionExpiresAt: fresh.expiresAt,
        resourceUrl: fresh.endpoint,
      });
      return { token: fresh.token, baseUrl: fresh.endpoint, extraHeaders: COPILOT_EXTRA_HEADERS };
    }
    return {
      token: cred.sessionToken,
      baseUrl: cred.resourceUrl || DEFAULT_BASE_URLS["github-copilot"],
      extraHeaders: COPILOT_EXTRA_HEADERS,
    };
  }

  if (providerId === "chatgpt" && cred.refreshToken && cred.expiresAt && cred.expiresAt - now < marginMs) {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: cred.refreshToken,
      client_id: OPENAI_CLIENT_ID,
    });
    const res = await proxyFetch(
      OPENAI_TOKEN_URL,
      { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: body.toString() },
      proxy,
    );
    if (res.ok) {
      const json = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
      if (json.access_token) {
        const updated: OfficialAuthCredential = {
          ...cred,
          accessToken: json.access_token,
          refreshToken: json.refresh_token || cred.refreshToken,
          expiresAt: json.expires_in ? Date.now() + json.expires_in * 1000 : cred.expiresAt,
        };
        store.save(updated);
        return { token: updated.accessToken, baseUrl: updated.resourceUrl || DEFAULT_BASE_URLS.chatgpt };
      }
    }
  }

  if (providerId === "qwen" && cred.refreshToken && cred.expiresAt && cred.expiresAt - now < marginMs) {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: cred.refreshToken,
      client_id: QWEN_CLIENT_ID,
    });
    const res = await proxyFetch(
      QWEN_TOKEN_URL,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: body.toString(),
      },
      proxy,
    );
    if (res.ok) {
      const json = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
      if (json.access_token) {
        const updated: OfficialAuthCredential = {
          ...cred,
          accessToken: json.access_token,
          refreshToken: json.refresh_token || cred.refreshToken,
          expiresAt: json.expires_in ? Date.now() + json.expires_in * 1000 : cred.expiresAt,
        };
        store.save(updated);
        return { token: updated.accessToken, baseUrl: updated.resourceUrl || DEFAULT_BASE_URLS.qwen };
      }
    }
  }

  return {
    token: cred.accessToken,
    baseUrl: cred.resourceUrl || DEFAULT_BASE_URLS[providerId],
  };
}
