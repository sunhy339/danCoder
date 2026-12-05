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
}

const COOKIE_NAME = "dc_mobile_token";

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

function prepareSshKeyPath(rawKeyPath: string): string {
  const trimmed = rawKeyPath.trim().replace(/^["']|["']$/g, "");
  if (!trimmed) return "";
  const expanded = trimmed.startsWith("~/") || trimmed.startsWith("~\\")
    ? path.join(os.homedir(), trimmed.slice(2))
    : trimmed;
  if (!fs.existsSync(expanded)) {
    throw new Error(`找不到私钥文件: ${expanded}`);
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
  private readonly activeSockets = new Set<import("node:net").Socket>();

  constructor(options: MobileGatewayOptions) {
    this.getLocalPort = options.getLocalPort;
    this.localHost = options.localHost ?? "127.0.0.1";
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
      const parsedUrl = new URL(req.url ?? "/", `http://127.0.0.1`);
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

        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Set-Cookie": `${COOKIE_NAME}=${encodeURIComponent(this.token)}; HttpOnly; SameSite=Lax; Path=/`,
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
    headers.host = `${this.localHost}:${localPort}`;

    const isSse = parsedUrl.pathname === "/api/events" || parsedUrl.pathname === "/api/term/stream";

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
          if (!this.tunnelBaseUrl) {
            const detail = extractLastErr();
            this.tunnelError = detail
              ? `cloudflared 退出 (code ${code ?? "null"}): ${detail}`
              : `cloudflared 提前退出 (code ${code ?? "null"})`;
          }
          if (this.tunnelProc === child) this.tunnelProc = null;
          if (!this.tunnelBaseUrl) done(false);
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
        // Cloudflare quick-tunnel rate-limited on this egress IP -> try zero-install OpenSSH localhost.run fallback
        const fallbackOk = await this.startSshFallbackTunnel(this.port!);
        if (!fallbackOk) {
          this.tunnelError =
            "Cloudflare 临时隧道当前出口 IP 触发限流 (429)，请切换代理节点或稍等 1 分钟再试（局域网直连不受影响）。";
        }
      } else {
        // One automatic retry for transient Cloudflare quick-tunnel edge failures
        await new Promise((r) => setTimeout(r, 1200));
        await attemptStart();
      }
    }

    return this.getStatus();
  }

  private startSshFallbackTunnel(localPort: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let buf = "";
      const finish = (ok: boolean) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(ok);
        }
      };

      let child: ChildProcess;
      try {
        child = spawn(
          "ssh",
          [
            "-o",
            "StrictHostKeyChecking=no",
            "-o",
            "UserKnownHostsFile=/dev/null",
            "-o",
            "ServerAliveInterval=30",
            "-R",
            `80:127.0.0.1:${localPort}`,
            "nokey@localhost.run",
          ],
          { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
        );
      } catch {
        finish(false);
        return;
      }

      this.tunnelProc = child;
      const onData = (chunk: Buffer) => {
        buf = (buf + chunk.toString("utf8")).slice(-8192);
        const m = buf.match(/https:\/\/[a-zA-Z0-9.-]+\.lhr\.life/);
        if (m && !this.tunnelBaseUrl) {
          this.tunnelBaseUrl = m[0];
          this.tunnelMode = "cloudflare";
          this.tunnelError = null;
          finish(true);
        }
      };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.once("error", () => {
        if (this.tunnelProc === child) this.tunnelProc = null;
        finish(false);
      });
      child.once("exit", () => {
        if (this.tunnelProc === child) this.tunnelProc = null;
        if (!this.tunnelBaseUrl) finish(false);
      });

      const timer = setTimeout(() => {
        if (!this.tunnelBaseUrl) {
          try {
            child.kill();
          } catch {
            // ignore
          }
          if (this.tunnelProc === child) this.tunnelProc = null;
          finish(false);
        }
      }, 15_000);
    });
  }

  async saveSshRelayConfig(input: Partial<SshRelayConfig>): Promise<MobileGatewayStatus> {
    const host = String(input.host ?? "").trim();
    const username = String(input.username ?? "root").trim() || "root";
    const sshPort = Number(input.sshPort) || 22;
    const remotePort = Number(input.remotePort) || 18084;
    const keyPath = String(input.keyPath ?? "").trim();
    const publicBaseUrl = String(input.publicBaseUrl ?? "").trim().replace(/\/+$/, "");

    if (!host) {
      throw new Error("请填写服务器 IP 或域名");
    }
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
      throw new Error("远程端口必须在 1-65535 之间");
    }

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
    args.push("-R", `0.0.0.0:${cfg.remotePort}:127.0.0.1:${this.port}`, `${cfg.username}@${cfg.host}`);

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

