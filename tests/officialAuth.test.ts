import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OFFICIAL_AUTH_PROVIDERS,
  OAuthCredentialStore,
  OAuthRefreshingProvider,
  makeOAuthApiKeyRef,
  parseOAuthApiKeyRef,
  resolveFreshOfficialToken,
} from "../src/core/auth/index.js";
import { loadLocalRuntimePrefs, saveLocalRuntimePrefs } from "../src/extensions/localRuntimeAuth.js";

function makeTempFile(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-auth-test-"));
  return path.join(dir, name);
}

describe("Official OAuth Credential Store & Adapter", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("saves, reads, lists, and removes official credentials atomically", () => {
    const file = makeTempFile("oauth.json");
    const store = new OAuthCredentialStore(file);

    expect(store.get("openrouter")).toBeNull();
    store.save({
      providerId: "openrouter",
      accessToken: "sk-or-v1-test",
      accountLabel: "tester",
      resourceUrl: "https://openrouter.ai/api/v1",
      obtainedAt: Date.now(),
    });

    const loaded = store.get("openrouter");
    expect(loaded?.accessToken).toBe("sk-or-v1-test");
    expect(loaded?.accountLabel).toBe("tester");
    expect(store.list()).toHaveLength(1);

    expect(store.remove("openrouter")).toBe(true);
    expect(store.get("openrouter")).toBeNull();
  });

  it("encodes and parses oauth:<providerId> refs safely", () => {
    expect(makeOAuthApiKeyRef("github-copilot")).toBe("oauth:github-copilot");
    expect(parseOAuthApiKeyRef("oauth:chatgpt")).toBe("chatgpt");
    expect(parseOAuthApiKeyRef("oauth:github-copilot")).toBe("github-copilot");
    expect(parseOAuthApiKeyRef("oauth:qwen")).toBe("qwen");
    expect(parseOAuthApiKeyRef("oauth:openrouter")).toBe("openrouter");
    expect(parseOAuthApiKeyRef("oauth:unknown")).toBeNull();
    expect(parseOAuthApiKeyRef("sk-123456")).toBeNull();
    // Discontinued Qwen OAuth device flow is excluded from active UI login cards
    expect(OFFICIAL_AUTH_PROVIDERS.some((p) => p.id === "qwen")).toBe(false);
  });

  it("returns cached non-expired GitHub Copilot session token with required headers", async () => {
    const file = makeTempFile("copilot.json");
    const store = new OAuthCredentialStore(file);
    store.save({
      providerId: "github-copilot",
      accessToken: "ghu_primary",
      sessionToken: "tid=cached_session",
      sessionExpiresAt: Date.now() + 10 * 60 * 1000,
      resourceUrl: "https://api.githubcopilot.com",
      obtainedAt: Date.now(),
    });

    const resolved = await resolveFreshOfficialToken("github-copilot", store);
    expect(resolved.token).toBe("tid=cached_session");
    expect(resolved.baseUrl).toBe("https://api.githubcopilot.com");
    expect(resolved.extraHeaders?.["Copilot-Integration-Id"]).toBe("vscode-chat");
  });

  it("OAuthRefreshingProvider delegates listModels with fresh token", async () => {
    const file = makeTempFile("adapter.json");
    const store = new OAuthCredentialStore(file);
    store.save({
      providerId: "openrouter",
      accessToken: "sk-or-v1-live",
      resourceUrl: "https://openrouter.ai/api/v1",
      obtainedAt: Date.now(),
    });

    let capturedKey = "";
    const adapter = new OAuthRefreshingProvider(
      "openrouter",
      "https://openrouter.ai/api/v1",
      ({ apiKey }) => {
        capturedKey = apiKey;
        return {
          name: "mock-inner",
          async *stream() {
            yield { type: "done", finishReason: "stop" };
          },
          async listModels() {
            return ["deepseek/deepseek-chat-v3-0324", "google/gemini-2.5-pro"];
          },
        };
      },
      undefined,
      store,
    );

    const models = await adapter.listModels();
    expect(capturedKey).toBe("sk-or-v1-live");
    expect(models).toContain("google/gemini-2.5-pro");
  });

  it("persists local runtime preferences cleanly", () => {
    const file = makeTempFile("runtime-prefs.json");
    const initial = loadLocalRuntimePrefs(file);
    expect(initial.showEngineSwitcherInChat).toBe(true);
    expect(initial.activeChatEngine).toBe("dancoder");

    const updated = saveLocalRuntimePrefs(
      { showEngineSwitcherInChat: false, activeChatEngine: "antigravity" },
      file,
    );
    expect(updated.showEngineSwitcherInChat).toBe(false);
    expect(updated.activeChatEngine).toBe("antigravity");
    expect(loadLocalRuntimePrefs(file).activeChatEngine).toBe("antigravity");
  });
});
