import { proxyFetch } from "../core/proxyFetch.js";

export interface DiscoveredOAuthMeta {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  scopesSupported?: string[];
}

export interface RegisteredOAuthClient {
  clientId: string;
  clientSecret?: string;
}

/**
 * Extracts RFC 9728 `resource_metadata="..."` URL from a WWW-Authenticate header.
 */
export function extractResourceMetadataUrl(wwwAuthenticate: string | null): string | null {
  if (!wwwAuthenticate) return null;
  const m = wwwAuthenticate.match(/resource_metadata="([^"]+)"/i) || wwwAuthenticate.match(/resource_metadata=([^\s,]+)/i);
  const candidate = m?.[1]?.trim();
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.toString();
  } catch {
    // ignore malformed url
  }
  return null;
}

/**
 * Builds RFC 8414 Section 3 Authorization Server Metadata candidate URLs,
 * properly inserting `/.well-known/...` before any path component on the issuer.
 */
export function buildAuthServerMetadataUrls(authServerBase: string, origin: string): string[] {
  const candidates: string[] = [];
  const pushUnique = (u: string) => {
    if (!candidates.includes(u)) candidates.push(u);
  };

  try {
    const parsed = new URL(authServerBase);
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    if (cleanPath && cleanPath !== "/") {
      pushUnique(`${parsed.origin}/.well-known/oauth-authorization-server${cleanPath}`);
      pushUnique(`${parsed.origin}/.well-known/openid-configuration${cleanPath}`);
      pushUnique(`${parsed.origin}${cleanPath}/.well-known/oauth-authorization-server`);
      pushUnique(`${parsed.origin}${cleanPath}/.well-known/openid-configuration`);
    } else {
      pushUnique(`${parsed.origin}/.well-known/oauth-authorization-server`);
      pushUnique(`${parsed.origin}/.well-known/openid-configuration`);
    }
  } catch {
    const trimmed = authServerBase.replace(/\/+$/, "");
    pushUnique(`${trimmed}/.well-known/oauth-authorization-server`);
    pushUnique(`${trimmed}/.well-known/openid-configuration`);
  }

  pushUnique(`${origin}/.well-known/oauth-authorization-server`);
  pushUnique(`${origin}/.well-known/openid-configuration`);
  return candidates;
}

/**
 * Full MCP OAuth 2.0 discovery (RFC 9728 WWW-Authenticate + Protected Resource Metadata + RFC 8414 AS Metadata).
 */
export async function discoverMcpOAuthMetadata(endpoint: string): Promise<DiscoveredOAuthMeta> {
  const u = new URL(endpoint);
  const origin = u.origin;
  const cleanPath = u.pathname.replace(/\/+$/, "");

  // Step 0: Probe endpoint for RFC 9728 WWW-Authenticate resource_metadata hint
  let wwwMetaUrl: string | null = null;
  try {
    const probeRes = await proxyFetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: "{}",
      signal: AbortSignal.timeout(8_000),
    });
    wwwMetaUrl = extractResourceMetadataUrl(probeRes.headers.get("www-authenticate"));
  } catch {
    // proceed to standard well-known paths
  }

  // Step 1: RFC 9728 Protected Resource Metadata
  const prmCandidates: string[] = [];
  if (wwwMetaUrl) prmCandidates.push(wwwMetaUrl);
  if (cleanPath && cleanPath !== "/") {
    prmCandidates.push(`${origin}/.well-known/oauth-protected-resource${cleanPath}`);
  }
  prmCandidates.push(`${origin}/.well-known/oauth-protected-resource`);

  let authServerBase = origin;
  let prmScopes: string[] | undefined;
  for (const prmUrl of [...new Set(prmCandidates)]) {
    try {
      const prmRes = await proxyFetch(prmUrl, { signal: AbortSignal.timeout(10_000) });
      if (!prmRes.ok) continue;
      const prm = (await prmRes.json()) as {
        authorization_servers?: string[];
        scopes_supported?: string[];
      };
      if (Array.isArray(prm.authorization_servers) && prm.authorization_servers[0]) {
        authServerBase = prm.authorization_servers[0].replace(/\/+$/, "");
      }
      if (Array.isArray(prm.scopes_supported) && prm.scopes_supported.length > 0) {
        prmScopes = prm.scopes_supported;
      }
      break;
    } catch {
      // try next candidate
    }
  }

  // Step 2: RFC 8414 Authorization Server Metadata
  for (const url of buildAuthServerMetadataUrls(authServerBase, origin)) {
    try {
      const res = await proxyFetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) continue;
      const meta = (await res.json()) as {
        authorization_endpoint?: string;
        token_endpoint?: string;
        registration_endpoint?: string;
        scopes_supported?: string[];
      };
      if (meta.authorization_endpoint && meta.token_endpoint) {
        return {
          authorizationEndpoint: meta.authorization_endpoint,
          tokenEndpoint: meta.token_endpoint,
          registrationEndpoint: meta.registration_endpoint,
          scopesSupported: meta.scopes_supported ?? prmScopes,
        };
      }
    } catch {
      // try next
    }
  }

  throw new Error(`未能从 ${origin} 发现标准 MCP OAuth 2.0 元数据（.well-known/oauth-authorization-server）。`);
}

/**
 * RFC 7591 Dynamic Client Registration. Fails fast with an actionable error rather than
 * falling back to a nonexistent hardcoded client_id.
 */
export async function registerOAuthClient(
  meta: DiscoveredOAuthMeta,
  redirectUri: string,
  connectorName: string,
): Promise<RegisteredOAuthClient> {
  if (!meta.registrationEndpoint) {
    throw new Error(
      `「${connectorName}」未开放 OAuth 动态客户端注册 (RFC 7591)，无法自动完成浏览器 OAuth 授权，请改用 API Key / PAT 或自定义 MCP 服务。`,
    );
  }

  let regRes: Response;
  try {
    regRes = await proxyFetch(meta.registrationEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_name: "DanCoder Desktop",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new Error(`「${connectorName}」动态注册 OAuth 客户端请求失败：${(err as Error).message}`);
  }

  if (!regRes.ok) {
    if (regRes.status === 403) {
      throw new Error(
        `「${connectorName}」的远程 OAuth 动态注册被服务端拒绝 (HTTP 403)：该服务商当前仅对白名单客户端开放远程 OAuth。请改用本地客户端 MCP 或 API Key 方式接入。`,
      );
    }
    const errText = (await regRes.text().catch(() => "")).slice(0, 160).trim();
    throw new Error(
      `「${connectorName}」动态注册 OAuth 客户端失败 (HTTP ${regRes.status})${errText ? `：${errText}` : ""}`,
    );
  }

  const reg = (await regRes.json()) as { client_id?: string; client_secret?: string };
  if (!reg.client_id) {
    throw new Error(`「${connectorName}」动态注册成功但未返回有效的 client_id。`);
  }
  return {
    clientId: reg.client_id,
    ...(reg.client_secret ? { clientSecret: reg.client_secret } : {}),
  };
}
