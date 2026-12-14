import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ProxyMode } from "../contracts/types.js";

export interface ProxyFetchOptions {
  proxyMode?: ProxyMode;
  proxyUrl?: string;
}

let cachedGlobalProxyUrl: string | undefined;

export function setGlobalProxyUrl(url: string): void {
  cachedGlobalProxyUrl = url.trim();
}

export function getGlobalProxyUrl(): string {
  if (cachedGlobalProxyUrl !== undefined) return cachedGlobalProxyUrl;
  try {
    const file = path.join(os.homedir(), ".dancoder", "general-config.json");
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { globalProxyUrl?: string };
      cachedGlobalProxyUrl = typeof raw.globalProxyUrl === "string" ? raw.globalProxyUrl.trim() : "";
      return cachedGlobalProxyUrl;
    }
  } catch {
    // ignore
  }
  cachedGlobalProxyUrl = "";
  return "";
}

interface UndiciLike {
  ProxyAgent: new (uri: string) => unknown;
  Agent: new () => unknown;
}

let undiciPromise: Promise<UndiciLike | null> | null = null;
const proxyAgentCache = new Map<string, unknown>();
let directAgent: unknown | null = null;

async function loadUndici(): Promise<UndiciLike | null> {
  if (!undiciPromise) {
    undiciPromise = import("undici")
      .then((mod) => {
        if (typeof mod.ProxyAgent === "function" && typeof mod.Agent === "function") {
          return { ProxyAgent: mod.ProxyAgent, Agent: mod.Agent };
        }
        return null;
      })
      .catch(() => null);
  }
  return undiciPromise;
}

/**
 * Determines whether a target URL should bypass system HTTP(S) proxies
 * (loopback hosts like localhost/127.0.0.1/::1 and NO_PROXY / no_proxy entries).
 */
export function shouldBypassProxy(
  input: string | URL,
  noProxyRaw = process.env.NO_PROXY || process.env.no_proxy || "",
): boolean {
  let url: URL;
  try {
    url = input instanceof URL ? input : new URL(String(input));
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const port = url.port || (url.protocol === "https:" ? "443" : "80");

  // Always bypass loopback hosts in system proxy mode so local Ollama/vLLM/LM Studio never route through external proxies
  if (host === "localhost" || host === "::1" || host === "0.0.0.0" || host.endsWith(".localhost") || host.startsWith("127.")) {
    return true;
  }

  const entries = noProxyRaw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const entry of entries) {
    if (entry === "*") return true;
    const colonIdx = entry.lastIndexOf(":");
    let patternHost = entry;
    let patternPort: string | null = null;
    if (colonIdx > 0 && !entry.includes("]")) {
      patternHost = entry.slice(0, colonIdx);
      patternPort = entry.slice(colonIdx + 1);
    }
    if (patternPort && patternPort !== port) continue;
    const cleanPattern = patternHost.startsWith(".") ? patternHost.slice(1) : patternHost;
    if (!cleanPattern) continue;
    if (host === cleanPattern || host.endsWith(`.${cleanPattern}`)) {
      return true;
    }
  }
  return false;
}

const KEEP_ALIVE_AGENT_OPTS = {
  keepAliveTimeout: 60_000,
  keepAliveMaxTimeout: 120_000,
  connections: 16,
};

async function getDirectKeepAliveAgent(): Promise<unknown | undefined> {
  const u = await loadUndici();
  if (!u) return undefined;
  if (!directAgent) {
    directAgent = new (u.Agent as new (opts?: Record<string, unknown>) => unknown)(KEEP_ALIVE_AGENT_OPTS);
  }
  return directAgent;
}

async function resolveDispatcher(targetInput: string | URL, opts?: ProxyFetchOptions): Promise<unknown | undefined> {
  const mode: ProxyMode = opts?.proxyMode ?? "system";
  if (mode === "direct" || (mode === "system" && shouldBypassProxy(targetInput))) {
    return getDirectKeepAliveAgent();
  }

  let targetProxy = "";
  if (mode === "custom") {
    targetProxy = (opts?.proxyUrl ?? "").trim();
  } else {
    targetProxy = (
      getGlobalProxyUrl() ||
      process.env.HTTPS_PROXY ||
      process.env.https_proxy ||
      process.env.HTTP_PROXY ||
      process.env.http_proxy ||
      ""
    ).trim();
  }

  if (!targetProxy) return getDirectKeepAliveAgent();
  if (!/^https?:\/\//i.test(targetProxy)) {
    targetProxy = `http://${targetProxy}`;
  }

  const u = await loadUndici();
  if (!u) return undefined;
  let agent = proxyAgentCache.get(targetProxy);
  if (!agent) {
    try {
      const ProxyAgentCtor = u.ProxyAgent as unknown as new (opts: Record<string, unknown>) => unknown;
      agent = new ProxyAgentCtor({
        uri: targetProxy,
        ...KEEP_ALIVE_AGENT_OPTS,
      });
      proxyAgentCache.set(targetProxy, agent);
    } catch {
      return undefined;
    }
  }
  return agent;
}

/**
 * Fetch wrapper supporting per-provider proxy mode:
 * - "system": honor HTTPS_PROXY / HTTP_PROXY env vars
 * - "direct": bypass proxy env vars and connect directly
 * - "custom": route through the specified HTTP(S) proxy URL
 */
export async function proxyFetch(
  input: string | URL,
  init?: RequestInit,
  proxy?: ProxyFetchOptions,
): Promise<Response> {
  const dispatcher = await resolveDispatcher(input, proxy);
  if (!dispatcher) {
    return fetch(input, init);
  }
  return fetch(input, { ...(init ?? {}), dispatcher } as RequestInit);
}
