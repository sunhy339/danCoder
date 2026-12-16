import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createRequire } from "node:module";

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

function resolveShellSpec(mode: "pty" | "pipe"): { shell: string; args: string[]; isPowerShell: boolean } {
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

interface IPtyLike {
  readonly pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (e: { exitCode: number; signal?: number }) => void): { dispose(): void };
}

interface NodePtyModule {
  spawn(
    file: string,
    args: string[] | string,
    options: {
      name?: string;
      cols?: number;
      rows?: number;
      cwd?: string;
      env?: Record<string, string | undefined>;
    },
  ): IPtyLike;
}

/**
 * Port interface for a single terminal backend (ConPTY/PTY or piped child_process).
 */
export interface TerminalAdapter {
  readonly mode: TerminalMode;
  readonly pid: number | undefined;
  readonly alive: boolean;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  interrupt(): void;
  kill(): void;
  onData(listener: (data: string) => void): () => void;
  onExit(listener: (code: number) => void): () => void;
}

let cachedNodePty: NodePtyModule | null | undefined;

function loadNodePty(): NodePtyModule | null {
  if (cachedNodePty !== undefined) return cachedNodePty;
  try {
    const req = createRequire(import.meta.url);
    const mod = req("node-pty") as NodePtyModule;
    if (mod && typeof mod.spawn === "function") {
      cachedNodePty = mod;
      return mod;
    }
  } catch {
    // Optional dependency unavailable; fall back to pipe adapter
  }
  cachedNodePty = null;
  return null;
}

function clampDims(cols?: number, rows?: number): { cols: number; rows: number } {
  const safeCols = Number.isFinite(cols) ? Math.max(2, Math.min(500, Math.floor(cols!))) : 80;
  const safeRows = Number.isFinite(rows) ? Math.max(1, Math.min(200, Math.floor(rows!))) : 24;
  return { cols: safeCols, rows: safeRows };
}

class NodePtyAdapter implements TerminalAdapter {
  readonly mode: TerminalMode = "pty";
  private pty: IPtyLike;
  private _alive = true;
  private dataListeners = new Set<(data: string) => void>();
  private exitListeners = new Set<(code: number) => void>();
  private dataDisp: { dispose(): void };
  private exitDisp: { dispose(): void };

  constructor(mod: NodePtyModule, cwd: string, env: NodeJS.ProcessEnv, cols: number, rows: number) {
    const { shell, args } = resolveShellSpec("pty");
    this.pty = mod.spawn(shell, args, {
      name: "xterm-256color",
      cols,
      rows,
      cwd,
      env: { ...env, TERM: "xterm-256color", COLORTERM: "truecolor" },
    });

    this.dataDisp = this.pty.onData((data) => {
      for (const cb of this.dataListeners) cb(data);
    });
    this.exitDisp = this.pty.onExit(({ exitCode }) => {
      this._alive = false;
      // node-pty leaves the ConPTY output worker alive on normal shell exit. Never kill an exited PID.
      if (process.platform === "win32") {
        const terminal = this.pty as IPtyLike & { _agent?: { _conoutSocketWorker?: { dispose?(): void } } };
        try { terminal._agent?._conoutSocketWorker?.dispose?.(); } catch { /* already closed */ }
      }
      for (const cb of this.exitListeners) cb(exitCode ?? 0);
    });
  }

  get pid(): number | undefined {
    return this.pty.pid;
  }

  get alive(): boolean {
    return this._alive;
  }

  write(data: string): void {
    if (!this._alive) return;
    try { this.pty.write(data); } catch { /* ignore write to closed pty */ }
  }

  resize(cols: number, rows: number): void {
    if (!this._alive) return;
    const dims = clampDims(cols, rows);
    try { this.pty.resize(dims.cols, dims.rows); } catch { /* ignore resize race */ }
  }

  interrupt(): void {
    this.write("\x03");
  }

