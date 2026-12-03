import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

/**
 * Captures an image from the OS clipboard (Windows PowerShell System.Windows.Forms / Get-Clipboard)
 * and saves it to <workspaceRoot>/.dancoder/tmp/clip-<ts>.png, returning the workspace-relative path.
 * Returns null if the clipboard does not currently contain an image or is unsupported on this OS.
 */
export function saveClipboardImage(workspaceRoot: string): string | null {
  if (process.platform !== "win32") return null;

  const tmpDir = path.join(workspaceRoot, ".dancoder", "tmp");
  fs.mkdirSync(tmpDir, { recursive: true });
  const fileName = `clip-${Date.now()}.png`;
  const absPath = path.join(tmpDir, fileName);
  const escaped = absPath.replace(/'/g, "''");

  const psScript = [
    "Add-Type -AssemblyName System.Windows.Forms;",
    "Add-Type -AssemblyName System.Drawing;",
    "$img = [System.Windows.Forms.Clipboard]::GetImage();",
    "if ($null -ne $img) {",
    `  $img.Save('${escaped}', [System.Drawing.Imaging.ImageFormat]::Png);`,
    "  Write-Output 'OK';",
    "}",
  ].join(" ");

  try {
    const out = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-STA", "-Command", psScript],
      { encoding: "utf8", timeout: 4000 },
    ).trim();
    if (out === "OK" && fs.existsSync(absPath)) {
      return path.relative(workspaceRoot, absPath).replace(/\\/g, "/");
    }
  } catch {
    // Ignore clipboard access failure
  }
  return null;
}
