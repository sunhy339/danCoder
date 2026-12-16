import type { McpServerConfig } from "../contracts/types.js";
import { proxyFetch } from "../core/proxyFetch.js";

export interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

export interface McpToolDescriptor {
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

export interface McpConnection {
  readonly config: McpServerConfig;
  connected: boolean;
  tools: McpToolDescriptor[];
  lastError?: string;
  connect(): Promise<void>;
  callTool(name: string, args: Record<string, unknown>): Promise<{ output: string; isError: boolean }>;
  close(): void;
}

/**
 * Remote Streamable HTTP JSON-RPC 2.0 MCP client connection with Legacy HTTP+SSE support.
 * Keeps the legacy SSE stream alive while connected so servers pushing JSON-RPC responses
 * over the SSE channel (returning HTTP 202 to POST) deliver responses reliably.
 */
export class HttpMcpConnection implements McpConnection {
  private nextId = 1;
  private sessionId?: string;
  private legacyPostEndpoint?: string;
  private legacySseAbort: AbortController | null = null;
  private legacyPending = new Map<
    number,
    { resolve: (res: JsonRpcResponse) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  private dynamicHeaders: Record<string, string> = {};
  public connected = false;
  public tools: McpToolDescriptor[] = [];
  public lastError?: string;

  constructor(
    public readonly config: McpServerConfig,
    private readonly expandEnv: (raw: string) => string,
    private readonly onUnauthorized?: (serverName: string) => Promise<Record<string, string> | null>,
  ) {}

  async connect(): Promise<void> {
    if (!this.config.url) {
      throw new Error(`HTTP MCP server "${this.config.name}" is missing "url".`);
    }
    this.closeLegacySse();
    this.sessionId = undefined;
    this.legacyPostEndpoint = undefined;
    try {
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
    } catch (err) {
      this.close();
      throw err;
    }
  }

  private closeLegacySse(): void {
    if (this.legacySseAbort) {
      try {
        this.legacySseAbort.abort();
      } catch {
        // ignore
      }
      this.legacySseAbort = null;
    }
    for (const [, p] of this.legacyPending) {
      clearTimeout(p.timer);
      p.reject(new Error(`Legacy SSE stream for "${this.config.name}" closed.`));
    }
    this.legacyPending.clear();
  }

  private handleLegacySseMessage(payload: string): void {
    if (!payload || payload === "[DONE]") return;
    try {
      const parsed = JSON.parse(payload) as JsonRpcResponse;
      if (typeof parsed.id === "number" && this.legacyPending.has(parsed.id)) {
        const entry = this.legacyPending.get(parsed.id)!;
        this.legacyPending.delete(parsed.id);
        clearTimeout(entry.timer);
        entry.resolve(parsed);
      }
    } catch {
      // ignore non-JSON SSE data frames
    }
  }

  private async discoverLegacySseEndpoint(): Promise<string | null> {
    const baseUrl = this.getExpandedUrl();
    const ac = new AbortController();
    const discoverTimeoutMs = Math.min(this.config.timeoutMs ?? 15000, 6000);

    let res: Response;
    const connectTimer = setTimeout(() => ac.abort(), discoverTimeoutMs);
    try {
      res = await proxyFetch(baseUrl, {
        method: "GET",
        headers: {
          ...this.buildHeaders(),
          Accept: "text/event-stream",
        },
        signal: ac.signal,
      });
    } catch {
      clearTimeout(connectTimer);
      return null;
    }

    if (!res.ok || !res.body) {
      clearTimeout(connectTimer);
      ac.abort();
      return null;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let currentEvent = "message";

    const processLine = (rawLine: string): string | null => {
      const t = rawLine.trim();
      if (!t) {
        currentEvent = "message";
        return null;
      }
      if (t.startsWith("event:")) {
        currentEvent = t.slice(6).trim() || "message";
        return null;
      }
      if (t.startsWith("data:")) {
        const data = t.slice(5).trim();
        if (currentEvent === "endpoint" && data) {
          return new URL(data, baseUrl).toString();
        }
        this.handleLegacySseMessage(data);
      }
      return null;
    };

    try {
      let resolvedEndpoint: string | null = null;
      for (let i = 0; i < 24 && !resolvedEndpoint; i += 1) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? "";
        for (const line of lines) {
          const ep = processLine(line);
          if (ep) resolvedEndpoint = ep;
        }
      }
      clearTimeout(connectTimer);

      if (!resolvedEndpoint) {
        ac.abort();
        reader.cancel().catch(() => {});
        return null;
      }

      // Keep the legacy SSE stream open in the background to receive async JSON-RPC responses
      this.legacyPostEndpoint = resolvedEndpoint;
      this.legacySseAbort = ac;
      void (async () => {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() ?? "";
            for (const line of lines) {
              processLine(line);
            }
          }
        } catch {
          // stream aborted or closed
        } finally {
          if (this.legacySseAbort === ac) {
            this.legacySseAbort = null;
          }
          for (const [, p] of this.legacyPending) {
            clearTimeout(p.timer);
            p.reject(new Error(`Legacy SSE stream for "${this.config.name}" ended.`));
          }
          this.legacyPending.clear();
        }
      })();

      return resolvedEndpoint;
    } catch {
      clearTimeout(connectTimer);
      ac.abort();
      reader.cancel().catch(() => {});
      return this.legacyPostEndpoint ?? null;
    }
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<{ output: string; isError: boolean }> {
    const res = await this.request("tools/call", { name, arguments: args });
    const content = res.content as Array<{ type?: string; text?: string }> | undefined;
    const text = Array.isArray(content)
      ? content.map((c) => (typeof c.text === "string" ? c.text : JSON.stringify(c))).join("\n")
      : JSON.stringify(res);
    return { output: text, isError: Boolean(res.isError) };
  }

