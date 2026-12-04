import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import type { ToolPipeline } from "./toolPipeline.js";

export type BrowserChannel = "msedge" | "chrome";

export interface BrowserConfigOptions {
  channel?: BrowserChannel;
  headless?: boolean;
  cdpUrl?: string;
}

export interface DetectedBrowsers {
  chrome: boolean;
  edge: boolean;
}

export interface BrowserStatus {
  enabled: boolean;
  connected: boolean;
  headless: boolean;
  channel: BrowserChannel;
  cdpUrl: string;
  currentUrl: string | null;
  detectedBrowsers: DetectedBrowsers;
}

export const BROWSER_TOOL_NAMES = [
  "browser_open",
  "browser_snapshot",
  "browser_click",
  "browser_type",
  "browser_screenshot",
] as const;

export function detectSystemBrowsers(): DetectedBrowsers {
  const edgePaths: string[] = [];
  const chromePaths: string[] = [];

  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? "";
    edgePaths.push(
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    );
    chromePaths.push(
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    );
    if (localAppData) {
      chromePaths.push(path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"));
      edgePaths.push(path.join(localAppData, "Microsoft", "Edge", "Application", "msedge.exe"));
    }
  } else if (process.platform === "darwin") {
    edgePaths.push("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge");
    chromePaths.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  } else {
    edgePaths.push("/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable");
    chromePaths.push(
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
    );
  }

  return {
    chrome: chromePaths.some((p) => fs.existsSync(p)),
    edge: edgePaths.some((p) => fs.existsSync(p)),
  };
}

/**
 * Node: browser_cdp_automation
 * Opt-in Playwright browser automation controller.
 * Disabled by default with ZERO tool schemas registered in ToolPipeline (zero token overhead).
 */
export class BrowserController {
  private enabled = false;
  private toolsRegistered = false;
  private headless = false;
  private channel: BrowserChannel;
  private cdpUrl = "";
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private isCdpConnection = false;

  constructor(
    private readonly toolPipeline: ToolPipeline,
    private readonly workspaceRoot: string,
  ) {
    const detected = detectSystemBrowsers();
    this.channel = detected.edge ? "msedge" : "chrome";
  }

  async setEnabled(enabled: boolean, options?: BrowserConfigOptions): Promise<BrowserStatus> {
    const prevChannel = this.channel;
    const prevHeadless = this.headless;
    const prevCdpUrl = this.cdpUrl;

    if (options?.channel === "msedge" || options?.channel === "chrome") {
      this.channel = options.channel;
    }
    if (typeof options?.headless === "boolean") {
      this.headless = options.headless;
    }
    if (typeof options?.cdpUrl === "string") {
      this.cdpUrl = options.cdpUrl.trim();
    }

    const launchOptsChanged =
      prevChannel !== this.channel || prevHeadless !== this.headless || prevCdpUrl !== this.cdpUrl;

    if (launchOptsChanged && this.browser) {
      await this.closeBrowser();
    }

    this.enabled = enabled;

    if (enabled) {
      if (!this.toolsRegistered) {
        this.toolPipeline.registerTools(this.createTools());
        this.toolsRegistered = true;
      }
    } else {
      if (this.toolsRegistered) {
        for (const name of BROWSER_TOOL_NAMES) {
          this.toolPipeline.unregisterTool(name);
        }
        this.toolsRegistered = false;
      }
      await this.closeBrowser();
    }

    return this.getStatus();
  }

  async updateConfig(
    options: BrowserConfigOptions & { enabled?: boolean },
  ): Promise<BrowserStatus> {
    const nextEnabled = typeof options.enabled === "boolean" ? options.enabled : this.enabled;
    return this.setEnabled(nextEnabled, options);
  }

  getStatus(): BrowserStatus {
    let currentUrl: string | null = null;
    try {
      if (this.page && !this.page.isClosed()) {
        currentUrl = this.page.url();
      }
    } catch {
      currentUrl = null;
    }

    return {
      enabled: this.enabled,
      connected: Boolean(this.browser && this.browser.isConnected()),
      headless: this.headless,
      channel: this.channel,
      cdpUrl: this.cdpUrl,
      currentUrl,
      detectedBrowsers: detectSystemBrowsers(),
    };
  }

  private async ensurePage(): Promise<Page> {
    if (this.page && !this.page.isClosed() && this.browser?.isConnected()) {
      return this.page;
    }

    await this.closeBrowser();

    if (this.cdpUrl) {
      const browser = await chromium.connectOverCDP(this.cdpUrl);
      this.browser = browser;
      this.isCdpConnection = true;
      const existingContexts = browser.contexts();
      const ctx = existingContexts[0] ?? (await browser.newContext());
      this.context = ctx;
      const existingPages = ctx.pages();
      this.page = existingPages[0] ?? (await ctx.newPage());
      return this.page;
    }

    const fallbackChannel: BrowserChannel = this.channel === "msedge" ? "chrome" : "msedge";
    let browser: Browser;
    try {
      browser = await chromium.launch({
        channel: this.channel,
        headless: this.headless,
      });
    } catch {
      browser = await chromium.launch({
        channel: fallbackChannel,
        headless: this.headless,
      });
      this.channel = fallbackChannel;
    }

    this.browser = browser;
    this.isCdpConnection = false;
    this.context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    this.page = await this.context.newPage();
    return this.page;
  }

  async closeBrowser(): Promise<void> {
    const b = this.browser;
    const ctx = this.context;
    const pg = this.page;
    const wasCdp = this.isCdpConnection;

    this.browser = null;
    this.context = null;
    this.page = null;
    this.isCdpConnection = false;

    if (!wasCdp) {
      try {
        if (pg && !pg.isClosed()) await pg.close();
      } catch {
        // ignore
      }
      try {
        if (ctx) await ctx.close();
      } catch {
        // ignore
      }
    }
    try {
      if (b) await b.close();
    } catch {
      // ignore
    }
  }

