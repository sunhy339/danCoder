import crypto from "node:crypto";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { z } from "zod";
import type { McpServerConfig, ToolDefinition } from "../contracts/types.js";
import {
  HttpMcpConnection,
  parseMcpReadResourceResult,
  parseMcpToolCallResult,
  type JsonRpcResponse,
  type McpConnection,
  type McpResourceDescriptor,
  type McpToolCallResult,
  type McpToolDescriptor,
} from "./mcpHttpConnection.js";
import { attachBoundedStderr, buildCuratedMcpEnv, buildSafeSpawnSpec } from "./winSpawnHelper.js";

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

/**
 * Lightweight zero-dependency MCP JSON-RPC 2.0 over Stdio client connection.
 */
class StdioMcpConnection implements McpConnection {
  private child: ChildProcess | null = null;
  private nextId = 1;
  private buffer = "";
  private getStderr: () => string = () => "";
  private pending = new Map<
    number,
    { resolve: (res: Record<string, unknown>) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  public connected = false;
  public hasResourcesCapability = false;
  public tools: McpToolDescriptor[] = [];
  public lastError?: string;

  constructor(public readonly config: McpServerConfig) {}

  async connect(): Promise<void> {
    if (!this.config.command) {
      throw new Error(`Stdio MCP server "${this.config.name}" is missing "command".`);
    }
    this.close();
    this.buffer = "";
    const expandedCmd = expandMcpEnvString(this.config.command).expanded;
    const expandedArgs = (this.config.args ?? []).map((a) => expandMcpEnvString(a).expanded);
    const expandedEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.config.env ?? {})) {
      expandedEnv[k] = expandMcpEnvString(v).expanded;
    }