  close(): void {
    this.connected = false;
    this.sessionId = undefined;
    this.legacyPostEndpoint = undefined;
    this.closeLegacySse();
  }

  private getExpandedUrl(): string {
    return this.expandEnv(this.config.url!);
  }

  private buildHeaders(): Record<string, string> {
    const expandedHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.config.headers ?? {})) {
      expandedHeaders[k] = this.expandEnv(v);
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
    const timeoutMs = this.config.timeoutMs ?? 15000;

    let sseWaiter: Promise<JsonRpcResponse> | null = null;
    if (this.legacyPostEndpoint && this.legacySseAbort) {
      sseWaiter = new Promise<JsonRpcResponse>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.legacyPending.delete(id);
          reject(new Error(`Legacy SSE MCP request "${method}" timed out after ${timeoutMs}ms.`));
        }, timeoutMs);
        this.legacyPending.set(id, { resolve, reject, timer });
      });
    }

    const cancelWaiter = () => {
      const entry = this.legacyPending.get(id);
      if (entry) {
        clearTimeout(entry.timer);
        this.legacyPending.delete(id);
      }
    };

    let res: Response;
    try {
      res = await proxyFetch(this.getTargetPostUrl(), {
        method: "POST",
        headers: this.buildHeaders(),
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      cancelWaiter();
      throw err;
    }

    const returnedSid = res.headers.get("mcp-session-id");
    if (returnedSid) this.sessionId = returnedSid;

    if (res.status === 401 && !retriedAuth && this.onUnauthorized) {
      cancelWaiter();
      const refreshed = await this.onUnauthorized(this.config.name).catch(() => null);
      if (refreshed && Object.keys(refreshed).length > 0) {
        this.dynamicHeaders = { ...this.dynamicHeaders, ...refreshed };
        return this.request(method, params, true, retriedSse);
      }
    }
    if ((res.status === 405 || res.status === 404) && !retriedSse && !this.legacyPostEndpoint) {
      cancelWaiter();
      const ep = await this.discoverLegacySseEndpoint().catch(() => null);
      if (ep) return this.request(method, params, retriedAuth, true);
    }
    if (!res.ok) {
      cancelWaiter();
      throw new Error(`HTTP MCP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
    }

    const text = (await res.text()).trim();
    if (!text && sseWaiter) {
      const parsed = await sseWaiter;
      if (parsed.error) throw new Error(`MCP error ${parsed.error.code}: ${parsed.error.message}`);
      return parsed.result ?? {};
    }

    cancelWaiter();
    const parsed = this.parseRpcResponse(text, id);
    if (parsed.error) {
      throw new Error(`MCP error ${parsed.error.code}: ${parsed.error.message}`);
    }
    return parsed.result ?? {};
  }
}
