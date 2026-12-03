import { spawn, type ChildProcess } from "node:child_process";
import { z } from "zod";
import type { McpServerConfig, ToolDefinition } from "../contracts/types.js";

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
}

/**
 * Lightweight zero-dependency MCP JSON-RPC 2.0 over Stdio client connection.
 */
class StdioMcpConnection {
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
    this.child = spawn(this.config.command, this.config.args ?? [], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...(this.config.env ?? {}) },
      windowsHide: true,
    });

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

    this.child.on("error", (err) => {
      this.lastError = err.message;
      this.connected = false;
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
    }
    this.pending.clear();
    try {
      this.child?.kill("SIGTERM");
    } catch {
      // ignore
    }
    this.child = null;
  }

  private notify(method: string, params: Record<string, unknown>): void {
    const payload = JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n";
    this.child?.stdin?.write(payload);
  }

  private request(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (!this.child?.stdin) {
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
      this.child.stdin.write(payload);
    });
  }
}

/**
 * Node: mcp_client
 * Manages configured MCP servers and adapts discovered tools into DanCoder ToolDefinitions.
 */
export class McpClientManager {
  private connections: StdioMcpConnection[] = [];

  constructor(private readonly serverConfigs: McpServerConfig[] = []) {}

  async connectAll(): Promise<{ connectedCount: number; toolCount: number; errors: string[] }> {
    const errors: string[] = [];
    let connectedCount = 0;
    let toolCount = 0;

    for (const cfg of this.serverConfigs) {
      const conn = new StdioMcpConnection(cfg);
      this.connections.push(conn);
      try {
        await conn.connect();
        connectedCount += 1;
        toolCount += conn.tools.length;
      } catch (err) {
        conn.lastError = (err as Error).message;
        errors.push(`MCP "${cfg.name}": ${conn.lastError}`);
      }
    }

    return { connectedCount, toolCount, errors };
  }

  createToolDefinitions(): ToolDefinition<any>[] {
    const defs: ToolDefinition<any>[] = [];

    for (const conn of this.connections) {
      if (!conn.connected) continue;
      for (const tool of conn.tools) {
        const namespaced = `mcp__${conn.config.name}__${tool.name}`.replace(/[^a-zA-Z0-9_-]/g, "_");
        defs.push({
          name: namespaced,
          description: `[MCP:${conn.config.name}] ${tool.description ?? tool.name}`,
          readOnly: false,
          riskLevel: "moderate",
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
