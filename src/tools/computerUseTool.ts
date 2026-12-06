import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";

const execFileAsync = promisify(execFile);

export interface ComputerUseConfig {
  enabled: boolean;
  requireApproval: boolean;
}

const DEFAULT_CU_CONFIG: ComputerUseConfig = {
  enabled: false,
  requireApproval: true,
};

function getConfigPath(): string {
  return path.join(os.homedir(), ".dancoder", "computer-use.json");
}

export function loadComputerUseConfig(): ComputerUseConfig {
  try {
    const file = getConfigPath();
    if (!fs.existsSync(file)) return { ...DEFAULT_CU_CONFIG };
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<ComputerUseConfig>;
    return {
      enabled: Boolean(raw.enabled),
      requireApproval: typeof raw.requireApproval === "boolean" ? raw.requireApproval : true,
    };
  } catch {
    return { ...DEFAULT_CU_CONFIG };
  }
}

export function saveComputerUseConfig(patch: Partial<ComputerUseConfig>): ComputerUseConfig {
  const cur = loadComputerUseConfig();
  const next: ComputerUseConfig = {
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : cur.enabled,
    requireApproval: typeof patch.requireApproval === "boolean" ? patch.requireApproval : cur.requireApproval,
  };
  const file = getConfigPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return next;
}

async function runPs(script: string, timeoutMs = 12_000): Promise<string> {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const { stdout, stderr } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
    { timeout: timeoutMs, windowsHide: true },
  );
  if (stderr && !stdout) throw new Error(stderr.trim());
  return stdout.trim();
}

function assertEnabled(): void {
  if (process.platform !== "win32") {
    throw new Error("Computer Use native desktop tools currently require Windows.");
  }
  const cfg = loadComputerUseConfig();
  if (!cfg.enabled) {
    throw new Error("「操作电脑」尚未启用。请在设置 → 操作电脑，或输入框左下角 + 菜单中开启后再试。");
  }
}

export function createComputerUseTools(): ToolDefinition[] {
  const listWindowsTool: ToolDefinition<Record<string, unknown>> = {
    name: "desktop_list_windows",
    description:
      "List currently open visible desktop application windows on Windows (ProcessName, Id, MainWindowTitle). Requires Computer Use to be enabled.",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({}),
    jsonSchema: { type: "object", properties: {} },
    execute: async () => {
      assertEnabled();
      const out = await runPs(`
        Get-Process | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.Trim().Length -gt 0 } |
          Select-Object Id, ProcessName, MainWindowTitle |
          ConvertTo-Json -Compress
      `);
      return { output: out || "[]" };
    },
  };

  const screenshotTool: ToolDefinition<Record<string, unknown>> = {
    name: "desktop_screenshot",
    description:
      "Capture a PNG screenshot of the primary desktop screen and save it inside .dancoder/screenshots/. Returns the saved relative path and dimensions.",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({
      filename: z.string().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        filename: { type: "string", description: "Optional filename without directory, e.g. 'desktop.png'" },
      },
    },
    execute: async (args, ctx) => {
      assertEnabled();
      const dir = path.join(ctx.workspaceRoot, ".dancoder", "screenshots");
      fs.mkdirSync(dir, { recursive: true });
      const safeName = (typeof args.filename === "string" && args.filename.trim()
        ? path.basename(args.filename.trim()).replace(/[^a-zA-Z0-9._-]/g, "_")
        : `screen-${Date.now()}.png`
      ).replace(/(?<!\.png)$/i, ".png");
      const outAbs = path.join(dir, safeName);
      const escaped = outAbs.replace(/'/g, "''");

      const dims = await runPs(`
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing
        $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
        $bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
        $bmp.Save('${escaped}', [System.Drawing.Imaging.ImageFormat]::Png)
        $g.Dispose()
        $bmp.Dispose()
        Write-Output "$($bounds.Width)x$($bounds.Height)"
      `);
      const rel = path.relative(ctx.workspaceRoot, outAbs).replace(/\\/g, "/");
      let images: Array<{ path: string; mimeType: string; dataUrl: string }> | undefined;
      try {
        const stat = fs.statSync(outAbs);
        if (stat.size > 0 && stat.size <= 2 * 1024 * 1024) {
          const b64 = fs.readFileSync(outAbs).toString("base64");
          images = [{ path: rel, mimeType: "image/png", dataUrl: `data:image/png;base64,${b64}` }];
        }
      } catch {
        // best-effort multimodal attachment
      }
      return {
        output: `Saved desktop screenshot (${dims}) to ${rel}\nYou can preview it with: ![Desktop Screenshot](${rel})`,
        images,
      };
    },
  };

  const clickTool: ToolDefinition<Record<string, unknown>> = {
    name: "desktop_click",
    description:
      "Click at physical screen coordinates (x, y) on the Windows desktop. Supports left, right, or double click.",
    readOnly: false,
    riskLevel: "high",
    schema: z.object({
      x: z.number().int().min(0),
      y: z.number().int().min(0),
      button: z.enum(["left", "right", "double"]).optional().default("left"),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        x: { type: "number", description: "Screen X coordinate in pixels" },
        y: { type: "number", description: "Screen Y coordinate in pixels" },
        button: { type: "string", enum: ["left", "right", "double"], description: "Mouse button" },
      },
      required: ["x", "y"],
    },
    execute: async (args) => {
      assertEnabled();
      const x = Number(args.x);
      const y = Number(args.y);
      const button = String(args.button ?? "left");
      const clickBody =
        button === "right"
          ? "[Win32Mouse]::mouse_event(0x0008,0,0,0,0); [Win32Mouse]::mouse_event(0x0010,0,0,0,0);"
          : button === "double"
            ? "[Win32Mouse]::mouse_event(0x0002,0,0,0,0); [Win32Mouse]::mouse_event(0x0004,0,0,0,0); Start-Sleep -Milliseconds 60; [Win32Mouse]::mouse_event(0x0002,0,0,0,0); [Win32Mouse]::mouse_event(0x0004,0,0,0,0);"
            : "[Win32Mouse]::mouse_event(0x0002,0,0,0,0); [Win32Mouse]::mouse_event(0x0004,0,0,0,0);";

      await runPs(`
        Add-Type @"
        using System;
        using System.Runtime.InteropServices;
        public class Win32Mouse {
          [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
          [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, int dwExtraInfo);
        }
"@
        [Win32Mouse]::SetCursorPos(${x}, ${y}) | Out-Null
        Start-Sleep -Milliseconds 40
        ${clickBody}
      `);
      return { output: `Clicked (${x}, ${y}) [${button}]` };
    },
  };

  const typeTool: ToolDefinition<Record<string, unknown>> = {
    name: "desktop_send_keys",
    description:
      "Send keystrokes or shortcut combinations to the currently focused desktop window using Windows SendKeys syntax (e.g. 'hello', '{ENTER}', '^c', '%{F4}').",
    readOnly: false,
    riskLevel: "high",
    schema: z.object({
      keys: z.string().min(1),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        keys: { type: "string", description: "Text or SendKeys sequence to send" },
      },
      required: ["keys"],
    },
    execute: async (args) => {
      assertEnabled();
      const keys = String(args.keys ?? "").replace(/'/g, "''");
      await runPs(`
        Add-Type -AssemblyName System.Windows.Forms
        [System.Windows.Forms.SendKeys]::SendWait('${keys}')
      `);
      return { output: `Sent keys (${String(args.keys).length} chars)` };
    },
  };

  return [listWindowsTool, screenshotTool, clickTool, typeTool];
}
