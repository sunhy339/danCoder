import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import type { SshRelayConfig } from "./mobileGatewayUtils.js";

function getLocalCloudflaredPath(): string {
  const binName = process.platform === "win32" ? "cloudflared.exe" : "cloudflared";
  return path.join(os.homedir(), ".dancoder", "bin", binName);
}

export function resolveCloudflaredBin(): string | null {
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
      execFileSync(bin, ["--version"], { stdio: "ignore", timeout: 2500, windowsHide: true });
      return bin;
    } catch {
      // try next candidate
    }
  }
  return null;
}

export function checkCloudflaredAvailable(): boolean {
  return resolveCloudflaredBin() !== null;
}

function getSshRelayConfigPath(): string {
  return path.join(os.homedir(), ".dancoder", "mobile-relay.json");
}

export function loadSavedSshRelayConfig(): SshRelayConfig | null {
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
      bindAllInterfaces: Boolean(raw.bindAllInterfaces),
      expectedHostFingerprint: raw.expectedHostFingerprint ? String(raw.expectedHostFingerprint).trim() : undefined,
    };
  } catch {
    return null;
  }
}

export function saveSshRelayConfigToDisk(cfg: SshRelayConfig): void {
  const filePath = getSshRelayConfigPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(cfg, null, 2), "utf8");
}

const SSH_HOST_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$/;
const SSH_USER_RE = /^[a-zA-Z0-9._-]+$/;
const SSH_KEY_HEADER_RE = /-----BEGIN (?:OPENSSH |RSA |DSA |EC |ENCRYPTED )?PRIVATE KEY-----/;

export function validateSshRelayFields(host: string, username: string, sshPort: number, remotePort: number): void {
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
  const expanded =
    trimmed.startsWith("~/") || trimmed.startsWith("~\\") ? path.join(os.homedir(), trimmed.slice(2)) : trimmed;
  if (!fs.existsSync(expanded)) throw new Error(`找不到私钥文件: ${expanded}`);
  const stat = fs.statSync(expanded);
  if (!stat.isFile()) throw new Error(`私钥路径不是有效文件: ${expanded}`);
  if (stat.size <= 0 || stat.size > 65_536) throw new Error("私钥文件大小超出允许范围（最大 64KB）");
  const content = fs.readFileSync(expanded, "utf8");
  if (!SSH_KEY_HEADER_RE.test(content)) throw new Error("私钥文件格式无效：缺少 PEM/OpenSSH 私钥头");
  if (process.platform !== "win32") return expanded;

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

function verifySshHostFingerprint(host: string, sshPort: number, expectedFingerprint: string): string {
  const scanRes = spawnSync("ssh-keyscan", ["-p", String(sshPort), "-T", "5", host], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 8000,
  });
  if (scanRes.status !== 0 || !scanRes.stdout?.trim()) {
    throw new Error(`无法获取远端主机 ${host}:${sshPort} 的 SSH 公钥指纹`);
  }
  const tmpKnown = path.join(os.tmpdir(), `dc-kh-${crypto.randomBytes(6).toString("hex")}`);
  fs.writeFileSync(tmpKnown, scanRes.stdout, "utf8");
  try {
    const fpRes = spawnSync("ssh-keygen", ["-lf", tmpKnown, "-E", "sha256"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 5000,
    });
    const out = fpRes.stdout ?? "";
    if (!out.includes(expectedFingerprint.trim())) {
      fs.rmSync(tmpKnown, { force: true });
      throw new Error(`SSH 主机指纹不匹配（可能存在 MITM 风险）：未匹配预期指纹 ${expectedFingerprint}`);
    }
    return tmpKnown;
  } catch (err) {
    fs.rmSync(tmpKnown, { force: true });
    throw err;
  }
}

/**
 * Builds hardened SSH reverse-tunnel CLI arguments:
 * - Binds remote port on `127.0.0.1` by default (never `0.0.0.0` unless explicitly opted in)
 * - Uses `StrictHostKeyChecking=yes` with pinned known_hosts when `expectedHostFingerprint` is verified
 */
