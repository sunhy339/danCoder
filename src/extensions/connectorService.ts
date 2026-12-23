import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { McpServerConfig } from "../contracts/types.js";
import { proxyFetch } from "../core/proxyFetch.js";
import { HOSTED_CONNECTOR_CATALOG } from "./connectorCatalog.js";
import {
  discoverMcpOAuthMetadata,
  registerOAuthClient,
  type DiscoveredOAuthMeta,
} from "./connectorOAuth.js";

export { HOSTED_CONNECTOR_CATALOG };

export type ConnectorRegion = "china" | "global";
export type ConnectorCategory =
  | "office"
  | "development"
  | "search"
  | "maps"
  | "data"
  | "design"
  | "productivity"
  | "legal";

export type ConnectorAuthSpec =
  | { type: "none" }
  | { type: "api-key"; headerName?: string; queryParam?: string; prefix?: string; label: string; placeholder?: string }
  | { type: "oauth" };

export interface HostedConnectorDef {
  id: string;
  name: string;
  region: ConnectorRegion;
  category: ConnectorCategory;
  description: string;
  example: string;
  requirements: string;
  docsUrl: string;
  endpoint: string;
  auth: ConnectorAuthSpec;
}

export type ConnectorRuntimeStatus = "not-installed" | "needs-auth" | "authorizing" | "ready" | "error";

export interface ConnectorStoredState {
  id: string;
  enabled: boolean;
  status: ConnectorRuntimeStatus;
  apiKey?: string;
  oauth?: {
    accessToken: string;
    refreshToken?: string;
    expiresAt?: number;
    tokenEndpoint?: string;
    clientId?: string;
    clientSecret?: string;
  };
  toolCount?: number;
  toolNames?: string[];
  lastCheckedAt?: number;
  lastError?: string;
  updatedAt: number;
}

export interface ConnectorViewDto {
  id: string;
  name: string;
  region: ConnectorRegion;
  category: ConnectorCategory;
  description: string;
  example: string;
  requirements: string;
  docsUrl: string;
  endpoint: string;
  auth: ConnectorAuthSpec;
  status: ConnectorRuntimeStatus;
  enabled: boolean;
  hasCredential: boolean;
  toolCount: number;
  toolNames: string[];
  lastCheckedAt?: number;
  lastError?: string;
}

function getConnectorStateDir(): string {
  return path.join(os.homedir(), ".dancoder", "connectors");
}

function getConnectorStateFile(id: string): string {
  return path.join(getConnectorStateDir(), `${id}.json`);
}

export function loadConnectorState(id: string): ConnectorStoredState | null {
  const file = getConnectorStateFile(id);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as ConnectorStoredState;
  } catch {
    return null;
  }
}

export function saveConnectorState(state: ConnectorStoredState): void {
  const dir = getConnectorStateDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = getConnectorStateFile(state.id);
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function deleteConnectorState(id: string): void {
  const file = getConnectorStateFile(id);
  if (fs.existsSync(file)) {
    fs.rmSync(file, { force: true });
  }
}

export function buildConnectorHeaders(
  def: HostedConnectorDef,
  state: ConnectorStoredState | null,
): Record<string, string> | undefined {
  if (def.auth.type === "none") return undefined;
  if (def.auth.type === "api-key" && state?.apiKey && def.auth.headerName) {
    return {
      [def.auth.headerName]: `${def.auth.prefix ?? ""}${state.apiKey}`,
    };
  }
  if (def.auth.type === "oauth" && state?.oauth?.accessToken) {
    return {
      Authorization: `Bearer ${state.oauth.accessToken}`,
    };
  }
  return undefined;
}

export function buildConnectorEndpoint(
  def: HostedConnectorDef,
  state: ConnectorStoredState | null,
): string {
  if (def.auth.type === "api-key" && def.auth.queryParam && state?.apiKey) {
    const u = new URL(def.endpoint);
    u.searchParams.set(def.auth.queryParam, state.apiKey);
    return u.toString();
  }
  return def.endpoint;
}

export function buildConnectorMcpConfig(
  def: HostedConnectorDef,
  state: ConnectorStoredState | null,
): McpServerConfig {
  const headers = buildConnectorHeaders(def, state);
  return {
    name: `conn_${def.id}`,
    url: buildConnectorEndpoint(def, state),
    ...(headers ? { headers } : {}),
  };
}

/**
 * Parse a JSON-RPC payload returned either as direct application/json or text/event-stream SSE.
 */
export function parseMcpRpcResponse(rawText: string, contentType: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  if (contentType.toLowerCase().includes("text/event-stream") || trimmed.startsWith("event:") || trimmed.startsWith("data:")) {
    const lines = trimmed.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]!.trim();
      if (line.startsWith("data:")) {
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          return JSON.parse(payload) as Record<string, unknown>;
        } catch {
          // keep scanning
        }
      }
    }
    return null;
  }
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Live Streamable HTTP MCP health probe: sends JSON-RPC `initialize` then `tools/list`.
 */
