import crypto from "node:crypto";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { z } from "zod";
import type { McpServerConfig, ToolDefinition } from "../contracts/types.js";
import {
  HttpMcpConnection,
  type JsonRpcResponse,
  type McpConnection,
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
      this.lastError = err.message;
      this.connected = false;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`MCP server "${this.config.name}" failed to start: ${err.message}`));
      }
      this.pending.clear();
    });

    child.on("close", () => {
      if (this.child === child) this.child = null;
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
    } catch (err) {
      this.close();
      throw err;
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

  createToolDefinitions(): ToolDefinition<any>[] {
    const defs: ToolDefinition<any>[] = [];

    for (const conn of this.connections) {
      if (!conn.connected) continue;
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
