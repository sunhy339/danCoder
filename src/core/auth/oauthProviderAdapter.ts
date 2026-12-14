import type { LLMProvider, LLMRequestPayload, ProxyMode, StreamChunk } from "../../contracts/types.js";
import { resolveFreshOfficialToken } from "./oauthTokenRefresh.js";
import { defaultOAuthStore, type OAuthCredentialStore, type OfficialAuthProviderId } from "./oauthStore.js";

export type InnerProviderFactory = (resolved: {
  apiKey: string;
  baseUrl: string;
  extraHeaders?: Record<string, string>;
}) => LLMProvider;

/**
 * Decorator around any LLMProvider that transparently resolves and refreshes
 * OAuth credentials (ChatGPT / GitHub Copilot / Qwen / OpenRouter) before each call.
 */
export class OAuthRefreshingProvider implements LLMProvider {
  readonly name: string;

  constructor(
    private readonly providerId: OfficialAuthProviderId,
    private readonly fallbackBaseUrl: string,
    private readonly factory: InnerProviderFactory,
    private readonly proxy?: { proxyMode?: ProxyMode; proxyUrl?: string },
    private readonly store: OAuthCredentialStore = defaultOAuthStore,
  ) {
    this.name = `oauth-${providerId}`;
  }

  private async createFreshInner(): Promise<LLMProvider> {
    const fresh = await resolveFreshOfficialToken(this.providerId, this.store, this.proxy);
    const baseUrl = this.fallbackBaseUrl?.trim() ? this.fallbackBaseUrl : fresh.baseUrl;
    return this.factory({
      apiKey: fresh.token,
      baseUrl: fresh.baseUrl || baseUrl,
      extraHeaders: fresh.extraHeaders,
    });
  }

  async *stream(payload: LLMRequestPayload): AsyncGenerator<StreamChunk> {
    const inner = await this.createFreshInner();
    yield* inner.stream(payload);
  }

  async listModels(): Promise<string[]> {
    const inner = await this.createFreshInner();
    if (!inner.listModels) return [];
    return inner.listModels();
  }
}
