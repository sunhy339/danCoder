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

async function resolveDispatcher(opts?: ProxyFetchOptions): Promise<unknown | undefined> {
  const mode: ProxyMode = opts?.proxyMode ?? "system";
  if (mode === "direct") {
    const u = await loadUndici();
    if (!u) return undefined;
    if (!directAgent) directAgent = new u.Agent();
    return directAgent;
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

  if (!targetProxy) return undefined;
  if (!/^https?:\/\//i.test(targetProxy)) {
    targetProxy = `http://${targetProxy}`;
  }

  const u = await loadUndici();
  if (!u) return undefined;
  let agent = proxyAgentCache.get(targetProxy);
  if (!agent) {
    try {
      agent = new u.ProxyAgent(targetProxy);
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
  const dispatcher = await resolveDispatcher(proxy);
  if (!dispatcher) {
    return fetch(input, init);
  }
  return fetch(input, { ...(init ?? {}), dispatcher } as RequestInit);
}
