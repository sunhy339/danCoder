import { z } from "zod";
import type { ImageAttachment, ToolDefinition } from "../contracts/types.js";
import { assertLoopbackSmokeUrl } from "./webSmokeVerifier.js";

export type HeadlessActStep = {
  action: "click" | "fill" | "select" | "press" | "wait";
  selector?: string;
  value?: string;
  key?: string;
  ms?: number;
};

interface FailedHttp {
  method: string;
  status: number;
  url: string;
}

async function launchHeadlessBrowser(): Promise<import("playwright-core").Browser> {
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

export const HEADLESS_BROWSER_TOOL_NAMES = [
  "web_browser_open",
  "web_browser_snapshot",
  "web_browser_act",
  "web_browser_close",
] as const;

/**
 * Strictly headless, strictly loopback-only interactive browser session for multi-step
 * Observe -> Act -> Screenshot -> Critique UI evaluation (zero visible popups).
 * Auto-launches on first `web_browser_open` and cleans up cleanly on `dispose()`.
 */
export class HeadlessBrowserSession {
  private browser: import("playwright-core").Browser | null = null;
  private page: import("playwright-core").Page | null = null;
  private consoleErrors: string[] = [];
  private pageErrors: string[] = [];
  private failedRequests: FailedHttp[] = [];

  private async ensurePage(): Promise<import("playwright-core").Page> {
    if (this.page && !this.page.isClosed()) return this.page;
    if (!this.browser) {
      this.browser = await launchHeadlessBrowser();
    }
    const context = await this.browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1366, height: 860 },
    });
    const page = await context.newPage();
    this.consoleErrors = [];
    this.pageErrors = [];
    this.failedRequests = [];

    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const locUrl = msg.location()?.url || "";
      const text = msg.text();
      if (locUrl.toLowerCase().endsWith("/favicon.ico") && /404|failed to load resource/i.test(text)) {
        return;
      }
      this.consoleErrors.push(text.slice(0, 280));
      if (this.consoleErrors.length > 40) this.consoleErrors.shift();
    });
    page.on("pageerror", (err) => {
      this.pageErrors.push(String(err?.message || err).slice(0, 280));
      if (this.pageErrors.length > 40) this.pageErrors.shift();
    });
    page.on("response", (res) => {
      const status = res.status();
      if (status < 400) return;
      const resUrl = res.url();
      try {
        if (status === 404 && new URL(resUrl).pathname.toLowerCase().endsWith("/favicon.ico")) return;
      } catch {
        // keep non-parseable URLs
      }
      this.failedRequests.push({
        method: res.request().method(),
        status,
        url: resUrl.slice(0, 220),
      });
      if (this.failedRequests.length > 40) this.failedRequests.shift();
    });

    this.page = page;
    return page;
  }

  private async captureScreenshot(
    page: import("playwright-core").Page,
    fullPage: boolean,
  ): Promise<ImageAttachment | undefined> {
    try {
      const buf = await page.screenshot({ type: "jpeg", quality: 78, fullPage });
      if (buf.length > 0 && buf.length <= 1_500_000) {
        return {
          path: `headless-browser-${Date.now()}.jpg`,
          mimeType: "image/jpeg",
          dataUrl: `data:image/jpeg;base64,${buf.toString("base64")}`,
        };
      }
    } catch {
      // best-effort visual capture
    }
    return undefined;
  }

  private formatDiagnostics(): string[] {
    const out: string[] = [];
    if (this.pageErrors.length > 0) {
      out.push(`- Uncaught page errors (${this.pageErrors.length}): ${this.pageErrors.slice(-4).join(" | ")}`);
    }
    if (this.consoleErrors.length > 0) {
      out.push(`- Console errors (${this.consoleErrors.length}): ${this.consoleErrors.slice(-4).join(" | ")}`);
    }
    if (this.failedRequests.length > 0) {
      out.push(
        `- Failed HTTP responses (${this.failedRequests.length}): ` +
          this.failedRequests
            .slice(-5)
            .map((r) => `${r.method} ${r.status} ${r.url}`)
            .join(" | "),
      );
    }
    return out;
  }

  async dispose(): Promise<void> {
    const b = this.browser;
    this.browser = null;
    this.page = null;
    this.consoleErrors = [];
    this.pageErrors = [];
    this.failedRequests = [];
    if (b) {
      await b.close().catch(() => {});
    }
  }

  createTools(options?: { deferred?: boolean }): ToolDefinition<any>[] {
    const deferred = options?.deferred ?? true;

    const openTool: ToolDefinition<{ url: string; timeout_ms?: number }> = {
      name: "web_browser_open",
      description:
        "Open a local loopback URL (http://127.0.0.1:<port>) in a stateful headless Chromium session for multi-step interactive UI evaluation (zero visible popups).",
      readOnly: true,
      deferred,
      riskLevel: "safe",
      schema: z.object({
        url: z.string().min(1),
        timeout_ms: z.number().int().min(2000).max(45000).optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          url: { type: "string", description: "Loopback URL such as http://127.0.0.1:3000/" },
          timeout_ms: { type: "integer", description: "Navigation timeout in ms (default 15000)" },
        },
        required: ["url"],
      },
      execute: async (args) => {
        const parsed = assertLoopbackSmokeUrl(args.url);
        const page = await this.ensurePage();
        this.consoleErrors = [];
        this.pageErrors = [];
        this.failedRequests = [];
        const res = await page.goto(parsed.toString(), {
          waitUntil: "domcontentloaded",
          timeout: args.timeout_ms ?? 15_000,
        });
        await page.waitForTimeout(300);
        const title = await page.title().catch(() => "");
        const status = res?.status() ?? null;
        const diag = this.formatDiagnostics();
        const hasErr = (status !== null && status >= 400) || diag.length > 0;
        return {
          output: [
            `Opened ${page.url()} (HTTP ${status ?? "n/a"}, title: "${title}")`,
            ...diag,
          ].join("\n"),
          isError: hasErr,
        };
      },
    };

    const snapshotTool: ToolDefinition<{ screenshot?: boolean; full_page?: boolean }> = {
      name: "web_browser_snapshot",
      description:
        "Inspect the active headless browser page: returns visible text summary, interactive controls with CSS selectors, layout overflow check, console/HTTP errors, and (by default) a full-page screenshot for multimodal visual critique.",
      readOnly: true,
      deferred,
      riskLevel: "safe",
      schema: z.object({
        screenshot: z.boolean().optional(),
        full_page: z.boolean().optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          screenshot: { type: "boolean", description: "Attach screenshot image for visual inspection (default true)" },
          full_page: { type: "boolean", description: "Capture full scrollable page (default true)" },
        },
      },
      execute: async (args) => {
        if (!this.page || this.page.isClosed()) {
          return { output: "No active headless browser page. Call web_browser_open(url) first.", isError: true };
        }
        const page = this.page;
        const title = await page.title().catch(() => "");
        const url = page.url();
        const snap = await page.evaluate(() => {
          const text = (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 2800);
          const overflow = Math.max(
            0,
            Math.round(document.documentElement.scrollWidth - document.documentElement.clientWidth),
          );
          const els = Array.from(
            document.querySelectorAll('a, button, input, textarea, select, [role="button"], [role="tab"]'),
          ).slice(0, 45);
          const esc = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
          const controls = els.map((el) => {
            const tag = el.tagName.toLowerCase();
            let sel = tag;
            if (el.id) sel = `#${CSS.escape(el.id)}`;
            else if (el.getAttribute("data-tab")) sel = `[data-tab="${esc(el.getAttribute("data-tab")!)}"]`;
            else if (el.getAttribute("name")) sel = `${tag}[name="${esc(el.getAttribute("name")!)}"]`;
            else if (el.getAttribute("aria-label")) sel = `${tag}[aria-label="${esc(el.getAttribute("aria-label")!)}"]`;
            else if (el.getAttribute("placeholder")) sel = `${tag}[placeholder="${esc(el.getAttribute("placeholder")!)}"]`;
            const label =
              (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 50) ||
              el.getAttribute("aria-label") ||
              el.getAttribute("placeholder") ||
              "";
            const disabled = (el as HTMLButtonElement).disabled ? " [disabled]" : "";
            return `  - ${sel}: "${label}"${disabled}`;
          });
          return { text, overflow, controls };
        });

        const img = (args.screenshot ?? true) ? await this.captureScreenshot(page, args.full_page ?? true) : undefined;
        const diag = this.formatDiagnostics();
        const lines = [
          `URL: ${url} | Title: "${title}" | horizontalOverflowPx: ${snap.overflow}`,
          ...diag,
          `Interactive controls (${snap.controls.length}):`,
          ...snap.controls,
          `Visible text excerpt:\n${snap.text}`,
        ];
        return {
          output: lines.join("\n"),
          isError: diag.length > 0,
          ...(img ? { images: [img] } : {}),
        };
      },
    };

    const actTool: ToolDefinition<{ steps: HeadlessActStep[]; screenshot?: boolean; full_page?: boolean }> = {
      name: "web_browser_act",
      description:
        "Execute 1-8 interactive user steps (click, fill, select, press, wait) on the active headless browser page, report any resulting console/page/HTTP errors, and optionally return a fresh screenshot.",
      readOnly: true,
      deferred,
      riskLevel: "safe",
      schema: z.object({
        steps: z
          .array(
            z.object({
              action: z.enum(["click", "fill", "select", "press", "wait"]),
              selector: z.string().min(1).optional(),
              value: z.string().optional(),
              key: z.string().min(1).optional(),
              ms: z.number().int().min(50).max(5000).optional(),
            }),
          )
          .min(1)
          .max(8),
        screenshot: z.boolean().optional(),
        full_page: z.boolean().optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          steps: {
            type: "array",
            description: "1-8 flat interaction steps to perform sequentially",
            items: {
              type: "object",
              properties: {
                action: { type: "string", enum: ["click", "fill", "select", "press", "wait"] },
                selector: { type: "string", description: "CSS selector (required for click/fill/select/press)" },
                value: { type: "string", description: "Text or option value (for fill/select)" },
                key: { type: "string", description: "Key name (for press, e.g. 'Enter', 'Escape')" },
                ms: { type: "integer", description: "Wait duration in ms (50-5000, for wait)" },
              },
              required: ["action"],
            },
          },
          screenshot: { type: "boolean", description: "Attach updated screenshot after actions (default true)" },
          full_page: { type: "boolean", description: "Capture full scrollable page (default true)" },
        },
        required: ["steps"],
      },
      execute: async (args) => {
        if (!this.page || this.page.isClosed()) {
          return { output: "No active headless browser page. Call web_browser_open(url) first.", isError: true };
        }
        const page = this.page;
        const doneLog: string[] = [];
        for (const step of args.steps) {
          if (step.action === "wait") {
            await page.waitForTimeout(step.ms ?? 300);
            doneLog.push(`wait(${step.ms ?? 300}ms)`);
            continue;
          }
          if (!step.selector) {
            return { output: `Action "${step.action}" requires a CSS selector.`, isError: true };
          }
          const loc = page.locator(step.selector).first();
          if (step.action === "click") {
            await loc.click({ timeout: 5_000 });
            doneLog.push(`click(${step.selector})`);
          } else if (step.action === "fill") {
            await loc.fill(step.value ?? "", { timeout: 5_000 });
            doneLog.push(`fill(${step.selector})`);
          } else if (step.action === "select") {
            await loc.selectOption(step.value ?? "", { timeout: 5_000 });
            doneLog.push(`select(${step.selector})`);
          } else if (step.action === "press") {
            await loc.press(step.key ?? "Enter", { timeout: 5_000 });
            doneLog.push(`press(${step.selector}, ${step.key ?? "Enter"})`);
          }
          await page.waitForTimeout(180);
        }
        const img = (args.screenshot ?? true) ? await this.captureScreenshot(page, args.full_page ?? true) : undefined;
        const diag = this.formatDiagnostics();
        return {
          output: [`Executed: ${doneLog.join(" -> ")}`, `Current URL: ${page.url()}`, ...diag].join("\n"),
          isError: diag.length > 0,
          ...(img ? { images: [img] } : {}),
        };
      },
    };

    const closeTool: ToolDefinition<Record<string, never>> = {
      name: "web_browser_close",
      description: "Close the active headless browser session and release Chromium resources.",
      readOnly: true,
      deferred,
      riskLevel: "safe",
      schema: z.object({}),
      jsonSchema: { type: "object", properties: {} },
      execute: async () => {
        await this.dispose();
        return { output: "Headless browser session closed." };
      },
    };

    return [openTool, snapshotTool, actTool, closeTool];
  }
}
