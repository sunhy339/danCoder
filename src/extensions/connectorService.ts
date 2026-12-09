import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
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
  | { type: "api-key"; headerName: string; prefix?: string; label: string; placeholder?: string }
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

export const HOSTED_CONNECTOR_CATALOG: HostedConnectorDef[] = [
  // === 国内托管连接器 (China) ===
  {
    id: "qingflow",
    name: "轻流",
    region: "china",
    category: "productivity",
    description: "查询轻流工作区应用、表单记录与流程协作数据。",
    example: "查看我轻流工作区中有权限的应用，并整理当前待处理事项。",
    requirements: "需要轻流账号并通过浏览器 OAuth 授权，可访问范围继承工作区权限。",
    docsUrl: "https://help-center.qingflow.com/docs/product-guides/qingflow-ai/atgqmmsnnnvogbo3/",
    endpoint: "https://mcp.qingflow.com/mcp",
    auth: { type: "oauth" },
  },
  {
    id: "xmind",
    name: "Xmind",
    region: "china",
    category: "design",
    description: "读取与整理在线思维导图，辅助方案规划与知识归纳。",
    example: "列出我最近打开的 Xmind 在线思维导图，并总结核心分支结构。",
    requirements: "需要 Xmind 国内版账号并通过浏览器 OAuth 授权。",
    docsUrl: "https://xmind.cn/user-guide/xmind-mcp",
    endpoint: "https://app.xmind.cn/api/mcp",
    auth: { type: "oauth" },
  },
  {
    id: "qcc",
    name: "企查查",
    region: "china",
    category: "data",
    description: "检索企业工商主体信息、股权与关联登记资料。",
    example: "查询指定企业的工商登记基础信息，并注明数据来源。",
    requirements: "需要企查查 Agent 平台 API Key，查询额度受账号套餐限制。",
    docsUrl: "https://agent.qcc.com/guide",
    endpoint: "https://agent.qcc.com/mcp/company/stream",
    auth: { type: "api-key", headerName: "Authorization", prefix: "Bearer ", label: "企查查 API Key", placeholder: "输入 API Key" },
  },
  {
    id: "kuaicha",
    name: "同花顺快查",
    region: "china",
    category: "data",
    description: "查询企业工商、经营异常与风险核验信息。",
    example: "查询目标企业的工商登记与经营风险信息，并区分已查到和缺失项。",
    requirements: "需要快查开放平台 API Key（仅限大陆 IP 访问）。",
    docsUrl: "https://open.kuaicha365.com/mcp/",
    endpoint: "https://bizveris.kuaicha365.com/mcp",
    auth: { type: "api-key", headerName: "open-authorization", prefix: "Bearer ", label: "快查 API Key", placeholder: "输入开放平台 Key" },
  },
  {
    id: "variflight",
    name: "飞常准",
    region: "china",
    category: "maps",
    description: "查询航班动态、机场信息与航旅行程状态。",
    example: "查询明天北京飞上海的主要航班计划时间与准点率。",
    requirements: "需要在飞常准 MCP 开放平台获取 MCP Key。",
    docsUrl: "https://app.variflight.com/html/mcp/",
    endpoint: "https://c-gw.variflight.com/chat_message/mcp/api",
    auth: { type: "api-key", headerName: "Authorization", prefix: "Bearer ", label: "飞常准 MCP Key", placeholder: "输入 MCP Key" },
  },
  {
    id: "bazhuayu",
    name: "八爪鱼",
    region: "china",
    category: "data",
    description: "查找采集模板、查看云任务状态与已采集数据。",
    example: "列出八爪鱼数据中心支持的主流采集平台，暂不启动新任务。",
    requirements: "需要八爪鱼账户中心 API Key。",
    docsUrl: "https://www.bazhuayu.com/docs/zh/mcp/guides/clients",
    endpoint: "https://mcp.bazhuayu.com",
    auth: { type: "api-key", headerName: "x-api-key", label: "八爪鱼 API Key", placeholder: "输入 x-api-key" },
  },
  {
    id: "jufa",
    name: "聚法案例",
    region: "china",
    category: "legal",
    description: "检索司法案例，辅助类案研究与裁判观点整理。",
    example: "检索软件著作权侵权纠纷典型案例，整理案号、法院及核心裁判观点。",
    requirements: "需要聚法智能体数据平台 API Key。",
    docsUrl: "https://www.jufaai.com/agent",
    endpoint: "https://www.jufaai.com/mcp/case",
    auth: { type: "api-key", headerName: "Authorization", prefix: "Bearer ", label: "聚法 API Key", placeholder: "输入 API Key" },
  },
  {
    id: "amap",
    name: "高德地图",
    region: "china",
    category: "maps",
    description: "地理编码、POI 检索、驾车/步行/公交路线规划与实时天气查询。",
    example: "用高德地图查询上海虹桥站到陆家嘴的驾车路线与耗时。",
    requirements: "需要高德开放平台 Web 服务 API Key。",
    docsUrl: "https://lbs.amap.com/api/mcp-server/gettingstarted",
    endpoint: "https://mcp.amap.com/mcp",
    auth: { type: "api-key", headerName: "Authorization", prefix: "Bearer ", label: "高德 API Key", placeholder: "输入高德 Key" },
  },
  {
    id: "qveris",
    name: "QVeris",
    region: "china",
    category: "search",
    description: "发现和检索可调用的商业与行业数据工具。",
    example: "查找 QVeris 中适合行业研究的数据工具，并列出参数要求。",
    requirements: "需要 QVeris 托管平台 API Key。",
    docsUrl: "https://qveris.cn/hosted-mcp",
    endpoint: "https://mcp.qveris.cn/mcp",
    auth: { type: "api-key", headerName: "Authorization", prefix: "Bearer ", label: "QVeris API Key", placeholder: "输入 API Key" },
  },

  // === 国际托管连接器 (Global) ===
  {
    id: "context7",
    name: "Context7",
    region: "global",
    category: "development",
    description: "实时拉取任意开源库最新版本官方文档与代码示例，彻底告别过时 API 幻觉。",
    example: "用 Context7 查询 React 19 和 Vite 6 的最新构建配置文档并给出要点。",
    requirements: "免密开箱即用，无需账号即可直接连接。",
    docsUrl: "https://context7.com/",
    endpoint: "https://mcp.context7.com/mcp",
    auth: { type: "none" },
  },
  {
    id: "deepwiki",
    name: "DeepWiki",
    region: "global",
    category: "development",
    description: "免密读取任意公开 GitHub 仓库的架构文档与源码问答，快速吃透陌生开源项目。",
    example: "用 DeepWiki 分析 modelcontextprotocol/typescript-sdk 的核心模块架构。",
    requirements: "免密开箱即用，无需账号即可直接连接。",
    docsUrl: "https://docs.devin.ai/work-with-devin/deepwiki-mcp",
    endpoint: "https://mcp.deepwiki.com/mcp",
    auth: { type: "none" },
  },
  {
    id: "github-remote",
    name: "GitHub",
    region: "global",
    category: "development",
    description: "查询与操作 GitHub 仓库、Issue、Pull Request、代码搜索与 Actions 状态。",
    example: "查看我最近参与的 GitHub 仓库里未关闭的 Pull Request。",
    requirements: "需要 GitHub 账号并通过浏览器 OAuth 授权。",
    docsUrl: "https://github.com/github/github-mcp-server",
    endpoint: "https://api.githubcopilot.com/mcp/",
    auth: { type: "oauth" },
  },
  {
    id: "figma",
    name: "Figma",
    region: "global",
    category: "design",
    description: "读取 Figma 设计稿节点结构、样式 Token 与组件信息，辅助高精度还原前端页面。",
    example: "读取指定 Figma 页面链接的组件层级与颜色字号变量。",
    requirements: "需要 Figma 账号并通过浏览器 OAuth 授权。",
    docsUrl: "https://help.figma.com/hc/en-us/articles/32132100833559",
    endpoint: "https://mcp.figma.com/mcp",
    auth: { type: "oauth" },
  },
  {
    id: "vercel",
    name: "Vercel",
    region: "global",
    category: "development",
    description: "查看 Vercel 项目部署记录、构建日志、域名与环境变量配置。",
    example: "检查我 Vercel 账户最近一次部署的状态和构建日志。",
    requirements: "需要 Vercel 账号并通过浏览器 OAuth 授权。",
    docsUrl: "https://vercel.com/docs/mcp/vercel-mcp",
    endpoint: "https://mcp.vercel.com",
    auth: { type: "oauth" },
  },
  {
    id: "atlassian",
    name: "Atlassian",
    region: "global",
    category: "office",
    description: "检索与协作 Jira 任务单、Sprint 进度和 Confluence 团队知识库文档。",
    example: "列出我 Jira 中当前 Sprint 待办的高优先级任务。",
    requirements: "需要 Atlassian 账号并通过浏览器 OAuth 授权。",
    docsUrl: "https://support.atlassian.com/atlassian-rovo-mcp-server/",
    endpoint: "https://mcp.atlassian.com/v1/sse",
    auth: { type: "oauth" },
  },
  {
    id: "exa",
    name: "Exa Search",
    region: "global",
    category: "search",
    description: "面向 AI 的高精度语义网页搜索、论文与代码检索服务。",
    example: "用 Exa 搜索 2026 年最新的 MCP OAuth 最佳实践文章。",
    requirements: "需要 Exa API Key。",
    docsUrl: "https://docs.exa.ai/reference/exa-mcp",
    endpoint: "https://mcp.exa.ai/mcp",
    auth: { type: "api-key", headerName: "x-api-key", label: "Exa API Key", placeholder: "输入 Exa API Key" },
  },
  {
    id: "notion",
    name: "Notion",
    region: "global",
    category: "office",
    description: "检索、阅读并整理 Notion 工作区页面与数据库内容。",
    example: "搜索我 Notion 工作区中最近更新的会议纪要，并提炼行动项。",
    requirements: "需要 Notion 账号并通过浏览器 OAuth 授权指定页面范围。",
    docsUrl: "https://developers.notion.com/docs/mcp",
    endpoint: "https://mcp.notion.com/mcp",
    auth: { type: "oauth" },
  },
  {
    id: "linear",
    name: "Linear",
    region: "global",
    category: "development",
    description: "查询与管理 Linear Issue、项目周期与团队缺陷单。",
    example: "列出我 Linear 中当前处于 In Progress 状态的高优先级 Issue。",
    requirements: "需要 Linear 账号并通过浏览器 OAuth 授权。",
    docsUrl: "https://linear.app/docs/mcp",
    endpoint: "https://mcp.linear.app/mcp",
    auth: { type: "oauth" },
  },
  {
    id: "sentry",
    name: "Sentry",
    region: "global",
    category: "development",
    description: "检索线上异常堆栈、报错趋势与 Release 回归信息。",
    example: "查看 Sentry 最近 24 小时发生次数最多的未解决异常，并分析根因。",
    requirements: "需要 Sentry 账号并通过浏览器 OAuth 授权。",
    docsUrl: "https://docs.sentry.io/product/sentry-mcp/",
    endpoint: "https://mcp.sentry.dev/mcp",
    auth: { type: "oauth" },
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    region: "global",
    category: "development",
    description: "查询和管理 Cloudflare Workers、KV、DNS 及边缘配置。",
    example: "列出我 Cloudflare 账户下的 Workers 服务与当前路由配置。",
    requirements: "需要 Cloudflare API Token（按需授予最小权限）。",
    docsUrl: "https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/",
    endpoint: "https://mcp.cloudflare.com/mcp",
    auth: { type: "api-key", headerName: "Authorization", prefix: "Bearer ", label: "Cloudflare API Token", placeholder: "输入 API Token" },
  },
  {
    id: "neon",
    name: "Neon Postgres",
    region: "global",
    category: "data",
    description: "查看 Neon 云端 Postgres 项目、分支与数据库 Schema。",
    example: "查看我的 Neon 开发项目列表及主分支表结构（只读不改数据）。",
    requirements: "需要 Neon API Key，建议优先用于开发/测试库。",
    docsUrl: "https://neon.com/docs/ai/neon-mcp-server",
    endpoint: "https://mcp.neon.tech/mcp",
    auth: { type: "api-key", headerName: "Authorization", prefix: "Bearer ", label: "Neon API Key", placeholder: "napi_..." },
  },
  {
    id: "firecrawl",
    name: "Firecrawl",
    region: "global",
    category: "search",
    description: "深度抓取网页正文、提取结构化 Markdown 与全网研究检索。",
    example: "用 Firecrawl 抓取指定技术博客并整理成结构化笔记。",
    requirements: "需要 Firecrawl API Key。",
    docsUrl: "https://docs.firecrawl.dev/mcp-server",
    endpoint: "https://mcp.firecrawl.dev/mcp",
    auth: { type: "api-key", headerName: "Authorization", prefix: "Bearer ", label: "Firecrawl API Key", placeholder: "fc-..." },
  },
  {
    id: "supabase",
    name: "Supabase",
    region: "global",
    category: "data",
    description: "查看 Supabase 项目表结构、Edge Functions 与日志。",
    example: "查看我 Supabase 项目的数据库表定义与最近的 Edge Function 日志。",
    requirements: "需要 Supabase 账号并通过浏览器 OAuth 授权。",
    docsUrl: "https://supabase.com/docs/guides/getting-started/mcp",
    endpoint: "https://mcp.supabase.com/mcp",
    auth: { type: "oauth" },
  },
];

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
  if (def.auth.type === "api-key" && state?.apiKey) {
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

export function buildConnectorMcpConfig(
  def: HostedConnectorDef,
  state: ConnectorStoredState | null,
): McpServerConfig {
  const headers = buildConnectorHeaders(def, state);
  return {
    name: `conn_${def.id}`,
    url: def.endpoint,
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

interface DiscoveredOAuthMeta {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
}

async function discoverMcpOAuthMetadata(endpoint: string): Promise<DiscoveredOAuthMeta> {
  const u = new URL(endpoint);
  const origin = u.origin;

  // Step 1: RFC 9728 Protected Resource Metadata
  let authServerBase = origin;
  try {
    const prmRes = await proxyFetch(`${origin}/.well-known/oauth-protected-resource`);
    if (prmRes.ok) {
      const prm = (await prmRes.json()) as { authorization_servers?: string[] };
      if (Array.isArray(prm.authorization_servers) && prm.authorization_servers[0]) {
        authServerBase = prm.authorization_servers[0].replace(/\/+$/, "");
      }
    }
  } catch {
    // fallback to origin
  }

  // Step 2: RFC 8414 Authorization Server Metadata
  const metaUrls = [
    `${authServerBase}/.well-known/oauth-authorization-server`,
    `${origin}/.well-known/oauth-authorization-server`,
    `${authServerBase}/.well-known/openid-configuration`,
  ];
  for (const url of metaUrls) {
    try {
      const res = await proxyFetch(url);
      if (!res.ok) continue;
      const meta = (await res.json()) as {
        authorization_endpoint?: string;
        token_endpoint?: string;
        registration_endpoint?: string;
      };
      if (meta.authorization_endpoint && meta.token_endpoint) {
        return {
          authorizationEndpoint: meta.authorization_endpoint,
          tokenEndpoint: meta.token_endpoint,
          registrationEndpoint: meta.registration_endpoint,
        };
      }
    } catch {
      // try next
    }
  }
  throw new Error(`未能从 ${origin} 发现标准 MCP OAuth 2.0 元数据（.well-known/oauth-authorization-server）。`);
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
    if (!st?.oauth?.refreshToken || !st.oauth.tokenEndpoint) return null;
    try {
      const body = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: st.oauth.refreshToken,
        client_id: st.oauth.clientId || "dancoder-desktop",
      });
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
    const probe = await probeHttpMcpEndpoint(def.endpoint, headers);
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
        });
        const refreshRes = await proxyFetch(st.oauth.tokenEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: body.toString(),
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
    const probe = await probeHttpMcpEndpoint(def.endpoint, headers);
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

    // Dynamic Client Registration (RFC 7591): always register for the current ephemeral redirectUri
    const existing = loadConnectorState(id);
    let clientId = existing?.oauth?.clientId || "dancoder-desktop";
    if (meta.registrationEndpoint) {
      try {
        const regRes = await proxyFetch(meta.registrationEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            client_name: "DanCoder Desktop",
            redirect_uris: [redirectUri],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
          }),
        });
        if (regRes.ok) {
          const reg = (await regRes.json()) as { client_id?: string };
          if (reg.client_id) clientId = reg.client_id;
        }
      } catch {
        // fallback to cached/default clientId
      }
    }

    const timer = setTimeout(() => {
      this.cancelOAuthFlow(id);
    }, 5 * 60_000);

    this.activeFlows.set(id, { connectorId: id, state: stateToken, server, timer });

    server.on("request", async (req, res) => {
      try {
        const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${addr.port}`);
        if (reqUrl.pathname !== "/oauth/callback") {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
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
        const tokRes = await proxyFetch(meta.tokenEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
          body: tokenBody.toString(),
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
