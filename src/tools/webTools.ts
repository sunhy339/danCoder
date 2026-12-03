import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";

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

/**
 * Deferred read-only web research tools (discovered on demand via tool_search).
 */
export function createWebTools(): ToolDefinition<any>[] {
  const webSearchTool: ToolDefinition<{ query: string; max_results?: number }> = {
    name: "web_search",
    description:
      "Search the public web for up-to-date information, documentation, pricing, or industry research via DuckDuckGo HTML.",
    readOnly: true,
    riskLevel: "safe",
    deferred: true,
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
      const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(args.query)}`;
      try {
        const res = await fetch(url, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DanCoder/0.1",
            Accept: "text/html",
          },
          signal: ctx.abortSignal ?? AbortSignal.timeout(12000),
        });
        if (!res.ok) {
          return { output: `web_search HTTP ${res.status}: unable to reach search endpoint.`, isError: true };
        }
        const html = await res.text();
        const items: string[] = [];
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

        for (let i = 0; i < links.length; i++) {
          items.push(
            `${i + 1}. ${links[i].title}\n   URL: ${links[i].href}${snippets[i] ? `\n   Snippet: ${snippets[i]}` : ""}`,
          );
        }

        if (items.length === 0) {
          return { output: `No search results parsed for "${args.query}".` };
        }
        return { output: items.join("\n\n") };
      } catch (err) {
        return { output: `web_search failed: ${(err as Error).message}`, isError: true };
      }
    },
  };

  const webFetchTool: ToolDefinition<{ url: string; max_chars?: number }> = {
    name: "web_fetch",
    description: "Fetch a public HTTP/HTTPS web page and extract clean readable plain text.",
    readOnly: true,
    riskLevel: "safe",
    deferred: true,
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
      if (!/^https?:\/\//i.test(args.url)) {
        return { output: "Only http:// and https:// URLs are allowed.", isError: true };
      }
      const maxChars = args.max_chars ?? 10000;
      try {
        const res = await fetch(args.url, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DanCoder/0.1",
            Accept: "text/html,application/json,text/plain",
          },
          signal: ctx.abortSignal ?? AbortSignal.timeout(12000),
        });
        if (!res.ok) {
          return { output: `web_fetch HTTP ${res.status} for ${args.url}`, isError: true };
        }
        const contentType = res.headers.get("content-type") ?? "";
        const raw = await res.text();
        const text = contentType.includes("html") ? stripHtmlToText(raw) : raw;
        const clipped =
          text.length > maxChars ? text.slice(0, maxChars) + "\n...[truncated]" : text;
        return { output: `Fetched ${args.url} (${text.length} chars):\n\n${clipped}` };
      } catch (err) {
        return { output: `web_fetch failed: ${(err as Error).message}`, isError: true };
      }
    },
  };

  return [webSearchTool, webFetchTool];
}
