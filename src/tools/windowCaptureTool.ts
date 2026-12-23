import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import { WIN32_CAPTURE_CSHARP } from "./win32CaptureCSharp.js";

const execFileAsync = promisify(execFile);

export interface DesktopWindowInfo {
  pid: number;
  processName: string;
  title: string;
  width: number;
  height: number;
  minimized: boolean;
}

export interface CaptureWindowResultMeta {
  ok: boolean;
  error?: string;
  pid?: number;
  processName?: string;
  title?: string;
  originalWidth?: number;
  originalHeight?: number;
  savedWidth?: number;
  savedHeight?: number;
  method?: "print_window" | "screen_region_fallback";
  mimeType?: "image/png" | "image/jpeg";
  savedPath?: string;
}

export function sanitizeScreenshotFilename(raw?: string, defaultPrefix = "window"): string {
  const base =
    typeof raw === "string" && raw.trim()
      ? path.basename(raw.trim()).replace(/[^a-zA-Z0-9._-]/g, "_")
      : `${defaultPrefix}-${Date.now()}.png`;
  return base.replace(/(?<!\.(png|jpe?g))$/i, ".png");
}

function escapePsSingleQuoted(value: string): string {
  return value.replace(/'/g, "''");
}

async function runPowerShell(script: string, timeoutMs = 15_000, signal?: AbortSignal): Promise<string> {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const { stdout, stderr } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
    { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, signal },
  );
  if (stderr && !stdout) throw new Error(stderr.trim());
  return stdout.trim();
}

/**
 * Shared Win32 C# 5 helper (compatible with Windows PowerShell 5.1 .NET Framework 4.x).
 * Uses DPI-aware EnumWindows + DwmGetWindowAttribute + PrintWindow(PW_RENDERFULLCONTENT)
 * with automatic screen-region fallback when hardware swapchains return a solid black frame.
 */
export function parseCaptureOutputLine(line: string): CaptureWindowResultMeta {
  const trimmed = line.trim();
  if (trimmed.startsWith("ERR|")) {
    return { ok: false, error: trimmed.slice(4) || "Window capture failed." };
  }
  if (!trimmed.startsWith("OK|")) {
    return { ok: false, error: trimmed || "Unexpected empty response from window capture helper." };
  }
  const parts = trimmed.split("|");
  if (parts.length < 11) {
    return { ok: false, error: `Malformed capture output: ${trimmed}` };
  }
  const savedPath = parts.slice(10).join("|");
  return {
    ok: true,
    pid: Number(parts[1]),
    processName: parts[2],
    title: parts[3],
    originalWidth: Number(parts[4]),
    originalHeight: Number(parts[5]),
    savedWidth: Number(parts[6]),
    savedHeight: Number(parts[7]),
    method: parts[8] === "screen_region_fallback" ? "screen_region_fallback" : "print_window",
    mimeType: parts[9] === "image/jpeg" ? "image/jpeg" : "image/png",
    savedPath,
  };
}

export function buildListWindowsScript(filter?: string): string {
  const escapedFilter = escapePsSingleQuoted(filter ?? "");
  return `
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
${WIN32_CAPTURE_CSHARP}
'@
$list = [DanWindowCapture]::ListWindows('${escapedFilter}') | ForEach-Object {
  [PSCustomObject]@{
    pid = $_.pid
    processName = $_.processName
    title = $_.title
    width = $_.width
    height = $_.height
    minimized = $_.minimized
  }
}
if ($null -eq $list) { Write-Output "[]" } else { @($list) | ConvertTo-Json -Compress }
`;
}

export function buildCaptureWindowScript(params: {
  pid?: number;
  processName?: string;
  title?: string;
  maxWidth: number;
  outPngPath: string;
}): string {
  const pid = typeof params.pid === "number" && Number.isFinite(params.pid) ? Math.trunc(params.pid) : 0;
  const proc = escapePsSingleQuoted(params.processName ?? "");
  const title = escapePsSingleQuoted(params.title ?? "");
  const outPath = escapePsSingleQuoted(params.outPngPath);
  return `
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
${WIN32_CAPTURE_CSHARP}
'@
$res = [DanWindowCapture]::CaptureWindowToFile(${pid}, '${proc}', '${title}', ${params.maxWidth}, '${outPath}')
Write-Output $res
`;
}

/**
 * Safe, read-only native desktop window inspection & screenshot tools.
 * Deferred by default (0 static prompt token overhead) and discoverable via `tool_search`
 * whenever the agent builds or visually verifies desktop / game GUI apps (Godot, Electron, Qt, PyGame, etc.).
 */