export async function probeHttpMcpEndpoint(
  endpoint: string,
  headers?: Record<string, string>,
  timeoutMs = 12_000,
): Promise<{ ok: boolean; toolCount: number; toolNames: string[]; statusCode?: number; error?: string }> {
  const baseHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    ...(headers ?? {}),
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const initRes = await proxyFetch(endpoint, {
      method: "POST",
      headers: baseHeaders,
      signal: controller.signal,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "dancoder-connector-probe", version: "0.1.0" },
        },
      }),
    });
    if (initRes.status === 401 || initRes.status === 403) {
      return { ok: false, toolCount: 0, toolNames: [], statusCode: initRes.status, error: `鉴权失败 (HTTP ${initRes.status})，请检查 API Key 或重新授权。` };
    }
    if (!initRes.ok) {
      const errBody = (await initRes.text().catch(() => "")).slice(0, 200);
      return { ok: false, toolCount: 0, toolNames: [], statusCode: initRes.status, error: `连接失败 (HTTP ${initRes.status}): ${errBody}` };
    }

    const initCt = initRes.headers.get("content-type") ?? "";
    const initParsed = parseMcpRpcResponse(await initRes.text().catch(() => ""), initCt);
    if (initParsed && typeof initParsed.error === "object" && initParsed.error !== null) {
      const rpcErr = initParsed.error as { message?: string; code?: number };
      return {
        ok: false,
        toolCount: 0,
        toolNames: [],
        statusCode: initRes.status,
        error: `鉴权或初始化失败：${rpcErr.message || `JSON-RPC error ${rpcErr.code ?? ""}`}`,
      };
    }
    if (initParsed && initParsed.status === "0" && typeof initParsed.info === "string") {
      return {
        ok: false,
        toolCount: 0,
        toolNames: [],
        statusCode: initRes.status,
        error: `鉴权失败：${initParsed.info}${initParsed.infocode ? ` (${initParsed.infocode})` : ""}`,
      };
    }

    const sessionId = initRes.headers.get("mcp-session-id");
    const listHeaders: Record<string, string> = {
      ...baseHeaders,
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
    };

    const listRes = await proxyFetch(endpoint, {
      method: "POST",
      headers: listHeaders,
      signal: controller.signal,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      }),
    });
    if (!listRes.ok) {
      return { ok: true, toolCount: 0, toolNames: [], statusCode: listRes.status };
    }
    const ct = listRes.headers.get("content-type") ?? "";
    const parsed = parseMcpRpcResponse(await listRes.text(), ct);
    const result = parsed?.result as { tools?: Array<{ name?: string }> } | undefined;
    const tools = Array.isArray(result?.tools) ? result.tools : [];
    const toolNames = tools.map((t) => String(t.name ?? "")).filter(Boolean);
    return { ok: true, toolCount: toolNames.length, toolNames, statusCode: listRes.status };
  } catch (err) {
    return { ok: false, toolCount: 0, toolNames: [], error: (err as Error).message };
  } finally {
    clearTimeout(timer);
  }
}

export function generatePkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

interface ActiveOAuthFlow {
  connectorId: string;
  state: string;
  server: http.Server;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Manages curated hosted connectors, secure credentials, live health checks,
 * and standard MCP OAuth 2.0 + PKCE browser authorization flows.
 */
export class ConnectorService {
  private activeFlows = new Map<string, ActiveOAuthFlow>();

  constructor(
    private readonly onConnectorSynced?: (mcpConfig: McpServerConfig | null, serverName: string) => Promise<void>,
  ) {}

  getDef(id: string): HostedConnectorDef | undefined {
    return HOSTED_CONNECTOR_CATALOG.find((c) => c.id === id);
  }

  listConnectors(): ConnectorViewDto[] {
    return HOSTED_CONNECTOR_CATALOG.map((def) => {
      const st = loadConnectorState(def.id);
      const isAuthorizing = this.activeFlows.has(def.id);
      const hasCredential =
        def.auth.type === "none"
          ? Boolean(st?.enabled)
          : def.auth.type === "api-key"
            ? Boolean(st?.apiKey)
            : Boolean(st?.oauth?.accessToken);

      const status: ConnectorRuntimeStatus = isAuthorizing
        ? "authorizing"
        : st?.status ?? "not-installed";

      return {
        ...def,
        status,
        enabled: Boolean(st?.enabled),
        hasCredential,
        toolCount: st?.toolCount ?? 0,
        toolNames: st?.toolNames ?? [],
        lastCheckedAt: st?.lastCheckedAt,
        lastError: st?.lastError,
      };
    });
  }

