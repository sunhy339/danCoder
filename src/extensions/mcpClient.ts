import crypto from "node:crypto";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { z } from "zod";
import type { McpServerConfig, ToolDefinition } from "../contracts/types.js";
import { proxyFetch } from "../core/proxyFetch.js";

/**
 * Expands `${VAR}` and `${VAR:-default}` placeholders in MCP configuration strings
 * so secrets stay in environment variables rather than committed settings files.
 */
export function expandMcpEnvString(
  raw: string,
  env: NodeJS.ProcessEnv = process.env,
): { expanded: string; missingVars: string[] } {
  const missingVars: string[] = [];
  const expanded = raw.replace(/\$\{([^}]+)\}/g, (match, expr: string) => {
    const sepIdx = expr.indexOf(":-");
    const varName = (sepIdx >= 0 ? expr.slice(0, sepIdx) : expr).trim();
    const fallback = sepIdx >= 0 ? expr.slice(sepIdx + 2) : undefined;
    const val = env[varName];
    if (val !== undefined) return val;
    if (fallback !== undefined) return fallback;
    missingVars.push(varName);
    return match;
  });
  return { expanded, missingVars };
}

/**
 * Normalizes an MCP namespaced tool identifier to satisfy strict provider API limits
 * (`^[a-zA-Z0-9_-]{1,64}$`), hashing the suffix deterministically if > 64 chars.
 */
export function normalizeMcpToolName(serverName: string, toolName: string): string {
  const cleanPart = (s: string) =>
    s
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_|_$/g, "") || "tool";
  const full = `mcp__${cleanPart(serverName)}__${cleanPart(toolName)}`;
  if (full.length <= 64) return full;
  const hash = crypto.createHash("sha1").update(full).digest("hex").slice(0, 8);
  return `${full.slice(0, 55)}_${hash}`;
}

function killMcpChildTree(child: ChildProcess | null): void {
  if (!child) return;
  const pid = child.pid;
  if (pid && process.platform === "win32") {
    try {
      const killer = execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => {
        // best-effort process tree cleanup
      });
      killer.unref();
      return;
    } catch {
      // fall through
    }
  }
  try {
    child.kill("SIGTERM");
  } catch {
    // ignore
  }
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

interface McpToolDescriptor {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

interface McpConnection {
  readonly config: McpServerConfig;
  connected: boolean;
  tools: McpToolDescriptor[];
  lastError?: string;
  connect(): Promise<void>;
  callTool(name: string, args: Record<string, unknown>): Promise<{ output: string; isError: boolean }>;
  close(): void;
}

/**
 * Lightweight zero-dependency MCP JSON-RPC 2.0 over Stdio client connection.
 */
class StdioMcpConnection implements McpConnection {
  private child: ChildProcess | null = null;
  private nextId = 1;
  private buffer = "";
  private pending = new Map<
    number,
    { resolve: (res: Record<string, unknown>) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  public connected = false;
  public tools: McpToolDescriptor[] = [];
  public lastError?: string;

  constructor(public readonly config: McpServerConfig) {}

  async connect(): Promise<void> {
    if (!this.config.command) {
      throw new Error(`Stdio MCP server "${this.config.name}" is missing "command".`);
    }
    const expandedCmd = expandMcpEnvString(this.config.command).expanded;
    const expandedArgs = (this.config.args ?? []).map((a) => expandMcpEnvString(a).expanded);
    const expandedEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.config.env ?? {})) {
      expandedEnv[k] = expandMcpEnvString(v).expanded;
    }
    const isWin = process.platform === "win32";
    const needsWinCmdWrap =
      isWin &&
      (!expandedCmd.toLowerCase().endsWith(".exe") || /\.(cmd|bat)$/i.test(expandedCmd));
    if (needsWinCmdWrap) {
      const quoteWin = (s: string) => (/[\s"&|<>^()]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
      const cmdLine = [expandedCmd, ...expandedArgs].map(quoteWin).join(" ");
      this.child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", cmdLine], {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, ...expandedEnv },
        windowsHide: true,
      });
    } else {
      this.child = spawn(expandedCmd, expandedArgs, {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, ...expandedEnv },
        windowsHide: true,
      });
    }

