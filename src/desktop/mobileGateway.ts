import { renderMobileH5Html } from "./mobileH5Template.js";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import QRCode from "qrcode";

export interface SshRelayConfig {
  host: string;
  sshPort: number;
  username: string;
  keyPath: string;
  remotePort: number;
  publicBaseUrl?: string;
  autoStart?: boolean;
  preventSleep?: boolean;
}

export interface MobileGatewayStatus {
  enabled: boolean;
  port: number | null;
  lanIp: string;
  lanUrl: string | null;
  publicUrl: string | null;
  qrDataUrl: string | null;
  cloudflaredAvailable: boolean;
  tunnelRunning: boolean;
  tunnelMode: "none" | "cloudflare" | "ssh";
  tunnelError: string | null;
  tokenPreview: string;
  sshRelayConfig: SshRelayConfig | null;
}

export interface MobileGatewayOptions {
  getLocalPort: () => number;
  localHost?: string;
  bridgeAuthToken?: string;
}

const COOKIE_NAME = "dc_mobile_token";

const PROXY_TRACE_HEADERS = [
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
  "via",
  "cf-connecting-ip",
] as const;

/**
 * Returns true if the incoming HTTP request carries reverse-proxy headers, preventing
 * proxied external traffic arriving via 127.0.0.1 from being mistaken for direct loopback access.
 */
export function isProxiedRequest(headers: http.IncomingHttpHeaders): boolean {
  return PROXY_TRACE_HEADERS.some((h) => {
    const val = headers[h];
    return typeof val === "string" ? val.trim().length > 0 : Array.isArray(val) && val.length > 0;
  });
}

