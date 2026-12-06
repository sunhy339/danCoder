import { z } from "zod";
import type { ToolDefinition, WebSearchConfig } from "../contracts/types.js";
import { proxyFetch } from "../core/proxyFetch.js";

const MAX_WEB_FETCH_BYTES = 2 * 1024 * 1024; // 2 MB cap to prevent OOM on binary downloads

function combineAbortAndTimeout(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeoutSig = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeoutSig;
  return AbortSignal.any([signal, timeoutSig]);
}

export function isBlockedWebFetchUrl(rawUrl: string): string | null {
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
    host === "0.0.0.0" ||
    host.startsWith("169.254.")
  ) {
    return `Blocked cloud metadata / link-local endpoint: "${host}".`;
  }
  return null;
}

async function readResponseTextBounded(res: Response, maxBytes: number): Promise<string> {
  const contentLen = Number(res.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLen) && contentLen > maxBytes) {
    throw new Error(`Response too large (${contentLen} bytes, limit ${maxBytes} bytes).`);
  }
  if (!res.body) {
    return res.text();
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
export function createWebTools(searchConfig: WebSearchConfig = {}): ToolDefinition<any>[] {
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
      const blockedReason = isBlockedWebFetchUrl(args.url);
      if (blockedReason) {
        return { output: blockedReason, isError: true };
      }
      const maxChars = args.max_chars ?? 10000;
      try {
        const res = await proxyFetch(args.url, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DanCoder/0.1",
            Accept: "text/html,application/json,text/plain",
          },
          signal: combineAbortAndTimeout(ctx.abortSignal, 15000),
        });
        if (!res.ok) {
          return { output: `web_fetch HTTP ${res.status} for ${args.url}`, isError: true };
        }
        const ct = res.headers.get("content-type") ?? "";
        const raw = await readResponseTextBounded(res, MAX_WEB_FETCH_BYTES);
        const text = ct.includes("html") ? stripHtmlToText(raw) : raw.trim();
        const clipped =
          text.length > maxChars
            ? `${text.slice(0, maxChars)}\n... [truncated ${text.length - maxChars} chars]`
            : text;
        return { output: `URL: ${args.url}\n\n${clipped}` };
      } catch (err) {
        return { output: `web_fetch failed: ${(err as Error).message}`, isError: true };
      }
    },
  };

  return [webSearchTool, webFetchTool];
}