    this.child.stdout?.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString("utf8");
      const lines = this.buffer.split(/\r?\n/);
      this.buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const msg = JSON.parse(trimmed) as JsonRpcResponse;
          if (typeof msg.id === "number" && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id)!;
            this.pending.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.error) {
              p.reject(new Error(`MCP error ${msg.error.code}: ${msg.error.message}`));
            } else {
              p.resolve(msg.result ?? {});
            }
          }
        } catch {
          // Ignore non-JSON stdout noise from server
        }
      }
    });

    this.child.stdin?.on("error", () => {
      // Prevent unhandled EPIPE if the MCP server exits before stdin flush completes
    });

    this.child.on("error", (err) => {
      this.lastError = err.message;
      this.connected = false;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`MCP server "${this.config.name}" failed to start: ${err.message}`));
      }
      this.pending.clear();
    });

    this.child.on("close", () => {
      this.connected = false;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`MCP server "${this.config.name}" exited unexpectedly.`));
      }
      this.pending.clear();
    });

    // 1. MCP initialize handshake
    await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "dancoder", version: "0.1.0" },
    });

    // 2. Send notifications/initialized
    this.notify("notifications/initialized", {});

    // 3. Discover tools
    const listRes = await this.request("tools/list", {});
    const rawTools = listRes.tools as McpToolDescriptor[] | undefined;
    this.tools = Array.isArray(rawTools) ? rawTools : [];
    this.connected = true;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<{ output: string; isError: boolean }> {
    const res = await this.request("tools/call", { name, arguments: args });
    const content = res.content as Array<{ type?: string; text?: string }> | undefined;
    const text = Array.isArray(content)
      ? content
          .map((c) => (typeof c.text === "string" ? c.text : JSON.stringify(c)))
          .join("\n")
      : JSON.stringify(res);
    return {
      output: text,
      isError: Boolean(res.isError),
    };
  }

  close(): void {
    this.connected = false;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(`MCP server "${this.config.name}" closed.`));
    }
    this.pending.clear();
    killMcpChildTree(this.child);
    this.child = null;
  }

  private notify(method: string, params: Record<string, unknown>): void {
    if (!this.child?.stdin || this.child.stdin.destroyed) return;
    const payload = JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n";
    try {
      this.child.stdin.write(payload);
    } catch {
      // ignore closed pipe
    }
  }

  private request(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (!this.child?.stdin || this.child.stdin.destroyed) {
        reject(new Error(`MCP server "${this.config.name}" is not running.`));
        return;
      }
      const id = this.nextId++;
      const timeoutMs = this.config.timeoutMs ?? 15000;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request "${method}" to "${this.config.name}" timed out after ${timeoutMs}ms.`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
      try {
        this.child.stdin.write(payload);
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }
}

/**
 * Remote Streamable HTTP JSON-RPC 2.0 MCP client connection (supports remote cloud MCP servers).
 */
class HttpMcpConnection implements McpConnection {
  private nextId = 1;
  private sessionId?: string;
  private legacyPostEndpoint?: string;
  private dynamicHeaders: Record<string, string> = {};
  public connected = false;
  public tools: McpToolDescriptor[] = [];
  public lastError?: string;

  constructor(
    public readonly config: McpServerConfig,
    private readonly onUnauthorized?: (serverName: string) => Promise<Record<string, string> | null>,
  ) {}

  async connect(): Promise<void> {
    if (!this.config.url) {
      throw new Error(`HTTP MCP server "${this.config.name}" is missing "url".`);
    }
    this.sessionId = undefined;
    this.legacyPostEndpoint = undefined;
    if (/\/sse(?:$|\?)/i.test(this.getExpandedUrl())) {
      await this.discoverLegacySseEndpoint().catch(() => {});
    }
    await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "dancoder", version: "0.1.0" },
    });
    await this.notify("notifications/initialized", {}).catch(() => {});
    const listRes = await this.request("tools/list", {});
    const rawTools = listRes.tools as McpToolDescriptor[] | undefined;
    this.tools = Array.isArray(rawTools) ? rawTools : [];
    this.connected = true;
  }

  private async discoverLegacySseEndpoint(): Promise<string | null> {
    const baseUrl = this.getExpandedUrl();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), Math.min(this.config.timeoutMs ?? 15000, 6000));
    try {
      const res = await proxyFetch(baseUrl, {
        method: "GET",
        headers: {
          ...this.buildHeaders(),
          Accept: "text/event-stream",
        },
        signal: ac.signal,
      });
      if (!res.ok || !res.body) return null;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let isEndpointEvent = false;
      for (let i = 0; i < 16; i += 1) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        for (const line of buf.split(/\r?\n/)) {
          const t = line.trim();
          if (t.startsWith("event:")) {
            isEndpointEvent = t.slice(6).trim() === "endpoint";
          } else if (t.startsWith("data:") && isEndpointEvent) {
            const rawEp = t.slice(5).trim();
            if (rawEp) {
              const resolved = new URL(rawEp, baseUrl).toString();
              this.legacyPostEndpoint = resolved;
              ac.abort();
              return resolved;
            }
          }
        }
      }
      return null;
    } catch {
      return this.legacyPostEndpoint ?? null;
    } finally {
      clearTimeout(timer);
    }
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<{ output: string; isError: boolean }> {
    const res = await this.request("tools/call", { name, arguments: args });
    const content = res.content as Array<{ type?: string; text?: string }> | undefined;
    const text = Array.isArray(content)
      ? content
          .map((c) => (typeof c.text === "string" ? c.text : JSON.stringify(c)))
          .join("\n")
      : JSON.stringify(res);
    return { output: text, isError: Boolean(res.isError) };
  }

  close(): void {
    this.connected = false;
    this.sessionId = undefined;
  }

  private getExpandedUrl(): string {
    return expandMcpEnvString(this.config.url!).expanded;
  }

  private buildHeaders(): Record<string, string> {
    const expandedHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.config.headers ?? {})) {
      expandedHeaders[k] = expandMcpEnvString(v).expanded;
    }
    return {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(this.sessionId ? { "Mcp-Session-Id": this.sessionId } : {}),
      ...expandedHeaders,
      ...this.dynamicHeaders,
    };
  }

  private getTargetPostUrl(): string {
    return this.legacyPostEndpoint || this.getExpandedUrl();
  }

  private async notify(method: string, params: Record<string, unknown>): Promise<void> {
    await proxyFetch(this.getTargetPostUrl(), {
      method: "POST",
      headers: this.buildHeaders(),
      body: JSON.stringify({ jsonrpc: "2.0", method, params }),
      signal: AbortSignal.timeout(Math.min(this.config.timeoutMs ?? 15000, 5000)),
    });
  }

  private parseRpcResponse(text: string, expectedId: number): JsonRpcResponse {
    const trimmed = text.trim();
    if (!trimmed.includes("data:")) {
      return JSON.parse(trimmed) as JsonRpcResponse;
    }
    let fallback: JsonRpcResponse | null = null;
    for (const line of trimmed.split(/\r?\n/)) {
      const t = line.trim();
      if (!t.startsWith("data:")) continue;
      const payload = t.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const parsed = JSON.parse(payload) as JsonRpcResponse;
        if (parsed.id === expectedId) return parsed;
        if (parsed.result !== undefined || parsed.error !== undefined) {
          fallback = parsed;
        }
      } catch {
        // skip non-JSON SSE data frames
      }
    }
    if (fallback) return fallback;
    return JSON.parse(trimmed) as JsonRpcResponse;
  }

  private async request(
    method: string,
    params: Record<string, unknown>,
    retriedAuth = false,
    retriedSse = false,
  ): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const res = await proxyFetch(this.getTargetPostUrl(), {
      method: "POST",
      headers: this.buildHeaders(),
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: AbortSignal.timeout(this.config.timeoutMs ?? 15000),
    });
    const returnedSid = res.headers.get("mcp-session-id");
    if (returnedSid) {
      this.sessionId = returnedSid;
    }
    // Auto-refresh OAuth token once on 401
    if (res.status === 401 && !retriedAuth && this.onUnauthorized) {
      const refreshed = await this.onUnauthorized(this.config.name).catch(() => null);
      if (refreshed && Object.keys(refreshed).length > 0) {
        this.dynamicHeaders = { ...this.dynamicHeaders, ...refreshed };
        return this.request(method, params, true, retriedSse);
      }
    }
    // Auto-fallback to Legacy HTTP+SSE handshake on 405/404 when not yet discovered
    if ((res.status === 405 || res.status === 404) && !retriedSse && !this.legacyPostEndpoint) {
      const ep = await this.discoverLegacySseEndpoint().catch(() => null);
      if (ep) {
        return this.request(method, params, retriedAuth, true);
      }
    }
    if (!res.ok) {
      throw new Error(`HTTP MCP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
    }
    const text = await res.text();
    const parsed = this.parseRpcResponse(text, id);
    if (parsed.error) {
      throw new Error(`MCP error ${parsed.error.code}: ${parsed.error.message}`);
    }
    return parsed.result ?? {};
  }
}