  /**
   * Runtime auto-refresh hook invoked by HttpMcpConnection on HTTP 401 for hosted OAuth connectors (`conn_<id>`).
   */
  async refreshHeadersForServer(serverName: string): Promise<Record<string, string> | null> {
    if (!serverName.startsWith("conn_")) return null;
    const id = serverName.slice("conn_".length);
    const def = this.getDef(id);
    if (!def || def.auth.type !== "oauth") return null;
    const st = loadConnectorState(id);
    if (!st?.oauth?.refreshToken || !st.oauth.tokenEndpoint || !st.oauth.clientId) return null;
    try {
      const body = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: st.oauth.refreshToken,
        client_id: st.oauth.clientId,
      });
      if (st.oauth.clientSecret) body.set("client_secret", st.oauth.clientSecret);
      const r = await proxyFetch(st.oauth.tokenEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: body.toString(),
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) return null;
      const tok = (await r.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
      if (!tok.access_token) return null;
      st.oauth.accessToken = tok.access_token;
      if (tok.refresh_token) st.oauth.refreshToken = tok.refresh_token;
      if (tok.expires_in) st.oauth.expiresAt = Date.now() + tok.expires_in * 1000;
      st.updatedAt = Date.now();
      saveConnectorState(st);
      return buildConnectorHeaders(def, st) ?? null;
    } catch {
      return null;
    }
  }

  /** Returns McpServerConfig entries for all enabled & ready hosted connectors. */
  getActiveMcpConfigs(): McpServerConfig[] {
    const out: McpServerConfig[] = [];
    for (const def of HOSTED_CONNECTOR_CATALOG) {
      const st = loadConnectorState(def.id);
      if (!st?.enabled) continue;
      if (def.auth.type === "api-key" && !st.apiKey) continue;
      if (def.auth.type === "oauth" && !st.oauth?.accessToken) continue;
      out.push(buildConnectorMcpConfig(def, st));
    }
    return out;
  }

  async configureConnector(
    id: string,
    apiKey?: string,
  ): Promise<{ ok: boolean; connector?: ConnectorViewDto; error?: string }> {
    const def = this.getDef(id);
    if (!def) return { ok: false, error: `未知的连接器：${id}` };
    if (def.auth.type === "oauth") {
      return { ok: false, error: `「${def.name}」使用浏览器 OAuth 授权，请点击「去浏览器登录授权」。` };
    }

    const existing = loadConnectorState(id);
    const effectiveKey = def.auth.type === "api-key" ? (apiKey?.trim() || existing?.apiKey || "") : undefined;
    if (def.auth.type === "api-key" && !effectiveKey) {
      return { ok: false, error: `请输入 ${def.auth.label}` };
    }

    const nextState: ConnectorStoredState = {
      id,
      enabled: true,
      status: "needs-auth",
      apiKey: effectiveKey,
      updatedAt: Date.now(),
    };

    const headers = buildConnectorHeaders(def, nextState);
    const probe = await probeHttpMcpEndpoint(buildConnectorEndpoint(def, nextState), headers);
    nextState.lastCheckedAt = Date.now();
    nextState.toolCount = probe.toolCount;
    nextState.toolNames = probe.toolNames;
    if (probe.ok) {
      nextState.status = "ready";
      nextState.lastError = undefined;
    } else {
      nextState.status = "error";
      nextState.lastError = probe.error || "连接校验失败";
    }
    saveConnectorState(nextState);

    if (probe.ok && this.onConnectorSynced) {
      await this.onConnectorSynced(buildConnectorMcpConfig(def, nextState), `conn_${def.id}`);
    }

    const dto = this.listConnectors().find((c) => c.id === id);
    return {
      ok: probe.ok,
      connector: dto,
      error: probe.ok ? undefined : nextState.lastError,
    };
  }