  kill(): void {
    if (!this._alive) return;
    this._alive = false;
    const pid = this.pty.pid;
    try { this.dataDisp.dispose(); } catch { /* already closed */ }
    try { this.exitDisp.dispose(); } catch { /* already closed */ }
    if (process.platform === "win32") {
      const terminal = this.pty as IPtyLike & { _agent?: { _conoutSocketWorker?: { dispose?(): void } } };
      try { terminal._agent?._conoutSocketWorker?.dispose?.(); } catch { /* already closed */ }
    }
    try {
      this.pty.kill();
    } catch {
      if (process.platform === "win32" && pid) {
        try { execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); } catch { /* ignore */ }
      }
    }
  }

  onData(listener: (data: string) => void): () => void {
    this.dataListeners.add(listener);
    return () => this.dataListeners.delete(listener);
  }

  onExit(listener: (code: number) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }
}

class PipeChildAdapter implements TerminalAdapter {
  readonly mode: TerminalMode = "pipe";
  private proc: ChildProcessWithoutNullStreams;
  private _alive = true;
  private dataListeners = new Set<(data: string) => void>();
  private exitListeners = new Set<(code: number) => void>();

  constructor(cwd: string, env: NodeJS.ProcessEnv, onInitialBanner?: (chunk: string) => void) {
    const { shell, args, isPowerShell } = resolveShellSpec("pipe");
    this.proc = spawn(shell, args, {
      cwd,
      env: { ...env, TERM: "xterm-256color", FORCE_COLOR: "1" },
    });

    const emit = (raw: string) => {
      const normalized = raw.replace(/\r?\n/g, "\r\n");
      for (const cb of this.dataListeners) cb(normalized);
    };

    if (isPowerShell) {
      this.proc.stdin.write(
        "$__dcUtf8 = New-Object System.Text.UTF8Encoding $false; [Console]::InputEncoding = $__dcUtf8; [Console]::OutputEncoding = $__dcUtf8; $OutputEncoding = $__dcUtf8\r\n",
      );
      const banner = `\x1b[32mDanCoder Shell Ready (Pipe)\x1b[0m (${cwd})\r\n\x1b[34mPS ${cwd}>\x1b[0m `;
      onInitialBanner?.(banner);
    } else {
      const banner = `\x1b[32mDanCoder Shell Ready (Pipe)\x1b[0m (${cwd})\r\n`;
      onInitialBanner?.(banner);
    }

    this.proc.stdin.on("error", () => {
      // Prevent unhandled EPIPE when pipe shell exits early
    });
    this.proc.on("error", (err) => {
      emit(`\x1b[31m[shell error] ${err.message}\x1b[0m\r\n`);
      this._alive = false;
      for (const cb of this.exitListeners) cb(1);
    });
    this.proc.stdout.on("data", (buf: Buffer) => emit(buf.toString("utf8")));
    this.proc.stderr.on("data", (buf: Buffer) => emit(`\x1b[31m${buf.toString("utf8")}\x1b[0m`));
    this.proc.on("close", (code) => {
      if (!this._alive) return;
      this._alive = false;
      for (const cb of this.exitListeners) cb(code ?? 0);
    });
  }

  get pid(): number | undefined {
    return this.proc.pid;
  }

  get alive(): boolean {
    return this._alive && !this.proc.killed && this.proc.exitCode === null;
  }

  write(data: string): void {
    if (!this.alive) return;
    try {
      this.proc.stdin.write(data.replace(/\r/g, "\n"));
    } catch {
      // ignore
    }
  }

  resize(_cols: number, _rows: number): void {
    // No-op in pipe mode
  }

  interrupt(): void {
    if (!this.alive) return;
    if (process.platform === "win32") {
      this.kill();
    } else {
      try { this.proc.kill("SIGINT"); } catch { /* ignore */ }
    }
  }

