import crypto from "node:crypto";
import http from "node:http";
import type net from "node:net";
import QRCode from "qrcode";
import { renderMobileH5Html } from "./mobileH5Template.js";
import {
  detectPrimaryLanIp,
  isAllowedMobileApiPath,
  isProxiedRequest,
  MOBILE_COOKIE_NAME,
  parseCookies,
  PROXY_TRACE_HEADERS,
  safeTokenEqual,
  type MobileGatewayOptions,
  type MobileGatewayStatus,
  type SshRelayConfig,
} from "./mobileGatewayUtils.js";
import { checkCloudflaredAvailable, MobileTunnelManager } from "./mobileTunnelManager.js";

export {
  detectPrimaryLanIp,
  isProxiedRequest,
  type MobileGatewayOptions,
  type MobileGatewayStatus,
  type SshRelayConfig,
};

/**
 * Node: mobile_remote_gateway
 * Dedicated LAN HTTP reverse proxy + mobile H5 UI forwarding authenticated mobile requests
 * & SSE streams to the local 127.0.0.1 bridgeServer; tunnel orchestration lives in MobileTunnelManager.
 */
export class MobileGateway {
  private token: string;
  private server: http.Server | null = null;
  private port: number | null = null;
  private lanIp: string;
  private readonly localHost: string;
  private readonly getLocalPort: () => number;
  private readonly bridgeAuthToken?: string;
  private readonly activeSockets = new Set<net.Socket>();
  private readonly tunnels: MobileTunnelManager;

  constructor(options: MobileGatewayOptions) {
    this.getLocalPort = options.getLocalPort;
    this.localHost = options.localHost ?? "127.0.0.1";
    this.bridgeAuthToken = options.bridgeAuthToken;
    this.token = crypto.randomBytes(24).toString("base64url");
    this.lanIp = detectPrimaryLanIp();
    this.tunnels = new MobileTunnelManager(() => this.port);
  }

  getToken(): string {
    return this.token;
  }

  isRunning(): boolean {
    return this.server !== null && this.port !== null;
  }

  private extractRequestToken(req: http.IncomingMessage, parsedUrl: URL): string | null {
    const queryToken = parsedUrl.searchParams.get("token");
    if (queryToken) return queryToken;
    const auth = req.headers.authorization;
    if (auth && auth.startsWith("Bearer ")) return auth.slice("Bearer ".length).trim();
    const cookies = parseCookies(req.headers.cookie);
    return cookies[MOBILE_COOKIE_NAME] ?? null;
  }

  private isAuthorized(req: http.IncomingMessage, parsedUrl: URL): boolean {
    const provided = this.extractRequestToken(req, parsedUrl);
    return Boolean(provided && safeTokenEqual(provided, this.token));
  }