  async checkConnector(id: string): Promise<{ ok: boolean; connector?: ConnectorViewDto; error?: string }> {
    const def = this.getDef(id);
    if (!def) return { ok: false, error: `未知的连接器：${id}` };
    const st = loadConnectorState(id);
    if (!st || !st.enabled) {
      return { ok: false, error: `「${def.name}」尚未连接，请先配置或授权。` };
    }

    // Auto-refresh expired OAuth token when refreshToken is available
    if (
      def.auth.type === "oauth" &&
      st.oauth?.refreshToken &&
      st.oauth.tokenEndpoint &&
      st.oauth.expiresAt &&
      Date.now() > st.oauth.expiresAt - 60_000
    ) {
      try {
        const body = new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: st.oauth.refreshToken,
          ...(st.oauth.clientId ? { client_id: st.oauth.clientId } : {}),
          ...(st.oauth.clientSecret ? { client_secret: st.oauth.clientSecret } : {}),
        });
        const refreshRes = await proxyFetch(st.oauth.tokenEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: body.toString(),
          signal: AbortSignal.timeout(15_000),
        });
        if (refreshRes.ok) {
          const tok = (await refreshRes.json()) as {
            access_token?: string;
            refresh_token?: string;
            expires_in?: number;
          };
          if (tok.access_token) {
            st.oauth.accessToken = tok.access_token;
            if (tok.refresh_token) st.oauth.refreshToken = tok.refresh_token;
            if (tok.expires_in) st.oauth.expiresAt = Date.now() + tok.expires_in * 1000;
          }
        }
      } catch {
        // continue to probe; if 401, status will transition to needs-auth
      }
    }

    const headers = buildConnectorHeaders(def, st);
    const probe = await probeHttpMcpEndpoint(buildConnectorEndpoint(def, st), headers);
    st.lastCheckedAt = Date.now();
    st.updatedAt = Date.now();
    st.toolCount = probe.toolCount;
    st.toolNames = probe.toolNames;
    if (probe.ok) {
      st.status = "ready";
      st.lastError = undefined;
    } else if (probe.statusCode === 401 || probe.statusCode === 403) {
      st.status = "needs-auth";
      st.lastError = probe.error;
    } else {
      st.status = "error";
      st.lastError = probe.error;
    }
    saveConnectorState(st);

    if (probe.ok && this.onConnectorSynced) {
      await this.onConnectorSynced(buildConnectorMcpConfig(def, st), `conn_${def.id}`);
    }

    const dto = this.listConnectors().find((c) => c.id === id);
    return { ok: probe.ok, connector: dto, error: probe.ok ? undefined : st.lastError };
  }

  async disconnectConnector(id: string): Promise<{ ok: boolean; error?: string }> {
    const def = this.getDef(id);
    if (!def) return { ok: false, error: `未知的连接器：${id}` };
    this.cancelOAuthFlow(id);
    deleteConnectorState(id);
    if (this.onConnectorSynced) {
      await this.onConnectorSynced(null, `conn_${def.id}`);
    }
    return { ok: true };
  }

  cancelOAuthFlow(id: string): void {
    const flow = this.activeFlows.get(id);
    if (!flow) return;
    clearTimeout(flow.timer);
    try {
      flow.server.close();
    } catch {
      // ignore
    }
    this.activeFlows.delete(id);
  }

  dispose(): void {
    for (const id of [...this.activeFlows.keys()]) {
      this.cancelOAuthFlow(id);
    }
  }

  async startOAuthFlow(id: string): Promise<{ ok: boolean; authUrl?: string; error?: string }> {
    const def = this.getDef(id);
    if (!def) return { ok: false, error: `未知的连接器：${id}` };
    if (def.auth.type !== "oauth") {
      return { ok: false, error: `「${def.name}」不支持 OAuth 授权。` };
    }

    this.cancelOAuthFlow(id);

    let meta: DiscoveredOAuthMeta;
    try {
      meta = await discoverMcpOAuthMetadata(def.endpoint);
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }

    const { verifier, challenge } = generatePkcePair();
    const stateToken = crypto.randomBytes(16).toString("hex");

    // Start ephemeral loopback callback server
    const server = http.createServer();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      server.close();
      return { ok: false, error: "无法分配本地 OAuth 回调端口。" };
    }
    const redirectUri = `http://127.0.0.1:${addr.port}/oauth/callback`;

    const escapeHtml = (s: string) =>
      s
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

    // Dynamic Client Registration (RFC 7591): register for the current ephemeral redirectUri, never fall back to fake client_id
    let clientId: string;
    let clientSecret: string | undefined;
    try {
      const registered = await registerOAuthClient(meta, redirectUri, def.name);
      clientId = registered.clientId;
      clientSecret = registered.clientSecret;
    } catch (err) {
      server.close();
      return { ok: false, error: (err as Error).message };
    }

    const timer = setTimeout(() => {
      this.cancelOAuthFlow(id);
    }, 5 * 60_000);
    timer.unref?.();

    this.activeFlows.set(id, { connectorId: id, state: stateToken, server, timer });

    let handled = false;
    server.on("request", async (req, res) => {
      try {
        const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${addr.port}`);
        if (reqUrl.pathname !== "/oauth/callback") {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        if (handled) {
          res.writeHead(409, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Authorization callback already handled.");
          return;
        }
        handled = true;
        const code = reqUrl.searchParams.get("code");
        const returnedState = reqUrl.searchParams.get("state");
        const errParam = reqUrl.searchParams.get("error");

        if (errParam || !code || returnedState !== stateToken) {
          const msg = errParam || "授权被取消或 state 校验失败";
          const prev = loadConnectorState(id);
          saveConnectorState({
            ...(prev ?? { id, enabled: false }),
            id,
            status: "error",
            lastError: msg,
            updatedAt: Date.now(),
          });
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
          res.end(`<html><body style="font-family:sans-serif;padding:40px;text-align:center;"><h2>授权未完成</h2><p>${escapeHtml(msg)}</p><p>可关闭此页面返回 DanCoder。</p></body></html>`);
          this.cancelOAuthFlow(id);
          return;
        }

        // Exchange authorization code + PKCE verifier for access token
        const tokenBody = new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          client_id: clientId,
          code_verifier: verifier,
        });
        if (clientSecret) tokenBody.set("client_secret", clientSecret);
        const tokRes = await proxyFetch(meta.tokenEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
          body: tokenBody.toString(),
          signal: AbortSignal.timeout(15_000),
        });
        if (!tokRes.ok) {
          const errText = (await tokRes.text().catch(() => "")).slice(0, 200);
          saveConnectorState({
            id,
            enabled: false,
            status: "error",
            lastError: `换取 Token 失败 (HTTP ${tokRes.status}): ${errText}`,
            updatedAt: Date.now(),
          });
          res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
          res.end(`<html><body style="font-family:sans-serif;padding:40px;text-align:center;"><h2>Token 换取失败</h2><p>请返回 DanCoder 重试。</p></body></html>`);
          this.cancelOAuthFlow(id);
          return;
        }

        const tok = (await tokRes.json()) as {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
        };
        if (!tok.access_token) {
          throw new Error("OAuth 服务未返回 access_token");
        }

        const nextState: ConnectorStoredState = {
          id,
          enabled: true,
          status: "ready",
          oauth: {
            accessToken: tok.access_token,
            refreshToken: tok.refresh_token,
            expiresAt: tok.expires_in ? Date.now() + tok.expires_in * 1000 : undefined,
            tokenEndpoint: meta.tokenEndpoint,
            clientId,
            ...(clientSecret ? { clientSecret } : {}),
          },
          updatedAt: Date.now(),
        };
        const probe = await probeHttpMcpEndpoint(def.endpoint, buildConnectorHeaders(def, nextState));
        nextState.lastCheckedAt = Date.now();
        nextState.toolCount = probe.toolCount;
        nextState.toolNames = probe.toolNames;
        if (!probe.ok) {
          nextState.status = "error";
          nextState.lastError = probe.error;
        }
        saveConnectorState(nextState);

        if (probe.ok && this.onConnectorSynced) {
          await this.onConnectorSynced(buildConnectorMcpConfig(def, nextState), `conn_${def.id}`);
        }

        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          `<html><body style="font-family:sans-serif;padding:40px;text-align:center;"><h2>✅ 「${def.name}」授权成功</h2><p>已自动热加载 ${probe.toolCount} 个工具，现在可以关闭此标签页返回 DanCoder。</p></body></html>`,
        );
        this.cancelOAuthFlow(id);
      } catch (err) {
        const errMsg = (err as Error).message || "未知异常";
        const prev = loadConnectorState(id);
        saveConnectorState({
          ...(prev ?? { id, enabled: false }),
          id,
          status: "error",
          lastError: errMsg,
          updatedAt: Date.now(),
        });
        res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<html><body style="font-family:sans-serif;padding:40px;text-align:center;"><h2>授权回调异常</h2><p>${escapeHtml(errMsg)}</p></body></html>`);
        this.cancelOAuthFlow(id);
      }
    });

    const authUrlObj = new URL(meta.authorizationEndpoint);
    authUrlObj.searchParams.set("response_type", "code");
    authUrlObj.searchParams.set("client_id", clientId);
    authUrlObj.searchParams.set("redirect_uri", redirectUri);
    authUrlObj.searchParams.set("state", stateToken);
    authUrlObj.searchParams.set("code_challenge", challenge);
    authUrlObj.searchParams.set("code_challenge_method", "S256");

    return { ok: true, authUrl: authUrlObj.toString() };
  }
}