export function detectPrimaryLanIp(): string {
  const ifaces = os.networkInterfaces();
  const candidates: Array<{ address: string; score: number }> = [];

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    const lowerName = name.toLowerCase();
    const isVirtual =
      lowerName.includes("vethernet") ||
      lowerName.includes("wsl") ||
      lowerName.includes("docker") ||
      lowerName.includes("vbox") ||
      lowerName.includes("vmware") ||
      lowerName.includes("tailscale") ||
      lowerName.includes("loopback");

    for (const entry of entries) {
      if (entry.internal || entry.family !== "IPv4") continue;
      if (entry.address.startsWith("169.254.")) continue;

      let score = 0;
      if (entry.address.startsWith("192.168.")) score += 30;
      else if (entry.address.startsWith("10.")) score += 20;
      else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(entry.address)) score += 15;
      else score += 5;

      if (!isVirtual) score += 50;
      if (lowerName.includes("wi-fi") || lowerName.includes("wifi") || lowerName.includes("wlan") || lowerName.includes("ethernet") || lowerName.includes("en0")) {
        score += 10;
      }

      candidates.push({ address: entry.address, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.address ?? "127.0.0.1";
}

function getLocalCloudflaredPath(): string {
  const binName = process.platform === "win32" ? "cloudflared.exe" : "cloudflared";
  return path.join(os.homedir(), ".dancoder", "bin", binName);
}

function resolveCloudflaredBin(): string | null {
  const localBin = getLocalCloudflaredPath();
  const candidates: string[] = [localBin, "cloudflared"];
  if (process.platform === "win32") {
    candidates.push(
      "C:\\Program Files (x86)\\cloudflared\\cloudflared.exe",
      "C:\\Program Files\\cloudflared\\cloudflared.exe",
    );
  }
  for (const bin of candidates) {
    if (bin !== "cloudflared" && !fs.existsSync(bin)) continue;
    try {
      execFileSync(bin, ["--version"], {
        stdio: "ignore",
        timeout: 2500,
        windowsHide: true,
      });
      return bin;
    } catch {
      // try next candidate
    }
  }
  return null;
}

function checkCloudflaredAvailable(): boolean {
  return resolveCloudflaredBin() !== null;
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

function safeTokenEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getSshRelayConfigPath(): string {
  return path.join(os.homedir(), ".dancoder", "mobile-relay.json");
}

function loadSavedSshRelayConfig(): SshRelayConfig | null {
  try {
    const filePath = getSshRelayConfigPath();
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<SshRelayConfig>;
    if (!raw.host || !raw.username || !raw.remotePort) return null;
    return {
      host: String(raw.host).trim(),
      sshPort: Number(raw.sshPort) || 22,
      username: String(raw.username).trim(),
      keyPath: String(raw.keyPath ?? "").trim(),
      remotePort: Number(raw.remotePort),
      publicBaseUrl: raw.publicBaseUrl ? String(raw.publicBaseUrl).trim() : "",
      autoStart: Boolean(raw.autoStart),
      preventSleep: Boolean(raw.preventSleep),
    };
  } catch {
    return null;
  }
}

function saveSshRelayConfigToDisk(cfg: SshRelayConfig): void {
  const filePath = getSshRelayConfigPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(cfg, null, 2), "utf8");
}

const SSH_HOST_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$/;
const SSH_USER_RE = /^[a-zA-Z0-9._-]+$/;
const SSH_KEY_HEADER_RE = /-----BEGIN (?:OPENSSH |RSA |DSA |EC |ENCRYPTED )?PRIVATE KEY-----/;

function validateSshRelayFields(host: string, username: string, sshPort: number, remotePort: number): void {
  if (!host || host.startsWith("-") || /\s/.test(host) || (!SSH_HOST_RE.test(host) && net.isIP(host) === 0)) {
    throw new Error("无效的服务器 IP 或域名");
  }
  if (!SSH_USER_RE.test(username) || username.startsWith("-")) {
    throw new Error("无效的 SSH 用户名");
  }
  if (!Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) {
    throw new Error("SSH 端口必须在 1-65535 之间");
  }
  if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
    throw new Error("远程端口必须在 1-65535 之间");
  }
}

function prepareSshKeyPath(rawKeyPath: string): string {
  const trimmed = rawKeyPath.trim().replace(/^["']|["']$/g, "");
  if (!trimmed) return "";
  const expanded = trimmed.startsWith("~/") || trimmed.startsWith("~\\")
    ? path.join(os.homedir(), trimmed.slice(2))
    : trimmed;
  if (!fs.existsSync(expanded)) {
    throw new Error(`找不到私钥文件: ${expanded}`);
  }
  const stat = fs.statSync(expanded);
  if (!stat.isFile()) {
    throw new Error(`私钥路径不是有效文件: ${expanded}`);
  }
  if (stat.size <= 0 || stat.size > 65_536) {
    throw new Error("私钥文件大小超出允许范围（最大 64KB）");
  }
  const content = fs.readFileSync(expanded, "utf8");
  if (!SSH_KEY_HEADER_RE.test(content)) {
    throw new Error("私钥文件格式无效：缺少 PEM/OpenSSH 私钥头");
  }
  if (process.platform !== "win32") {
    return expanded;
  }
  // Copy into ~/.dancoder/keys with strict Windows ACLs so OpenSSH never rejects loose Desktop permissions
  const keysDir = path.join(os.homedir(), ".dancoder", "keys");
  fs.mkdirSync(keysDir, { recursive: true });
  const hash = crypto.createHash("sha256").update(expanded).digest("hex").slice(0, 10);
  const managedPath = path.join(keysDir, `relay-${hash}.pem`);
  fs.copyFileSync(expanded, managedPath);
  const username = process.env.USERNAME || os.userInfo().username;
  spawnSync("icacls", [managedPath, "/inheritance:r", "/grant:r", `${username}:R`], {
    stdio: "ignore",
    windowsHide: true,
  });
  return managedPath;
}

function probeTcpReachable(host: string, port: number, timeoutMs = 1200): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const sock = net.createConnection({ host, port });
    let done = false;
    const finish = (ok: boolean) => {
      if (!done) {
        done = true;
        sock.destroy();
        resolve(ok);
      }
    };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => finish(true));
    sock.once("timeout", () => finish(false));
    sock.once("error", () => finish(false));
  });
}

/**
 * Node: mobile_remote_gateway
 * Dedicated LAN HTTP reverse proxy + optional Cloudflare Quick Tunnel / Self-Hosted SSH Relay + mobile H5 UI
 * forwarding authenticated mobile requests & SSE streams to local 127.0.0.1 bridgeServer.
 */