  async start(): Promise<MobileGatewayStatus> {
    if (this.server && this.port !== null) return this.getStatus();
    this.lanIp = detectPrimaryLanIp();
    this.tunnels.cloudflaredAvailable = checkCloudflaredAvailable();

    const server = http.createServer((req, res) => {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      } catch {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Invalid request URL" }));
        return;
      }
      const pathname = parsedUrl.pathname;
      const method = req.method ?? "GET";

      if (method === "GET" && (pathname === "/m" || pathname === "/")) {
        if (!this.isAuthorized(req, parsedUrl)) {
          res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" });
          res.end(
            `<!doctype html><html><body style="font-family:system-ui;padding:32px;color:#18181b"><h2>401 Unauthorized</h2><p>请使用 DanCoder 桌面端「手机连接」生成的二维码或配对链接访问。</p></body></html>`,
          );
          return;
        }
        const forwardedProto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0]?.trim().toLowerCase();
        const secureAttr = forwardedProto === "https" ? "; Secure" : "";
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Set-Cookie": `${MOBILE_COOKIE_NAME}=${encodeURIComponent(this.token)}; HttpOnly; SameSite=Strict; Path=/${secureAttr}`,
        });
        res.end(renderMobileH5Html());
        return;
      }

      if (pathname.startsWith("/api/")) {
        if (!this.isAuthorized(req, parsedUrl)) {
          res.writeHead(401, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "Unauthorized: invalid or missing mobile token" }));
          return;
        }
        if (!isAllowedMobileApiPath(pathname)) {
          res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "API route not allowed on MobileGateway" }));
          return;
        }
        this.proxyToLocalBridge(req, res, parsedUrl);
        return;
      }

      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
    });

    server.on("connection", (socket) => {
      this.activeSockets.add(socket);
      socket.on("close", () => this.activeSockets.delete(socket));
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "0.0.0.0", () => {
        server.off("error", reject);
        resolve();
      });
    });

    const addr = server.address();
    if (!addr || typeof addr === "string") {
      server.close();
      throw new Error("Failed to bind MobileGateway server");
    }

    this.server = server;
    this.port = addr.port;
    return this.getStatus();
  }

  private proxyToLocalBridge(req: http.IncomingMessage, res: http.ServerResponse, parsedUrl: URL): void {
    const localPort = this.getLocalPort();
    const forwardUrl = new URL(parsedUrl.toString());
    forwardUrl.searchParams.delete("token");
    const targetPath = `${forwardUrl.pathname}${forwardUrl.search}`;

    const headers: http.OutgoingHttpHeaders = { ...req.headers };
    delete headers.host;
    delete headers.cookie;
    delete headers.authorization;
    for (const h of PROXY_TRACE_HEADERS) delete headers[h];
    headers.host = `${this.localHost}:${localPort}`;
    if (this.bridgeAuthToken) {
      headers["x-dancoder-bridge-token"] = this.bridgeAuthToken;
    }

    const isSse = parsedUrl.pathname === "/api/events" || parsedUrl.pathname === "/api/teams/events";
    const proxyReq = http.request(
      { hostname: this.localHost, port: localPort, path: targetPath, method: req.method, headers },
      (proxyRes) => {
        const respHeaders: http.OutgoingHttpHeaders = { ...proxyRes.headers };
        if (isSse) {
          respHeaders["cache-control"] = "no-cache";
          respHeaders["x-accel-buffering"] = "no";
        }
        res.writeHead(proxyRes.statusCode ?? 502, respHeaders);
        if (isSse && typeof res.flushHeaders === "function") res.flushHeaders();
        proxyRes.on("error", () => { try { res.destroy(); } catch { /* ignore */ } });
        proxyRes.pipe(res);
      },
    );

    proxyReq.on("error", (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: `Bridge proxy error: ${err.message}` }));
      } else {
        try { res.end(); } catch { /* ignore */ }
      }
    });
    res.on("close", () => { if (!res.writableFinished) proxyReq.destroy(); });
    req.on("error", () => { try { proxyReq.destroy(); } catch { /* ignore */ } });
    req.pipe(proxyReq);
  }

  async stop(): Promise<MobileGatewayStatus> {
    await this.tunnels.stopTunnel();
    if (this.server) {
      const srv = this.server;
      this.server = null;
      this.port = null;
      for (const sock of this.activeSockets) {
        try { sock.destroy(); } catch { /* ignore */ }
      }
      this.activeSockets.clear();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    return this.getStatus();
  }

  async installCloudflared(): Promise<MobileGatewayStatus> {
    await this.tunnels.installCloudflared();
    return this.getStatus();
  }

  async startTunnel(): Promise<MobileGatewayStatus> {
    if (!this.isRunning()) await this.start();
    await this.tunnels.startCloudflareTunnel();
    return this.getStatus();
  }

  async saveSshRelayConfig(input: Partial<SshRelayConfig>): Promise<MobileGatewayStatus> {
    this.tunnels.saveSshRelayConfig(input);
    return this.getStatus();
  }

  autoStartIfConfigured(): void {
    if (this.tunnels.sshRelayConfig?.autoStart && this.tunnels.sshRelayConfig.host && !this.tunnels.tunnelProc) {
      void this.startSshRelayTunnel().catch(() => {});
    }
  }

  async startSshRelayTunnel(override?: Partial<SshRelayConfig>): Promise<MobileGatewayStatus> {
    if (!this.isRunning()) await this.start();
    await this.tunnels.startSshRelayTunnel(override);
    return this.getStatus();
  }

  async stopTunnel(): Promise<MobileGatewayStatus> {
    await this.tunnels.stopTunnel();
    return this.getStatus();
  }

  async rotateToken(): Promise<MobileGatewayStatus> {
    this.token = crypto.randomBytes(24).toString("base64url");
    for (const sock of this.activeSockets) {
      try { sock.destroy(); } catch { /* ignore */ }
    }
    this.activeSockets.clear();
    return this.getStatus();
  }

  async getStatus(): Promise<MobileGatewayStatus> {
    const enabled = this.isRunning();
    const lanUrl =
      enabled && this.port !== null ? `http://${this.lanIp}:${this.port}/m?token=${encodeURIComponent(this.token)}` : null;
    const publicUrl =
      enabled && this.tunnels.tunnelBaseUrl
        ? `${this.tunnels.tunnelBaseUrl}/m?token=${encodeURIComponent(this.token)}`
        : null;
    const activeUrl = publicUrl ?? lanUrl;

    let qrDataUrl: string | null = null;
    if (activeUrl) {
      try {
        qrDataUrl = await QRCode.toDataURL(activeUrl, {
          width: 240,
          margin: 1,
          color: { dark: "#18181b", light: "#ffffff" },
        });
      } catch {
        qrDataUrl = null;
      }
    }

    return {
      enabled,
      port: this.port,
      lanIp: this.lanIp,
      lanUrl,
      publicUrl,
      qrDataUrl,
      cloudflaredAvailable: this.tunnels.cloudflaredAvailable,
      tunnelRunning: Boolean(this.tunnels.tunnelProc && this.tunnels.tunnelBaseUrl),
      tunnelMode: this.tunnels.tunnelProc && this.tunnels.tunnelBaseUrl ? this.tunnels.tunnelMode : "none",
      tunnelError: this.tunnels.tunnelError,
      tokenPreview: `${this.token.slice(0, 6)}...${this.token.slice(-4)}`,
      sshRelayConfig: this.tunnels.sshRelayConfig,
    };
  }
}