/**
 * Node: mcp_client + multi_protocol_remote_mcp
 * Manages configured Stdio and Streamable HTTP / Legacy SSE MCP servers and adapts tools into DanCoder.
 */
export class McpClientManager {
  private connections: McpConnection[] = [];
  private onUnauthorized?: (serverName: string) => Promise<Record<string, string> | null>;

  constructor(private readonly serverConfigs: McpServerConfig[] = []) {}

  setUnauthorizedHandler(handler: (serverName: string) => Promise<Record<string, string> | null>): void {
    this.onUnauthorized = handler;
  }

  private buildConnection(cfg: McpServerConfig): McpConnection {
    return cfg.url ? new HttpMcpConnection(cfg, this.onUnauthorized) : new StdioMcpConnection(cfg);
  }

  async connectAll(): Promise<{ connectedCount: number; toolCount: number; errors: string[] }> {
    this.closeAll();
    const errors: string[] = [];
    let connectedCount = 0;
    let toolCount = 0;

    const activeConfigs = this.serverConfigs.filter((cfg) => !cfg.disabled);
    const conns: McpConnection[] = activeConfigs.map((cfg) => this.buildConnection(cfg));
    this.connections.push(...conns);

    const results = await Promise.allSettled(conns.map((conn) => conn.connect()));
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      const conn = conns[i];
      if (r.status === "fulfilled") {
        connectedCount += 1;
        toolCount += conn.tools.length;
      } else {
        conn.lastError = r.reason instanceof Error ? r.reason.message : String(r.reason);
        errors.push(`MCP "${conn.config.name}": ${conn.lastError}`);
      }
    }