export function buildSshRelayArgs(
  cfg: SshRelayConfig,
  localGatewayPort: number,
  options?: { preparedKey?: string; pinnedKnownHostsFile?: string },
): string[] {
  const bindHost = cfg.bindAllInterfaces ? "0.0.0.0" : "127.0.0.1";
  const args = [
    "-N",
    "-o",
    "BatchMode=yes",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    options?.pinnedKnownHostsFile ? "StrictHostKeyChecking=yes" : "StrictHostKeyChecking=accept-new",
    ...(options?.pinnedKnownHostsFile ? ["-o", `UserKnownHostsFile=${options.pinnedKnownHostsFile}`] : []),
    "-o",
    "ConnectTimeout=10",
    "-o",
    "ServerAliveInterval=20",
    "-o",
    "ServerAliveCountMax=3",
    "-p",
    String(cfg.sshPort || 22),
  ];
  if (options?.preparedKey) args.push("-i", options.preparedKey);
  args.push("-R", `${bindHost}:${cfg.remotePort}:127.0.0.1:${localGatewayPort}`, "--", `${cfg.username}@${cfg.host}`);
  return args;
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

export class MobileTunnelManager {
  cloudflaredAvailable: boolean;
  tunnelProc: ChildProcess | null = null;
  tunnelBaseUrl: string | null = null;
  tunnelMode: "none" | "cloudflare" | "ssh" = "none";
  tunnelError: string | null = null;
  sshRelayConfig: SshRelayConfig | null;
  private sshReconnectTimer: NodeJS.Timeout | null = null;
  private sshAutoReconnect = false;
  private tempKnownHostsFile: string | null = null;

  constructor(private readonly getGatewayPort: () => number | null) {
    this.cloudflaredAvailable = checkCloudflaredAvailable();
    this.sshRelayConfig = loadSavedSshRelayConfig();
  }

  /**
   * Installs cloudflared strictly via signed OS package managers (winget / brew) —
   * NEVER downloads unsigned floating `latest` binaries without checksum verification.
   */
  async installCloudflared(): Promise<void> {
    this.tunnelError = null;
    if (resolveCloudflaredBin()) {
      this.cloudflaredAvailable = true;
      return;
    }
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
      } else {
        this.tunnelError = "为保障供应链安全，Linux 请通过官方包管理器（apt/yum）或手动校验 SHA-256 安装 cloudflared。";
        return;
      }
      this.cloudflaredAvailable = checkCloudflaredAvailable();
      if (!this.cloudflaredAvailable) {
        this.tunnelError = "包管理器安装完成后未检测到 cloudflared，请重启终端或手动校验 SHA-256 安装。";
      }
    } catch (err) {
      this.tunnelError = `包管理器安装失败: ${(err as Error).message}。请手动从 Cloudflare 官方源安装并校验哈希。`;
    }
  }

  async startCloudflareTunnel(): Promise<void> {
    this.tunnelError = null;
    const bin = resolveCloudflaredBin();
    this.cloudflaredAvailable = bin !== null;
    if (!bin) {
      this.tunnelError = "未检测到 cloudflared，请点击「安装 cloudflared」（通过系统包管理器）";
      return;
    }
    if (this.tunnelProc && this.tunnelBaseUrl) return;
    await this.stopTunnel();

    const gwPort = this.getGatewayPort();
    if (!gwPort) return;
    const targetUrl = `http://127.0.0.1:${gwPort}`;

    const attemptStart = (): Promise<boolean> =>
      new Promise<boolean>((resolve) => {
        const child = spawn(
          bin,
          ["tunnel", "--protocol", "http2", "--metrics", "127.0.0.1:0", "--url", targetUrl, "--no-autoupdate"],
          { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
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
          const lines = outputBuf.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
          const errLine = [...lines].reverse().find((l) => /\bERR\b|error|failed/i.test(l));
          return errLine ? errLine.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s+/, "").slice(0, 140) : "";
        };
        const onChunk = (buf: Buffer) => {
          outputBuf = (outputBuf + buf.toString("utf8")).slice(-8192);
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
          this.tunnelError = detail ? `cloudflared 退出 (code ${code ?? "null"}): ${detail}` : `cloudflared 已退出 (code ${code ?? "null"})`;
          if (this.tunnelProc === child) this.tunnelProc = null;
          this.tunnelBaseUrl = null;
          this.tunnelMode = "none";
          if (!hadUrl) done(false);
        });
        const timer = setTimeout(() => {
          if (!this.tunnelBaseUrl) {
            const detail = extractLastErr();
            this.tunnelError = detail ? `等待 Cloudflare Tunnel 超时: ${detail}` : "等待 Cloudflare Tunnel 分配公网地址超时";
            try { child.kill(); } catch { /* ignore */ }
            if (this.tunnelProc === child) this.tunnelProc = null;
            done(false);
          }
        }, 25_000);
      });

    const firstOk = await attemptStart();
    if (!firstOk && !this.tunnelBaseUrl) {
      if (this.tunnelError && /429|tunnelstore|rate.?limit/i.test(this.tunnelError)) {
        this.tunnelError = "Cloudflare 临时隧道当前出口 IP 触发限流 (429)，请切换代理节点或稍等 1 分钟再试（局域网直连不受影响）。";
      } else {
        await new Promise((r) => setTimeout(r, 1200));
        await attemptStart();
      }
    }
  }

  saveSshRelayConfig(input: Partial<SshRelayConfig>): void {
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
      bindAllInterfaces: input.bindAllInterfaces ?? this.sshRelayConfig?.bindAllInterfaces ?? false,
      expectedHostFingerprint:
        input.expectedHostFingerprint !== undefined
          ? String(input.expectedHostFingerprint).trim() || undefined
          : this.sshRelayConfig?.expectedHostFingerprint,
    };
    this.sshRelayConfig = cfg;
    saveSshRelayConfigToDisk(cfg);
  }

  async startSshRelayTunnel(override?: Partial<SshRelayConfig>): Promise<void> {
    if (override && (override.host || override.remotePort || override.keyPath || override.username)) {
      this.saveSshRelayConfig({ ...(this.sshRelayConfig ?? {}), ...override });
    }
    const cfg = this.sshRelayConfig;
    if (!cfg || !cfg.host) {
      this.tunnelError = "请先填写自有服务器 IP、端口和私钥路径";
      return;
    }
    await this.stopTunnel();
    this.tunnelError = null;

    const gwPort = this.getGatewayPort();
    if (!gwPort) return;

    let preparedKey = "";
    let pinnedKnownHostsFile: string | undefined;
    try {
      validateSshRelayFields(cfg.host, cfg.username, cfg.sshPort || 22, cfg.remotePort);
      preparedKey = cfg.keyPath ? prepareSshKeyPath(cfg.keyPath) : "";
      if (cfg.expectedHostFingerprint) {
        pinnedKnownHostsFile = verifySshHostFingerprint(cfg.host, cfg.sshPort || 22, cfg.expectedHostFingerprint);
        this.tempKnownHostsFile = pinnedKnownHostsFile;
      }
    } catch (err) {
      this.tunnelError = (err as Error).message;
      return;
    }

    const baseUrl = cfg.publicBaseUrl ? cfg.publicBaseUrl.replace(/\/+$/, "") : `http://${cfg.host}:${cfg.remotePort}`;
    const args = buildSshRelayArgs(cfg, gwPort, { preparedKey, pinnedKnownHostsFile });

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
        child = spawn("ssh", args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      } catch (err) {
        this.tunnelError = `启动 ssh 失败: ${(err as Error).message}`;
        finish(false);
        return;
      }
      this.tunnelProc = child;
      const onData = (chunk: Buffer) => { errBuf = (errBuf + chunk.toString("utf8")).slice(-4096); };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.once("error", (err) => {
        this.tunnelError = `SSH 进程启动失败: ${err.message}`;
        if (this.tunnelProc === child) this.tunnelProc = null;
        finish(false);
      });
      child.once("exit", (code) => {
        const cleanErr = errBuf.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-2).join(" | ");
        if (!settled) {
          this.tunnelError = cleanErr ? `SSH 隧道建立失败 (code ${code ?? "null"}): ${cleanErr}` : `SSH 隧道提前退出 (code ${code ?? "null"})`;
          if (this.tunnelProc === child) this.tunnelProc = null;
          finish(false);
        } else if (this.tunnelProc === child) {
          this.tunnelProc = null;
          if (this.sshAutoReconnect && this.getGatewayPort()) this.scheduleSshReconnect();
          else { this.tunnelBaseUrl = null; this.tunnelMode = "none"; }
        }
      });
      const probeTimer = setInterval(() => {
        if (settled || this.tunnelProc !== child || !cfg.bindAllInterfaces) return;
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
          this.tunnelBaseUrl = baseUrl;
          this.tunnelMode = "ssh";
          this.tunnelError = cfg.publicBaseUrl || !cfg.bindAllInterfaces
            ? null
            : `SSH 隧道已连接，但外网探测 ${cfg.host}:${cfg.remotePort} 未响应，请确认云服务器安全组已放行 ${cfg.remotePort} 端口。`;
          this.sshAutoReconnect = true;
          finish(true);
        }
      }, 3500);
    });

    if (!started) {
      this.tunnelBaseUrl = null;
      this.tunnelMode = "none";
      this.sshAutoReconnect = false;
    }
  }

  private scheduleSshReconnect(): void {
    if (this.sshReconnectTimer) clearTimeout(this.sshReconnectTimer);
    this.sshReconnectTimer = setTimeout(() => {
      this.sshReconnectTimer = null;
      if (this.sshAutoReconnect && this.getGatewayPort() && !this.tunnelProc && this.sshRelayConfig) {
        void this.startSshRelayTunnel();
      }
    }, 3000);
  }

  async stopTunnel(): Promise<void> {
    this.sshAutoReconnect = false;
    if (this.sshReconnectTimer) {
      clearTimeout(this.sshReconnectTimer);
      this.sshReconnectTimer = null;
    }
    if (this.tempKnownHostsFile) {
      try { fs.rmSync(this.tempKnownHostsFile, { force: true }); } catch { /* ignore */ }
      this.tempKnownHostsFile = null;
    }
    const proc = this.tunnelProc;
    this.tunnelProc = null;
    this.tunnelBaseUrl = null;
    this.tunnelMode = "none";
    this.tunnelError = null;

    if (proc && proc.pid) {
      try {
        if (process.platform === "win32") {
          spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        } else {
          proc.kill("SIGTERM");
        }
      } catch {
        try { proc.kill(); } catch { /* ignore */ }
      }
    }
  }
}
