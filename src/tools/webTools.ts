import dns from "node:dns/promises";
import net from "node:net";
import { z } from "zod";
import type { ToolDefinition, WebSearchConfig } from "../contracts/types.js";
import { proxyFetch } from "../core/proxyFetch.js";
import { fetchPinnedHttpHop, resolveAndPinWebFetchTarget, type PinnedFetchResponse } from "./webFetchPinned.js";

const MAX_WEB_FETCH_BYTES = 2 * 1024 * 1024; // 2 MB cap to prevent OOM on binary downloads
const MAX_WEB_FETCH_REDIRECTS = 5;

export interface WebFetchSecurityOptions {
  /** Allow loopback hosts (127.0.0.0/8, ::1, localhost). Default false (blocked for SSRF protection). */
  allowLoopback?: boolean;
}

function combineAbortAndTimeout(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeoutSig = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeoutSig;
  return AbortSignal.any([signal, timeoutSig]);
}

function isBlockedIpv4(ip: string, allowLoopback: boolean): string | null {
  const parts = ip.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return `Invalid IPv4 address: "${ip}".`;
  }
  const [a, b] = parts;
  if (a === 169 && b === 254) return `Blocked cloud metadata / link-local endpoint: "${ip}".`;
  if (a === 127) return allowLoopback ? null : `Blocked loopback IP address: "${ip}".`;
  if (a === 0) return `Blocked unspecified IP address: "${ip}".`;
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
    return `Blocked private RFC1918 IP address: "${ip}".`;
  }
  if (a === 100 && b >= 64 && b <= 127) return `Blocked CGNAT IP address: "${ip}".`;
  return null;
}