export class MobileGateway {
  private token: string;
  private server: http.Server | null = null;
  private port: number | null = null;
  private lanIp: string;
  private cloudflaredAvailable: boolean;
  private tunnelProc: ChildProcess | null = null;
  private tunnelBaseUrl: string | null = null;
  private tunnelMode: "none" | "cloudflare" | "ssh" = "none";
  private tunnelError: string | null = null;
  private sshRelayConfig: SshRelayConfig | null = null;
  private sshReconnectTimer: NodeJS.Timeout | null = null;
  private sshAutoReconnect = false;
  private readonly localHost: string;
  private readonly getLocalPort: () => number;
  private readonly bridgeAuthToken?: string;
  private readonly activeSockets = new Set<import("node:net").Socket>();

  constructor(options: MobileGatewayOptions) {
    this.getLocalPort = options.getLocalPort;
    this.localHost = options.localHost ?? "127.0.0.1";
    this.bridgeAuthToken = options.bridgeAuthToken;
    this.token = crypto.randomBytes(24).toString("base64url");
    this.lanIp = detectPrimaryLanIp();
    this.cloudflaredAvailable = checkCloudflaredAvailable();
    this.sshRelayConfig = loadSavedSshRelayConfig();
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
    if (auth && auth.startsWith("Bearer ")) {
      return auth.slice("Bearer ".length).trim();
    }

    const cookies = parseCookies(req.headers.cookie);
    if (cookies[COOKIE_NAME]) return cookies[COOKIE_NAME];

    return null;
  }

  private isAuthorized(req: http.IncomingMessage, parsedUrl: URL): boolean {
    const provided = this.extractRequestToken(req, parsedUrl);
    if (!provided) return false;
    return safeTokenEqual(provided, this.token);
  }

  async start(): Promise<MobileGatewayStatus> {
    if (this.server && this.port !== null) {
      return this.getStatus();
    }

    this.lanIp = detectPrimaryLanIp();
    this.cloudflaredAvailable = checkCloudflaredAvailable();

    const server = http.createServer((req, res) => {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(req.url ?? "/", `http://127.0.0.1`);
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
          "Set-Cookie": `${COOKIE_NAME}=${encodeURIComponent(this.token)}; HttpOnly; SameSite=Lax; Path=/${secureAttr}`,
        });
        res.end(renderMobileH5Html());
        return;
      }