    return { connectedCount, toolCount, errors };
  }

  /**
   * Hot-swap a single MCP server connection without terminating other running MCP servers.
   */
  async upsertServer(cfg: McpServerConfig): Promise<{ connected: boolean; toolCount: number; error?: string }> {
    this.removeServer(cfg.name);
    const idx = this.serverConfigs.findIndex((c) => c.name === cfg.name);
    if (idx >= 0) this.serverConfigs[idx] = cfg;
    else this.serverConfigs.push(cfg);

    if (cfg.disabled) {
      return { connected: false, toolCount: 0 };
    }
    const conn = this.buildConnection(cfg);
    this.connections.push(conn);
    try {
      await conn.connect();
      return { connected: true, toolCount: conn.tools.length };
    } catch (err) {
      conn.lastError = err instanceof Error ? err.message : String(err);
      return { connected: false, toolCount: 0, error: conn.lastError };
    }
  }

  removeServer(name: string): void {
    const keep: McpConnection[] = [];
    for (const c of this.connections) {
      if (c.config.name === name) {
        try {
          c.close();
        } catch {
          // ignore
        }
      } else {
        keep.push(c);
      }
    }
    this.connections = keep;
    const cfgIdx = this.serverConfigs.findIndex((c) => c.name === name);
    if (cfgIdx >= 0) this.serverConfigs.splice(cfgIdx, 1);
  }

  createToolDefinitions(): ToolDefinition<any>[] {
    const defs: ToolDefinition<any>[] = [];

    for (const conn of this.connections) {
      if (!conn.connected) continue;
      for (const tool of conn.tools) {
        const namespaced = normalizeMcpToolName(conn.config.name, tool.name);
        const isReadOnly = Boolean(tool.annotations?.readOnlyHint === true);
        defs.push({
          name: namespaced,
          description: `[MCP:${conn.config.name}] ${tool.description ?? tool.name}`,
          readOnly: isReadOnly,
          riskLevel: isReadOnly ? "safe" : "moderate",
          deferred: true,
          schema: z.record(z.unknown()),
          jsonSchema: tool.inputSchema ?? { type: "object", properties: {} },
          execute: async (args) => {
            return conn.callTool(tool.name, args);
          },
        });
      }
    }

    return defs;
  }

  getStatusSummary(): string {
    if (this.serverConfigs.length === 0) {
      return 'No MCP servers configured. Add "mcpServers": [{ "name": "...", "command": "...", "args": [...] }] to .dancoder/settings.json.';
    }
    return this.connections
      .map((c) => {
        if (c.connected) {
          return `  [connected] ${c.config.name} (${c.tools.length} tools: ${c.tools.map((t) => t.name).join(", ") || "none"})`;
        }
        return `  [error]     ${c.config.name}: ${c.lastError ?? "disconnected"}`;
      })
      .join("\n");
  }

  closeAll(): void {
    for (const conn of this.connections) {
      conn.close();
    }
    this.connections = [];
  }
}
