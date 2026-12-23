import crypto from "node:crypto";
import type http from "node:http";
import os from "node:os";

export interface SshRelayConfig {
  host: string;
  sshPort: number;
  username: string;
  keyPath: string;
  remotePort: number;
  publicBaseUrl?: string;
  autoStart?: boolean;
  preventSleep?: boolean;
  /** Default false: bind remote port on 127.0.0.1 only (behind reverse proxy TLS). Set true only if explicitly exposing port. */
  bindAllInterfaces?: boolean;
  /** Optional expected SSH host key fingerprint (e.g. `SHA256:...`) verified before opening the tunnel. */
  expectedHostFingerprint?: string;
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

export const MOBILE_COOKIE_NAME = "dc_mobile_token";

export const PROXY_TRACE_HEADERS = [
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
      if (
        lowerName.includes("wi-fi") ||
        lowerName.includes("wifi") ||
        lowerName.includes("wlan") ||
        lowerName.includes("ethernet") ||
        lowerName.includes("en0")
      ) {
        score += 10;
      }

      candidates.push({ address: entry.address, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.address ?? "127.0.0.1";
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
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

export function safeTokenEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const EXACT_ALLOWED_MOBILE_PATHS = new Set([
  "/api/state",
  "/api/events",
  "/api/chat",
  "/api/btw",
  "/api/action",
  "/api/interrupt",
  "/api/retry",
  "/api/approval",
  "/api/question",
  "/api/plan-approval",
  "/api/continue",
  "/api/models",
  "/api/workspaces",
  "/api/workspaces/switch",
  "/api/files",
  "/api/file",
  "/api/search-files",
  "/api/git-diff",
  "/api/git-changes",
  "/api/git/log",
  "/api/doctor",
  "/api/lsp/status",
  "/api/runtimes",
  "/api/runtimes/prefs",
  "/api/teams",
  "/api/teams/events",
  "/api/acp/workflows",
]);

export function isAllowedMobileApiPath(pathname: string): boolean {
  if (EXACT_ALLOWED_MOBILE_PATHS.has(pathname)) return true;
  return pathname.startsWith("/api/sessions/") || pathname.startsWith("/api/acp/pipeline/");
}