function expandIpv6Hextets(rawIp: string): number[] | null {
  const noZone = rawIp.split("%")[0]!.toLowerCase();
  const mappedV4 = /^(.*):(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(noZone);
  let normalized = noZone;
  if (mappedV4) {
    const octets = mappedV4[2]!.split(".").map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    normalized = `${mappedV4[1]}:${hi}:${lo}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
  const full = [...left, ...Array<string>(missing).fill("0"), ...right];
  const nums = full.map((h) => Number.parseInt(h, 16));
  if (nums.length !== 8 || nums.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return nums;
}

export function isBlockedIpAddress(rawIp: string, options: WebFetchSecurityOptions = {}): string | null {
  const allowLoopback = Boolean(options.allowLoopback);
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0]!;
  const kind = net.isIP(ip);
  if (kind === 4) return isBlockedIpv4(ip, allowLoopback);
  if (kind !== 6) return null;
  const h = expandIpv6Hextets(ip);
  if (!h) return `Invalid IPv6 address: "${rawIp}".`;
  const allZero = h.every((x) => x === 0);
  if (allZero) return `Blocked unspecified IPv6 address: "${rawIp}".`;
  const isLoopback = h.slice(0, 7).every((x) => x === 0) && h[7] === 1;
  if (isLoopback) return allowLoopback ? null : `Blocked loopback IPv6 address: "${rawIp}".`;
  // IPv4-mapped IPv6 ::ffff:a.b.c.d
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) {
    const v4 = `${(h[6]! >> 8) & 0xff}.${h[6]! & 0xff}.${(h[7]! >> 8) & 0xff}.${h[7]! & 0xff}`;
    return isBlockedIpv4(v4, allowLoopback);
  }
  if ((h[0]! & 0xffc0) === 0xfe80) return `Blocked cloud metadata / link-local endpoint: "${rawIp}".`;
  if ((h[0]! & 0xfe00) === 0xfc00) return `Blocked private IPv6 ULA address: "${rawIp}".`;
  return null;
}

export function isBlockedWebFetchUrl(rawUrl: string, options: WebFetchSecurityOptions = {}): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return "Invalid URL.";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "Only http:// and https:// URLs are allowed.";
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "169.254.169.254" ||
    host === "metadata.google.internal" ||
    host === "fd00:ec2::254" ||
    host.startsWith("169.254.")
  ) {
    return `Blocked cloud metadata / link-local endpoint: "${host}".`;
  }
  if ((host === "localhost" || host.endsWith(".localhost")) && !options.allowLoopback) {
    return `Blocked loopback host: "${host}".`;
  }
  if (net.isIP(host)) {
    return isBlockedIpAddress(host, options);
  }
  return null;
}

export async function validateWebFetchUrlWithDns(
  rawUrl: string,
  options: WebFetchSecurityOptions = {},
): Promise<string | null> {
  const staticBlocked = isBlockedWebFetchUrl(rawUrl, options);
  if (staticBlocked) return staticBlocked;
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (net.isIP(host) !== 0) return null;
  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(host, { all: true });
  } catch (err) {
    return `DNS lookup failed for "${host}": ${(err as Error).message}`;
  }
  if (records.length === 0) {
    return `DNS lookup returned no addresses for "${host}".`;
  }
  for (const rec of records) {
    const ipReason = isBlockedIpAddress(rec.address, options);
    if (ipReason) return ipReason;
  }
  return null;
}

async function readResponseTextBounded(res: Response, maxBytes: number): Promise<string> {
  const contentLen = Number(res.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLen) && contentLen > maxBytes) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error(`Response too large (${contentLen} bytes, limit ${maxBytes} bytes).`);
  }
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      return `${Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8")}\n... [response body capped at ${maxBytes} bytes]`;
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        if (total + value.byteLength > maxBytes) {
          const remaining = maxBytes - total;
          if (remaining > 0) chunks.push(value.subarray(0, remaining));
          truncated = true;
          await reader.cancel().catch(() => {});
          break;
        }
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = Buffer.concat(chunks);
  const text = merged.toString("utf8");
  return truncated ? `${text}\n... [response body capped at ${maxBytes} bytes]` : text;
}

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

function stripHtmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|br)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function searchTavily(
  query: string,
  limit: number,
  apiKey: string,
  signal?: AbortSignal,
): Promise<SearchHit[]> {
  const res = await proxyFetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      max_results: limit,
      search_depth: "basic",
    }),
    signal: combineAbortAndTimeout(signal, 12000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return (data.results ?? []).slice(0, limit).map((r) => ({
    title: r.title ?? "(untitled)",
    url: r.url ?? "",
    snippet: (r.content ?? "").replace(/\s+/g, " ").slice(0, 260),
  }));
}

async function searchBrave(
  query: string,
  limit: number,
  apiKey: string,
  signal?: AbortSignal,
): Promise<SearchHit[]> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${limit}`;
  const res = await proxyFetch(url, {
    headers: {
      Accept: "application/json",
      "X-Subscription-Token": apiKey,
    },
    signal: combineAbortAndTimeout(signal, 12000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
  };
  return (data.web?.results ?? []).slice(0, limit).map((r) => ({
    title: r.title ?? "(untitled)",
    url: r.url ?? "",
    snippet: stripHtmlToText(r.description ?? "").slice(0, 260),
  }));
}

async function searchSearxng(
  query: string,
  limit: number,
  baseUrl: string,
  signal?: AbortSignal,
): Promise<SearchHit[]> {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const endpoint = cleanBase.endsWith("/search")
    ? `${cleanBase}?format=json&q=${encodeURIComponent(query)}`
    : `${cleanBase}/search?format=json&q=${encodeURIComponent(query)}`;
  const res = await proxyFetch(endpoint, {
    headers: { Accept: "application/json", "User-Agent": "DanCoder/0.1" },
    signal: combineAbortAndTimeout(signal, 12000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return (data.results ?? []).slice(0, limit).map((r) => ({
    title: r.title ?? "(untitled)",
    url: r.url ?? "",
    snippet: stripHtmlToText(r.content ?? "").slice(0, 260),
  }));
}

async function searchDuckDuckGo(
  query: string,
  limit: number,
  signal?: AbortSignal,
): Promise<SearchHit[]> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const res = await proxyFetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "en-US,en;q=0.9",
    },
    signal: combineAbortAndTimeout(signal, 12000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  const linkRe = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRe = /<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;

  const links: Array<{ href: string; title: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null && links.length < limit) {
    let href = m[1];
    const uddg = /uddg=([^&]+)/.exec(href);
    if (uddg) href = decodeURIComponent(uddg[1]);
    links.push({ href, title: stripHtmlToText(m[2]) });
  }

  const snippets: string[] = [];
  while ((m = snippetRe.exec(html)) !== null && snippets.length < limit) {
    snippets.push(stripHtmlToText(m[1]));
  }

  return links.map((l, i) => ({
    title: l.title,
    url: l.href,
    snippet: snippets[i] ?? "",
  }));
}

async function searchBingRss(
  query: string,
  limit: number,
  signal?: AbortSignal,
): Promise<SearchHit[]> {
  const url = `https://www.bing.com/search?format=rss&q=${encodeURIComponent(query)}`;
  const res = await proxyFetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      Accept: "application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.8",
    },
    signal: combineAbortAndTimeout(signal, 12000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const xml = await res.text();
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  const extractTag = (block: string, tag: string): string => {
    const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i").exec(block);
    if (!m) return "";
    return stripHtmlToText(m[1].replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, "$1"));
  };
  const hits: SearchHit[] = [];
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(xml)) !== null && hits.length < limit) {
    const block = m[1];
    const title = extractTag(block, "title");
    const link = extractTag(block, "link");
    const desc = extractTag(block, "description");
    if (title && link && /^https?:\/\//i.test(link)) {
      hits.push({ title, url: link, snippet: desc.slice(0, 260) });
    }
  }
  return hits;
}