  async dispose(): Promise<void> {
    await this.setEnabled(false);
  }

  private createTools(): ToolDefinition<any>[] {
    const browserOpen: ToolDefinition<{ url: string }> = {
      name: "browser_open",
      description: "Open or navigate the active browser page to a URL and return the page title and final URL.",
      readOnly: false,
      riskLevel: "moderate",
      schema: z.object({
        url: z.string().min(1),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          url: { type: "string", description: "Target URL to open (e.g. https://example.com or http://localhost:3000)" },
        },
        required: ["url"],
      },
      execute: async (args) => {
        const page = await this.ensurePage();
        await page.goto(args.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
        const title = await page.title();
        return {
          output: `Opened: ${page.url()}\nTitle: ${title || "(untitled)"}`,
        };
      },
    };

    const browserSnapshot: ToolDefinition<Record<string, never>> = {
      name: "browser_snapshot",
      description:
        "Inspect the active browser page: returns title, URL, visible text summary, and interactive elements with CSS selectors.",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({}),
      jsonSchema: {
        type: "object",
        properties: {},
      },
      execute: async () => {
        const page = await this.ensurePage();
        const title = await page.title();
        const url = page.url();
        const snap = await page.evaluate(() => {
          const text = (document.body?.innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 3500);
          const els = Array.from(
            document.querySelectorAll('a, button, input, textarea, select, [role="button"], [role="link"]'),
          ).slice(0, 40);
          const interactive = els.map((el) => {
            const tag = el.tagName.toLowerCase();
            let selector = tag;
            if (el.id) {
              selector = `#${CSS.escape(el.id)}`;
            } else if (el.getAttribute("name")) {
              selector = `${tag}[name="${el.getAttribute("name")}"]`;
            } else if (el.getAttribute("aria-label")) {
              selector = `${tag}[aria-label="${el.getAttribute("aria-label")}"]`;
            } else if (el.getAttribute("placeholder")) {
              selector = `${tag}[placeholder="${el.getAttribute("placeholder")}"]`;
            } else if (el.getAttribute("href")) {
              selector = `a[href="${el.getAttribute("href")}"]`;
            }
            const label =
              (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60) ||
              el.getAttribute("aria-label") ||
              el.getAttribute("placeholder") ||
              "";
            return `${selector} :: ${label || tag}`;
          });
          return { text, interactive };
        });

        const lines = [
          `URL: ${url}`,
          `Title: ${title || "(untitled)"}`,
          "",
          "Interactive elements:",
          ...(snap.interactive.length > 0 ? snap.interactive.map((x) => `- ${x}`) : ["(none detected)"]),
          "",
          "Visible text summary:",
          snap.text || "(empty)",
        ];
        return { output: lines.join("\n") };
      },
    };

    const browserClick: ToolDefinition<{ selector: string }> = {
      name: "browser_click",
      description: "Click an element on the active browser page using a CSS selector with smart auto-wait.",
      readOnly: false,
      riskLevel: "moderate",
      schema: z.object({
        selector: z.string().min(1),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          selector: { type: "string", description: "CSS selector of the element to click" },
        },
        required: ["selector"],
      },
      execute: async (args) => {
        const page = await this.ensurePage();
        await page.locator(args.selector).first().click({ timeout: 10_000 });
        const title = await page.title();
        return {
          output: `Clicked "${args.selector}". Current URL: ${page.url()} | Title: ${title || "(untitled)"}`,
        };
      },
    };

    const browserType: ToolDefinition<{ selector: string; text: string; submit?: boolean }> = {
      name: "browser_type",
      description: "Fill text into an input or textarea element on the active browser page, optionally submitting with Enter.",
      readOnly: false,
      riskLevel: "moderate",
      schema: z.object({
        selector: z.string().min(1),
        text: z.string(),
        submit: z.boolean().optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          selector: { type: "string", description: "CSS selector of the input/textarea" },
          text: { type: "string", description: "Text to fill into the element" },
          submit: { type: "boolean", description: "Press Enter after typing (optional)" },
        },
        required: ["selector", "text"],
      },
      execute: async (args) => {
        const page = await this.ensurePage();
        const loc = page.locator(args.selector).first();
        await loc.fill(args.text, { timeout: 10_000 });
        if (args.submit) {
          await loc.press("Enter");
        }
        return {
          output: `Typed into "${args.selector}"${args.submit ? " and pressed Enter" : ""}. Current URL: ${page.url()}`,
        };
      },
    };

    const browserScreenshot: ToolDefinition<{ fullPage?: boolean }> = {
      name: "browser_screenshot",
      description: "Capture a PNG screenshot of the active browser page into .dancoder/browser-shots/ and return the saved file path.",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        fullPage: z.boolean().optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          fullPage: { type: "boolean", description: "Capture full scrollable page (default false)" },
        },
      },
      execute: async (args) => {
        const page = await this.ensurePage();
        const shotsDir = path.join(this.workspaceRoot, ".dancoder", "browser-shots");
        fs.mkdirSync(shotsDir, { recursive: true });
        const filename = `shot-${Date.now()}.png`;
        const absPath = path.join(shotsDir, filename);
        await page.screenshot({ path: absPath, fullPage: Boolean(args.fullPage) });
        const relPath = path.relative(this.workspaceRoot, absPath).replace(/\\/g, "/");
        return {
          output: `Saved screenshot: ${relPath} (${absPath})`,
        };
      },
    };

    return [browserOpen, browserSnapshot, browserClick, browserType, browserScreenshot];
  }
}
