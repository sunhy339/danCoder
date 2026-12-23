import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const BRIDGE_AUTH_COOKIE = "dancoder_bridge_token";
export const BRIDGE_AUTH_HEADER = "x-dancoder-bridge-token";

function safeTokenCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function readCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return null;
}

/**
 * Validates unified Bridge session token from custom header, Authorization Bearer,
 * HttpOnly SameSite=Strict cookie (issued on GET /), or (WebSocket upgrade ONLY) query param.
 */
export function isAuthorizedBridgeRequest(
  req: http.IncomingMessage,
  parsedUrl: URL,
  expectedToken: string,
  options: { allowQueryToken?: boolean } = {},
): boolean {
  if (!expectedToken) return false;
  const rawHeader = req.headers[BRIDGE_AUTH_HEADER];
  const headerToken = typeof rawHeader === "string" ? rawHeader.trim() : "";
  if (headerToken && safeTokenCompare(headerToken, expectedToken)) return true;

  const authHeader = typeof req.headers.authorization === "string" ? req.headers.authorization.trim() : "";
  if (authHeader.startsWith("Bearer ")) {
    const bearer = authHeader.slice("Bearer ".length).trim();
    if (bearer && safeTokenCompare(bearer, expectedToken)) return true;
  }

  const cookieToken = readCookieValue(req.headers.cookie, BRIDGE_AUTH_COOKIE);
  if (cookieToken && safeTokenCompare(cookieToken, expectedToken)) return true;

  if (options.allowQueryToken) {
    const queryToken = parsedUrl.searchParams.get("bridgeToken")?.trim() ?? "";
    if (queryToken && safeTokenCompare(queryToken, expectedToken)) return true;
  }

  return false;
}

export function getStaticUiDir(fromMetaUrl: string): string | null {
  const here = path.dirname(fileURLToPath(fromMetaUrl));
  const candidates = [
    path.resolve(here, "../desktop-ui"), // dist/desktop/bridgeServer.js -> dist/desktop-ui
    path.resolve(here, "../../dist/desktop-ui"), // src/desktop/bridgeServer.ts -> dist/desktop-ui
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "index.html"))) return dir;
  }
  return null;
}

export function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".html") return "text/html; charset=utf-8";
  if (ext === ".js" || ext === ".mjs") return "application/javascript; charset=utf-8";
  if (ext === ".css") return "text/css; charset=utf-8";
  if (ext === ".svg") return "image/svg+xml";
  if (ext === ".png") return "image/png";
  if (ext === ".gif") return "image/gif";
  if (ext === ".webp") return "image/webp";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".json") return "application/json; charset=utf-8";
  return "application/octet-stream";
}

export function sanitizeDisplayMessage(raw: string): string {
  const mcpMatch = raw.match(
    /^<mcp_directive\s+server="([^"]+)">[\s\S]*?<\/mcp_directive>\s*([\s\S]*)$/i,
  );
  if (mcpMatch) {
    const serverName = mcpMatch[1].trim();
    const tail = mcpMatch[2].trim();
    const reqMatch = tail.match(/^User request:\s*([\s\S]*)$/i);
    const userReq = reqMatch ? reqMatch[1].trim() : tail;
    return userReq ? `/mcp:${serverName} ${userReq}` : `/mcp:${serverName}`;
  }
  const skillMatch = raw.match(
    /^Follow the instructions of skill "\/?([^"]+)" below:\s*<skill\s+name="[^"]+">[\s\S]*?<\/skill>\s*([\s\S]*)$/i,
  );
  if (skillMatch) {
    const skillName = skillMatch[1].trim();
    const tail = skillMatch[2].trim();
    const reqMatch = tail.match(/^User request:\s*([\s\S]*)$/i);
    const userReq = reqMatch ? reqMatch[1].trim() : "";
    return userReq ? `/${skillName} ${userReq}` : `/${skillName}`;
  }
  const steerMatch = raw.match(
    /<system-reminder>\s*User sent mid-turn steering update\(s\):\s*([\s\S]*?)\s*<\/system-reminder>/i,
  );
  if (steerMatch) {
    return steerMatch[1]
      .split(/\r?\n/)
      .map((ln) => ln.replace(/^\s*-\s+/, "").trim())
      .filter(Boolean)
      .join("\n");
  }
  return raw
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
    .replace(/<relevant-memories>[\s\S]*?<\/relevant-memories>/gi, "")
    .replace(/<hook-context>[\s\S]*?<\/hook-context>/gi, "")
    .replace(/<subagent-hook-context>[\s\S]*?<\/subagent-hook-context>/gi, "")
    .replace(/<agent_team_directive>[\s\S]*?<\/agent_team_directive>/gi, "")
    .replace(/<skill-activated\b[\s\S]*?<\/skill-activated>/gi, "")
    .replace(/<mcp_directive\b[\s\S]*?<\/mcp_directive>/gi, "")
    .replace(/<task-notification>[\s\S]*?<\/task-notification>/gi, "")
    .trim();
}

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return normalized === "127.0.0.1" || normalized === "localhost" || normalized === "::1";
}

export function isValidLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  const trimmed = hostHeader.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(`http://${trimmed}`);
    return isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

export function isValidLoopbackOriginHeader(originHeader: string | undefined): boolean {
  if (!originHeader) return true;
  const trimmed = originHeader.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

export function safeDecodeURIComponent(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export function resolveStaticUiAsset(staticUiDir: string, pathname: string): string | null {
  const decoded = safeDecodeURIComponent(pathname);
  if (decoded === null || decoded.includes("\0")) return null;
  const relAsset = decoded.replace(/^\/+/, "");
  if (!relAsset) return null;
  const rootDir = path.resolve(staticUiDir);
  const absAsset = path.resolve(rootDir, relAsset);
  if (!absAsset.startsWith(rootDir + path.sep)) return null;
  return absAsset;
}

export function getPackageVersion(fromMetaUrl: string): string {
  const here = path.dirname(fileURLToPath(fromMetaUrl));
  for (const rel of ["../package.json", "../../package.json", "../../../package.json"]) {
    const candidate = path.resolve(here, rel);
    try {
      if (fs.existsSync(candidate)) {
        const parsed = JSON.parse(fs.readFileSync(candidate, "utf8")) as { version?: string };
        if (typeof parsed.version === "string" && parsed.version.trim()) {
          return parsed.version.trim();
        }
      }
    } catch {
      // ignore and try next candidate
    }
  }
  return "0.0.0";
}

export function validateHttpUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Disallowed URL protocol: ${parsed.protocol}`);
  }
  return parsed.toString();
}

export function openUrlSafely(rawUrl: string, options: { appWindow?: boolean } = {}): void {
  const safeUrl = validateHttpUrl(rawUrl);
  if (process.platform === "win32") {
    if (options.appWindow) {
      const candidates = [
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      ];
      const browser = candidates.find((p) => fs.existsSync(p));
      if (browser) {
        const child = spawn(browser, [`--app=${safeUrl}`, "--window-size=1420,900"], {
          detached: true,
          stdio: "ignore",
          windowsHide: false,
        });
        child.unref();
        return;
      }
    }
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", "Start-Process -FilePath $env:DC_URL"],
      {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        env: { ...process.env, DC_URL: safeUrl },
      },
    );
    child.unref();
  } else if (process.platform === "darwin") {
    const child = spawn("open", [safeUrl], { detached: true, stdio: "ignore" });
    child.unref();
  } else {
    const child = spawn("xdg-open", [safeUrl], { detached: true, stdio: "ignore" });
    child.unref();
  }
}