  kill(): void {
    if (!this._alive) return;
    this._alive = false;
    if (process.platform === "win32" && this.proc.pid) {
      try {
        execFileSync("taskkill", ["/PID", String(this.proc.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        return;
      } catch { /* fall through to proc.kill */ }
    }
    try { this.proc.kill(); } catch { /* ignore */ }
  }

  onData(listener: (data: string) => void): () => void {
    this.dataListeners.add(listener);
    return () => this.dataListeners.delete(listener);
  }

  onExit(listener: (code: number) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }
}

interface ManagedSession {
  id: string;
  adapter: TerminalAdapter | null;
  scrollback: string[];
  dataListeners: Set<(data: string) => void>;
  exitListeners: Set<(code: number) => void>;
  unsubAdapterData?: () => void;
  unsubAdapterExit?: () => void;
  cols: number;
  rows: number;
}

export interface PtyManagerOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  maxScrollbackChunks?: number;
  forcePipe?: boolean;
}

export interface SessionAttachResult {
  id: string;
  mode: TerminalMode;
  scrollback: string[];
  unsubscribe: () => void;
}

/**
 * Node: native_conpty_terminal
 * Multi-instance terminal session manager with native node-pty (Windows ConPTY / POSIX PTY)
 * and graceful child_process pipe fallback.
 */
export class PtyManager {
  private cwd: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly maxScrollbackChunks: number;
  private readonly forcePipe: boolean;
  private readonly sessions = new Map<string, ManagedSession>();

  constructor(options: PtyManagerOptions) {
    this.cwd = options.cwd;
    this.env = options.env ?? process.env;
    this.maxScrollbackChunks = options.maxScrollbackChunks ?? 250;
    this.forcePipe = options.forcePipe ?? false;
  }

  isNativePtyAvailable(): boolean {
    return !this.forcePipe && loadNodePty() !== null;
  }

  setCwd(nextCwd: string): void {
    this.cwd = nextCwd;
  }

  private static readonly MAX_SESSIONS = 16;

  private getOrCreateRecord(id: string, cols = 80, rows = 24): ManagedSession {
    let rec = this.sessions.get(id);
    if (!rec) {
      if (this.sessions.size >= PtyManager.MAX_SESSIONS) {
        const idleKey = [...this.sessions.entries()].find(([, s]) => s.dataListeners.size === 0)?.[0];
        if (idleKey) this.dispose(idleKey);
        else throw new Error(`Maximum concurrent PTY sessions (${PtyManager.MAX_SESSIONS}) reached`);
      }
      const dims = clampDims(cols, rows);
      rec = { id, adapter: null, scrollback: [], dataListeners: new Set(), exitListeners: new Set(), cols: dims.cols, rows: dims.rows };
      this.sessions.set(id, rec);
    }
    return rec;
  }

  private pushScrollback(rec: ManagedSession, chunk: string): void {
    rec.scrollback.push(chunk);
    if (rec.scrollback.length > this.maxScrollbackChunks) {
      rec.scrollback.splice(0, rec.scrollback.length - this.maxScrollbackChunks);
    }
  }

  private spawnAdapter(rec: ManagedSession, cols: number, rows: number, cwdOverride?: string): TerminalAdapter {
    const dims = clampDims(cols, rows);
    rec.cols = dims.cols;
    rec.rows = dims.rows;
    const effectiveCwd = cwdOverride && fs.existsSync(cwdOverride) ? cwdOverride : this.cwd;

    const ptyMod = this.forcePipe ? null : loadNodePty();
    let adapter: TerminalAdapter;
    if (ptyMod) {
      try {
        adapter = new NodePtyAdapter(ptyMod, effectiveCwd, this.env, dims.cols, dims.rows);
      } catch {
        adapter = new PipeChildAdapter(effectiveCwd, this.env, (banner) => {
          this.pushScrollback(rec, banner);
        });
      }
    } else {
      adapter = new PipeChildAdapter(effectiveCwd, this.env, (banner) => {
        this.pushScrollback(rec, banner);
      });
    }

    rec.adapter = adapter;
    rec.unsubAdapterData = adapter.onData((chunk) => {
      this.pushScrollback(rec, chunk);
      for (const cb of rec.dataListeners) cb(chunk);
    });
    rec.unsubAdapterExit = adapter.onExit((code) => {
      if (rec.adapter === adapter) {
        rec.adapter = null;
      }
      for (const cb of rec.exitListeners) cb(code);
    });

    return adapter;
  }

  ensureSession(id: string, cols?: number, rows?: number, cwdOverride?: string): TerminalAdapter {
    const rec = this.getOrCreateRecord(id, cols, rows);
    if (rec.adapter && rec.adapter.alive) {
      return rec.adapter;
    }
    return this.spawnAdapter(rec, cols ?? rec.cols, rows ?? rec.rows, cwdOverride);
  }

  attach(
    id: string,
    handlers: {
      onData: (data: string) => void;
      onExit?: (code: number) => void;
    },
    cols?: number,
    rows?: number,
    cwdOverride?: string,
  ): SessionAttachResult {
    const rec = this.getOrCreateRecord(id, cols, rows);
    const adapter = this.ensureSession(id, cols, rows, cwdOverride);
    const snapshot = [...rec.scrollback];

    rec.dataListeners.add(handlers.onData);
    if (handlers.onExit) {
      rec.exitListeners.add(handlers.onExit);
    }

    return {
      id,
      mode: adapter.mode,
      scrollback: snapshot,
      unsubscribe: () => {
        rec.dataListeners.delete(handlers.onData);
        if (handlers.onExit) {
          rec.exitListeners.delete(handlers.onExit);
        }
      },
    };
  }

  getMode(id: string): TerminalMode | null {
    return this.sessions.get(id)?.adapter?.mode ?? null;
  }

  write(id: string, data: string): void {
    const adapter = this.ensureSession(id);
    adapter.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const rec = this.sessions.get(id);
    if (!rec) return;
    const dims = clampDims(cols, rows);
    rec.cols = dims.cols;
    rec.rows = dims.rows;
    rec.adapter?.resize(dims.cols, dims.rows);
  }

  interrupt(id: string): void {
    const rec = this.sessions.get(id);
    if (!rec || !rec.adapter) return;
    const wasPipeWin = rec.adapter.mode === "pipe" && process.platform === "win32";
    if (wasPipeWin) {
      rec.unsubAdapterData?.();
      rec.unsubAdapterExit?.();
    }
    rec.adapter.interrupt();
    if (wasPipeWin) {
      rec.adapter = null;
      const notice = "\r\n\x1b[33m^C [已中断并重置 Shell]\x1b[0m\r\n";
      this.pushScrollback(rec, notice);
      for (const cb of rec.dataListeners) cb(notice);
      this.spawnAdapter(rec, rec.cols, rec.rows);
    }
  }

  reset(id: string, cols?: number, rows?: number): TerminalMode {
    const rec = this.getOrCreateRecord(id, cols, rows);
    if (rec.adapter) {
      rec.unsubAdapterData?.();
      rec.unsubAdapterExit?.();
      rec.adapter.kill();
      rec.adapter = null;
    }
    rec.scrollback.length = 0;
    const adapter = this.spawnAdapter(rec, cols ?? rec.cols, rows ?? rec.rows);
    if (adapter.mode === "pipe" && rec.scrollback.length > 0) {
      for (const chunk of rec.scrollback) {
        for (const cb of rec.dataListeners) cb(chunk);
      }
    }
    return adapter.mode;
  }

  dispose(id: string): void {
    const rec = this.sessions.get(id);
    if (!rec) return;
    if (rec.adapter) {
      rec.unsubAdapterData?.();
      rec.unsubAdapterExit?.();
      rec.adapter.kill();
      rec.adapter = null;
    }
    rec.dataListeners.clear();
    rec.exitListeners.clear();
    this.sessions.delete(id);
  }

  disposeAll(): void {
    for (const id of [...this.sessions.keys()]) {
      this.dispose(id);
    }
  }
}