async function searchWikipedia(
  query: string,
  limit: number,
  signal?: AbortSignal,
): Promise<SearchHit[]> {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=${limit}&srsearch=${encodeURIComponent(query)}`;
  const res = await proxyFetch(url, {
    headers: { Accept: "application/json", "User-Agent": "DanCoder/0.1 (coding-agent)" },
    signal: combineAbortAndTimeout(signal, 10000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as {
    query?: { search?: Array<{ title?: string; pageid?: number; snippet?: string }> };
  };
  return (data.query?.search ?? []).slice(0, limit).map((r) => ({
    title: r.title ?? "(untitled)",
    url: r.title
      ? `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`
      : `https://en.wikipedia.org/?curid=${r.pageid ?? ""}`,
    snippet: stripHtmlToText(r.snippet ?? "").slice(0, 260),
  }));
}

/**
 * Node: multi_source_web_search
 * Always-exposed read-only web research tools with 4-provider automatic fallback chain:
 * Tavily API -> Brave Search API -> SearXNG JSON -> DuckDuckGo HTML.
 */
export function createWebTools(
  searchConfig: WebSearchConfig = {},
  securityOptions: WebFetchSecurityOptions = {},
): ToolDefinition<any>[] {
  const webSearchTool: ToolDefinition<{ query: string; max_results?: number }> = {
    name: "web_search",
    description:
      "Search the public web for up-to-date documentation, error messages, API references, or research. Automatically tries Tavily -> Brave -> SearXNG -> DuckDuckGo fallback chain.",
    readOnly: true,
    riskLevel: "safe",
    deferred: false,
    schema: z.object({
      query: z.string().min(1),
      max_results: z.number().int().positive().max(10).optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query string" },
        max_results: { type: "integer", description: "Maximum number of results (default 6, max 10)" },
      },
      required: ["query"],
    },
    async execute(args, ctx) {
      const limit = args.max_results ?? 6;
      const errors: string[] = [];

      const providers: Array<{ name: string; run: () => Promise<SearchHit[]> }> = [];
      if (searchConfig.tavilyApiKey) {
        providers.push({
          name: "tavily",
          run: () => searchTavily(args.query, limit, searchConfig.tavilyApiKey!, ctx.abortSignal),
        });
      }
      if (searchConfig.braveApiKey) {
        providers.push({
          name: "brave",
          run: () => searchBrave(args.query, limit, searchConfig.braveApiKey!, ctx.abortSignal),
        });
      }
      if (searchConfig.searxngUrl) {
        providers.push({
          name: "searxng",
          run: () => searchSearxng(args.query, limit, searchConfig.searxngUrl!, ctx.abortSignal),
        });
      }
      providers.push(
        {
          name: "bing-rss",
          run: () => searchBingRss(args.query, limit, ctx.abortSignal),
        },
        {
          name: "duckduckgo",
          run: () => searchDuckDuckGo(args.query, limit, ctx.abortSignal),
        },
        {
          name: "wikipedia",
          run: () => searchWikipedia(args.query, limit, ctx.abortSignal),
        },
      );

      for (const p of providers) {
        if (ctx.abortSignal?.aborted) {
          return { output: "web_search cancelled by user.", isError: true };
        }
        try {
          const hits = await p.run();
          if (hits.length > 0) {
            const body = hits
              .map(
                (h, i) =>
                  `${i + 1}. ${h.title}\n   URL: ${h.url}${h.snippet ? `\n   Snippet: ${h.snippet}` : ""}`,
              )
              .join("\n\n");
            return { output: `[web_search · ${p.name}]\n${body}` };
          }
          errors.push(`${p.name}: 0 results`);
        } catch (err) {
          if (ctx.abortSignal?.aborted) {
            return { output: "web_search cancelled by user.", isError: true };
          }
          errors.push(`${p.name}: ${(err as Error).message}`);
        }
      }

      return {
        output: `web_search returned no results for "${args.query}" (tried: ${errors.join("; ")}). Configure TAVILY_API_KEY, BRAVE_API_KEY, or SEARXNG_URL for higher reliability.`,
        isError: true,
      };
    },
  };

  const webFetchTool: ToolDefinition<{ url: string; max_chars?: number }> = {
    name: "web_fetch",
    description: "Fetch a public HTTP/HTTPS web page and extract clean readable plain text.",
    readOnly: true,
    riskLevel: "safe",
    deferred: false,
    schema: z.object({
      url: z.string().url(),
      max_chars: z.number().int().positive().max(30000).optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public http:// or https:// URL to fetch" },
        max_chars: { type: "integer", description: "Max extracted characters (default 10000)" },
      },
      required: ["url"],
    },
    async execute(args, ctx) {
      const maxChars = args.max_chars ?? 10000;
      const signal = combineAbortAndTimeout(ctx.abortSignal, 15000);
      let currentUrl = args.url;
      try {
        let res: PinnedFetchResponse | null = null;
        for (let hop = 0; hop <= MAX_WEB_FETCH_REDIRECTS; hop++) {
          const pinned = await resolveAndPinWebFetchTarget(
            currentUrl,
            (u) => isBlockedWebFetchUrl(u, securityOptions),
            (ip) => isBlockedIpAddress(ip, securityOptions),
          );
          if (!pinned.ok) {
            return { output: pinned.reason, isError: true };
          }
          res = await fetchPinnedHttpHop(
            pinned,
            {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DanCoder/0.1",
              Accept: "text/html,application/json,text/plain",
            },
            signal,
            MAX_WEB_FETCH_BYTES,
          );
          if (res.status >= 300 && res.status < 400) {
            if (!res.location) {
              return { output: `web_fetch HTTP ${res.status} redirect without Location header for ${currentUrl}`, isError: true };
            }
            if (hop >= MAX_WEB_FETCH_REDIRECTS) {
              return { output: `web_fetch exceeded maximum redirects (${MAX_WEB_FETCH_REDIRECTS}) for ${args.url}`, isError: true };
            }
            currentUrl = new URL(res.location, currentUrl).toString();
            continue;
          }
          break;
        }
        if (!res) {
          return { output: `web_fetch failed: no response received for ${args.url}`, isError: true };
        }
        if (res.status < 200 || res.status >= 300) {
          return { output: `web_fetch HTTP ${res.status} for ${currentUrl}`, isError: true };
        }
        const text = res.contentType.includes("html") ? stripHtmlToText(res.body) : res.body.trim();
        const clipped =
          text.length > maxChars
            ? `${text.slice(0, maxChars)}\n... [truncated ${text.length - maxChars} chars]`
            : text;
        return { output: `URL: ${currentUrl}\n\n${clipped}` };
      } catch (err) {
        return { output: `web_fetch failed: ${(err as Error).message}`, isError: true };
      }
    },
  };

  return [webSearchTool, webFetchTool];
}
