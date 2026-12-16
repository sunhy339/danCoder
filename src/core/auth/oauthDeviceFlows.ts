import crypto from "node:crypto";
import type { ProxyMode } from "../../contracts/types.js";
import { proxyFetch } from "../proxyFetch.js";
import type { PendingOAuthSession } from "./oauthProviders.js";
import type { OAuthCredentialStore, OfficialAuthProviderId } from "./oauthStore.js";
import {
  GITHUB_ACCESS_TOKEN_URL,
  GITHUB_COPILOT_CLIENT_ID,
  GITHUB_DEVICE_CODE_URL,
  QWEN_CLIENT_ID,
  QWEN_DEVICE_CODE_URL,
  QWEN_TOKEN_URL,
  exchangeCopilotSessionToken,
  fetchGitHubLogin,
} from "./oauthTokenRefresh.js";

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Aborted"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface DeviceFlowContext {
  store: OAuthCredentialStore;
  defaultQwenBaseUrl: string;
  registerActive: (id: OfficialAuthProviderId, session: PendingOAuthSession, cancel: () => void) => void;
  clearActive: (id: OfficialAuthProviderId) => void;
  proxy?: { proxyMode?: ProxyMode; proxyUrl?: string };
  onComplete?: (providerId: OfficialAuthProviderId, ok: boolean, error?: string) => void;
}

