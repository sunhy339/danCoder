import { z } from "zod";
import type { ImageAttachment, ToolDefinition } from "../contracts/types.js";
import { assertLoopbackSmokeUrl } from "./webSmokeVerifier.js";

export type HeadlessActStep = {
  action: "click" | "fill" | "select" | "press" | "wait";
  ref?: string;
  selector?: string;
  value?: string;
  key?: string;
  ms?: number;
};

/**
 * Resolves a snapshot `@eN` / `eN` reference or raw selector into a Playwright selector string.
 */
export function resolveHeadlessTargetSelector(target?: string): string | null {
  const raw = (target || "").trim();
  if (!raw) return null;
  const refMatch = /^@?(e\d+)$/i.exec(raw);
  if (refMatch) {
    return `[data-dc-ref="${refMatch[1]!.toLowerCase()}"]`;
  }
  return raw;
}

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
        "Inspect the active headless browser page: returns visible text summary, visible interactive controls AND clickable cards/rows tagged with stable @eN refs (pass ref='@eN' to web_browser_act), layout overflow check, console/HTTP errors, and (by default) a full-page screenshot for multimodal visual critique.",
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
          for (const prev of Array.from(document.querySelectorAll("[data-dc-ref]"))) {
            prev.removeAttribute("data-dc-ref");
          }
          const isVisible = (el: Element): boolean => {
            const style = window.getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 1 && rect.height > 1;
          };
          const nativeSelector =
            'a, button, input, textarea, select, [role="button"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"]';
          const seen = new Set<Element>();
          const picked: Array<{ el: Element; kind: string }> = [];
          for (const el of Array.from(document.querySelectorAll(nativeSelector))) {
            if (picked.length >= 60) break;
            if (!isVisible(el) || seen.has(el)) continue;
            seen.add(el);
            picked.push({ el, kind: el.getAttribute("role") || el.tagName.toLowerCase() });
          }
          const clickableSelector = '[onclick], [tabindex="0"], [data-testid], article, tr, li, div';
          for (const el of Array.from(document.querySelectorAll(clickableSelector))) {
            if (picked.length >= 65) break;
            if (seen.has(el) || !isVisible(el)) continue;
            if (el.closest(nativeSelector)) continue;
            const style = window.getComputedStyle(el);
            const hasClickAttr = el.hasAttribute("onclick") || el.getAttribute("tabindex") === "0";
            if (!hasClickAttr && style.cursor !== "pointer") continue;
            // Skip large layout wrappers that merely inherit cursor:pointer
            const rect = el.getBoundingClientRect();
            if (rect.width > window.innerWidth * 0.92 && rect.height > window.innerHeight * 0.65) continue;
            const labelText = (el.textContent || "").replace(/\s+/g, " ").trim();
            if (!labelText) continue;
            seen.add(el);
            picked.push({ el, kind: el.tagName.toLowerCase() === "tr" ? "row" : "clickable" });
          }
          const controls = picked.map(({ el, kind }, i) => {
            const ref = `e${i + 1}`;
            el.setAttribute("data-dc-ref", ref);
            const tag = el.tagName.toLowerCase();
            const rawVal =
              tag === "input" || tag === "textarea" || tag === "select"
                ? (el as HTMLInputElement).value
                : "";
            const label =
              (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60) ||
              el.getAttribute("aria-label") ||
              el.getAttribute("placeholder") ||
              el.getAttribute("name") ||
              "";
            const placeholder = el.getAttribute("placeholder");
            const valHint = rawVal ? ` value="${rawVal.slice(0, 30)}"` : "";
            const phHint = !label && placeholder ? ` placeholder="${placeholder.slice(0, 30)}"` : "";
            const disabled = (el as HTMLButtonElement).disabled ? " [disabled]" : "";
            return `  - @${ref} [${kind}] "${label}"${valHint}${phHint}${disabled}`;
          });
          return { text, overflow, controls };
        });

        const img = (args.screenshot ?? true) ? await this.captureScreenshot(page, args.full_page ?? true) : undefined;
        const diag = this.formatDiagnostics();
        const lines = [
          `URL: ${url} | Title: "${title}" | horizontalOverflowPx: ${snap.overflow}`,
          ...diag,
          `Interactive elements (${snap.controls.length}, pass ref="@eN" to web_browser_act):`,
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
        "Execute 1-8 interactive user steps (click, fill, select, press, wait) on the active headless browser page using @eN refs from the latest web_browser_snapshot (or CSS/Playwright selectors), report any console/page/HTTP errors, and optionally return a fresh screenshot.",
      readOnly: true,
      deferred,
      riskLevel: "safe",
      schema: z.object({
        steps: z
          .array(
            z.object({
              action: z.enum(["click", "fill", "select", "press", "wait"]),
              ref: z.string().min(1).optional(),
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
                ref: { type: "string", description: "Preferred @eN ref from the latest web_browser_snapshot (e.g. '@e12')" },
                selector: { type: "string", description: "CSS/Playwright selector or @eN ref (fallback when ref is omitted)" },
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
        for (let idx = 0; idx < args.steps.length; idx++) {
          const step = args.steps[idx]!;
          if (step.action === "wait") {
            await page.waitForTimeout(step.ms ?? 300);
            doneLog.push(`wait(${step.ms ?? 300}ms)`);
            continue;
          }
          const rawTarget = step.ref || step.selector;
          const resolved = resolveHeadlessTargetSelector(rawTarget);
          if (!resolved) {
            return { output: `Action "${step.action}" requires ref (e.g. "@e12") or selector.`, isError: true };
          }
          const loc = page.locator(resolved).first();
          try {
            if (resolved.startsWith('[data-dc-ref="') && (await loc.count()) === 0) {
              throw new Error(`Ref ${rawTarget} is not present in the current DOM (stale or detached).`);
            }
            await loc.scrollIntoViewIfNeeded({ timeout: 3_000 }).catch(() => {});
            if (step.action === "click") {
              await loc.click({ timeout: 8_000 });
              doneLog.push(`click(${rawTarget})`);
            } else if (step.action === "fill") {
              await loc.fill(step.value ?? "", { timeout: 8_000 });
              doneLog.push(`fill(${rawTarget})`);
            } else if (step.action === "select") {
              await loc.selectOption(step.value ?? "", { timeout: 8_000 });
              doneLog.push(`select(${rawTarget})`);
            } else if (step.action === "press") {
              await loc.press(step.key ?? "Enter", { timeout: 8_000 });
              doneLog.push(`press(${rawTarget}, ${step.key ?? "Enter"})`);
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message.split("\n")[0] : String(err);
            const img = (args.screenshot ?? true) ? await this.captureScreenshot(page, args.full_page ?? true) : undefined;
            const diag = this.formatDiagnostics();
            return {
              output: [
                doneLog.length > 0 ? `Completed before error: ${doneLog.join(" -> ")}` : "Completed before error: (none)",
                `Step ${idx + 1} failed (${step.action} ${rawTarget}): ${msg}`,
                "Hint: Take a fresh web_browser_snapshot() to obtain current @eN refs after DOM updates.",
                ...diag,
              ].join("\n"),
              isError: true,
              ...(img ? { images: [img] } : {}),
            };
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
