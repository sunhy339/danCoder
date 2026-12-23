import { z } from "zod";
import type { ImageAttachment, ToolDefinition } from "../contracts/types.js";

export interface WebSmokeFillAction {
  selector: string;
  value: string;
}

export interface WebSmokeRequest {
  url: string;
  timeoutMs?: number;
  fill?: WebSmokeFillAction[];
  clickSelectors?: string[];
  assertSelectors?: string[];
  assertText?: string[];
  waitAfterLoadMs?: number;
  captureScreenshot?: boolean;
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
  assertionFailures: string[];
  horizontalOverflowPx: number;
  suspiciousNoHandlerButtons?: string[];
  screenshot?: ImageAttachment;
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
  const assertionFailures: string[] = [];
  let browser: import("playwright-core").Browser | undefined;

  try {
    browser = await launchHeadlessChromium();
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.addInitScript(() => {
      const orig = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: boolean | AddEventListenerOptions,
      ) {
        if (type === "click" || type === "pointerdown" || type === "mousedown" || type === "keydown") {
          try {
            (this as unknown as Record<string, unknown>).__dcClickWired = true;
          } catch {
            // ignore non-extensible host objects
          }
        }
        return orig.call(this, type, listener, options);
      };
    });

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

    for (const item of (req.fill ?? []).slice(0, 6)) {
      await page.locator(item.selector).first().fill(item.value, { timeout: Math.min(4_000, timeoutMs) });
      await page.waitForTimeout(80);
    }

    for (const sel of (req.clickSelectors ?? []).slice(0, 8)) {
      await page.locator(sel).first().click({ timeout: Math.min(4_000, timeoutMs) });
      await page.waitForTimeout(200);
    }

    for (const sel of (req.assertSelectors ?? []).slice(0, 10)) {
      const count = await page.locator(sel).count().catch(() => 0);
      if (count === 0) {
        assertionFailures.push(`Missing expected selector: ${sel}`);
      }
    }

    const bodyText = await page.evaluate(() => (document.body?.innerText || "").trim()).catch(() => "");
    for (const needle of (req.assertText ?? []).slice(0, 10)) {
      if (!bodyText.includes(needle)) {
        assertionFailures.push(`Missing expected visible text: "${needle}"`);
      }
    }

    const horizontalOverflowPx = await page
      .evaluate(() => Math.max(0, Math.round(document.documentElement.scrollWidth - document.documentElement.clientWidth)))
      .catch(() => 0);

    const suspiciousNoHandlerButtons = await page
      .evaluate(() => {
        const out: string[] = [];
        for (const el of Array.from(document.querySelectorAll('button, [role="button"], a[href="#"]')).slice(0, 60)) {
          const st = window.getComputedStyle(el);
          const r = el.getBoundingClientRect();
          if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0 || r.width <= 1 || r.height <= 1) continue;
          if ((el as HTMLButtonElement).disabled) continue;
          const tag = el.tagName.toLowerCase();
          if (tag === "button" && el.closest("form")) {
            const bt = (el.getAttribute("type") || "").toLowerCase();
            if (bt === "" || bt === "submit" || bt === "reset") continue;
          }
          if (el.hasAttribute("popovertarget") || el.hasAttribute("aria-controls") || el.hasAttribute("aria-expanded") || el.hasAttribute("aria-haspopup") || el.hasAttribute("data-state")) continue;
          let wired = false;
          let cur: Element | null = el;
          for (let d = 0; d < 6 && cur && !wired; d++) {
            const anyEl = cur as unknown as Record<string, unknown>;
            if (
              anyEl.__dcClickWired === true ||
              typeof anyEl.onclick === "function" ||
              typeof anyEl.onmousedown === "function" ||
              typeof anyEl.onpointerdown === "function" ||
              cur.hasAttribute("onclick") ||
              anyEl._vei ||
              anyEl.__ngContext__
            ) {
              wired = true;
              break;
            }
            const pk = Object.keys(anyEl).find((k) => k.startsWith("__reactProps$"));
            if (pk) {
              const rp = anyEl[pk] as Record<string, unknown> | undefined;
              if (rp && (typeof rp.onClick === "function" || typeof rp.onMouseDown === "function" || typeof rp.onPointerDown === "function" || typeof rp.onKeyDown === "function")) {
                wired = true;
                break;
              }
            }
            cur = cur.parentElement;
          }
          if (!wired && (document as unknown as Record<string, unknown>).__dcClickWired === true) {
            wired = true;
          }
          if (!wired) {
            const label = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40) || el.getAttribute("aria-label") || tag;
            out.push(label);
          }
        }
        return out;
      })
      .catch(() => [] as string[]);

    let screenshot: ImageAttachment | undefined;
    if (req.captureScreenshot) {
      try {
        const buf = await page.screenshot({ type: "jpeg", quality: 78, fullPage: true });
        if (buf.length <= 1_500_000) {
          screenshot = {
            path: `web-smoke-${Date.now()}.jpg`,
            mimeType: "image/jpeg",
            dataUrl: `data:image/jpeg;base64,${buf.toString("base64")}`,
          };
        }
      } catch {
        // best-effort visual capture
      }
    }

    const title = await page.title().catch(() => "");
    const bodyTextLength = bodyText.length;
    const httpStatus = mainRes ? mainRes.status() : null;
    const ok =
      (httpStatus === null || httpStatus < 400) &&
      consoleErrors.length === 0 &&
      pageErrors.length === 0 &&
      failedRequests.length === 0 &&
      assertionFailures.length === 0;

    return {
      ok,
      url: parsed.toString(),
      httpStatus,
      title,
      bodyTextLength,
      consoleErrors,
      pageErrors,
      failedRequests,
      assertionFailures,
      horizontalOverflowPx,
      ...(suspiciousNoHandlerButtons.length > 0 ? { suspiciousNoHandlerButtons } : {}),
      ...(screenshot ? { screenshot } : {}),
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
      assertionFailures,
      horizontalOverflowPx: 0,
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
    `- HTTP status: ${res.httpStatus ?? "n/a"} | title: "${res.title}" | visibleTextChars: ${res.bodyTextLength} | horizontalOverflowPx: ${res.horizontalOverflowPx}`,
  ];
  if (res.error) lines.push(`- Runtime error: ${res.error}`);
  if (res.assertionFailures.length > 0) {
    lines.push(`- DOM/Text assertion failures (${res.assertionFailures.length}): ${res.assertionFailures.slice(0, 6).join(" | ")}`);
  }
  if (res.suspiciousNoHandlerButtons && res.suspiciousNoHandlerButtons.length > 0) {
    lines.push(`- Suspicious visible buttons without click handler (${res.suspiciousNoHandlerButtons.length}): ${res.suspiciousNoHandlerButtons.slice(0, 8).join(" | ")}`);
  }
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

