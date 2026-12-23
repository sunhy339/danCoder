import fs from "node:fs";
import path from "node:path";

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
  "browser_console",
  "browser_network",
  "browser_eval",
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

export function validateBrowserNavigationUrl(rawUrl: string): { ok: true; url: string } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: `Invalid URL: "${rawUrl}"` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      error: `Blocked unsafe URL scheme "${parsed.protocol}". Only http:// and https:// URLs are allowed.`,
    };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "169.254.169.254" ||
    host === "metadata.google.internal" ||
    host === "fd00:ec2::254" ||
    host.startsWith("169.254.")
  ) {
    return { ok: false, error: `Blocked cloud metadata / link-local endpoint: "${host}".` };
  }
  return { ok: true, url: parsed.toString() };
}

/**
 * Node: browser_cdp_automation
 * Opt-in Playwright browser automation controller.
 * Disabled by default with ZERO tool schemas registered in ToolPipeline (zero token overhead).
 */