export async function runGitHubCopilotDeviceFlow(ctx: DeviceFlowContext): Promise<PendingOAuthSession> {
  const res = await proxyFetch(
    GITHUB_DEVICE_CODE_URL,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": "DanCoder/0.1.0",
      },
      body: JSON.stringify({ client_id: GITHUB_COPILOT_CLIENT_ID, scope: "read:user" }),
    },
    ctx.proxy,
  );
  if (!res.ok) {
    throw new Error(`GitHub Device Flow 初始化失败 (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }
  const init = (await res.json()) as {
    device_code: string;
    user_code: string;
    verification_uri: string;
    expires_in?: number;
    interval?: number;
  };
  const ac = new AbortController();
  const now = Date.now();
  const expiresAt = now + (init.expires_in ?? 900) * 1000;
  const session: PendingOAuthSession = {
    providerId: "github-copilot",
    flowType: "device-code",
    status: "pending",
    authUrl: init.verification_uri,
    verificationUri: init.verification_uri,
    userCode: init.user_code,
    startedAt: now,
    expiresAt,
  };
  ctx.registerActive("github-copilot", session, () => {
    session.status = "cancelled";
    ac.abort();
  });

  void (async () => {
    let intervalMs = Math.max(5, init.interval ?? 5) * 1000;
    try {
      while (!ac.signal.aborted && Date.now() < expiresAt) {
        await sleep(intervalMs, ac.signal);
        const pollRes = await proxyFetch(
          GITHUB_ACCESS_TOKEN_URL,
          {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
              "User-Agent": "DanCoder/0.1.0",
            },
            body: JSON.stringify({
              client_id: GITHUB_COPILOT_CLIENT_ID,
              device_code: init.device_code,
              grant_type: "urn:ietf:params:oauth:grant-type:device_code",
            }),
            signal: ac.signal,
          },
          ctx.proxy,
        );
        const data = (await pollRes.json()) as {
          access_token?: string;
          error?: string;
          error_description?: string;
        };
        if (data.access_token) {
          const copilot = await exchangeCopilotSessionToken(data.access_token, ctx.proxy);
          const accountLabel = (await fetchGitHubLogin(data.access_token, ctx.proxy)) ?? "GitHub Copilot";
          ctx.store.save({
            providerId: "github-copilot",
            accessToken: data.access_token,
            sessionToken: copilot.token,
            sessionExpiresAt: copilot.expiresAt,
            resourceUrl: copilot.endpoint,
            accountLabel,
            obtainedAt: Date.now(),
          });
          ctx.clearActive("github-copilot");
          ctx.onComplete?.("github-copilot", true);
          return;
        }
        if (data.error === "authorization_pending") continue;
        if (data.error === "slow_down") {
          intervalMs += 5000;
          continue;
        }
        throw new Error(data.error_description || data.error || "GitHub 授权失败");
      }
      if (!ac.signal.aborted) {
        throw new Error("GitHub 授权码已过期，请重新发起登录");
      }
    } catch (err) {
      if (ac.signal.aborted) return;
      const msg = (err as Error).message || String(err);
      session.status = "failed";
      session.error = msg;
      ctx.clearActive("github-copilot");
      ctx.onComplete?.("github-copilot", false, msg);
    }
  })();

  return { ...session };
}

export async function runQwenDeviceFlow(ctx: DeviceFlowContext): Promise<PendingOAuthSession> {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const form = new URLSearchParams({
    client_id: QWEN_CLIENT_ID,
    scope: "openid profile email model.completion",
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  const res = await proxyFetch(
    QWEN_DEVICE_CODE_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: form.toString(),
    },
    ctx.proxy,
  );
  if (!res.ok) {
    throw new Error(`Qwen OAuth 初始化失败 (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }
  const init = (await res.json()) as {
    device_code: string;
    user_code: string;
    verification_uri: string;
    verification_uri_complete?: string;
    expires_in?: number;
    interval?: number;
  };
  const ac = new AbortController();
  const now = Date.now();
  const expiresAt = now + (init.expires_in ?? 600) * 1000;
  const authUrl = init.verification_uri_complete || init.verification_uri;
  const session: PendingOAuthSession = {
    providerId: "qwen",
    flowType: "device-code",
    status: "pending",
    authUrl,
    verificationUri: init.verification_uri,
    userCode: init.user_code,
    startedAt: now,
    expiresAt,
  };
  ctx.registerActive("qwen", session, () => {
    session.status = "cancelled";
    ac.abort();
  });

  void (async () => {
    let intervalMs = Math.max(3, init.interval ?? 5) * 1000;
    try {
      while (!ac.signal.aborted && Date.now() < expiresAt) {
        await sleep(intervalMs, ac.signal);
        const pollBody = new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          client_id: QWEN_CLIENT_ID,
          device_code: init.device_code,
          code_verifier: verifier,
        });
        const pollRes = await proxyFetch(
          QWEN_TOKEN_URL,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              Accept: "application/json",
            },
            body: pollBody.toString(),
            signal: ac.signal,
          },
          ctx.proxy,
        );
        const data = (await pollRes.json()) as {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
          resource_url?: string;
          error?: string;
          error_description?: string;
        };
        if (data.access_token) {
          const rawUrl = data.resource_url?.trim();
          const normalizedUrl = rawUrl
            ? rawUrl.startsWith("http")
              ? rawUrl.replace(/\/+$/, "").endsWith("/v1")
                ? rawUrl.replace(/\/+$/, "")
                : `${rawUrl.replace(/\/+$/, "")}/v1`
              : `https://${rawUrl.replace(/\/+$/, "")}/v1`
            : ctx.defaultQwenBaseUrl;
          ctx.store.save({
            providerId: "qwen",
            accessToken: data.access_token,
            refreshToken: data.refresh_token,
            expiresAt: data.expires_in ? Date.now() + data.expires_in * 1000 : undefined,
            resourceUrl: normalizedUrl,
            accountLabel: "Qwen 官方账号",
            obtainedAt: Date.now(),
          });
          ctx.clearActive("qwen");
          ctx.onComplete?.("qwen", true);
          return;
        }
        if (data.error === "authorization_pending") continue;
        if (data.error === "slow_down") {
          intervalMs = Math.min(15_000, intervalMs + 3000);
          continue;
        }
        throw new Error(data.error_description || data.error || "Qwen 授权失败");
      }
      if (!ac.signal.aborted) {
        throw new Error("Qwen 授权码已过期，请重新发起登录");
      }
    } catch (err) {
      if (ac.signal.aborted) return;
      const msg = (err as Error).message || String(err);
      session.status = "failed";
      session.error = msg;
      ctx.clearActive("qwen");
      ctx.onComplete?.("qwen", false, msg);
    }
  })();

  return { ...session };
}
