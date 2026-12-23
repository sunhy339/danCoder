import crypto from "node:crypto";
import http from "node:http";
import { describe, expect, it } from "vitest";
import {
  buildAuthServerMetadataUrls,
  extractResourceMetadataUrl,
  registerOAuthClient,
} from "../connectorOAuth.js";
import {
  buildConnectorEndpoint,
  buildConnectorHeaders,
  buildConnectorMcpConfig,
  generatePkcePair,
  HOSTED_CONNECTOR_CATALOG,
  parseMcpRpcResponse,
  probeHttpMcpEndpoint,
} from "../connectorService.js";

describe("ConnectorService (Hosted Connectors, API-Key Header Injection & OAuth PKCE)", () => {
  it("contains valid curated domestic and global connectors with unique IDs", () => {
    const ids = new Set(HOSTED_CONNECTOR_CATALOG.map((c) => c.id));
    expect(ids.size).toBe(HOSTED_CONNECTOR_CATALOG.length);
    expect(HOSTED_CONNECTOR_CATALOG.some((c) => c.region === "china")).toBe(true);
    expect(HOSTED_CONNECTOR_CATALOG.some((c) => c.region === "global")).toBe(true);
    expect(HOSTED_CONNECTOR_CATALOG.some((c) => c.auth.type === "oauth")).toBe(true);
    expect(HOSTED_CONNECTOR_CATALOG.some((c) => c.auth.type === "api-key")).toBe(true);
    expect(HOSTED_CONNECTOR_CATALOG.some((c) => c.auth.type === "none")).toBe(true);
    for (const c of HOSTED_CONNECTOR_CATALOG) {
      expect(c.endpoint).toMatch(/^(?:https:\/\/|http:\/\/127\.0\.0\.1:)/);
      expect(c.docsUrl).toMatch(/^https:\/\//);
      expect(c.example.length).toBeGreaterThan(5);
    }
  });

  it("builds accurate auth headers and MCP configs for api-key, oauth, and none", () => {
    const qcc = HOSTED_CONNECTOR_CATALOG.find((c) => c.id === "qcc")!;
    const bazhuayu = HOSTED_CONNECTOR_CATALOG.find((c) => c.id === "bazhuayu")!;
    const notion = HOSTED_CONNECTOR_CATALOG.find((c) => c.id === "notion")!;
    const context7 = HOSTED_CONNECTOR_CATALOG.find((c) => c.id === "context7")!;

    expect(
      buildConnectorHeaders(qcc, { id: "qcc", enabled: true, status: "ready", apiKey: "k123", updatedAt: 1 }),
    ).toEqual({ Authorization: "Bearer k123" });

    expect(
      buildConnectorHeaders(bazhuayu, { id: "bazhuayu", enabled: true, status: "ready", apiKey: "bz9", updatedAt: 1 }),
    ).toEqual({ "x-api-key": "bz9" });

    expect(
      buildConnectorMcpConfig(notion, {
        id: "notion",
        enabled: true,
        status: "ready",
        oauth: { accessToken: "tok_abc" },
        updatedAt: 1,
      }),
    ).toEqual({
      name: "conn_notion",
      url: "https://mcp.notion.com/mcp",
      headers: { Authorization: "Bearer tok_abc" },
    });

    expect(buildConnectorHeaders(context7, null)).toBeUndefined();

    const amap = HOSTED_CONNECTOR_CATALOG.find((c) => c.id === "amap")!;
    expect(buildConnectorEndpoint(amap, { id: "amap", enabled: true, status: "ready", apiKey: "amap_key_1", updatedAt: 1 }))
      .toBe("https://mcp.amap.com/mcp?key=amap_key_1");
    expect(buildConnectorHeaders(amap, { id: "amap", enabled: true, status: "ready", apiKey: "amap_key_1", updatedAt: 1 }))
      .toBeUndefined();
  });

  it("generates valid RFC 7636 S256 PKCE pairs and parses JSON + SSE MCP responses", () => {
    const { verifier, challenge } = generatePkcePair();
    const expected = crypto.createHash("sha256").update(verifier).digest("base64url");
    expect(challenge).toBe(expected);

    const jsonParsed = parseMcpRpcResponse('{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"search"}]}}', "application/json");
    expect((jsonParsed?.result as { tools: Array<{ name: string }> }).tools[0]!.name).toBe("search");

    const sseParsed = parseMcpRpcResponse(
      'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"query_db"}]}}\n\n',
      "text/event-stream",
    );
    expect((sseParsed?.result as { tools: Array<{ name: string }> }).tools[0]!.name).toBe("query_db");
  });

  it("probes a real loopback Streamable HTTP MCP server for initialize + tools/list and detects 401", async () => {
    const server = http.createServer((req, res) => {
      if (req.headers.authorization !== "Bearer secret-key") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        const rpc = JSON.parse(body) as { id: number; method: string };
        res.setHeader("mcp-session-id", "sess_test_1");
        if (rpc.method === "initialize") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { protocolVersion: "2024-11-05" } }));
        } else if (rpc.method === "tools/list") {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { tools: [{ name: "find_company" }, { name: "get_detail" }] } })}\n\n`);
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address() as { port: number };
    const endpoint = `http://127.0.0.1:${addr.port}/mcp`;

    try {
      const bad = await probeHttpMcpEndpoint(endpoint, { Authorization: "Bearer wrong" });
      expect(bad.ok).toBe(false);
      expect(bad.statusCode).toBe(401);

      const good = await probeHttpMcpEndpoint(endpoint, { Authorization: "Bearer secret-key" });
      expect(good.ok).toBe(true);
      expect(good.toolCount).toBe(2);
      expect(good.toolNames).toEqual(["find_company", "get_detail"]);
    } finally {
      server.close();
    }
  });

  it("parses RFC 9728 WWW-Authenticate, builds RFC 8414 path-issuer URLs, and rejects DCR failures instead of falling back to fake client_id", async () => {
    expect(
      extractResourceMetadataUrl(
        'Bearer realm="OAuth", resource_metadata="https://mcp.supabase.com/.well-known/oauth-protected-resource/mcp"',
      ),
    ).toBe("https://mcp.supabase.com/.well-known/oauth-protected-resource/mcp");

    const ghUrls = buildAuthServerMetadataUrls("https://github.com/login/oauth", "https://api.githubcopilot.com");
    expect(ghUrls[0]).toBe("https://github.com/.well-known/oauth-authorization-server/login/oauth");

    await expect(
      registerOAuthClient(
        { authorizationEndpoint: "https://example.com/auth", tokenEndpoint: "https://example.com/token" },
        "http://127.0.0.1:9999/oauth/callback",
        "TestConnector",
      ),
    ).rejects.toThrow(/RFC 7591/);

    const server = http.createServer((_req, res) => {
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address() as { port: number };
    try {
      await expect(
        registerOAuthClient(
          {
            authorizationEndpoint: "https://example.com/auth",
            tokenEndpoint: "https://example.com/token",
            registrationEndpoint: `http://127.0.0.1:${addr.port}/register`,
          },
          "http://127.0.0.1:9999/oauth/callback",
          "Figma",
        ),
      ).rejects.toThrow(/HTTP 403/);
    } finally {
      server.close();
    }
  });

  it("detects HTTP 200 JSON-RPC auth errors and Amap-style status=0 auth errors in probeHttpMcpEndpoint", async () => {
    let mode: "rpc_err" | "amap_err" = "rpc_err";
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      if (mode === "rpc_err") {
        res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32001, message: "Authentication failed" } }));
      } else {
        res.end(JSON.stringify({ status: "0", info: "INVALID_USER_KEY", infocode: "10001" }));
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address() as { port: number };
    try {
      const r1 = await probeHttpMcpEndpoint(`http://127.0.0.1:${addr.port}/mcp`);
      expect(r1.ok).toBe(false);
      expect(r1.error).toContain("Authentication failed");

      mode = "amap_err";
      const r2 = await probeHttpMcpEndpoint(`http://127.0.0.1:${addr.port}/mcp`);
      expect(r2.ok).toBe(false);
      expect(r2.error).toContain("INVALID_USER_KEY");
    } finally {
      server.close();
    }
  });
});
