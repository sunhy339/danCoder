import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";

export interface WebSmokeRequest {
  url: string;
  timeoutMs?: number;
  clickSelectors?: string[];
  waitAfterLoadMs?: number;
}

export interface WebSmokeFailedRequest {
  url: string;
  status: number;
  method: string;
}

export interface WebSmokeResult {
  ok: boolean;
  url: string;
  httpStatus: number | null;
  title: string;
  bodyTextLength: number;
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: WebSmokeFailedRequest[];
  durationMs: number;
  error?: string;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/**
 * Strict loopback-only URL guard so headless smoke checks can only target local dev/test servers
 * and can never be abused as an arbitrary SSRF client.
 */
export function assertLoopbackSmokeUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid smoke_url "${rawUrl}". Expected http://127.0.0.1:<port>/...`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported protocol "${parsed.protocol}" for smoke_url; only http/https allowed.`);
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `Blocked non-loopback smoke_url host "${parsed.hostname}". Headless web smoke checks only allow 127.0.0.1 / localhost / ::1.`,
    );
  }
  return parsed;
}

async function launchHeadlessChromium(): Promise<import("playwright-core").Browser> {
  const { chromium } = await import("playwright-core");
  const channels: Array<"msedge" | "chrome" | undefined> =
    process.platform === "win32"
      ? ["msedge", "chrome", undefined]
      : ["chrome", "msedge", undefined];
  let lastErr: unknown;
  for (const channel of channels) {
    try {
      return await chromium.launch({
        ...(channel ? { channel } : {}),
        headless: true,
        args: ["--no-sandbox", "--disable-gpu"],
      });
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/**
 * Layer-4 headless browser runtime smoke verifier (100% headless, zero visible popups):
 * Loads a local loopback URL, captures uncaught page errors, console.error logs, and HTTP >= 400
 * responses, and optionally clicks specified smoke selectors.
 */
export async function runHeadlessWebSmoke(req: WebSmokeRequest): Promise<WebSmokeResult> {
  const start = Date.now();
  const parsed = assertLoopbackSmokeUrl(req.url);
  const timeoutMs = Math.max(2_000, Math.min(req.timeoutMs ?? 15_000, 45_000));
  const waitAfterLoadMs = Math.max(0, Math.min(req.waitAfterLoadMs ?? 250, 5_000));

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: WebSmokeFailedRequest[] = [];
  let browser: import("playwright-core").Browser | undefined;

  try {
    browser = await launchHeadlessChromium();
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();

    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const locUrl = msg.location()?.url || "";
        const text = msg.text();
        if (locUrl.toLowerCase().endsWith("/favicon.ico") && /404|failed to load resource/i.test(text)) {
          return;
        }
        consoleErrors.push(text.slice(0, 300));
      }
    });
    page.on("pageerror", (err) => {
      pageErrors.push(String(err?.message || err).slice(0, 300));
    });
    page.on("response", (res) => {
      const status = res.status();
      if (status >= 400) {
        const resUrl = res.url();
        try {
          if (status === 404 && new URL(resUrl).pathname.toLowerCase().endsWith("/favicon.ico")) {
            return;
          }
        } catch {
          // keep non-parseable URLs
        }
        failedRequests.push({
          url: resUrl.slice(0, 240),
          status,
          method: res.request().method(),
        });
      }
    });

    const mainRes = await page.goto(parsed.toString(), {
      waitUntil: "domcontentloaded",
      timeout: timeoutMs,
    });
    if (waitAfterLoadMs > 0) {
      await page.waitForTimeout(waitAfterLoadMs);
    }

    for (const sel of (req.clickSelectors ?? []).slice(0, 6)) {
      await page.locator(sel).first().click({ timeout: Math.min(4_000, timeoutMs) });
      await page.waitForTimeout(150);
    }

    const title = await page.title().catch(() => "");
    const bodyTextLength = await page
      .evaluate(() => (document.body?.innerText || "").trim().length)
      .catch(() => 0);
    const httpStatus = mainRes ? mainRes.status() : null;
    const ok =
      (httpStatus === null || httpStatus < 400) &&
      consoleErrors.length === 0 &&
      pageErrors.length === 0 &&
      failedRequests.length === 0;

    return {
      ok,
      url: parsed.toString(),
      httpStatus,
      title,
      bodyTextLength,
      consoleErrors,
      pageErrors,
      failedRequests,
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      ok: false,
      url: parsed.toString(),
      httpStatus: null,
      title: "",
      bodyTextLength: 0,
      consoleErrors,
      pageErrors,
      failedRequests,
      durationMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}

export function formatWebSmokeReport(res: WebSmokeResult): string {
  const lines = [
    `Headless Web Smoke (${res.url}): ${res.ok ? "PASSED" : "FAILED"} (${res.durationMs}ms)`,
    `- HTTP status: ${res.httpStatus ?? "n/a"} | title: "${res.title}" | visibleTextChars: ${res.bodyTextLength}`,
  ];
  if (res.error) lines.push(`- Runtime error: ${res.error}`);
  if (res.pageErrors.length > 0) {
    lines.push(`- Uncaught page errors (${res.pageErrors.length}): ${res.pageErrors.slice(0, 4).join(" | ")}`);
  }
  if (res.consoleErrors.length > 0) {
    lines.push(`- Console errors (${res.consoleErrors.length}): ${res.consoleErrors.slice(0, 4).join(" | ")}`);
  }
  if (res.failedRequests.length > 0) {
    lines.push(
      `- Failed HTTP responses (${res.failedRequests.length}): ` +
        res.failedRequests
          .slice(0, 5)
          .map((r) => `${r.method} ${r.status} ${r.url}`)
          .join(" | "),
    );
  }
  return lines.join("\n");
}

export function createWebSmokeTool(): ToolDefinition<{
  url: string;
  click_selectors?: string[];
  timeout_ms?: number;
}> {
  return {
    name: "web_smoke_check",
    description:
      "Run a strictly headless Chromium smoke check against a local loopback dev server URL (http://127.0.0.1:<port>) to catch uncaught JS page errors, console.error logs, and HTTP >= 400 failed requests without opening any visible browser window.",
    readOnly: true,
    deferred: true,
    riskLevel: "safe",
    schema: z.object({
      url: z.string().min(1),
      click_selectors: z.array(z.string()).optional(),
      timeout_ms: z.number().int().min(2000).max(45000).optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Loopback URL such as http://127.0.0.1:3000/" },
        click_selectors: {
          type: "array",
          items: { type: "string" },
          description: "Optional CSS selectors to click after load to verify real UI interactions",
        },
        timeout_ms: { type: "number", description: "Navigation timeout in milliseconds (default 15000)" },
      },
      required: ["url"],
    },
    execute: async (args) => {
      const res = await runHeadlessWebSmoke({
        url: args.url,
        clickSelectors: args.click_selectors,
        timeoutMs: args.timeout_ms,
      });
      return { output: formatWebSmokeReport(res), isError: !res.ok };
    },
  };
}
