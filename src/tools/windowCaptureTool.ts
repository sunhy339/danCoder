import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";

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
const WIN32_CAPTURE_CSHARP = `
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public class DanWindowInfo {
  public int pid;
  public string processName;
  public string title;
  public int width;
  public int height;
  public bool minimized;
  public IntPtr hwnd;
  public int left;
  public int top;
}

public class DanWindowCapture {
  private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  [DllImport("user32.dll")]
  private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  private static extern bool IsWindowVisible(IntPtr hWnd);

  [DllImport("user32.dll")]
  private static extern bool IsIconic(IntPtr hWnd);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int GetWindowTextLength(IntPtr hWnd);

  [DllImport("user32.dll")]
  private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  [DllImport("user32.dll")]
  private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

  [DllImport("user32.dll")]
  private static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);

  [DllImport("user32.dll")]
  private static extern bool SetProcessDPIAware();

  [DllImport("user32.dll")]
  private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

  [DllImport("dwmapi.dll")]
  private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);

  [DllImport("dwmapi.dll")]
  private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

  private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
  private const int DWMWA_CLOAKED = 14;
  private const uint PW_RENDERFULLCONTENT = 2;

  public static void EnableDpiAwareness() {
    try {
      SetProcessDpiAwarenessContext(new IntPtr(-4));
    } catch {
      try { SetProcessDPIAware(); } catch { }
    }
  }

  private static bool IsCloaked(IntPtr hwnd) {
    try {
      int cloaked = 0;
      int hr = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, Marshal.SizeOf(typeof(int)));
      return hr == 0 && cloaked != 0;
    } catch {
      return false;
    }
  }

  private static RECT GetAccurateRect(IntPtr hwnd) {
    RECT r;
    try {
      int hr = DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT)));
      if (hr == 0 && (r.Right - r.Left) > 0 && (r.Bottom - r.Top) > 0) {
        return r;
      }
    } catch { }
    GetWindowRect(hwnd, out r);
    return r;
  }

  public static List<DanWindowInfo> ListWindows(string filter) {
    EnableDpiAwareness();
    string f = string.IsNullOrEmpty(filter) ? null : filter.ToLowerInvariant();
    List<DanWindowInfo> list = new List<DanWindowInfo>();

    EnumWindows(delegate(IntPtr hwnd, IntPtr lParam) {
      if (!IsWindowVisible(hwnd)) return true;
      if (IsCloaked(hwnd)) return true;
      int len = GetWindowTextLength(hwnd);
      if (len <= 0) return true;
      StringBuilder sb = new StringBuilder(len + 1);
      GetWindowText(hwnd, sb, sb.Capacity);
      string title = sb.ToString().Trim();
      if (string.IsNullOrEmpty(title)) return true;

      uint pid = 0;
      GetWindowThreadProcessId(hwnd, out pid);
      string procName = "";
      try {
        procName = Process.GetProcessById((int)pid).ProcessName;
      } catch {
        procName = "unknown";
      }

      if (f != null) {
        if (title.ToLowerInvariant().IndexOf(f) < 0 && procName.ToLowerInvariant().IndexOf(f) < 0) {
          return true;
        }
      }

      bool iconic = IsIconic(hwnd);
      RECT r = GetAccurateRect(hwnd);
      int w = Math.Max(0, r.Right - r.Left);
      int h = Math.Max(0, r.Bottom - r.Top);
      if (!iconic && (w < 16 || h < 16)) return true;

      DanWindowInfo info = new DanWindowInfo();
      info.pid = (int)pid;
      info.processName = procName;
      info.title = title;
      info.width = w;
      info.height = h;
      info.minimized = iconic;
      info.hwnd = hwnd;
      info.left = r.Left;
      info.top = r.Top;
      list.Add(info);
      return true;
    }, IntPtr.Zero);

    return list;
  }

  private static bool IsLikelyBlankFrame(Bitmap bmp) {
    int w = bmp.Width;
    int h = bmp.Height;
    if (w <= 4 || h <= 4) return true;
    int padX = Math.Min(12, w / 8);
    int padY = Math.Min(12, h / 8);
    int steps = 7;
    int nonBlack = 0;
    for (int iy = 0; iy < steps; iy++) {
      int y = padY + ((h - 2 * padY - 1) * iy) / Math.Max(1, steps - 1);
      for (int ix = 0; ix < steps; ix++) {
        int x = padX + ((w - 2 * padX - 1) * ix) / Math.Max(1, steps - 1);
        Color c = bmp.GetPixel(x, y);
        if (c.R > 2 || c.G > 2 || c.B > 2) {
          nonBlack++;
          if (nonBlack >= 2) return false;
        }
      }
    }
    return true;
  }

  private static Bitmap ResizeIfNeeded(Bitmap src, int maxWidth) {
    if (maxWidth <= 0 || src.Width <= maxWidth) return src;
    int targetW = maxWidth;
    int targetH = Math.Max(1, (int)Math.Round((double)src.Height * targetW / src.Width));
    Bitmap dst = new Bitmap(targetW, targetH, PixelFormat.Format24bppRgb);
    using (Graphics g = Graphics.FromImage(dst)) {
      g.InterpolationMode = InterpolationMode.HighQualityBicubic;
      g.SmoothingMode = SmoothingMode.HighQuality;
      g.PixelOffsetMode = PixelOffsetMode.HighQuality;
      g.DrawImage(src, 0, 0, targetW, targetH);
    }
    src.Dispose();
    return dst;
  }

  private static void SaveJpeg(Bitmap bmp, string outPath, long quality) {
    ImageCodecInfo jpgEncoder = null;
    foreach (ImageCodecInfo codec in ImageCodecInfo.GetImageEncoders()) {
      if (codec.FormatID == ImageFormat.Jpeg.Guid) {
        jpgEncoder = codec;
        break;
      }
    }
    if (jpgEncoder == null) {
      bmp.Save(outPath, ImageFormat.Jpeg);
      return;
    }
    EncoderParameters ep = new EncoderParameters(1);
    ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
    bmp.Save(outPath, jpgEncoder, ep);
  }

  public static string CaptureWindowToFile(
    int targetPid,
    string targetProcess,
    string targetTitle,
    int maxWidth,
    string outPngPath
  ) {
    EnableDpiAwareness();
    List<DanWindowInfo> all = ListWindows(null);
    string procNeedle = string.IsNullOrEmpty(targetProcess) ? null : targetProcess.ToLowerInvariant();
    string titleNeedle = string.IsNullOrEmpty(targetTitle) ? null : targetTitle.ToLowerInvariant();

    DanWindowInfo best = null;
    long bestScore = -1;
    foreach (DanWindowInfo w in all) {
      if (targetPid > 0 && w.pid != targetPid) continue;
      if (procNeedle != null && w.processName.ToLowerInvariant().IndexOf(procNeedle) < 0) continue;
      if (titleNeedle != null && w.title.ToLowerInvariant().IndexOf(titleNeedle) < 0) continue;
      long area = (long)w.width * (long)w.height;
      long score = (w.minimized ? 0 : 1000000000L) + area;
      if (score > bestScore) {
        bestScore = score;
        best = w;
      }
    }

    if (best == null) {
      return "ERR|No matching visible window found.";
    }
    if (best.minimized || best.width <= 0 || best.height <= 0) {
      return "ERR|Matched window '" + best.title + "' (PID " + best.pid + ") is minimized or has zero area.";
    }

    int origW = best.width;
    int origH = best.height;
    string method = "print_window";
    Bitmap bmp = new Bitmap(origW, origH, PixelFormat.Format32bppArgb);
    bool printed = false;
    using (Graphics g = Graphics.FromImage(bmp)) {
      IntPtr hdc = g.GetHdc();
      try {
        printed = PrintWindow(best.hwnd, hdc, PW_RENDERFULLCONTENT);
      } finally {
        g.ReleaseHdc(hdc);
      }
    }

    if (!printed || IsLikelyBlankFrame(bmp)) {
      method = "screen_region_fallback";
      using (Graphics g = Graphics.FromImage(bmp)) {
        g.CopyFromScreen(best.left, best.top, 0, 0, new Size(origW, origH), CopyPixelOperation.SourceCopy);
      }
    }

    bmp = ResizeIfNeeded(bmp, maxWidth);
    int savedW = bmp.Width;
    int savedH = bmp.Height;

    string finalPath = outPngPath;
    string mime = "image/png";
    bmp.Save(finalPath, ImageFormat.Png);
    FileInfo fi = new FileInfo(finalPath);
    if (fi.Length > 1887436) {
      string jpgPath = Path.ChangeExtension(finalPath, ".jpg");
      SaveJpeg(bmp, jpgPath, 85L);
      try { File.Delete(finalPath); } catch { }
      finalPath = jpgPath;
      mime = "image/jpeg";
    }
    bmp.Dispose();

    return "OK|" + best.pid + "|" + best.processName.Replace("|", " ") + "|" + best.title.Replace("|", " ")
      + "|" + origW + "|" + origH + "|" + savedW + "|" + savedH + "|" + method + "|" + mime + "|" + finalPath;
  }
}
`;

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
