import { spawn } from "node:child_process";
import {
  defaultOAuthStore,
  defaultOfficialAuthManager,
  getOfficialAuthMeta,
  makeOAuthApiKeyRef,
  type OfficialAuthProviderId,
} from "../../core/auth/index.js";
import {
  launchLocalRuntimeLogin,
  loadLocalRuntimePrefs,
  logoutLocalRuntime,
  probeAllLocalRuntimes,
  saveLocalRuntimePrefs,
  type LocalRuntimeId,
} from "../../extensions/localRuntimeAuth.js";
import { saveUserProviderProfile, saveUserSettings } from "../../input/configLoader.js";
import { readJsonBody, sendJson, type RouteContext } from "./routeContext.js";

function isOfficialProviderId(raw: string): raw is OfficialAuthProviderId {
  return raw === "chatgpt" || raw === "github-copilot" || raw === "qwen" || raw === "openrouter";
}

function isLocalRuntimeId(raw: string): raw is LocalRuntimeId {
  return raw === "antigravity" || raw === "codex" || raw === "gemini";
}

function openExternalBrowser(url: string): void {
  try {
    if (process.platform === "win32") {
      const child = spawn("cmd.exe", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true });
      child.unref();
    } else if (process.platform === "darwin") {
      const child = spawn("open", [url], { detached: true, stdio: "ignore" });
      child.unref();
    } else {
      const child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
      child.unref();
    }
  } catch {
    // Non-fatal: UI also exposes the URL for manual click
  }
}

function upsertOfficialProfile(providerId: OfficialAuthProviderId, modelOverride?: string): {
  name: string;
  baseUrl: string;
  model: string;
  protocol: ReturnType<typeof getOfficialAuthMeta>["protocol"];
  apiKey: string;
} {
  const meta = getOfficialAuthMeta(providerId);
  const cred = defaultOAuthStore.get(providerId);
  const baseUrl = cred?.resourceUrl?.trim() || meta.defaultBaseUrl;
  const model = modelOverride?.trim() || meta.defaultModel;
  const apiKey = makeOAuthApiKeyRef(providerId);
  saveUserProviderProfile({
    name: meta.profileName,
    protocol: meta.protocol,
    baseUrl,
    apiKey,
    defaultModel: model,
  });
  return { name: meta.profileName, baseUrl, model, protocol: meta.protocol, apiKey };
}

/**
 * Handles official OAuth login flows (/api/auth/official*) and local CLI runtime
 * authentication/preferences (/api/runtimes*).
 */
export async function handleAuthAndRuntimeRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, pathname, controller, buildStateSnapshot, broadcast } = ctx;

  // --- Official OAuth Account Login ---
  if (method === "GET" && pathname === "/api/auth/official") {
    sendJson(res, 200, {
      ok: true,
      providers: defaultOfficialAuthManager.getStatuses(),
      activeApiKeyRef: controller.config.apiKey?.startsWith("oauth:") ? controller.config.apiKey : null,
      activeModel: controller.config.model,
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/auth/official/start") {
    const body = await readJsonBody(req);
    const providerId = String(body.providerId ?? "").trim();
    if (!isOfficialProviderId(providerId)) {
      sendJson(res, 400, { error: `不支持的官方登录渠道: ${providerId}` });
      return true;
    }
    const openBrowser = body.openBrowser !== false;
    const proxy = { proxyMode: controller.config.proxyMode, proxyUrl: controller.config.proxyUrl };
    const session = await defaultOfficialAuthManager.startLogin(providerId, proxy, (pid, ok, error) => {
      if (ok) {
        try {
          upsertOfficialProfile(pid);
        } catch {
          // ignore profile sync failure
        }
      }
      broadcast?.({
        type: "official_auth_update",
        providerId: pid,
        ok,
        error,
        providers: defaultOfficialAuthManager.getStatuses(),
      });
    });
    if (openBrowser && session.authUrl) {
      openExternalBrowser(session.authUrl);
    }
    sendJson(res, 200, {
      ok: true,
      session,
      providers: defaultOfficialAuthManager.getStatuses(),
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/auth/official/cancel") {
    const body = await readJsonBody(req);
    const providerId = String(body.providerId ?? "").trim();
    if (!isOfficialProviderId(providerId)) {
      sendJson(res, 400, { error: "无效的 providerId" });
      return true;
    }
    defaultOfficialAuthManager.cancelLogin(providerId);
    sendJson(res, 200, { ok: true, providers: defaultOfficialAuthManager.getStatuses() });
    return true;
  }

  if (method === "POST" && pathname === "/api/auth/official/logout") {
    const body = await readJsonBody(req);
    const providerId = String(body.providerId ?? "").trim();
    if (!isOfficialProviderId(providerId)) {
      sendJson(res, 400, { error: "无效的 providerId" });
      return true;
    }
    defaultOfficialAuthManager.logout(providerId);
    sendJson(res, 200, { ok: true, providers: defaultOfficialAuthManager.getStatuses() });
    return true;
  }

  if (method === "POST" && pathname === "/api/auth/official/activate") {
    const body = await readJsonBody(req);
    const providerId = String(body.providerId ?? "").trim();
    const requestedModel = typeof body.model === "string" ? body.model.trim() : "";
    if (!isOfficialProviderId(providerId)) {
      sendJson(res, 400, { error: "无效的 providerId" });
      return true;
    }
    const cred = defaultOAuthStore.get(providerId);
    if (!cred?.accessToken) {
      sendJson(res, 400, { error: "请先完成该官方账号授权登录" });
      return true;
    }
    const profile = upsertOfficialProfile(providerId, requestedModel);
    saveUserSettings({
      apiKey: profile.apiKey,
      baseUrl: profile.baseUrl,
      model: profile.model,
      protocol: profile.protocol,
    });
    const existingProviders = controller.config.providers ?? [];
    const idx = existingProviders.findIndex((p) => p.name.toLowerCase() === profile.name.toLowerCase());
    const nextProfile = {
      name: profile.name,
      protocol: profile.protocol,
      baseUrl: profile.baseUrl,
      apiKey: profile.apiKey,
      defaultModel: profile.model,
    };
    if (idx >= 0) existingProviders[idx] = nextProfile;
    else existingProviders.push(nextProfile);
    controller.config.providers = existingProviders;
    controller.updateProviderRuntime({
      apiKey: profile.apiKey,
      baseUrl: profile.baseUrl,
      model: profile.model,
      protocol: profile.protocol,
    });
    const nextState = buildStateSnapshot();
    broadcast?.({ type: "state_snapshot", state: nextState });
    sendJson(res, 200, {
      ok: true,
      activeProvider: profile,
      providers: defaultOfficialAuthManager.getStatuses(),
      state: nextState,
    });
    return true;
  }

  // --- Local CLI Agent Runtimes ---
  if ((method === "GET" || method === "POST") && (pathname === "/api/runtimes" || pathname === "/api/runtimes/refresh")) {
    const connectedIds = new Set(
      controller.acpHarness
        .listAgents()
        .filter((a) => a.active)
        .map((a) => a.id),
    );
    const runtimes = await probeAllLocalRuntimes(connectedIds);
    const prefs = loadLocalRuntimePrefs();
    sendJson(res, 200, { ok: true, runtimes, prefs });
    return true;
  }

  if (method === "POST" && pathname === "/api/runtimes/login") {
    const body = await readJsonBody(req);
    const runtimeId = String(body.runtimeId ?? "").trim();
    if (!isLocalRuntimeId(runtimeId)) {
      sendJson(res, 400, { error: `不支持的本地运行时: ${runtimeId}` });
      return true;
    }
    const result = launchLocalRuntimeLogin(runtimeId);
    sendJson(res, result.ok ? 200 : 500, result);
    return true;
  }

  if (method === "POST" && pathname === "/api/runtimes/logout") {
    const body = await readJsonBody(req);
    const runtimeId = String(body.runtimeId ?? "").trim();
    if (!isLocalRuntimeId(runtimeId)) {
      sendJson(res, 400, { error: `不支持的本地运行时: ${runtimeId}` });
      return true;
    }
    const result = await logoutLocalRuntime(runtimeId);
    const connectedIds = new Set(
      controller.acpHarness
        .listAgents()
        .filter((a) => a.active)
        .map((a) => a.id),
    );
    const runtimes = await probeAllLocalRuntimes(connectedIds);
    sendJson(res, 200, { ...result, runtimes });
    return true;
  }

  if (method === "POST" && pathname === "/api/runtimes/prefs") {
    const body = await readJsonBody(req);
    const patch: Record<string, unknown> = {};
    if (typeof body.showEngineSwitcherInChat === "boolean") {
      patch.showEngineSwitcherInChat = body.showEngineSwitcherInChat;
    }
    if (typeof body.bridgeMcpToRuntimes === "boolean") {
      patch.bridgeMcpToRuntimes = body.bridgeMcpToRuntimes;
    }
    if (
      body.activeChatEngine === "dancoder" ||
      body.activeChatEngine === "antigravity" ||
      body.activeChatEngine === "codex" ||
      body.activeChatEngine === "gemini"
    ) {
      patch.activeChatEngine = body.activeChatEngine;
    }
    const prefs = saveLocalRuntimePrefs(patch);
    broadcast?.({ type: "runtime_prefs_update", prefs });
    sendJson(res, 200, { ok: true, prefs });
    return true;
  }

  return false;
}
