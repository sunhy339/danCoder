import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { McpServerConfig } from "../contracts/types.js";
import { proxyFetch } from "../core/proxyFetch.js";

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

