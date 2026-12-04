import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createRequire } from "node:module";

export type TerminalMode = "pty" | "pipe";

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
    const isWin = process.platform === "win32";
    const shell = isWin ? "powershell.exe" : process.env.SHELL || "/bin/bash";
    const args = isWin ? ["-NoLogo"] : ["-i"];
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
    try {
      this.pty.write(data);
    } catch {
      // ignore write to closed pty
    }
  }

  resize(cols: number, rows: number): void {
    if (!this._alive) return;
    const dims = clampDims(cols, rows);
    try {
      this.pty.resize(dims.cols, dims.rows);
    } catch {
      // ignore resize race on exit
    }
  }

  interrupt(): void {
    this.write("\x03");
  }

  kill(): void {
    if (!this._alive) return;
    this._alive = false;
    try {
      this.dataDisp.dispose();
    } catch {
      // ignore
    }
    try {
      this.exitDisp.dispose();
    } catch {
      // ignore
    }
    try {
      this.pty.kill();
    } catch {
      // ignore kill errors on Windows ConPTY teardown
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
    const isWin = process.platform === "win32";
    const shell = isWin ? "powershell.exe" : process.env.SHELL || "/bin/bash";
    const args = isWin ? ["-NoLogo", "-NoExit", "-Command", "-"] : ["-i"];
    this.proc = spawn(shell, args, {
      cwd,
      env: { ...env, TERM: "xterm-256color", FORCE_COLOR: "1" },
    });

    const emit = (raw: string) => {
      const normalized = raw.replace(/\r?\n/g, "\r\n");
      for (const cb of this.dataListeners) cb(normalized);
    };

    if (isWin) {
      this.proc.stdin.write(
        "[Console]::InputEncoding = [System.Text.Encoding]::UTF8; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8\r\n",
      );
      const banner = `\x1b[32mDanCoder Shell Ready (Pipe)\x1b[0m (${cwd})\r\n\x1b[34mPS ${cwd}>\x1b[0m `;
      onInitialBanner?.(banner);
    } else {
      const banner = `\x1b[32mDanCoder Shell Ready (Pipe)\x1b[0m (${cwd})\r\n`;
      onInitialBanner?.(banner);
    }

    this.proc.stdout.on("data", (buf: Buffer) => emit(buf.toString("utf8")));
    this.proc.stderr.on("data", (buf: Buffer) => emit(`\x1b[31m${buf.toString("utf8")}\x1b[0m`));
    this.proc.on("close", (code) => {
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
      try {
        this.proc.kill("SIGINT");
      } catch {
        // ignore
      }
    }
  }

  kill(): void {
    if (!this._alive) return;
    this._alive = false;
    if (process.platform === "win32" && this.proc.pid) {
      try {
        execFileSync("taskkill", ["/PID", String(this.proc.pid), "/T", "/F"], { stdio: "ignore" });
        return;
      } catch {
        // fall through to proc.kill
      }
    }
    try {
      this.proc.kill();
    } catch {
      // ignore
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

  private getOrCreateRecord(id: string, cols = 80, rows = 24): ManagedSession {
    let rec = this.sessions.get(id);
    if (!rec) {
      const dims = clampDims(cols, rows);
      rec = {
        id,
        adapter: null,
        scrollback: [],
        dataListeners: new Set(),
        exitListeners: new Set(),
        cols: dims.cols,
        rows: dims.rows,
      };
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

  private spawnAdapter(rec: ManagedSession, cols: number, rows: number): TerminalAdapter {
    const dims = clampDims(cols, rows);
    rec.cols = dims.cols;
    rec.rows = dims.rows;

    const ptyMod = this.forcePipe ? null : loadNodePty();
    let adapter: TerminalAdapter;
    if (ptyMod) {
      try {
        adapter = new NodePtyAdapter(ptyMod, this.cwd, this.env, dims.cols, dims.rows);
      } catch {
        adapter = new PipeChildAdapter(this.cwd, this.env, (banner) => {
          this.pushScrollback(rec, banner);
        });
      }
    } else {
      adapter = new PipeChildAdapter(this.cwd, this.env, (banner) => {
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

  ensureSession(id: string, cols?: number, rows?: number): TerminalAdapter {
    const rec = this.getOrCreateRecord(id, cols, rows);
    if (rec.adapter && rec.adapter.alive) {
      return rec.adapter;
    }
    return this.spawnAdapter(rec, cols ?? rec.cols, rows ?? rec.rows);
  }

  attach(
    id: string,
    handlers: {
      onData: (data: string) => void;
      onExit?: (code: number) => void;
    },
    cols?: number,
    rows?: number,
  ): SessionAttachResult {
    const rec = this.getOrCreateRecord(id, cols, rows);
    const adapter = this.ensureSession(id, cols, rows);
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