export function createWebSmokeTool(options?: { deferred?: boolean }): ToolDefinition<{
  url: string;
  fill?: WebSmokeFillAction[];
  click_selectors?: string[];
  assert_selectors?: string[];
  assert_text?: string[];
  capture_screenshot?: boolean;
  timeout_ms?: number;
}> {
  return {
    name: "web_smoke_check",
    description:
      "Run a strictly headless Chromium smoke check against a local loopback dev server URL (http://127.0.0.1:<port>) to catch uncaught JS page errors, console.error logs, HTTP >= 400 failed requests, verify interactive clicks/fills, assert DOM selectors/text, and return a rendered full-page screenshot for visual inspection (zero visible popups).",
    readOnly: true,
    deferred: options?.deferred ?? true,
    riskLevel: "safe",
    schema: z.object({
      url: z.string().min(1),
      fill: z.array(z.object({ selector: z.string().min(1), value: z.string() })).optional(),
      click_selectors: z.array(z.string()).optional(),
      assert_selectors: z.array(z.string()).optional(),
      assert_text: z.array(z.string()).optional(),
      capture_screenshot: z.boolean().optional(),
      timeout_ms: z.number().int().min(2000).max(45000).optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Loopback URL such as http://127.0.0.1:3000/" },
        fill: {
          type: "array",
          description: "Optional input/textarea fills before clicking",
          items: {
            type: "object",
            properties: { selector: { type: "string" }, value: { type: "string" } },
            required: ["selector", "value"],
          },
        },
        click_selectors: {
          type: "array",
          items: { type: "string" },
          description: "Optional CSS selectors to click after load to verify real UI interactions",
        },
        assert_selectors: {
          type: "array",
          items: { type: "string" },
          description: "Optional CSS selectors that must exist in the DOM after interactions",
        },
        assert_text: {
          type: "array",
          items: { type: "string" },
          description: "Optional visible text strings that must appear on the page after interactions",
        },
        capture_screenshot: {
          type: "boolean",
          description: "Capture full-page JPEG screenshot for multimodal visual inspection (default true)",
        },
        timeout_ms: { type: "number", description: "Navigation timeout in milliseconds (default 15000)" },
      },
      required: ["url"],
    },
    execute: async (args) => {
      const res = await runHeadlessWebSmoke({
        url: args.url,
        fill: args.fill,
        clickSelectors: args.click_selectors,
        assertSelectors: args.assert_selectors,
        assertText: args.assert_text,
        captureScreenshot: args.capture_screenshot ?? true,
        timeoutMs: args.timeout_ms,
      });
      return {
        output: formatWebSmokeReport(res),
        isError: !res.ok,
        ...(res.screenshot ? { images: [res.screenshot] } : {}),
      };
    },
  };
}