      if (pathname.startsWith("/api/")) {
        if (!this.isAuthorized(req, parsedUrl)) {
          res.writeHead(401, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "Unauthorized: invalid or missing pairing token" }));
          return;
        }
        if (!this.isAllowedMobileApiPath(pathname)) {
          res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: `Forbidden via mobile gateway: ${pathname}` }));
          return;
        }
        this.proxyToLocalBridge(req, res, parsedUrl);
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Not found" }));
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

  private isAllowedMobileApiPath(pathname: string): boolean {
    const exactAllowed = new Set([
      "/api/state", "/api/events", "/api/chat", "/api/btw", "/api/action",
      "/api/interrupt", "/api/retry", "/api/approval", "/api/question", "/api/plan-approval",
      "/api/continue", "/api/models", "/api/workspaces", "/api/workspaces/switch",
      "/api/files", "/api/file", "/api/search-files", "/api/git-diff", "/api/git-changes",
      "/api/git/log", "/api/doctor", "/api/lsp/status", "/api/runtimes", "/api/runtimes/prefs", "/api/teams", "/api/teams/events", "/api/acp/workflows",
    ]);
    if (exactAllowed.has(pathname)) return true;
    return pathname.startsWith("/api/sessions/") || pathname.startsWith("/api/acp/pipeline/");
  }

  private proxyToLocalBridge(req: http.IncomingMessage, res: http.ServerResponse, parsedUrl: URL): void {
    const localPort = this.getLocalPort();
    // Strip pairing token query param before forwarding to local bridge
    const forwardUrl = new URL(parsedUrl.toString());
    forwardUrl.searchParams.delete("token");
    const targetPath = `${forwardUrl.pathname}${forwardUrl.search}`;

    const headers: http.OutgoingHttpHeaders = { ...req.headers };
    delete headers.host;
    delete headers.cookie;
    delete headers.authorization;
    for (const h of PROXY_TRACE_HEADERS) {
      delete headers[h];
    }
    headers.host = `${this.localHost}:${localPort}`;
    if (this.bridgeAuthToken) {
      headers["x-dancoder-bridge-token"] = this.bridgeAuthToken;
    }

    const isSse = parsedUrl.pathname === "/api/events" || parsedUrl.pathname === "/api/teams/events";

    const proxyReq = http.request(
      {
        hostname: this.localHost,
        port: localPort,
        path: targetPath,
        method: req.method,
        headers,
      },
      (proxyRes) => {
        const respHeaders: http.OutgoingHttpHeaders = { ...proxyRes.headers };
        if (isSse) {
          respHeaders["cache-control"] = "no-cache";
          respHeaders["x-accel-buffering"] = "no";
        }
        res.writeHead(proxyRes.statusCode ?? 502, respHeaders);
        if (isSse && typeof res.flushHeaders === "function") {
          res.flushHeaders();
        }
        proxyRes.on("error", () => {
          try {
            res.destroy();
          } catch {
            // ignore
          }
        });
        proxyRes.pipe(res);
      },
    );

    proxyReq.on("error", (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: `Bridge proxy error: ${err.message}` }));
      } else {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
    });

    res.on("close", () => {
      if (!res.writableFinished) {
        proxyReq.destroy();
      }
    });

    req.on("error", () => {
      try {
        proxyReq.destroy();
      } catch {
        // ignore
      }
    });
    req.pipe(proxyReq);
  }

  async stop(): Promise<MobileGatewayStatus> {
    await this.stopTunnel();
    if (this.server) {
      const srv = this.server;
      this.server = null;
      this.port = null;
      for (const sock of this.activeSockets) {
        try {
          sock.destroy();
        } catch {
          // ignore
        }
      }
      this.activeSockets.clear();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    return this.getStatus();
  }

  async installCloudflared(): Promise<MobileGatewayStatus> {
    this.tunnelError = null;
    if (resolveCloudflaredBin()) {
      this.cloudflaredAvailable = true;
      return this.getStatus();
    }
    const targetPath = getLocalCloudflaredPath();
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });

    const downloadUrl =
      process.platform === "win32"
        ? "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
        : process.platform === "linux"
          ? `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${process.arch === "arm64" ? "arm64" : "amd64"}`
          : null;

    if (downloadUrl) {
      try {
        const res = await fetch(downloadUrl, { redirect: "follow" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        fs.writeFileSync(targetPath, buf);
        if (process.platform !== "win32") {
          fs.chmodSync(targetPath, 0o755);
        }
        this.cloudflaredAvailable = checkCloudflaredAvailable();
        if (this.cloudflaredAvailable) return this.getStatus();
      } catch (err) {
        this.tunnelError = `直连下载失败 (${(err as Error).message})，尝试系统包管理器安装...`;
      }
    }

    // Fallback: winget on Windows or brew on macOS
    try {
      if (process.platform === "win32") {
        await new Promise<void>((resolve, reject) => {
          const child = spawn(
            "winget",
            ["install", "--id", "Cloudflare.cloudflared", "--accept-package-agreements", "--accept-source-agreements", "--silent"],
            { stdio: "ignore", windowsHide: true },
          );
          child.on("error", reject);
          child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`winget exit ${code}`))));
        });
      } else if (process.platform === "darwin") {
        await new Promise<void>((resolve, reject) => {
          const child = spawn("brew", ["install", "cloudflared"], { stdio: "ignore" });
          child.on("error", reject);
          child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`brew exit ${code}`))));
        });
      }
      this.cloudflaredAvailable = checkCloudflaredAvailable();
      if (this.cloudflaredAvailable) {
        this.tunnelError = null;
      } else if (!this.tunnelError) {
        this.tunnelError = "自动安装未检测到 cloudflared，请尝试手动安装。";
      }
    } catch (err) {
      this.tunnelError = `自动安装失败: ${(err as Error).message}`;
    }
    return this.getStatus();
  }

  async startTunnel(): Promise<MobileGatewayStatus> {
    if (!this.isRunning()) {
      await this.start();
    }
    this.tunnelError = null;
    const bin = resolveCloudflaredBin();
    this.cloudflaredAvailable = bin !== null;
    if (!bin) {
      this.tunnelError = "未检测到 cloudflared，请点击「一键安装 cloudflared」";
      return this.getStatus();
    }
    if (this.tunnelProc && this.tunnelBaseUrl) {
      return this.getStatus();
    }

    await this.stopTunnel();

    const targetUrl = `http://127.0.0.1:${this.port}`;

    const attemptStart = (): Promise<boolean> =>
      new Promise<boolean>((resolve) => {
        // Use --protocol http2 + ephemeral --metrics 127.0.0.1:0 to avoid UDP/QUIC hangs and port 20241 conflicts
        const child = spawn(
          bin,
          ["tunnel", "--protocol", "http2", "--metrics", "127.0.0.1:0", "--url", targetUrl, "--no-autoupdate"],
          {
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
          },
        );
        this.tunnelProc = child;

        let settled = false;
        let outputBuf = "";
        const done = (ok: boolean) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(ok);
          }
        };

        const extractLastErr = (): string => {
          const lines = outputBuf
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          const errLine = [...lines].reverse().find((l) => /\bERR\b|error|failed/i.test(l));
          return errLine ? errLine.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s+/, "").slice(0, 140) : "";
        };

        const onChunk = (buf: Buffer) => {
          const text = buf.toString("utf8");
          outputBuf = (outputBuf + text).slice(-8192);
          const match = outputBuf.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
          if (match && !this.tunnelBaseUrl) {
            this.tunnelBaseUrl = match[0];
            this.tunnelMode = "cloudflare";
            this.tunnelError = null;
            done(true);
          }
        };

        child.stdout?.on("data", onChunk);
        child.stderr?.on("data", onChunk);
        child.once("error", (err) => {
          this.tunnelError = `启动 cloudflared 失败: ${err.message}`;
          if (this.tunnelProc === child) this.tunnelProc = null;
          this.tunnelBaseUrl = null;
          done(false);
        });
        child.once("exit", (code) => {
          const hadUrl = Boolean(this.tunnelBaseUrl);
          const detail = extractLastErr();
          this.tunnelError = detail
            ? `cloudflared 退出 (code ${code ?? "null"}): ${detail}`
            : `cloudflared 已退出 (code ${code ?? "null"})`;
          if (this.tunnelProc === child) this.tunnelProc = null;
          this.tunnelBaseUrl = null;
          this.tunnelMode = "none";
          if (!hadUrl) done(false);
        });

        const timer = setTimeout(() => {
          if (!this.tunnelBaseUrl) {
            const detail = extractLastErr();
            this.tunnelError = detail
              ? `等待 Cloudflare Tunnel 超时: ${detail}`
              : "等待 Cloudflare Tunnel 分配公网地址超时，请检查网络连接或代理设置";
            try {
              child.kill();
            } catch {
              // ignore
            }
            if (this.tunnelProc === child) this.tunnelProc = null;
            done(false);
          }
        }, 25_000);
      });

    const firstOk = await attemptStart();
    if (!firstOk && !this.tunnelBaseUrl) {
      const isRateLimited = Boolean(this.tunnelError && /429|tunnelstore|rate.?limit/i.test(this.tunnelError));
      if (isRateLimited) {
        // Security: never silently fall back to untrusted third-party anonymous SSH tunnels
        this.tunnelError =
          "Cloudflare 临时隧道当前出口 IP 触发限流 (429)，请切换代理节点或稍等 1 分钟再试（局域网直连不受影响）。";
      } else {
        await new Promise((r) => setTimeout(r, 1200));
        await attemptStart();
      }
    }

    return this.getStatus();
  }

  async saveSshRelayConfig(input: Partial<SshRelayConfig>): Promise<MobileGatewayStatus> {
    const host = String(input.host ?? "").trim();
    const username = String(input.username ?? "root").trim() || "root";
    const sshPort = Number(input.sshPort) || 22;
    const remotePort = Number(input.remotePort) || 18084;
    const keyPath = String(input.keyPath ?? "").trim();
    const publicBaseUrl = String(input.publicBaseUrl ?? "").trim().replace(/\/+$/, "");

    validateSshRelayFields(host, username, sshPort, remotePort);

    const cfg: SshRelayConfig = {
      host,
      sshPort,
      username,
      keyPath,
      remotePort,
      publicBaseUrl,
      autoStart: input.autoStart ?? this.sshRelayConfig?.autoStart ?? false,
      preventSleep: input.preventSleep ?? this.sshRelayConfig?.preventSleep ?? false,
    };
    this.sshRelayConfig = cfg;
    saveSshRelayConfigToDisk(cfg);
    return this.getStatus();
  }

  autoStartIfConfigured(): void {
    if (this.sshRelayConfig?.autoStart && this.sshRelayConfig.host && !this.tunnelProc) {
      void this.startSshRelayTunnel().catch(() => {
        // non-fatal background auto-start
      });
    }
  }

  async startSshRelayTunnel(override?: Partial<SshRelayConfig>): Promise<MobileGatewayStatus> {
    if (override && (override.host || override.remotePort || override.keyPath || override.username)) {
      await this.saveSshRelayConfig({ ...(this.sshRelayConfig ?? {}), ...override });
    }
    const cfg = this.sshRelayConfig;
    if (!cfg || !cfg.host) {
      this.tunnelError = "请先填写自有服务器 IP、端口和私钥路径";
      return this.getStatus();
    }

    if (!this.isRunning()) {
      await this.start();
    }
    await this.stopTunnel();
    this.tunnelError = null;

    let preparedKey = "";
    try {
      validateSshRelayFields(cfg.host, cfg.username, cfg.sshPort || 22, cfg.remotePort);
      preparedKey = cfg.keyPath ? prepareSshKeyPath(cfg.keyPath) : "";
    } catch (err) {
      this.tunnelError = (err as Error).message;
      return this.getStatus();
    }

    const baseUrl = cfg.publicBaseUrl
      ? cfg.publicBaseUrl.replace(/\/+$/, "")
      : `http://${cfg.host}:${cfg.remotePort}`;

    const args = [
      "-N",
      "-o",
      "BatchMode=yes",
      "-o",
      "ExitOnForwardFailure=yes",
      "-o",
      "StrictHostKeyChecking=accept-new",
      "-o",
      "ConnectTimeout=10",
      "-o",
      "ServerAliveInterval=20",
      "-o",
      "ServerAliveCountMax=3",
      "-p",
      String(cfg.sshPort || 22),
    ];
    if (preparedKey) {
      args.push("-i", preparedKey);
    }
    args.push("-R", `0.0.0.0:${cfg.remotePort}:127.0.0.1:${this.port}`, "--", `${cfg.username}@${cfg.host}`);

    const started = await new Promise<boolean>((resolve) => {
      let settled = false;
      let errBuf = "";
      let child: ChildProcess;

      const finish = (ok: boolean) => {
        if (!settled) {
          settled = true;
          clearInterval(probeTimer);
          clearTimeout(maxTimer);
          resolve(ok);
        }
      };

      try {
        child = spawn("ssh", args, {
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
      } catch (err) {
        this.tunnelError = `启动 ssh 失败: ${(err as Error).message}`;
        finish(false);
        return;
      }

      this.tunnelProc = child;

      const onData = (chunk: Buffer) => {
        errBuf = (errBuf + chunk.toString("utf8")).slice(-4096);
      };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);

      child.once("error", (err) => {
        this.tunnelError = `SSH 进程启动失败: ${err.message}`;
        if (this.tunnelProc === child) this.tunnelProc = null;
        finish(false);
      });

      child.once("exit", (code) => {
        const cleanErr = errBuf
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(-2)
          .join(" | ");
        if (!settled) {
          this.tunnelError = cleanErr
            ? `SSH 隧道建立失败 (code ${code ?? "null"}): ${cleanErr}`
            : `SSH 隧道提前退出 (code ${code ?? "null"})`;
          if (this.tunnelProc === child) this.tunnelProc = null;
          finish(false);
        } else if (this.tunnelProc === child) {
          this.tunnelProc = null;
          if (this.sshAutoReconnect && this.isRunning()) {
            this.scheduleSshReconnect();
          } else {
            this.tunnelBaseUrl = null;
            this.tunnelMode = "none";
          }
        }
      });

      const probeTimer = setInterval(() => {
        if (settled || this.tunnelProc !== child) return;
        void probeTcpReachable(cfg.host, cfg.remotePort, 900).then((ok) => {
          if (ok && !settled && this.tunnelProc === child) {
            this.tunnelBaseUrl = baseUrl;
            this.tunnelMode = "ssh";
            this.tunnelError = null;
            this.sshAutoReconnect = true;
            finish(true);
          }
        });
      }, 450);

      const maxTimer = setTimeout(() => {
        if (!settled && this.tunnelProc === child) {
          // Process stayed alive (SSH authenticated & forwarding accepted), accept even if direct TCP probe is behind reverse proxy
          this.tunnelBaseUrl = baseUrl;
          this.tunnelMode = "ssh";
          this.tunnelError = cfg.publicBaseUrl
            ? null
            : `SSH 隧道已连接，但外网探测 ${cfg.host}:${cfg.remotePort} 未响应，请确认云服务器安全组已放行 ${cfg.remotePort} 端口。`;
          this.sshAutoReconnect = true;
          finish(true);
        }
      }, 4500);
    });

    if (!started) {
      this.tunnelBaseUrl = null;
      this.tunnelMode = "none";
      this.sshAutoReconnect = false;
    }
    return this.getStatus();
  }

  private scheduleSshReconnect(): void {
    if (this.sshReconnectTimer) {
      clearTimeout(this.sshReconnectTimer);
    }
    this.sshReconnectTimer = setTimeout(() => {
      this.sshReconnectTimer = null;
      if (this.sshAutoReconnect && this.isRunning() && !this.tunnelProc && this.sshRelayConfig) {
        void this.startSshRelayTunnel();
      }
    }, 3000);
  }

  async stopTunnel(): Promise<MobileGatewayStatus> {
    this.sshAutoReconnect = false;
    if (this.sshReconnectTimer) {
      clearTimeout(this.sshReconnectTimer);
      this.sshReconnectTimer = null;
    }
    const proc = this.tunnelProc;
    this.tunnelProc = null;
    this.tunnelBaseUrl = null;
    this.tunnelMode = "none";
    this.tunnelError = null;

    if (proc && proc.pid) {
      try {
        if (process.platform === "win32") {
          spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], {
            stdio: "ignore",
            windowsHide: true,
          });
        } else {
          proc.kill("SIGTERM");
        }
      } catch {
        try {
          proc.kill();
        } catch {
          // ignore
        }
      }
    }

    return this.getStatus();
  }

  async rotateToken(): Promise<MobileGatewayStatus> {
    this.token = crypto.randomBytes(24).toString("base64url");
    // Immediately revoke existing live connections (including SSE streams) authenticated with the old token
    for (const sock of this.activeSockets) {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
    this.activeSockets.clear();
    return this.getStatus();
  }

  async getStatus(): Promise<MobileGatewayStatus> {
    const enabled = this.isRunning();
    const lanUrl = enabled && this.port !== null
      ? `http://${this.lanIp}:${this.port}/m?token=${encodeURIComponent(this.token)}`
      : null;
    const publicUrl = enabled && this.tunnelBaseUrl
      ? `${this.tunnelBaseUrl}/m?token=${encodeURIComponent(this.token)}`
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

    const tokenPreview = `${this.token.slice(0, 6)}...${this.token.slice(-4)}`;

    return {
      enabled,
      port: this.port,
      lanIp: this.lanIp,
      lanUrl,
      publicUrl,
      qrDataUrl,
      cloudflaredAvailable: this.cloudflaredAvailable,
      tunnelRunning: Boolean(this.tunnelProc && this.tunnelBaseUrl),
      tunnelMode: this.tunnelProc && this.tunnelBaseUrl ? this.tunnelMode : "none",
      tunnelError: this.tunnelError,
      tokenPreview,
      sshRelayConfig: this.sshRelayConfig,
    };
  }
}