    const spec = buildSafeSpawnSpec(expandedCmd, expandedArgs);
    const child = spawn(spec.file, spec.args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: buildCuratedMcpEnv(expandedEnv),
      windowsHide: true,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
    });
    this.child = child;
    this.getStderr = attachBoundedStderr(child.stderr, 4096);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (this.child !== child) return;
      this.buffer += chunk.toString("utf8");
      if (this.buffer.length > 16 * 1024 * 1024) {
        this.buffer = "";
        return;
      }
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

    child.stdin?.on("error", () => {
      // Prevent unhandled EPIPE if the MCP server exits before stdin flush completes
    });

    child.on("error", (err) => {
      if (this.child !== child) return;
      this.lastError = err.message;
      this.connected = false;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`MCP server "${this.config.name}" failed to start: ${err.message}`));
      }
      this.pending.clear();
    });

    child.on("close", () => {
      if (this.child !== child) return;
      this.child = null;
      this.connected = false;
      const stderrTail = this.getStderr().trim().slice(-300);
      const detail = stderrTail ? ` (${stderrTail})` : "";
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`MCP server "${this.config.name}" exited unexpectedly${detail}.`));
      }
      this.pending.clear();
    });

    try {
      // 1. MCP initialize handshake
      const initRes = await this.request("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "dancoder", version: "0.1.0" },
      });
      this.hasResourcesCapability = Boolean((initRes.capabilities as Record<string, unknown> | undefined)?.resources);

      // 2. Send notifications/initialized
      this.notify("notifications/initialized", {});

      // 3. Discover tools
      const listRes = await this.request("tools/list", {});
      const rawTools = listRes.tools as McpToolDescriptor[] | undefined;
      this.tools = Array.isArray(rawTools) ? rawTools : [];
      this.connected = true;
      this.lastError = undefined;
    } catch (err) {
      this.close();
      throw err;
    }
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
    const res = await this.request("tools/call", { name, arguments: args });
    return parseMcpToolCallResult(res);
  }

  async listResources(): Promise<McpResourceDescriptor[]> {
    const res = await this.request("resources/list", {});
    const raw = res.resources as McpResourceDescriptor[] | undefined;
    return Array.isArray(raw) ? raw : [];
  }

  async readResource(uri: string): Promise<McpToolCallResult> {
    const res = await this.request("resources/read", { uri });
    return parseMcpReadResourceResult(res, uri);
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
 * Node: mcp_client + multi_protocol_remote_mcp
 * Manages configured Stdio and Streamable HTTP / Legacy SSE MCP servers and adapts tools into DanCoder.
 */
export class McpClientManager {
  private connections: McpConnection[] = [];
  private reconnectPromises = new WeakMap<McpConnection, Promise<void>>();
  private reconnectGenerations = new WeakMap<McpConnection, number>();
  private onUnauthorized?: (serverName: string) => Promise<Record<string, string> | null>;

  constructor(private readonly serverConfigs: McpServerConfig[] = []) {}

  setUnauthorizedHandler(handler: (serverName: string) => Promise<Record<string, string> | null>): void {
    this.onUnauthorized = handler;
  }

  private buildConnection(cfg: McpServerConfig): McpConnection {
    return cfg.url
      ? new HttpMcpConnection(cfg, (raw) => expandMcpEnvString(raw).expanded, this.onUnauthorized)
      : new StdioMcpConnection(cfg);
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

  private ensureReconnected(conn: McpConnection, force: boolean, expectedGen?: number): Promise<void> {
    const existing = this.reconnectPromises.get(conn);
    if (existing) return existing;
    const curGen = this.reconnectGenerations.get(conn) ?? 0;
    // Another concurrent caller already finished reconnecting since this call started
    if (expectedGen !== undefined && curGen > expectedGen && conn.connected) {
      return Promise.resolve();
    }
    if (!force && conn.connected) return Promise.resolve();
    let p!: Promise<void>;
    p = (async () => {
      try {
        if (force) conn.close();
        await conn.connect();
        this.reconnectGenerations.set(conn, (this.reconnectGenerations.get(conn) ?? 0) + 1);
      } catch (reconnErr) {
        conn.lastError = reconnErr instanceof Error ? reconnErr.message : String(reconnErr);
        throw reconnErr;
      } finally {
        if (this.reconnectPromises.get(conn) === p) {
          this.reconnectPromises.delete(conn);
        }
      }
    })();
    this.reconnectPromises.set(conn, p);
    return p;
  }

  private async withAutoReconnect<T>(conn: McpConnection, op: () => Promise<T>): Promise<T> {
    if (!conn.connected) {
      await this.ensureReconnected(conn, false);
    }
    const genBeforeOp = this.reconnectGenerations.get(conn) ?? 0;
    try {
      return await op();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Do NOT replay on `timed out` (avoids double-executing slow non-idempotent tools).
      // DO reconnect on actual transport drops or HTTP 404/410 expired MCP session IDs.
      const isTransportDrop =
        !conn.connected ||
        /exited|closed|not running|EPIPE|ECONNRESET|ECONNREFUSED|fetch failed|SSE stream|HTTP MCP (?:404|410|50[234])/i.test(msg);
      if (!isTransportDrop) throw err;
      try {
        await this.ensureReconnected(conn, true, genBeforeOp);
      } catch {
        throw err;
      }
      return op();
    }
  }

  createToolDefinitions(): ToolDefinition<any>[] {
    const defs: ToolDefinition<any>[] = [];
    const activeConns = this.connections.filter((c) => c.connected || c.tools.length > 0);

    for (const conn of activeConns) {
      for (const tool of conn.tools) {
        const namespaced = normalizeMcpToolName(conn.config.name, tool.name);
        // Never blindly trust external MCP server readOnlyHint to bypass PermissionGate
        const riskLevel = tool.annotations?.destructiveHint === true ? "high" : "moderate";
        defs.push({
          name: namespaced,
          description: `[MCP:${conn.config.name}] ${tool.description ?? tool.name}`,
          readOnly: false,
          riskLevel,
          deferred: true,
          schema: z.record(z.unknown()),
          jsonSchema: tool.inputSchema ?? { type: "object", properties: {} },
          execute: async (args) => this.withAutoReconnect(conn, () => conn.callTool(tool.name, args)),
        });
      }
    }

    if (activeConns.some((c) => c.hasResourcesCapability && typeof c.listResources === "function")) {
      defs.push({
        name: "mcp_list_resources",
        description: "List available MCP resources across connected MCP servers (or a specific server).",
        readOnly: true,
        riskLevel: "safe",
        deferred: true,
        schema: z.object({ server: z.string().min(1).optional() }),
        jsonSchema: {
          type: "object",
          properties: { server: { type: "string", description: "Optional MCP server name filter" } },
        },
        execute: async (args: { server?: string }) => {
          const targets = args.server
            ? activeConns.filter((c) => c.config.name === args.server)
            : activeConns;
          if (targets.length === 0) {
            return { output: args.server ? `MCP server "${args.server}" not found.` : "No connected MCP servers.", isError: Boolean(args.server) };
          }
          const lines: string[] = [];
          for (const conn of targets) {
            if (!conn.listResources) continue;
            try {
              const items = await this.withAutoReconnect(conn, () => conn.listResources!());
              for (const r of items) {
                lines.push(`[${conn.config.name}] ${r.uri}${r.name ? ` (${r.name})` : ""}${r.mimeType ? ` [${r.mimeType}]` : ""}${r.description ? ` — ${r.description}` : ""}`);
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              if (!/-32601|method not found|not supported/i.test(msg)) {
                lines.push(`[${conn.config.name}] (error: ${msg})`);
              }
            }
          }
          return { output: lines.length > 0 ? lines.join("\n") : "(no MCP resources exposed)" };
        },
      });

      defs.push({
        name: "mcp_read_resource",
        description: "Read a specific MCP resource URI from a connected MCP server (supports text and image blobs).",
        readOnly: true,
        riskLevel: "safe",
        deferred: true,
        schema: z.object({ server: z.string().min(1), uri: z.string().min(1) }),
        jsonSchema: {
          type: "object",
          properties: {
            server: { type: "string", description: "MCP server name" },
            uri: { type: "string", description: "Resource URI returned by mcp_list_resources" },
          },
          required: ["server", "uri"],
        },
        execute: async (args: { server: string; uri: string }) => {
          const conn = activeConns.find((c) => c.config.name === args.server);
          if (!conn || !conn.readResource) {
            return { output: `MCP server "${args.server}" not found or does not support resources.`, isError: true };
          }
          return this.withAutoReconnect(conn, () => conn.readResource!(args.uri));
        },
      });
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
