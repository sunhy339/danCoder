import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { getGlobalProxyUrl, proxyFetch, shouldBypassProxy } from "../core/proxyFetch.js";

export interface PinnedTargetResult {
  ok: true;
  url: URL;
  pinnedIp: string;
  family: 4 | 6;
}

export interface PinnedTargetError {
  ok: false;
  reason: string;
}

export interface PinnedFetchResponse {
  status: number;
  contentType: string;
  location: string | null;
  body: string;
}

/**
 * Resolves DNS once and validates every returned address against SSRF policies,
 * returning the verified IP + address family so the subsequent socket connection
 * can pin strictly to that exact IP (preventing DNS rebinding TOCTOU attacks).
 */
export async function resolveAndPinWebFetchTarget(
  rawUrl: string,
  staticCheck: (url: string) => string | null,
  ipCheck: (ip: string) => string | null,
  lookupFn: (host: string) => Promise<Array<{ address: string; family: number }>> = (host) =>
    dns.lookup(host, { all: true }),
): Promise<PinnedTargetResult | PinnedTargetError> {
  const staticBlocked = staticCheck(rawUrl);
  if (staticBlocked) return { ok: false, reason: staticBlocked };

  const url = new URL(rawUrl);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const ipKind = net.isIP(host);
  if (ipKind !== 0) {
    const blocked = ipCheck(host);
    if (blocked) return { ok: false, reason: blocked };
    return { ok: true, url, pinnedIp: host, family: ipKind === 6 ? 6 : 4 };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(host);
  } catch (err) {
    return { ok: false, reason: `DNS lookup failed for "${host}": ${(err as Error).message}` };
  }
  if (records.length === 0) {
    return { ok: false, reason: `DNS lookup returned no addresses for "${host}".` };
  }
  for (const rec of records) {
    const blocked = ipCheck(rec.address);
    if (blocked) return { ok: false, reason: blocked };
  }
  const first = records[0]!;
  return {
    ok: true,
    url,
    pinnedIp: first.address,
    family: first.family === 6 || net.isIP(first.address) === 6 ? 6 : 4,
  };
}

function hasActiveProxyForUrl(target: PinnedTargetResult): boolean {
  if (shouldBypassProxy(target.url)) return false;
  if (target.pinnedIp === "127.0.0.1" || target.pinnedIp === "::1" || target.pinnedIp.startsWith("127.")) return false;
  const envProxy =
    target.url.protocol === "https:"
      ? process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy
      : process.env.HTTP_PROXY || process.env.http_proxy;
  return Boolean((envProxy && envProxy.trim()) || getGlobalProxyUrl());
}

/**
 * Executes a single non-redirecting HTTP(S) GET request pinned to the already-validated IP
 * via custom socket `lookup` (preserving Host header and TLS SNI `servername`),
 * or delegates through configured corporate proxy when active.
 */
export async function fetchPinnedHttpHop(
  target: PinnedTargetResult,
  headers: Record<string, string>,
  signal: AbortSignal,
  maxBytes: number,
): Promise<PinnedFetchResponse> {
  if (hasActiveProxyForUrl(target)) {
    const res = await proxyFetch(target.url.toString(), {
      headers,
      redirect: "manual",
      signal,
    });
    const location = res.headers.get("location");
    const contentType = res.headers.get("content-type") ?? "";
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel?.().catch(() => {});
      return { status: res.status, contentType, location, body: "" };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const body =
      buf.byteLength > maxBytes
        ? `${buf.subarray(0, maxBytes).toString("utf8")}\n... [response body capped at ${maxBytes} bytes]`
        : buf.toString("utf8");
    return { status: res.status, contentType, location, body };
  }

  const isHttps = target.url.protocol === "https:";
  const transport = isHttps ? https : http;
  const pinnedLookup = (
    _hostname: string,
    opts: unknown,
    cb: (err: NodeJS.ErrnoException | null, address: string | Array<{ address: string; family: number }>, family?: number) => void,
  ) => {
    const wantsAll = typeof opts === "object" && opts !== null && (opts as { all?: boolean }).all === true;
    if (wantsAll) {
      cb(null, [{ address: target.pinnedIp, family: target.family }]);
    } else {
      cb(null, target.pinnedIp, target.family);
    }
  };

  return new Promise<PinnedFetchResponse>((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      fn();
    };

    const reqOpts: https.RequestOptions = {
      protocol: target.url.protocol,
      hostname: target.url.hostname,
      port: target.url.port ? Number(target.url.port) : isHttps ? 443 : 80,
      path: `${target.url.pathname}${target.url.search}`,
      method: "GET",
      agent: false,
      headers: { ...headers, Host: target.url.host, Connection: "close" },
      lookup: pinnedLookup as unknown as http.RequestOptions["lookup"],
      ...(isHttps ? { servername: target.url.hostname } : {}),
    };

    const req = transport.request(reqOpts, (res) => {
      const status = res.statusCode ?? 0;
      const contentType = String(res.headers["content-type"] ?? "");
      const location = typeof res.headers.location === "string" ? res.headers.location : null;

      if (status >= 300 && status < 400) {
        res.resume();
        done(() => resolve({ status, contentType, location, body: "" }));
        return;
      }

      const contentLen = Number(res.headers["content-length"] ?? "0");
      if (Number.isFinite(contentLen) && contentLen > maxBytes) {
        res.destroy();
        done(() => reject(new Error(`Response too large (${contentLen} bytes, limit ${maxBytes} bytes).`)));
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;
      let truncated = false;

      res.on("data", (chunk: Buffer) => {
        if (truncated) return;
        if (total + chunk.byteLength > maxBytes) {
          const remaining = maxBytes - total;
          if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
          truncated = true;
          res.destroy();
          const text = Buffer.concat(chunks).toString("utf8");
          done(() => resolve({ status, contentType, location, body: `${text}\n... [response body capped at ${maxBytes} bytes]` }));
          return;
        }
        chunks.push(chunk);
        total += chunk.byteLength;
      });
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        done(() => resolve({ status, contentType, location, body: text }));
      });
      res.on("error", (err) => done(() => reject(err)));
    });

    const onAbort = () => {
      req.destroy(new Error("web_fetch aborted or timed out"));
      done(() => reject(new Error("web_fetch aborted or timed out")));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    req.on("error", (err) => done(() => reject(err)));
    req.end();
  });
}
