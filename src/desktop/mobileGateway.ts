import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import QRCode from "qrcode";

export interface MobileGatewayStatus {
  enabled: boolean;
  port: number | null;
  lanIp: string;
  lanUrl: string | null;
  publicUrl: string | null;
  qrDataUrl: string | null;
  cloudflaredAvailable: boolean;
  tunnelRunning: boolean;
  tunnelError: string | null;
  tokenPreview: string;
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

/**
 * Node: mobile_remote_gateway
 * Dedicated LAN HTTP reverse proxy + optional Cloudflare Quick Tunnel + mobile H5 UI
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
  private tunnelError: string | null = null;
  private readonly localHost: string;
  private readonly getLocalPort: () => number;
  private readonly activeSockets = new Set<import("node:net").Socket>();

  constructor(options: MobileGatewayOptions) {
    this.getLocalPort = options.getLocalPort;
    this.localHost = options.localHost ?? "127.0.0.1";
    this.token = crypto.randomBytes(24).toString("base64url");
    this.lanIp = detectPrimaryLanIp();
    this.cloudflaredAvailable = checkCloudflaredAvailable();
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
    // Use --protocol http2 so TCP/443 works reliably behind proxies/firewalls (QUIC UDP 7844 often hangs)
    const child = spawn(bin, ["tunnel", "--protocol", "http2", "--url", targetUrl, "--no-autoupdate"], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    this.tunnelProc = child;

    await new Promise<void>((resolve) => {
      let settled = false;
      let outputBuf = "";
      const done = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      };

      const onChunk = (buf: Buffer) => {
        const text = buf.toString("utf8");
        outputBuf = (outputBuf + text).slice(-8192);
        const match = outputBuf.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
        if (match && !this.tunnelBaseUrl) {
          this.tunnelBaseUrl = match[0];
          this.tunnelError = null;
          done();
        }
      };

      child.stdout?.on("data", onChunk);
      child.stderr?.on("data", onChunk);
      child.once("error", (err) => {
        this.tunnelError = `启动 cloudflared 失败: ${err.message}`;
        this.tunnelProc = null;
        this.tunnelBaseUrl = null;
        done();
      });
      child.once("exit", (code) => {
        if (!this.tunnelBaseUrl) {
          this.tunnelError = `cloudflared 提前退出 (code ${code ?? "null"})`;
        }
        this.tunnelProc = null;
        this.tunnelBaseUrl = null;
        done();
      });

      const timer = setTimeout(() => {
        if (!this.tunnelBaseUrl) {
          this.tunnelError = "等待 Cloudflare Tunnel 分配公网地址超时，请检查网络连接或代理设置";
          try {
            child.kill();
          } catch {
            // ignore
          }
          if (this.tunnelProc === child) {
            this.tunnelProc = null;
          }
        }
        done();
      }, 25_000);
    });

    return this.getStatus();
  }

  async stopTunnel(): Promise<MobileGatewayStatus> {
    const proc = this.tunnelProc;
    this.tunnelProc = null;
    this.tunnelBaseUrl = null;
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
      tunnelError: this.tunnelError,
      tokenPreview,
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
      --bg: #fafafa;
      --card: #ffffff;
      --border: #e4e4e7;
      --text: #18181b;
      --muted: #71717a;
      --blue: #2563eb;
      --emerald: #059669;
      --rose: #e11d48;
      --amber: #d97706;
    }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body { margin: 0; padding: 0; height: 100%; background: var(--bg); color: var(--text); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    body { display: flex; flex-direction: column; height: 100dvh; overflow: hidden; }
    header {
      flex-shrink: 0; display: flex; align-items: center; justify-content: space-between;
      padding: 12px 16px; background: var(--card); border-bottom: 1px solid var(--border);
    }
    .brand { display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 16px; color: var(--blue); }
    .dot { width: 8px; height: 8px; border-radius: 999px; background: var(--emerald); }
    .dot.busy { background: var(--blue); animation: pulse 1.2s infinite; }
    @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: .35; } }
    .meta { font-size: 12px; color: var(--muted); max-width: 55%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #stream { flex: 1; overflow-y: auto; padding: 14px 12px 20px; display: flex; flex-direction: column; gap: 10px; }
    .msg { max-width: 92%; padding: 10px 13px; border-radius: 14px; font-size: 14px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; }
    .msg.user { align-self: flex-end; background: #18181b; color: #fff; border-bottom-right-radius: 4px; }
    .msg.assistant { align-self: flex-start; background: var(--card); border: 1px solid var(--border); border-bottom-left-radius: 4px; }
    .msg.thinking { align-self: flex-start; background: #f4f4f5; color: var(--muted); font-size: 12.5px; border-left: 3px solid var(--blue); border-radius: 10px; }
    .msg.notice { align-self: center; background: #f4f4f5; color: var(--muted); font-size: 12px; padding: 6px 12px; border-radius: 999px; }
    .msg.error { align-self: center; background: #fff1f2; color: var(--rose); border: 1px solid #fecdd3; font-size: 12.5px; }
    .tool { align-self: flex-start; width: 100%; background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 9px 12px; font-size: 12.5px; }
    .tool-head { display: flex; align-items: center; justify-content: space-between; font-family: ui-monospace, SFMono-Regular, monospace; font-weight: 600; }
    .tool-status { font-size: 11px; padding: 2px 7px; border-radius: 999px; }
    .tool-status.running { background: #eff6ff; color: var(--blue); }
    .tool-status.ok { background: #ecfdf5; color: var(--emerald); }
    .tool-status.error { background: #fff1f2; color: var(--rose); }
    .tool-out { margin-top: 6px; color: var(--muted); font-family: ui-monospace, monospace; font-size: 11.5px; max-height: 100px; overflow: hidden; white-space: pre-wrap; }
    .approval {
      align-self: stretch; background: #fffbeb; border: 1px solid #fde68a; border-radius: 14px; padding: 12px;
    }
    .approval-title { font-weight: 600; font-size: 13.5px; color: #92400e; margin-bottom: 4px; }
    .approval-detail { font-family: ui-monospace, monospace; font-size: 12px; color: #78350f; margin-bottom: 10px; word-break: break-all; }
    .approval-actions { display: flex; gap: 8px; flex-wrap: wrap; }
    .approval-actions button {
      flex: 1; min-width: 84px; padding: 9px 10px; border-radius: 10px; border: none; font-size: 13px; font-weight: 600; cursor: pointer;
    }
    .btn-once { background: var(--blue); color: #fff; }
    .btn-sess { background: var(--emerald); color: #fff; }
    .btn-deny { background: #fff; color: var(--rose); border: 1px solid #fecdd3 !important; }
    .approval-done { font-size: 12px; color: var(--muted); font-weight: 500; }
    footer {
      flex-shrink: 0; background: var(--card); border-top: 1px solid var(--border);
      padding: 10px 12px calc(10px + env(safe-area-inset-bottom));
      display: flex; gap: 8px; align-items: flex-end;
    }
    textarea {
      flex: 1; resize: none; min-height: 40px; max-height: 120px; border-radius: 12px;
      border: 1px solid var(--border); padding: 9px 12px; font-size: 14px; font-family: inherit; outline: none;
    }
    textarea:focus { border-color: var(--blue); }
    .send-btn, .stop-btn {
      height: 40px; padding: 0 16px; border-radius: 12px; border: none; font-size: 14px; font-weight: 600; cursor: pointer; flex-shrink: 0;
    }
    .send-btn { background: #18181b; color: #fff; }
    .stop-btn { background: var(--rose); color: #fff; display: none; }
    .stop-btn.show { display: inline-block; }
  </style>
</head>
<body>
  <header>
    <div class="brand"><span id="statusDot" class="dot"></span><span>dancoder</span></div>
    <div id="metaInfo" class="meta">连接中...</div>
  </header>
  <main id="stream"></main>
  <footer>
    <textarea id="prompt" rows="1" placeholder="输入指令发送到桌面端 DanCoder..."></textarea>
    <button id="stopBtn" class="stop-btn">停止</button>
    <button id="sendBtn" class="send-btn">发送</button>
  </footer>
  <script>
    const params = new URLSearchParams(location.search);
    const token = params.get("token") || "";
    const withToken = (url) => token ? url + (url.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(token) : url;
    const streamEl = document.getElementById("stream");
    const dotEl = document.getElementById("statusDot");
    const metaEl = document.getElementById("metaInfo");
    const promptEl = document.getElementById("prompt");
    const sendBtn = document.getElementById("sendBtn");
    const stopBtn = document.getElementById("stopBtn");

    let activeAssistantEl = null;
    let activeThinkingEl = null;
    const toolEls = new Map();

    function scrollBottom() { streamEl.scrollTop = streamEl.scrollHeight; }

    function appendMsg(cls, text) {
      const div = document.createElement("div");
      div.className = "msg " + cls;
      div.textContent = text;
      streamEl.appendChild(div);
      scrollBottom();
      return div;
    }

    function upsertTool(callId, toolName, status, output) {
      let el = toolEls.get(callId);
      if (!el) {
        el = document.createElement("div");
        el.className = "tool";
        el.innerHTML = '<div class="tool-head"><span class="t-name"></span><span class="tool-status"></span></div><div class="tool-out"></div>';
        streamEl.appendChild(el);
        toolEls.set(callId, el);
      }
      el.querySelector(".t-name").textContent = toolName;
      const st = el.querySelector(".tool-status");
      st.className = "tool-status " + status;
      st.textContent = status === "running" ? "运行中" : status === "ok" ? "完成" : "失败";
      if (output !== undefined) el.querySelector(".tool-out").textContent = output;
      scrollBottom();
    }

    function appendApproval(req) {
      const card = document.createElement("div");
      card.className = "approval";
      const title = document.createElement("div");
      title.className = "approval-title";
      title.textContent = "权限确认 · " + (req.toolName || "tool");
      const detail = document.createElement("div");
      detail.className = "approval-detail";
      detail.textContent = req.summary || req.preview || JSON.stringify(req.args || {});
      const actions = document.createElement("div");
      actions.className = "approval-actions";

      const resolveApproval = async (decision, label) => {
        actions.innerHTML = '<span class="approval-done">已选择: ' + label + '</span>';
        await fetch(withToken("/api/approval"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ callId: req.callId, decision })
        });
      };

      const b1 = document.createElement("button");
      b1.className = "btn-once"; b1.textContent = "允许一次";
      b1.onclick = () => resolveApproval("allow", "允许一次");

      const b2 = document.createElement("button");
      b2.className = "btn-sess"; b2.textContent = "本会话允许";
      b2.onclick = () => resolveApproval("allow_session", "本会话允许");

      const b3 = document.createElement("button");
      b3.className = "btn-deny"; b3.textContent = "拒绝";
      b3.onclick = () => resolveApproval("deny", "已拒绝");

      actions.append(b1, b2, b3);
      card.append(title, detail, actions);
      streamEl.appendChild(card);
      scrollBottom();
    }

    async function hydrate() {
      try {
        const res = await fetch(withToken("/api/state"));
        if (!res.ok) return;
        const st = await res.json();
        metaEl.textContent = (st.model || "DanCoder") + " · " + (st.gitBranch || "local");
        streamEl.innerHTML = "";
        const list = Array.isArray(st.timeline) && st.timeline.length ? st.timeline : (st.recentMessages || []).map((m) => ({ kind: m.role, text: m.content }));
        for (const item of list.slice(-40)) {
          if (item.kind === "user") appendMsg("user", item.text || "");
          else if (item.kind === "assistant") appendMsg("assistant", item.text || "");
          else if (item.kind === "tool") upsertTool(item.callId || Math.random().toString(), item.toolName || "tool", item.status || "ok", item.output || "");
        }
      } catch {}
    }

    function connectSse() {
      const es = new EventSource(withToken("/api/events"));
      es.onmessage = (e) => {
        const ev = JSON.parse(e.data);
        if (ev.type === "thinking_delta") {
          if (!activeThinkingEl) activeThinkingEl = appendMsg("thinking", "思考中: " + ev.delta);
          else { activeThinkingEl.textContent += ev.delta; scrollBottom(); }
        } else if (ev.type === "text_delta") {
          activeThinkingEl = null;
          if (!activeAssistantEl) activeAssistantEl = appendMsg("assistant", ev.delta);
          else { activeAssistantEl.textContent += ev.delta; scrollBottom(); }
        } else if (ev.type === "tool_start") {
          activeAssistantEl = null; activeThinkingEl = null;
          upsertTool(ev.callId, ev.toolName, "running", "");
        } else if (ev.type === "tool_end") {
          upsertTool(ev.callId, ev.toolName, ev.isError ? "error" : "ok", ev.summary || "");
        } else if (ev.type === "ask_approval") {
          appendApproval(ev.request || {});
        } else if (ev.type === "status_update") {
          const busy = ev.state && ev.state !== "idle";
          dotEl.className = busy ? "dot busy" : "dot";
          stopBtn.className = busy ? "stop-btn show" : "stop-btn";
        } else if (ev.type === "error") {
          appendMsg("error", ev.message || "Error");
        } else if (ev.type === "turn_end") {
          activeAssistantEl = null; activeThinkingEl = null;
          dotEl.className = "dot";
          stopBtn.className = "stop-btn";
        }
      };
    }

    async function sendPrompt() {
      const text = promptEl.value.trim();
      if (!text) return;
      promptEl.value = "";
      appendMsg("user", text);
      dotEl.className = "dot busy";
      stopBtn.className = "stop-btn show";
      await fetch(withToken("/api/chat"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text })
      });
    }

    sendBtn.onclick = sendPrompt;
    stopBtn.onclick = () => fetch(withToken("/api/interrupt"), { method: "POST" });
    promptEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendPrompt(); }
    });

    hydrate().then(connectSse);
  </script>
</body>
</html>`;
}