export function createWindowCaptureTools(): ToolDefinition[] {
  const listWindowsTool: ToolDefinition<{ filter?: string }> = {
    name: "list_windows",
    description:
      "Read-only: list currently open visible desktop application windows (pid, processName, title, width, height, minimized) so you can locate a running GUI app (Godot, Electron, Qt, PyGame, etc.) for visual self-check with capture_window.",
    readOnly: true,
    riskLevel: "safe",
    deferred: true,
    schema: z.object({
      filter: z.string().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        filter: {
          type: "string",
          description: "Optional case-insensitive substring filter matching processName or window title (e.g. 'godot', 'electron')",
        },
      },
    },
    async execute(args, ctx) {
      if (process.platform !== "win32") {
        return {
          output: "list_windows is currently supported on Windows only.",
          isError: true,
        };
      }
      const script = buildListWindowsScript(args.filter);
      const out = await runPowerShell(script, 12_000, ctx.abortSignal);
      if (!out || out === "[]") {
        return {
          output: args.filter
            ? `No visible desktop windows matched filter "${args.filter}".`
            : "No visible desktop windows found.",
        };
      }
      try {
        const parsed = JSON.parse(out) as DesktopWindowInfo | DesktopWindowInfo[];
        const arr = Array.isArray(parsed) ? parsed : [parsed];
        const lines = arr.map(
          (w) =>
            `[PID ${w.pid}] ${w.processName} — "${w.title}" (${w.width}x${w.height}${w.minimized ? ", minimized" : ""})`,
        );
        return { output: `Visible windows (${arr.length}):\n${lines.join("\n")}` };
      } catch {
        return { output: out };
      }
    },
  };

  const captureWindowTool: ToolDefinition<{
    pid?: number;
    process_name?: string;
    title?: string;
    wait_ms?: number;
    max_width?: number;
    filename?: string;
  }> = {
    name: "capture_window",
    description:
      "Read-only visual self-check: capture a screenshot of a specific running desktop/game GUI window (Godot, Electron, Qt, PyGame, etc.) by pid, process_name, or title substring without moving the user's mouse or stealing focus. Auto-downscales and attaches the image directly to your multimodal vision context so you can inspect layout, text overlap, contrast, and rendering defects.",
    readOnly: true,
    riskLevel: "safe",
    deferred: true,
    schema: z
      .object({
        pid: z.number().int().positive().optional(),
        process_name: z.string().min(1).optional(),
        title: z.string().min(1).optional(),
        wait_ms: z.number().int().min(0).max(10_000).optional(),
        max_width: z.number().int().min(320).max(1920).optional(),
        filename: z.string().optional(),
      })
      .refine((v) => v.pid !== undefined || Boolean(v.process_name) || Boolean(v.title), {
        message: "Provide at least one selector: pid, process_name, or title.",
      }),
    jsonSchema: {
      type: "object",
      properties: {
        pid: { type: "number", description: "Target process ID (from list_windows or start_background_task)" },
        process_name: {
          type: "string",
          description: "Case-insensitive process name substring, e.g. 'godot', 'electron', 'python'",
        },
        title: {
          type: "string",
          description: "Case-insensitive window title substring, e.g. 'CardGame', 'Ashen Hearth'",
        },
        wait_ms: {
          type: "number",
          description: "Optional milliseconds to wait before capturing (0-10000, useful right after launching a GUI app)",
        },
        max_width: {
          type: "number",
          description: "Max output image width in pixels (320-1920, default 1280) to keep vision payload crisp and compact",
        },
        filename: {
          type: "string",
          description: "Optional filename inside .dancoder/screenshots/ (e.g. 'battle-ui.png')",
        },
      },
    },
    async execute(args, ctx) {
      if (process.platform !== "win32") {
        return {
          output: "capture_window is currently supported on Windows only.",
          isError: true,
        };
      }
      if (args.wait_ms && args.wait_ms > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, args.wait_ms);
          if (ctx.abortSignal) {
            ctx.abortSignal.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true },
            );
          }
        });
        if (ctx.abortSignal?.aborted) {
          return { output: "Window capture cancelled.", isError: true };
        }
      }

      const dir = path.join(ctx.workspaceRoot, ".dancoder", "screenshots");
      fs.mkdirSync(dir, { recursive: true });
      const safeName = sanitizeScreenshotFilename(args.filename, "window");
      const outAbs = path.join(dir, safeName);
      const maxWidth = args.max_width ?? 1280;

      const script = buildCaptureWindowScript({
        pid: args.pid,
        processName: args.process_name,
        title: args.title,
        maxWidth,
        outPngPath: outAbs,
      });

      const rawOut = await runPowerShell(script, 15_000, ctx.abortSignal);
      const meta = parseCaptureOutputLine(rawOut);
      if (!meta.ok || !meta.savedPath) {
        return {
          output: `capture_window failed: ${meta.error || "Unknown error"}. Tip: call list_windows first to inspect active window titles and PIDs.`,
          isError: true,
        };
      }

      const rel = path.relative(ctx.workspaceRoot, meta.savedPath).replace(/\\/g, "/");
      let images: Array<{ path: string; mimeType: string; dataUrl: string }> | undefined;
      try {
        const stat = fs.statSync(meta.savedPath);
        if (stat.size > 0 && stat.size <= 2 * 1024 * 1024) {
          const b64 = fs.readFileSync(meta.savedPath).toString("base64");
          const mime = meta.mimeType ?? "image/png";
          images = [{ path: rel, mimeType: mime, dataUrl: `data:${mime};base64,${b64}` }];
        }
      } catch {
        // best-effort multimodal attachment
      }

      const dimText =
        meta.originalWidth !== meta.savedWidth || meta.originalHeight !== meta.savedHeight
          ? `${meta.originalWidth}x${meta.originalHeight} -> ${meta.savedWidth}x${meta.savedHeight}`
          : `${meta.savedWidth}x${meta.savedHeight}`;

      return {
        output:
          `Captured window "${meta.title}" (PID ${meta.pid}, ${meta.processName}, ${dimText}, method=${meta.method}) to ${rel}\n` +
          `Preview: ![Window Capture](${rel})\n` +
          `Inspect the attached image carefully for layout overlap, clipped text, alignment, contrast, or missing assets.`,
        images,
      };
    },
  };

  return [listWindowsTool, captureWindowTool];
}