function renderMobileH5Html(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover" />
  <title>DanCoder Mobile</title>
  <style>
    :root {
      --bg: #ffffff;
      --surface: #f7f7f8;
      --card: #ffffff;
      --border: #eaeaea;
      --text: #18181b;
      --muted: #71717a;
      --blue: #2563eb;
      --emerald: #10b981;
      --amber: #d97706;
      --rose: #e11d48;
      --bubble: #f4f4f5;
      --primary-bg: #18181b;
      --primary-fg: #ffffff;
      --code-bg: #f4f4f5;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0d1117;
        --surface: #131822;
        --card: #161d29;
        --border: #252d3d;
        --text: #e6edf3;
        --muted: #8b949e;
        --bubble: #1b2434;
        --primary-bg: #2563eb;
        --primary-fg: #ffffff;
        --code-bg: #1b2434;
      }
    }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body { margin: 0; padding: 0; height: 100%; background: var(--bg); color: var(--text); font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif; -webkit-font-smoothing: antialiased; }
    body { height: 100dvh; overflow: hidden; }
    .screen { display: none; flex-direction: column; height: 100dvh; width: 100%; background: var(--bg); }
    .screen.active { display: flex; }
    .scroll { flex: 1; overflow-y: auto; -webkit-overflow-scrolling: touch; }

    /* Home Screen */
    .home-head {
      display: flex; align-items: center; justify-content: space-between;
      padding: calc(12px + env(safe-area-inset-top)) 16px 10px;
    }
    .brand { display: flex; align-items: center; gap: 8px; font-size: 19px; font-weight: 700; letter-spacing: -0.02em; }
    .brand-mark { width: 28px; height: 28px; border-radius: 9px; background: var(--primary-bg); color: var(--primary-fg); display: inline-flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 800; }
    .circle-btn {
      width: 38px; height: 38px; border-radius: 999px; border: 1px solid var(--border);
      background: var(--card); color: var(--text); display: inline-flex; align-items: center; justify-content: center;
      font-size: 16px; cursor: pointer; box-shadow: 0 2px 8px rgba(0,0,0,.04);
    }
    .home-body { padding: 4px 16px 20px; }
    .device-card {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 14px 16px; border-radius: 18px; border: 1px solid var(--border); background: var(--card);
      box-shadow: 0 1px 6px rgba(0,0,0,.03); margin-bottom: 14px; cursor: pointer;
    }
    .device-left { display: flex; align-items: center; gap: 12px; min-width: 0; }
    .device-ico { width: 38px; height: 38px; border-radius: 12px; background: var(--surface); display: flex; align-items: center; justify-content: center; font-size: 18px; flex-shrink: 0; }
    .device-name { font-size: 15px; font-weight: 600; }
    .device-sub { display: flex; align-items: center; gap: 6px; margin-top: 2px; font-size: 12.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .dot { width: 7px; height: 7px; border-radius: 999px; background: var(--emerald); flex-shrink: 0; }
    .dot.busy { background: var(--blue); animation: pulse 1.1s infinite; }
    .dot.warn { background: var(--amber); }
    @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: .3; } }

    .filter-row { display: flex; gap: 8px; margin-bottom: 16px; }
    .filter-pill {
      padding: 6px 14px; border-radius: 10px; border: none; background: transparent;
      color: var(--muted); font-size: 13.5px; font-weight: 500; cursor: pointer;
    }
    .filter-pill.active { background: var(--surface); color: var(--text); font-weight: 600; }
    .filter-pill .cnt { margin-left: 4px; color: var(--amber); font-weight: 700; }

    .sec-title { font-size: 12.5px; color: var(--muted); font-weight: 500; margin: 14px 2px 8px; }
    .list-row {
      display: flex; align-items: flex-start; justify-content: space-between; gap: 10px;
      padding: 11px 4px; border-radius: 12px; cursor: pointer;
    }
    .list-row:active { background: var(--surface); }
    .row-left { display: flex; align-items: flex-start; gap: 10px; min-width: 0; flex: 1; }
    .row-ico { margin-top: 3px; width: 18px; height: 18px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; font-size: 14px; }
    .row-title { font-size: 15px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .row-sub { margin-top: 2px; font-size: 12.5px; color: var(--muted); }
    .row-sub.warn { color: var(--amber); font-weight: 500; }
    .row-time { font-size: 12px; color: var(--muted); flex-shrink: 0; padding-top: 2px; }

    .proj-row {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 11px 4px; border-radius: 12px; cursor: pointer;
    }
    .proj-row:active { background: var(--surface); }
    .proj-left { display: flex; align-items: center; gap: 10px; min-width: 0; font-size: 15px; font-weight: 500; }
    .proj-right { display: flex; align-items: center; gap: 10px; color: var(--muted); font-size: 12.5px; flex-shrink: 0; }
    .proj-new { width: 30px; height: 30px; border-radius: 8px; border: none; background: transparent; color: var(--text); font-size: 15px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }

    .search-box {
      display: none; margin: 0 16px 10px; padding: 8px 12px; border-radius: 12px;
      border: 1px solid var(--border); background: var(--surface);
    }
    .search-box.show { display: block; }
    .search-box input { width: 100%; border: none; background: transparent; color: var(--text); font-size: 14px; outline: none; }

    /* Chat Screen */
    .chat-head {
      flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: calc(10px + env(safe-area-inset-top)) 14px 10px;
      background: var(--bg); border-bottom: 1px solid var(--border);
    }
    .chat-title-wrap { min-width: 0; flex: 1; text-align: center; }
    .chat-title { font-size: 15px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .chat-sub { font-size: 11.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 1px; }

    #stream { flex: 1; overflow-y: auto; padding: 14px 16px 20px; display: flex; flex-direction: column; gap: 12px; }
    .msg { max-width: 94%; font-size: 15px; line-height: 1.65; word-break: break-word; }
    .msg.user { align-self: flex-end; background: var(--bubble); color: var(--text); padding: 10px 14px; border-radius: 18px 18px 6px 18px; white-space: pre-wrap; }
    .msg.assistant { align-self: flex-start; width: 100%; color: var(--text); }
    .msg.assistant p { margin: 0 0 8px; }
    .msg.assistant p:last-child { margin-bottom: 0; }
    .msg.assistant pre { margin: 8px 0; padding: 10px 12px; border-radius: 10px; background: var(--code-bg); border: 1px solid var(--border); overflow-x: auto; font-family: ui-monospace, monospace; font-size: 12px; line-height: 1.5; }
    .msg.assistant code { font-family: ui-monospace, monospace; font-size: 13px; background: var(--code-bg); padding: 1px 5px; border-radius: 5px; }
    .msg.assistant pre code { background: none; padding: 0; }
    .msg.notice { align-self: center; background: var(--surface); color: var(--muted); font-size: 12px; padding: 5px 12px; border-radius: 999px; border: 1px solid var(--border); }
    .msg.error { align-self: stretch; background: rgba(225,29,72,.08); color: var(--rose); border: 1px solid rgba(225,29,72,.25); padding: 9px 12px; border-radius: 12px; font-size: 13px; }
    .msg-time { font-size: 11px; color: var(--muted); margin-top: 3px; opacity: .8; font-variant-numeric: tabular-nums; }
    .msg-time.user { align-self: flex-end; padding-right: 4px; }
    .msg-time.assistant { align-self: flex-start; }

    .fold-item { align-self: stretch; font-size: 13px; color: var(--muted); }
    .fold-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 0; cursor: pointer; }
    .fold-title { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .fold-body { display: none; margin: 4px 0 4px 8px; padding: 8px 10px; border-left: 2px solid var(--border); font-family: ui-monospace, monospace; font-size: 12px; color: var(--muted); white-space: pre-wrap; max-height: 180px; overflow: auto; }
    .fold-item.open .fold-body { display: block; }
    .tag { font-size: 11px; padding: 2px 7px; border-radius: 999px; flex-shrink: 0; }
    .tag.running { background: rgba(37,99,235,.12); color: var(--blue); }
    .tag.ok { background: rgba(16,185,129,.12); color: var(--emerald); }
    .tag.error { background: rgba(225,29,72,.12); color: var(--rose); }

    /* Pending Decision Banner */
    .pending-bar {
      display: none; margin: 0 14px 8px; padding: 12px 14px; border-radius: 14px;
      border: 1px solid var(--border); background: var(--card); box-shadow: 0 2px 12px rgba(0,0,0,.06);
      align-items: center; justify-content: space-between; gap: 10px; cursor: pointer;
    }
    .pending-bar.show { display: flex; }
    .pending-left { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 500; min-width: 0; }

    /* Bottom Composer */
    .foot { flex-shrink: 0; padding: 8px 14px calc(12px + env(safe-area-inset-bottom)); background: var(--bg); }
    .composer {
      display: flex; align-items: flex-end; gap: 8px;
      background: var(--card); border: 1px solid var(--border); border-radius: 22px;
      padding: 7px 8px 7px 16px; box-shadow: 0 2px 14px rgba(0,0,0,.05);
    }
    .composer:focus-within { border-color: var(--blue); }
    .composer textarea {
      flex: 1; resize: none; min-height: 28px; max-height: 120px; border: none; background: transparent;
      color: var(--text); padding: 5px 0; font-size: 15px; line-height: 1.4; font-family: inherit; outline: none;
    }
    .act-btn {
      width: 36px; height: 36px; border-radius: 12px; border: none; font-size: 16px; font-weight: 700;
      display: inline-flex; align-items: center; justify-content: center; cursor: pointer; flex-shrink: 0;
    }
    .send-btn { background: var(--primary-bg); color: var(--primary-fg); }
    .stop-btn { background: var(--rose); color: #fff; display: none; }
    .stop-btn.show { display: inline-flex; }

    /* Decision / Question Full-Screen Sheet */
    .sheet-head {
      display: flex; align-items: center; justify-content: space-between;
      padding: calc(12px + env(safe-area-inset-top)) 16px 12px;
    }
    .sheet-bar { height: 3px; background: var(--blue); margin: 0 16px 16px; border-radius: 999px; }
    .sheet-body { flex: 1; overflow-y: auto; padding: 0 18px 20px; }
    .sheet-meta { font-size: 12.5px; color: var(--muted); margin-bottom: 8px; }
    .sheet-q { font-size: 20px; font-weight: 600; line-height: 1.4; margin: 0 0 6px; }
    .sheet-hint { font-size: 13px; color: var(--muted); margin-bottom: 18px; }
    .opt-card {
      display: flex; align-items: flex-start; gap: 12px; padding: 14px 16px;
      border-radius: 16px; border: 1px solid var(--border); background: var(--card);
      margin-bottom: 10px; cursor: pointer; font-size: 15px; line-height: 1.5;
    }
    .opt-card.selected { border-color: var(--blue); background: rgba(37,99,235,.06); }
    .opt-box {
      width: 20px; height: 20px; border-radius: 6px; border: 1.5px solid var(--muted);
      margin-top: 2px; flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center;
      font-size: 12px; color: #fff;
    }
    .opt-card.selected .opt-box { background: var(--blue); border-color: var(--blue); }
    .sheet-foot { padding: 10px 18px calc(14px + env(safe-area-inset-bottom)); }
    .submit-btn {
      width: 100%; height: 48px; border-radius: 14px; border: none;
      background: var(--primary-bg); color: var(--primary-fg); font-size: 15.5px; font-weight: 600; cursor: pointer;
    }
    .submit-btn:disabled { background: var(--surface); color: var(--muted); }
    .cancel-link { display: block; width: 100%; margin-top: 10px; padding: 8px; border: none; background: transparent; color: var(--muted); font-size: 14px; cursor: pointer; }

    /* New Task Screen */
    .new-head {
      display: flex; align-items: center; justify-content: space-between;
      padding: calc(12px + env(safe-area-inset-top)) 16px 12px;
    }
    .new-body { flex: 1; padding: 8px 16px; }
    .ws-picker {
      display: flex; align-items: center; justify-content: space-between;
      padding: 13px 16px; border-radius: 14px; background: var(--surface);
      font-size: 14.5px; font-weight: 500; cursor: pointer;
    }
    .ws-list { margin-top: 10px; display: none; flex-direction: column; gap: 6px; }
    .ws-list.show { display: flex; }
    .ws-opt { padding: 11px 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--card); font-size: 14px; cursor: pointer; }
    .ws-opt.active { border-color: var(--blue); color: var(--blue); font-weight: 600; }

    /* Live Plan Progress Card */
    .plan-card {
      display: none; flex-shrink: 0; margin: 8px 14px 0; padding: 10px 12px;
      border-radius: 14px; border: 1px solid var(--border); background: var(--surface); font-size: 12.5px;
    }
    .plan-card.show { display: block; }
    .plan-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; cursor: pointer; font-weight: 600; color: var(--text); }
    .plan-steps { display: none; margin-top: 8px; padding-top: 6px; border-top: 1px solid var(--border); flex-direction: column; gap: 5px; max-height: 150px; overflow-y: auto; }
    .plan-card.open .plan-steps { display: flex; }
    .plan-step { display: flex; align-items: flex-start; gap: 6px; line-height: 1.4; color: var(--text); }
    .plan-step.done { color: var(--muted); text-decoration: line-through; }
    .plan-step.in_progress { color: var(--blue); font-weight: 500; }
    .plan-step.failed { color: var(--rose); }

    /* Chat Quick Control Bar */
    .ctrl-bar {
      display: flex; align-items: center; gap: 6px; overflow-x: auto; padding: 0 2px 8px;
      scrollbar-width: none; -webkit-overflow-scrolling: touch;
    }
    .ctrl-bar::-webkit-scrollbar { display: none; }
    .ctrl-pill {
      flex-shrink: 0; display: inline-flex; align-items: center; gap: 4px;
      padding: 5px 10px; border-radius: 999px; border: 1px solid var(--border);
      background: var(--surface); color: var(--muted); font-size: 12px; font-weight: 500; cursor: pointer;
    }
    .ctrl-pill.active {
      border-color: var(--blue); background: rgba(37,99,235,.1); color: var(--blue); font-weight: 600;
    }
    .ctrl-pill.mode-plan { border-color: #9333ea; color: #9333ea; background: rgba(147,51,234,.08); }
    .ctrl-pill.mode-auto { border-color: var(--emerald); color: var(--emerald); background: rgba(16,185,129,.08); }

    /* Tool diff & duration meta */
    .fold-meta { display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0; }
    .diff-add { color: var(--emerald); font-size: 11px; font-family: ui-monospace, monospace; }
    .diff-del { color: var(--rose); font-size: 11px; font-family: ui-monospace, monospace; }
    .dur-txt { color: var(--muted); font-size: 11px; }

    /* Bottom Picker Sheet */
    .picker-backdrop {
      display: none; position: fixed; inset: 0; z-index: 50;
      background: rgba(0,0,0,.42); align-items: flex-end; justify-content: center;
    }
    .picker-backdrop.show { display: flex; }
    .picker-sheet {
      width: 100%; max-width: 520px; max-height: 70dvh; display: flex; flex-direction: column;
      background: var(--card); border-radius: 20px 20px 0 0; border-top: 1px solid var(--border);
      padding: 14px 16px calc(16px + env(safe-area-inset-bottom));
    }
    .picker-title { font-size: 15px; font-weight: 600; margin-bottom: 10px; display: flex; align-items: center; justify-content: space-between; }
    .picker-list { overflow-y: auto; display: flex; flex-direction: column; gap: 6px; }
    .picker-item {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 12px 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface);
      color: var(--text); font-size: 14px; cursor: pointer; text-align: left;
    }
    .picker-item.active { border-color: var(--blue); background: rgba(37,99,235,.08); color: var(--blue); font-weight: 600; }
    .picker-desc { font-size: 11.5px; color: var(--muted); font-weight: 400; }
  </style>
</head>
<body>
  <!-- Screen 1: Home Hub -->
  <section id="homeScreen" class="screen active">
    <div class="home-head">
      <div class="brand"><span class="brand-mark">DC</span><span>DanCoder</span></div>
      <div style="display:flex;gap:8px;">
        <button id="toggleSearchBtn" class="circle-btn" title="搜索">⌕</button>
        <button id="openNewBtn" class="circle-btn" title="新任务">✎</button>
      </div>
    </div>
    <div id="searchBox" class="search-box">
      <input id="searchInput" placeholder="搜索会话或项目..." />
    </div>
    <div class="scroll home-body">
      <div id="deviceCard" class="device-card">
        <div class="device-left">
          <div class="device-ico">💻</div>
          <div style="min-width:0;">
            <div class="device-name">这台电脑</div>
            <div class="device-sub"><span id="homeDot" class="dot"></span><span id="homeDeviceSub">连接中...</span></div>
          </div>
        </div>
        <span style="color:var(--muted);">›</span>
      </div>

      <div class="filter-row">
        <button id="filterAll" class="filter-pill active">全部</button>
        <button id="filterPending" class="filter-pill">等你决定<span id="pendingCnt" class="cnt"></span></button>
      </div>

      <div class="sec-title">最近</div>
      <div id="recentList"></div>

      <div class="sec-title">项目</div>
      <div id="projectList"></div>
    </div>
    <div class="foot">
      <div class="composer">
        <textarea id="homePrompt" rows="1" placeholder="想让电脑做什么..."></textarea>
        <button id="homeSendBtn" class="act-btn send-btn" title="发送">↑</button>
      </div>
    </div>
  </section>

  <!-- Screen 2: Chat View -->
  <section id="chatScreen" class="screen">
    <div class="chat-head">
      <button id="backHomeBtn" class="circle-btn" title="返回">‹</button>
      <div class="chat-title-wrap">
        <div id="chatTitle" class="chat-title">当前对话</div>
        <div id="chatSub" class="chat-sub">DanCoder</div>
      </div>
      <button id="chatNewBtn" class="circle-btn" title="新建对话">+</button>
    </div>
    <div id="planCard" class="plan-card">
      <div id="planHead" class="plan-head">
        <span id="planTitle">任务计划</span>
        <span id="planCount" style="color:var(--muted);font-weight:500;">0/0 ⌄</span>
      </div>
      <div id="planSteps" class="plan-steps"></div>
    </div>
    <main id="stream"></main>
    <div id="pendingBar" class="pending-bar">
      <div class="pending-left"><span class="dot warn"></span><span id="pendingBarText">有 1 个待处理项</span></div>
      <span style="color:var(--muted);">›</span>
    </div>
    <div class="foot">
      <div id="ctrlBar" class="ctrl-bar">
        <button id="modelPill" class="ctrl-pill" title="切换模型">🤖 <span id="modelPillTxt">模型</span></button>
        <button id="effortPill" class="ctrl-pill" title="切换推理强度">⚡ <span id="effortPillTxt">medium</span></button>
        <button id="modePill" class="ctrl-pill" title="切换权限模式">🛡 <span id="modePillTxt">default</span></button>
        <button id="teamPill" class="ctrl-pill" title="Agent Team 协同模式">👥 Team</button>
      </div>
      <div class="composer">
        <textarea id="prompt" rows="1" placeholder="继续对话或发送指令..."></textarea>
        <button id="stopBtn" class="act-btn stop-btn" title="停止">■</button>
        <button id="sendBtn" class="act-btn send-btn" title="发送">↑</button>
      </div>
    </div>
  </section>

  <!-- Screen 3: Decision / Question Sheet -->
  <section id="decisionScreen" class="screen">
    <div class="sheet-head">
      <button id="closeDecisionBtn" class="circle-btn" style="border:none;box-shadow:none;">⌄</button>
      <div id="decisionHeader" style="font-size:15.5px;font-weight:600;">回答提问</div>
      <span style="width:38px;"></span>
    </div>
    <div class="sheet-bar"></div>
    <div class="sheet-body">
      <div id="decisionMeta" class="sheet-meta">待确认</div>
      <h2 id="decisionTitle" class="sheet-q"></h2>
      <div id="decisionHint" class="sheet-hint"></div>
      <div id="decisionOptions"></div>
    </div>
    <div class="sheet-foot">
      <button id="decisionSubmitBtn" class="submit-btn">提交</button>
      <button id="decisionCancelBtn" class="cancel-link">稍后处理</button>
    </div>
  </section>

  <!-- Screen 4: New Task Screen -->
  <section id="newScreen" class="screen">
    <div class="new-head">
      <button id="cancelNewBtn" style="border:none;background:transparent;color:var(--text);font-size:15px;cursor:pointer;">取消</button>
      <div style="font-size:16px;font-weight:600;">新任务</div>
      <span style="width:36px;"></span>
    </div>
    <div class="new-body">
      <div id="wsPicker" class="ws-picker">
        <span id="wsPickerLabel">📁 加载中...</span>
        <span style="color:var(--muted);">›</span>
      </div>
      <div id="wsPickerList" class="ws-list"></div>
    </div>
    <div class="foot">
      <div class="composer">
        <textarea id="newPrompt" rows="1" placeholder="说说你想做什么..."></textarea>
        <button id="newSendBtn" class="act-btn send-btn" title="发送">↑</button>
      </div>
    </div>
  </section>

  <!-- Bottom Picker Sheet (Model / Effort / Mode) -->
  <div id="pickerBackdrop" class="picker-backdrop">
    <div class="picker-sheet" onclick="event.stopPropagation()">
      <div class="picker-title">
        <span id="pickerTitle">选择</span>
        <button id="pickerCloseBtn" style="border:none;background:transparent;color:var(--muted);font-size:18px;cursor:pointer;">✕</button>
      </div>
      <div id="pickerList" class="picker-list"></div>
    </div>
  </div>

  <script>
    const params = new URLSearchParams(location.search);
    const token = params.get("token") || "";
    const withToken = (url) => token ? url + (url.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(token) : url;

    const screens = {
      home: document.getElementById("homeScreen"),
      chat: document.getElementById("chatScreen"),
      decision: document.getElementById("decisionScreen"),
      newTask: document.getElementById("newScreen"),
    };
    const showScreen = (name) => {
      Object.entries(screens).forEach(([k, el]) => el.classList.toggle("active", k === name));
    };

    const streamEl = document.getElementById("stream");
    const homeDotEl = document.getElementById("homeDot");
    const homeDeviceSubEl = document.getElementById("homeDeviceSub");
    const recentListEl = document.getElementById("recentList");
    const projectListEl = document.getElementById("projectList");
    const pendingCntEl = document.getElementById("pendingCnt");
    const chatTitleEl = document.getElementById("chatTitle");
    const chatSubEl = document.getElementById("chatSub");
    const pendingBarEl = document.getElementById("pendingBar");
    const pendingBarTextEl = document.getElementById("pendingBarText");
    const promptEl = document.getElementById("prompt");
    const sendBtn = document.getElementById("sendBtn");
    const stopBtn = document.getElementById("stopBtn");
    const homePromptEl = document.getElementById("homePrompt");
    const newPromptEl = document.getElementById("newPrompt");
    const wsPickerLabelEl = document.getElementById("wsPickerLabel");
    const wsPickerListEl = document.getElementById("wsPickerList");
    const planCardEl = document.getElementById("planCard");
    const planTitleEl = document.getElementById("planTitle");
    const planCountEl = document.getElementById("planCount");
    const planStepsEl = document.getElementById("planSteps");
    const modelPillTxtEl = document.getElementById("modelPillTxt");
    const effortPillTxtEl = document.getElementById("effortPillTxt");
    const modePillEl = document.getElementById("modePill");
    const modePillTxtEl = document.getElementById("modePillTxt");
    const teamPillEl = document.getElementById("teamPill");
    const pickerBackdropEl = document.getElementById("pickerBackdrop");
    const pickerTitleEl = document.getElementById("pickerTitle");
    const pickerListEl = document.getElementById("pickerList");

    let appState = null;
    let workspaces = [];
    let filterMode = "all";
    let searchQuery = "";
    let pendingDecision = null;
    let selectedOptions = new Set();
    let activeAssistantEl = null;
    let activeAssistantRaw = "";
    let activeThinkingEl = null;
    let agentTeamEnabled = false;
    try { agentTeamEnabled = localStorage.getItem("dancoder_mobile_team") === "1"; } catch {}
    const toolEls = new Map();

    function syncTeamPill() {
      teamPillEl.classList.toggle("active", agentTeamEnabled);
    }
    syncTeamPill();

    function syncControlPills(st) {
      if (!st) return;
      const m = st.model || "模型";
      modelPillTxtEl.textContent = m.length > 20 ? m.slice(0, 19) + "…" : m;
      effortPillTxtEl.textContent = st.reasoningEffort || "medium";
      const mode = st.permissionMode || "default";
      modePillTxtEl.textContent = mode;
      modePillEl.className = "ctrl-pill" + (mode === "plan" ? " mode-plan" : mode === "auto-edit" ? " mode-auto" : "");
      syncTeamPill();
    }

    function openPicker(title, items, currentValue, onSelect) {
      pickerTitleEl.textContent = title;
      pickerListEl.innerHTML = "";
      items.forEach((it) => {
        const btn = document.createElement("button");
        btn.className = "picker-item" + (it.value === currentValue ? " active" : "");
        btn.innerHTML = '<span>' + esc(it.label) + (it.value === currentValue ? ' ✓' : '') + '</span>'
          + (it.desc ? '<span class="picker-desc">' + esc(it.desc) + '</span>' : '');
        btn.onclick = async () => {
          pickerBackdropEl.classList.remove("show");
          await onSelect(it.value);
        };
        pickerListEl.appendChild(btn);
      });
      pickerBackdropEl.classList.add("show");
    }

    function renderPlanCard(plan) {
      if (!plan || !Array.isArray(plan.steps) || plan.steps.length === 0) {
        planCardEl.classList.remove("show");
        return;
      }
      const done = plan.steps.filter((s) => s.status === "done").length;
      planTitleEl.textContent = "📋 " + (plan.goal ? plan.goal.slice(0, 32) : "任务计划");
      planCountEl.textContent = done + "/" + plan.steps.length + " ⌄";
      planStepsEl.innerHTML = "";
      plan.steps.forEach((s, i) => {
        const row = document.createElement("div");
        row.className = "plan-step " + (s.status || "pending");
        const ico = s.status === "done" ? "✓" : s.status === "in_progress" ? "▶" : s.status === "failed" ? "!" : "○";
        row.innerHTML = '<span>' + ico + '</span><span>' + (i + 1) + '. ' + esc(s.title || "") + '</span>';
        planStepsEl.appendChild(row);
      });
      planCardEl.classList.add("show");
    }

    function fmtDur(ms) {
      if (!ms || ms <= 0) return "";
      if (ms < 1000) return Math.round(ms) + "ms";
      const s = ms / 1000;
      return s < 60 ? (s >= 10 ? Math.round(s) : s.toFixed(1)) + "s" : Math.floor(s / 60) + "m" + Math.round(s % 60) + "s";
    }

    function countDiff(diff) {
      if (!diff) return null;
      let a = 0, r = 0;
      String(diff).split(/\\r?\\n/).forEach((ln) => {
        if (ln.startsWith("+") && !ln.startsWith("+++")) a++;
        else if (ln.startsWith("-") && !ln.startsWith("---")) r++;
      });
      return (a || r) ? { a, r } : null;
    }

    function describeTool(toolName, args) {
      const n = String(toolName || "").toLowerCase();
      const a = (args && typeof args === "object") ? args : {};
      const rawPath = a.path || a.file_path || a.filePath || a.target_file || "";
      const file = rawPath ? String(rawPath).replace(/\\\\/g, "/").split("/").filter(Boolean).pop() : "";
      if (n === "codebase_search") return a.query ? "语义检索 · " + String(a.query).slice(0, 30) : "语义检索代码库";
      if (n === "search_tools" || n === "tool_search") return a.query ? "发现工具 · " + String(a.query).slice(0, 28) : "列出可用扩展工具";
      if (n === "list_sessions") return "列出历史会话";
      if (n === "read_session") return "读取历史会话";
      if (n === "spawn_subagent" || n === "delegate_subagent") return "派发子代理 [" + (a.role || "general") + "]";
      if (n === "check_subagent") return "查看子代理状态";
      if (n.startsWith("browser_")) {
        const map = { browser_navigate: "浏览器打开网页", browser_snapshot: "浏览器页面快照", browser_click: "浏览器点击", browser_type: "浏览器输入", browser_console: "浏览器控制台", browser_network: "浏览器网络请求", browser_eval: "执行页面脚本" };
        return map[n] || ("浏览器 · " + n.slice(8));
      }
      if (n.startsWith("desktop_")) {
        const map = { desktop_screenshot: "桌面截屏", desktop_windows: "枚举桌面窗口", desktop_click: "桌面点击", desktop_type: "桌面输入" };
        return map[n] || ("桌面 · " + n.slice(8));
      }
      if (n.includes("write")) return file ? "写入 " + file : "写入文件";
      if (n.includes("edit") || n.includes("patch")) return file ? "编辑 " + file : "编辑文件";
      if (n.includes("read")) return file ? "读取 " + file : "读取文件";
      if (n.includes("list_dir")) return "浏览目录 " + (a.dir || rawPath || ".");
      if (n.includes("shell") || n.includes("bash") || n.includes("exec")) {
        const c = String(a.command || a.cmd || toolName).trim().replace(/\\s+/g, " ");
        return "命令 · " + (c.length > 36 ? c.slice(0, 36) + "…" : c);
      }
      if (n.includes("grep") || n.includes("glob") || n.includes("search")) {
        const q = String(a.pattern || a.query || a.glob || "");
        return q ? "搜索 " + q.slice(0, 30) : "检索代码";
      }
      if (n.includes("plan")) return "更新任务计划";
      if (n.includes("web") || n.includes("fetch")) return "网页检索";
      return "工具 · " + toolName;
    }

    function esc(s) {
      return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    }

    function fmtRelTime(ts) {
      if (!ts) return "";
      const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
      if (sec < 60) return "刚刚";
      const m = Math.floor(sec / 60);
      if (m < 60) return m + " 分钟";
      const h = Math.floor(m / 60);
      if (h < 24) return h + " 小时";
      const d = Math.floor(h / 24);
      if (d === 1) return "昨天";
      const dt = new Date(ts);
      return (dt.getMonth() + 1) + "/" + dt.getDate();
    }

    function renderMiniMd(md) {
      const blocks = [];
      let safe = esc(md || "");
      safe = safe.replace(/\`\`\`[a-zA-Z0-9_-]*\\n([\\s\\S]*?)\`\`\`/g, (_, code) => {
        const idx = blocks.push("<pre><code>" + code + "</code></pre>") - 1;
        return "@@CB_" + idx + "@@";
      });
      safe = safe.replace(/\`([^\`\\n]+)\`/g, "<code>$1</code>");
      safe = safe.replace(/\\*\\*([^\\*\\n]+)\\*\\*/g, "<strong>$1</strong>");
      const html = safe.split(/\\n\\n+/).map((p) => "<p>" + p.replace(/\\n/g, "<br>") + "</p>").join("");
      return html.replace(/@@CB_(\\d+)@@/g, (_, i) => blocks[Number(i)] || "");
    }

    function scrollBottom() { streamEl.scrollTop = streamEl.scrollHeight; }

    function setBusy(busy) {
      homeDotEl.className = busy ? "dot busy" : "dot";
      stopBtn.className = busy ? "act-btn stop-btn show" : "act-btn stop-btn";
      sendBtn.style.display = busy ? "none" : "inline-flex";
    }

    function updatePendingUI() {
      if (pendingDecision) {
        pendingCntEl.textContent = " 1";
        const labelMap = {
          approval: "有 1 个权限等你批准",
          question: "有 1 个问题等你回答",
          plan: "有 1 份执行计划等你确认",
          continue: "任务步数到达上限，等你确认是否继续",
        };
        pendingBarTextEl.textContent = labelMap[pendingDecision.kind] || "有 1 个待处理项";
        pendingBarEl.classList.add("show");
      } else {
        pendingCntEl.textContent = "";
        pendingBarEl.classList.remove("show");
      }
      renderHomeLists();
    }

    function openDecisionSheet() {
      if (!pendingDecision) return;
      const d = pendingDecision;
      selectedOptions = new Set();
      const hdrMap = { approval: "权限确认", question: "回答提问", plan: "计划审批", continue: "继续执行" };
      const metaMap = {
        approval: "工具审批 · " + (d.toolName || "tool"),
        question: d.multiSelect ? "多选" : "单选",
        plan: "Plan 模式确认",
        continue: "ReAct 步数确认",
      };
      document.getElementById("decisionHeader").textContent = hdrMap[d.kind] || "待确认";
      document.getElementById("decisionMeta").textContent = metaMap[d.kind] || "待确认";
      document.getElementById("decisionTitle").textContent = d.title;
      document.getElementById("decisionHint").textContent = d.subtitle || "";
      const box = document.getElementById("decisionOptions");
      box.innerHTML = "";
      d.options.forEach((opt) => {
        const card = document.createElement("div");
        card.className = "opt-card";
        card.innerHTML = '<span class="opt-box"></span><span>' + esc(opt.label) + '</span>';
        card.onclick = () => {
          if (!d.multiSelect) {
            selectedOptions.clear();
            box.querySelectorAll(".opt-card").forEach((c) => { c.classList.remove("selected"); c.querySelector(".opt-box").textContent = ""; });
          }
          if (selectedOptions.has(opt.value)) {
            selectedOptions.delete(opt.value);
            card.classList.remove("selected");
            card.querySelector(".opt-box").textContent = "";
          } else {
            selectedOptions.add(opt.value);
            card.classList.add("selected");
            card.querySelector(".opt-box").textContent = "✓";
          }
          document.getElementById("decisionSubmitBtn").disabled = selectedOptions.size === 0;
        };
        box.appendChild(card);
      });
      document.getElementById("decisionSubmitBtn").disabled = true;
      showScreen("decision");
    }

    document.getElementById("decisionSubmitBtn").onclick = async () => {
      if (!pendingDecision || selectedOptions.size === 0) return;
      const d = pendingDecision;
      const vals = Array.from(selectedOptions);
      pendingDecision = null;
      updatePendingUI();
      showScreen("chat");
      if (d.kind === "approval") {
        await fetch(withToken("/api/approval"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ callId: d.callId, decision: vals[0] })
        });
      } else if (d.kind === "plan") {
        await fetch(withToken("/api/plan-approval"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: d.id, decision: vals[0] })
        });
      } else if (d.kind === "continue") {
        await fetch(withToken("/api/continue"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: d.id, continueRunning: vals[0] === "continue", extraSteps: 10 })
        });
      } else {
        await fetch(withToken("/api/question"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: d.id, selected: vals })
        });
      }
    };

    function fmtMsgTime(ts) {
      if (!ts) return "";
      const d = new Date(ts);
      const p = (n) => String(n).padStart(2, "0");
      return (d.getMonth() + 1) + "月" + d.getDate() + "日 " + p(d.getHours()) + ":" + p(d.getMinutes());
    }

    function appendMsg(cls, text, ts) {
      const div = document.createElement("div");
      div.className = "msg " + cls;
      if (cls === "assistant") div.innerHTML = renderMiniMd(text);
      else div.textContent = text;
      streamEl.appendChild(div);
      if (ts && (cls === "user" || cls === "assistant")) {
        const t = document.createElement("div");
        t.className = "msg-time " + cls;
        t.textContent = fmtMsgTime(ts);
        streamEl.appendChild(t);
      }
      scrollBottom();
      return div;
    }

    function appendFold(label, bodyText, tagText, tagCls) {
      const wrap = document.createElement("div");
      wrap.className = "fold-item";
      wrap.innerHTML = '<div class="fold-head"><span class="fold-title"><span>' + esc(label) + '</span><span>⌄</span></span>'
        + (tagText ? '<span class="tag ' + (tagCls || "") + '">' + esc(tagText) + '</span>' : '')
        + '</div><div class="fold-body"></div>';
      wrap.querySelector(".fold-body").textContent = bodyText || "";
      wrap.querySelector(".fold-head").onclick = () => wrap.classList.toggle("open");
      streamEl.appendChild(wrap);
      scrollBottom();
      return wrap;
    }

    function upsertTool(callId, toolName, status, output, meta) {
      let el = toolEls.get(callId);
      const statusLabel = status === "running" ? "运行中" : status === "ok" ? "完成" : "失败";
      const label = describeTool(toolName, meta && meta.args);
      if (!el) {
        el = appendFold(label, output || "", statusLabel, status);
        toolEls.set(callId, el);
      } else {
        const tag = el.querySelector(".tag");
        if (tag) { tag.className = "tag " + status; tag.textContent = statusLabel; }
        if (output !== undefined) el.querySelector(".fold-body").textContent = output;
      }
      if (meta && (meta.durationMs || meta.diff)) {
        const head = el.querySelector(".fold-head");
        let metaSpan = head && head.querySelector(".fold-meta");
        if (head && !metaSpan) {
          metaSpan = document.createElement("span");
          metaSpan.className = "fold-meta";
          const tag = head.querySelector(".tag");
          if (tag) head.insertBefore(metaSpan, tag);
          else head.appendChild(metaSpan);
        }
        if (metaSpan) {
          const d = countDiff(meta.diff);
          const dur = fmtDur(meta.durationMs);
          metaSpan.innerHTML = (d ? '<span class="diff-add">+' + d.a + '</span><span class="diff-del">-' + d.r + '</span>' : '')
            + (dur ? '<span class="dur-txt">' + esc(dur) + '</span>' : '');
        }
      }
      scrollBottom();
    }

    function renderHomeLists() {
      const wsName = ((appState && appState.workspaceRoot) || "").split(/[\\\\/]/).filter(Boolean).pop() || "DanCoder";
      const sessions = (appState && Array.isArray(appState.sessions)) ? appState.sessions : [];
      const q = searchQuery.trim().toLowerCase();

      recentListEl.innerHTML = "";
      const filteredSessions = sessions.filter((s) => {
        if (filterMode === "pending") return pendingDecision && s.sessionId === appState.sessionId;
        return !q || (s.preview || "").toLowerCase().includes(q);
      });

      if (filteredSessions.length === 0) {
        const empty = document.createElement("div");
        empty.style.cssText = "padding:14px 4px;font-size:13px;color:var(--muted);";
        empty.textContent = filterMode === "pending" ? "暂无待你决定的任务" : "暂无历史会话，在下方直接发送新任务吧";
        recentListEl.appendChild(empty);
      } else {
        filteredSessions.slice(0, 12).forEach((s) => {
          const isCurPending = pendingDecision && s.sessionId === appState.sessionId;
          const row = document.createElement("div");
          row.className = "list-row";
          row.innerHTML = '<div class="row-left"><span class="row-ico">'
            + (isCurPending ? '<span class="dot warn"></span>' : '<span style="color:var(--emerald);">✓</span>')
            + '</span><div style="min-width:0;flex:1;"><div class="row-title">' + esc(s.preview || "对话") + '</div>'
            + '<div class="row-sub ' + (isCurPending ? 'warn' : '') + '">' + esc(wsName) + ' · ' + (isCurPending ? '等你决定' : '已完成') + '</div></div></div>'
            + '<span class="row-time">' + esc(fmtRelTime(s.createdAt)) + '</span>';
          row.onclick = async () => {
            if (appState && appState.sessionId !== s.sessionId) {
              await fetch(withToken("/api/action"), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ command: "/resume " + s.sessionId })
              });
              await hydrate();
            }
            showScreen("chat");
          };
          recentListEl.appendChild(row);
        });
      }

      projectListEl.innerHTML = "";
      const wsList = workspaces.length > 0 ? workspaces : [{ path: (appState && appState.workspaceRoot) || "", name: wsName }];
      wsList.filter((w) => !q || (w.name || "").toLowerCase().includes(q)).forEach((w) => {
        const row = document.createElement("div");
        row.className = "proj-row";
        row.innerHTML = '<div class="proj-left"><span>📁</span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(w.name) + '</span></div>'
          + '<div class="proj-right"><button class="proj-new" title="在此项目新建任务">✎</button></div>';
        row.onclick = async () => {
          await switchWorkspace(w.path);
          showScreen("chat");
        };
        row.querySelector(".proj-new").onclick = async (e) => {
          e.stopPropagation();
          await switchWorkspace(w.path);
          openNewTaskScreen();
        };
        projectListEl.appendChild(row);
      });
    }

    async function switchWorkspace(dirPath) {
      if (!dirPath || (appState && appState.workspaceRoot === dirPath)) return;
      await fetch(withToken("/api/workspaces/switch"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: dirPath })
      });
      await hydrate();
    }

    function openNewTaskScreen() {
      const wsName = ((appState && appState.workspaceRoot) || "").split(/[\\\\/]/).filter(Boolean).pop() || "DanCoder";
      const br = (appState && appState.gitBranch) ? "  ⎇ " + appState.gitBranch : "";
      wsPickerLabelEl.textContent = "📁 " + wsName + br;
      wsPickerListEl.classList.remove("show");
      wsPickerListEl.innerHTML = "";
      workspaces.forEach((w) => {
        const opt = document.createElement("div");
        opt.className = "ws-opt" + (appState && appState.workspaceRoot === w.path ? " active" : "");
        opt.textContent = "📁 " + w.name;
        opt.onclick = async () => {
          await switchWorkspace(w.path);
          openNewTaskScreen();
        };
        wsPickerListEl.appendChild(opt);
      });
      showScreen("newTask");
      setTimeout(() => newPromptEl.focus(), 80);
    }

    async function hydrate() {
      try {
        const [stRes, wsRes] = await Promise.all([
          fetch(withToken("/api/state")),
          fetch(withToken("/api/workspaces")),
        ]);
        if (wsRes.ok) {
          const wj = await wsRes.json();
          workspaces = Array.isArray(wj.workspaces) ? wj.workspaces : [];
        }
        if (!stRes.ok) return;
        const st = await stRes.json();
        appState = st;
        const wsName = (st.workspaceRoot || "").split(/[\\\\/]/).filter(Boolean).pop() || "DanCoder";
        const netLabel = location.hostname.endsWith("trycloudflare.com") ? "公网隧道" : "局域网";
        homeDeviceSubEl.textContent = "在线 · " + netLabel + " · " + (st.model || "DanCoder");

        const curSess = (st.sessions || []).find((s) => s.sessionId === st.sessionId);
        chatTitleEl.textContent = (curSess && curSess.preview) ? curSess.preview : "当前对话";
        chatSubEl.textContent = wsName + (st.gitBranch ? " · " + st.gitBranch : "") + " · " + (st.model || "");
        syncControlPills(st);
        renderPlanCard(st.plan || null);

        streamEl.innerHTML = "";
        toolEls.clear();
        const list = Array.isArray(st.timeline) && st.timeline.length ? st.timeline : (st.recentMessages || []).map((m) => ({ kind: m.role, text: m.content }));
        for (const item of list.slice(-50)) {
          if (item.kind === "user") appendMsg("user", item.text || "", item.timestamp);
          else if (item.kind === "assistant") appendMsg("assistant", item.text || "", item.timestamp);
          else if (item.kind === "thinking") appendFold("思考过程", item.text || "", "", "");
          else if (item.kind === "tool") upsertTool(item.callId || Math.random().toString(), item.toolName || "tool", item.status || "ok", item.output || "", { args: item.args, durationMs: item.durationMs, diff: item.diff });
        }
        renderHomeLists();
      } catch {}
    }

    function connectSse() {
      const es = new EventSource(withToken("/api/events"));
      es.onmessage = (e) => {
        const ev = JSON.parse(e.data);
        if (ev.type === "thinking_delta") {
          if (!activeThinkingEl) activeThinkingEl = appendFold("思考中...", ev.delta, "", "");
          else { activeThinkingEl.querySelector(".fold-body").textContent += ev.delta; }
        } else if (ev.type === "text_delta") {
          activeThinkingEl = null;
          if (!activeAssistantEl) {
            activeAssistantRaw = ev.delta;
            activeAssistantEl = appendMsg("assistant", activeAssistantRaw, Date.now());
          } else {
            activeAssistantRaw += ev.delta;
            activeAssistantEl.innerHTML = renderMiniMd(activeAssistantRaw);
            scrollBottom();
          }
        } else if (ev.type === "tool_start") {
          activeAssistantEl = null; activeAssistantRaw = ""; activeThinkingEl = null;
          upsertTool(ev.callId, ev.toolName, "running", "", { args: ev.args });
        } else if (ev.type === "tool_end") {
          upsertTool(ev.callId, ev.toolName, ev.isError ? "error" : "ok", ev.summary || ev.output || "", { durationMs: ev.durationMs, diff: ev.diff });
        } else if (ev.type === "plan_update") {
          renderPlanCard(ev.plan || null);
        } else if (ev.type === "ask_approval") {
          const req = ev.request || {};
          pendingDecision = {
            kind: "approval",
            callId: req.callId,
            toolName: req.toolName,
            title: "需要权限确认：" + (req.toolName || "tool"),
            subtitle: req.summary || req.preview || JSON.stringify(req.args || {}),
            multiSelect: false,
            options: [
              { label: "允许一次", value: "allow" },
              { label: "本会话自动放行", value: "allow_session" },
              { label: "拒绝执行", value: "deny" },
            ],
          };
          updatePendingUI();
        } else if (ev.type === "ask_user_question" || ev.type === "ask_question") {
          const req = ev.request || {};
          pendingDecision = {
            kind: "question",
            id: ev.id || ev.questionId || "",
            title: req.question || "请选择",
            subtitle: req.multiSelect ? "可以多选" : "请选择一项",
            multiSelect: Boolean(req.multiSelect),
            options: (req.options || []).map((o) => ({ label: o.label || String(o), value: o.label || String(o) })),
          };
          updatePendingUI();
        } else if (ev.type === "ask_plan_approval") {
          const p = ev.plan || {};
          const stepPreview = Array.isArray(p.steps)
            ? p.steps.map((s, i) => (i + 1) + ". " + (s.title || "")).join(" · ")
            : "";
          pendingDecision = {
            kind: "plan",
            id: ev.id || "",
            title: "计划审批：" + (p.goal || "执行计划"),
            subtitle: stepPreview,
            multiSelect: false,
            options: [
              { label: "批准并自动编辑（auto-edit）", value: "approve_auto_edit" },
              { label: "批准（逐项确认）", value: "approve_default" },
              { label: "继续完善计划", value: "keep_planning" },
            ],
          };
          renderPlanCard(p);
          updatePendingUI();
        } else if (ev.type === "ask_continue") {
          pendingDecision = {
            kind: "continue",
            id: ev.id || "",
            title: "任务已执行 " + (ev.step || 0) + " 步，是否继续？",
            subtitle: ev.reason || "达到单轮步数限制",
            multiSelect: false,
            options: [
              { label: "继续执行 (+10 步)", value: "continue" },
              { label: "停止当前任务", value: "stop" },
            ],
          };
          updatePendingUI();
        } else if (ev.type === "agent_status" || ev.type === "status_update") {
          setBusy(Boolean(ev.state && ev.state !== "idle"));
        } else if (ev.type === "system_notice" && ev.message) {
          if (!/^Switched (permission mode|model|reasoning effort|sandbox)/i.test(ev.message)) {
            appendMsg("notice", ev.message);
          }
        } else if (ev.type === "error") {
          appendMsg("error", ev.message || "Error");
          setBusy(false);
        } else if (ev.type === "turn_end") {
          activeAssistantEl = null; activeAssistantRaw = ""; activeThinkingEl = null;
          setBusy(false);
          hydrate();
        }
      };
    }

    async function sendText(raw, isNewSession) {
      const text = raw.trim();
      if (!text) return;
      if (isNewSession) {
        await fetch(withToken("/api/action"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ command: "/clear" })
        });
        await hydrate();
      }
      showScreen("chat");
      appendMsg("user", text, Date.now());
      setBusy(true);
      await fetch(withToken("/api/chat"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, agentTeam: agentTeamEnabled })
      });
    }

    const bindAutoGrow = (ta) => ta.addEventListener("input", () => {
      ta.style.height = "auto";
      ta.style.height = Math.min(ta.scrollHeight, 120) + "px";
    });
    [promptEl, homePromptEl, newPromptEl].forEach(bindAutoGrow);

    document.getElementById("deviceCard").onclick = () => showScreen("chat");
    document.getElementById("backHomeBtn").onclick = () => { showScreen("home"); hydrate(); };
    document.getElementById("openNewBtn").onclick = openNewTaskScreen;
    document.getElementById("chatNewBtn").onclick = openNewTaskScreen;
    document.getElementById("cancelNewBtn").onclick = () => showScreen("home");
    document.getElementById("wsPicker").onclick = () => wsPickerListEl.classList.toggle("show");
    document.getElementById("pendingBar").onclick = openDecisionSheet;
    document.getElementById("closeDecisionBtn").onclick = () => showScreen("chat");
    document.getElementById("decisionCancelBtn").onclick = () => showScreen("chat");
    document.getElementById("planHead").onclick = () => planCardEl.classList.toggle("open");
    pickerBackdropEl.onclick = () => pickerBackdropEl.classList.remove("show");
    document.getElementById("pickerCloseBtn").onclick = () => pickerBackdropEl.classList.remove("show");

    async function runSlashAction(cmd) {
      await fetch(withToken("/api/action"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: cmd })
      });
      await hydrate();
    }

    teamPillEl.onclick = () => {
      agentTeamEnabled = !agentTeamEnabled;
      try { localStorage.setItem("dancoder_mobile_team", agentTeamEnabled ? "1" : "0"); } catch {}
      syncTeamPill();
    };

    document.getElementById("effortPill").onclick = () => {
      const opts = [
        { value: "none", label: "none", desc: "关闭推理强度参数" },
        { value: "low", label: "low", desc: "快速响应" },
        { value: "medium", label: "medium", desc: "均衡模式（推荐）" },
        { value: "high", label: "high", desc: "深度推理" },
      ];
      openPicker("切换推理强度", opts, (appState && appState.reasoningEffort) || "medium", (v) => runSlashAction("/effort " + v));
    };

    document.getElementById("modePill").onclick = () => {
      const opts = [
        { value: "default", label: "default", desc: "写入与命令需确认" },
        { value: "auto-edit", label: "auto-edit", desc: "自动改代码，命令需确认" },
        { value: "plan", label: "plan", desc: "只读规划模式" },
        { value: "bypass", label: "bypass", desc: "自动放行非高危工具" },
      ];
      openPicker("切换权限模式", opts, (appState && appState.permissionMode) || "default", (v) => runSlashAction("/mode " + v));
    };

    document.getElementById("modelPill").onclick = async () => {
      try {
        const res = await fetch(withToken("/api/models"));
        const data = res.ok ? await res.json() : { models: [] };
        const models = Array.isArray(data.models) && data.models.length ? data.models : [(appState && appState.model) || "default"];
        const opts = models.map((m) => ({ value: m, label: m, desc: "" }));
        openPicker("切换模型", opts, (appState && appState.model) || "", (v) => runSlashAction("/model " + v));
      } catch {}
    };

    document.getElementById("toggleSearchBtn").onclick = () => {
      const box = document.getElementById("searchBox");
      box.classList.toggle("show");
      if (box.classList.contains("show")) document.getElementById("searchInput").focus();
    };
    document.getElementById("searchInput").addEventListener("input", (e) => {
      searchQuery = e.target.value;
      renderHomeLists();
    });
    document.getElementById("filterAll").onclick = () => {
      filterMode = "all";
      document.getElementById("filterAll").classList.add("active");
      document.getElementById("filterPending").classList.remove("active");
      renderHomeLists();
    };
    document.getElementById("filterPending").onclick = () => {
      filterMode = "pending";
      document.getElementById("filterPending").classList.add("active");
      document.getElementById("filterAll").classList.remove("active");
      renderHomeLists();
    };

    document.getElementById("homeSendBtn").onclick = () => {
      const t = homePromptEl.value; homePromptEl.value = ""; homePromptEl.style.height = "auto";
      sendText(t, false);
    };
    document.getElementById("newSendBtn").onclick = () => {
      const t = newPromptEl.value; newPromptEl.value = ""; newPromptEl.style.height = "auto";
      sendText(t, true);
    };
    sendBtn.onclick = () => {
      const t = promptEl.value; promptEl.value = ""; promptEl.style.height = "auto";
      sendText(t, false);
    };
    stopBtn.onclick = () => fetch(withToken("/api/interrupt"), { method: "POST" });

    promptEl.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendBtn.click(); } });
    homePromptEl.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); document.getElementById("homeSendBtn").click(); } });
    newPromptEl.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); document.getElementById("newSendBtn").click(); } });

    hydrate().then(connectSse);
  </script>
</body>
</html>`;
}
