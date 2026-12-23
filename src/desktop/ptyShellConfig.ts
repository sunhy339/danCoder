import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export type TerminalMode = "pty" | "pipe";
export type TerminalShellPref = "auto" | "powershell" | "pwsh" | "cmd" | "git-bash";

export interface TerminalUserConfig {
  shell: TerminalShellPref;
  fontSize: number;
  fontFamily: string;
}

const DEFAULT_TERMINAL_CONFIG: TerminalUserConfig = {
  shell: "auto",
  fontSize: 12.5,
  fontFamily: "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
};

function getTerminalConfigPath(): string {
  return path.join(os.homedir(), ".dancoder", "terminal-config.json");
}

export function loadTerminalConfig(): TerminalUserConfig {
  try {
    const file = getTerminalConfigPath();
    if (!fs.existsSync(file)) return { ...DEFAULT_TERMINAL_CONFIG };
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<TerminalUserConfig>;
    const allowedShells = new Set<TerminalShellPref>(["auto", "powershell", "pwsh", "cmd", "git-bash"]);
    const shell = allowedShells.has(raw.shell as TerminalShellPref) ? (raw.shell as TerminalShellPref) : "auto";
    const fontSize =
      typeof raw.fontSize === "number" && Number.isFinite(raw.fontSize)
        ? Math.max(10, Math.min(22, raw.fontSize))
        : DEFAULT_TERMINAL_CONFIG.fontSize;
    const fontFamily =
      typeof raw.fontFamily === "string" && raw.fontFamily.trim()
        ? raw.fontFamily.trim()
        : DEFAULT_TERMINAL_CONFIG.fontFamily;
    return { shell, fontSize, fontFamily };
  } catch {
    return { ...DEFAULT_TERMINAL_CONFIG };
  }
}

export function saveTerminalConfig(patch: Partial<TerminalUserConfig>): TerminalUserConfig {
  const current = loadTerminalConfig();
  const next: TerminalUserConfig = {
    shell: patch.shell ?? current.shell,
    fontSize:
      typeof patch.fontSize === "number" && Number.isFinite(patch.fontSize)
        ? Math.max(10, Math.min(22, patch.fontSize))
        : current.fontSize,
    fontFamily:
      typeof patch.fontFamily === "string" && patch.fontFamily.trim()
        ? patch.fontFamily.trim()
        : current.fontFamily,
  };
  const file = getTerminalConfigPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next, null, 2), "utf8");
  return next;
}

function findGitBash(): string | null {
  const candidates = [
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
    path.join(os.homedir(), "AppData", "Local", "Programs", "Git", "bin", "bash.exe"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function hasCommand(cmd: string): boolean {
  try {
    execFileSync(process.platform === "win32" ? "where" : "which", [cmd], { stdio: "ignore", timeout: 2000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

export function detectAvailableShells(): Array<{ id: TerminalShellPref; label: string; available: boolean }> {
  if (process.platform !== "win32") {
    return [{ id: "auto", label: process.env.SHELL || "/bin/bash", available: true }];
  }
  return [
    { id: "auto", label: "自动选择 (系统默认 CMD)", available: true },
    { id: "cmd", label: "命令提示符 (CMD)", available: true },
    { id: "powershell", label: "Windows PowerShell", available: true },
    { id: "pwsh", label: "PowerShell 7 (pwsh)", available: hasCommand("pwsh.exe") },
    { id: "git-bash", label: "Git Bash", available: Boolean(findGitBash()) },
  ];
}

export function resolveShellSpec(mode: "pty" | "pipe"): { shell: string; args: string[]; isPowerShell: boolean } {
  if (process.platform !== "win32") {
    return { shell: process.env.SHELL || "/bin/bash", args: ["-i"], isPowerShell: false };
  }
  const cfg = loadTerminalConfig();
  if (cfg.shell === "powershell") {
    return {
      shell: "powershell.exe",
      args: mode === "pty" ? ["-NoLogo"] : ["-NoLogo", "-NoExit", "-Command", "-"],
      isPowerShell: true,
    };
  }
  if (cfg.shell === "git-bash") {
    const gb = findGitBash();
    if (gb) return { shell: gb, args: ["--login", "-i"], isPowerShell: false };
  }
  if (cfg.shell === "pwsh" && hasCommand("pwsh.exe")) {
    return {
      shell: "pwsh.exe",
      args: mode === "pty" ? ["-NoLogo"] : ["-NoLogo", "-NoExit", "-Command", "-"],
      isPowerShell: true,
    };
  }
  // Default ("auto" or "cmd"): match native Windows system console (%COMSPEC% / cmd.exe)
  return {
    shell: process.env.COMSPEC || "cmd.exe",
    args: mode === "pty" ? [] : ["/Q"],
    isPowerShell: false,
  };
}

