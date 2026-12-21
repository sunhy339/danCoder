import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import type {
  DanCoderConfig,
  SandboxBackend,
  SandboxExecOptions,
  SandboxExecResult,
} from "../contracts/types.js";

export { getTrustedReadOnlyRoots, resolveSafePath, resolveSafeReadPath } from "./pathSafety.js";
import { buildSafeLocalShellEnv } from "./securityPolicies.js";

const MAX_SANDBOX_STREAM_BYTES = 4 * 1024 * 1024;

function createBoundedStreamCollector(maxBytes: number, onOutput?: (chunk: string) => void) {
  let content = "";
  let bytes = 0;
  let truncated = false;
  return {
    push(buf: Buffer) {
      const text = buf.toString("utf8");
      onOutput?.(text);
      if (truncated) return;
      if (bytes + buf.byteLength <= maxBytes) {
        content += text;
        bytes += buf.byteLength;
      } else {
        const remaining = Math.max(0, maxBytes - bytes);
        if (remaining > 0) {
          content += buf.subarray(0, remaining).toString("utf8");
          bytes += remaining;
        }
        truncated = true;
        content += `\n...[output truncated after ${maxBytes} bytes]`;
      }
    },
    appendNote(note: string) {
      content += note;
    },
    value() {
      return content;
    },
  };
}

const CATASTROPHIC_PATTERNS: RegExp[] = [
  /\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+\/(\s|$)/i,
  /\brm\s+-[a-z]*f[a-z]*r[a-z]*\s+\/(\s|$)/i,
  /\b(?:del|rd|rmdir)\s+\/s\s+\/q\s+[a-z]:\\(?:\s|$|["'])/i,
  /(?:^|[|;&\n({])\s*(?:Remove-Item|rm|ri|del|rd|rmdir)\b[^|;&\n}]*-(?:Recurse|Force)\b[^|;&\n}]*(?:[a-z]:\\(?:\s|$|["'])|\/(?:\s|$))/i,
  /\bformat\s+[a-z]:/i,
  /\bFormat-Volume\b/i,
  /\bClear-Disk\b/i,
  /\bmkfs\./i,
  /\bdd\s+if=.*of=\/dev\//i,
];

/**
 * Normalizes alternative PowerShell parameter-prefix characters (en-dash, em-dash,
 * horizontal bar, and Windows PowerShell `/Param` flags) to ASCII `-` for security matching.
 */
export function normalizePowerShellAltDashes(command: string): string {
  return command
    .replace(/[\u2013\u2014\u2015]/g, "-")
    .replace(/(\s)\/([a-zA-Z][a-zA-Z0-9_-]*)/g, "$1-$2");
}

export function isCatastrophicCommand(command: string): boolean {
  const normalized = normalizePowerShellAltDashes(command);
  return CATASTROPHIC_PATTERNS.some((re) => re.test(command) || re.test(normalized));
}

const DESTRUCTIVE_WARNING_PATTERNS: Array<{ pattern: RegExp; warning: string }> = [
  { pattern: /\bgit\s+reset\s+--hard\b/i, warning: "May discard uncommitted changes" },
  { pattern: /\bgit\s+push\b[^|;&\n]*\s+(--force|--force-with-lease|-f)\b/i, warning: "May overwrite remote git history" },
  { pattern: /\bgit\s+clean\b(?![^|;&\n]*(?:-[a-zA-Z]*n|--dry-run))[^|;&\n]*-[a-zA-Z]*f/i, warning: "May permanently delete untracked files" },
  { pattern: /\bgit\s+(?:checkout|restore)\s+(?:--\s+)?\.[ \t]*(?:$|[;&|\n])/i, warning: "May discard all working tree changes" },
  { pattern: /\bgit\s+stash\s+(?:drop|clear)\b/i, warning: "May permanently remove stashed changes" },
  { pattern: /\bgit\s+branch\s+(?:-D\b|--delete\s+--force|--force\s+--delete)/i, warning: "May force-delete a git branch" },
  { pattern: /\bgit\s+(?:commit|push|merge)\b[^;&|\n]*--no-verify\b/i, warning: "May skip git safety hooks" },
  { pattern: /(?:^|[|;&\n({])\s*(?:Remove-Item|rm|del|rd|rmdir|ri)\b[^|;&\n}]*-Recurse\b/i, warning: "May recursively remove files" },
  { pattern: /(?:^|[;&|\n]\s*)rm\s+-[a-zA-Z]*[rR]/, warning: "May recursively remove files" },
  { pattern: /\b(?:DROP|TRUNCATE)\s+(?:TABLE|DATABASE|SCHEMA)\b/i, warning: "May drop or truncate database objects" },
  { pattern: /\b(?:Stop-Computer|Restart-Computer)\b/i, warning: "Will shut down or restart the machine" },
  { pattern: /\bClear-RecycleBin\b/i, warning: "Permanently deletes recycled files" },
  { pattern: /\bkubectl\s+delete\b/i, warning: "May delete Kubernetes resources" },
  { pattern: /\bterraform\s+destroy\b/i, warning: "May destroy Terraform infrastructure" },
];

/**
 * Returns a human-readable warning for potentially destructive commands,
 * or null if no known destructive pattern matches.
 */
export function getDestructiveCommandWarning(command: string): string | null {
  const normalized = normalizePowerShellAltDashes(command);
  for (const { pattern, warning } of DESTRUCTIVE_WARNING_PATTERNS) {
    if (pattern.test(command) || pattern.test(normalized)) return warning;
  }
  const primitive = hasDangerousShellPrimitive(command);
  if (primitive) return primitive;
  return null;
}

const DANGEROUS_SHELL_PRIMITIVES: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /(?:^|[|;&\n({])\s*(?:Invoke-Expression|iex)\b/i, reason: "Uses Invoke-Expression (arbitrary code execution)" },
  { pattern: /\b(?:powershell|pwsh)(?:\.exe)?\b[^|;&\n]*\s+[-/\u2013\u2014]e(?:nc(?:odedcommand)?)?\b/i, reason: "Uses encoded PowerShell command" },
  { pattern: /\b(?:Start-Process|saps)\b[^|;&\n]*[-/\u2013\u2014]v(?:erb)?(?:\s+|:)['"`]?runas\b/i, reason: "Requests elevated privileges (RunAs)" },
  { pattern: /\bStart-BitsTransfer\b/i, reason: "Downloads files via BITS transfer" },
  { pattern: /\bcertutil(?:\.exe)?\b[^|;&\n]*[-/]urlcache\b/i, reason: "Downloads from URL via certutil" },
  { pattern: /\bbitsadmin(?:\.exe)?\b[^|;&\n]*\/transfer\b/i, reason: "Downloads files via bitsadmin" },
  { pattern: /\b(?:Register-ScheduledTask|Set-ScheduledTask)\b/i, reason: "Creates or modifies scheduled tasks" },
  { pattern: /\bschtasks(?:\.exe)?\b[^|;&\n]*[-/](?:create|change)\b/i, reason: "Creates or modifies scheduled tasks" },
  { pattern: /\bAdd-Type\b/i, reason: "Compiles and loads .NET code at runtime" },
  { pattern: /\bNew-Object\b[^|;&\n]*[-/\u2013\u2014]com(?:object)?\b/i, reason: "Instantiates a COM object" },
  { pattern: /(?:^|[|;&\n({])\s*(?:Invoke-Item|ii)\b/i, reason: "Invokes default OS file handler (ShellExecute)" },
];

/**
 * Detects high-risk shell execution primitives (download cradles, eval/iex,
 * encoded payloads, privilege escalation, persistence) that must NEVER be
 * silently auto-approved via coarse prefix allow rules.
 */
export function hasDangerousShellPrimitive(command: string): string | null {
  const normalized = normalizePowerShellAltDashes(command);
  for (const { pattern, reason } of DANGEROUS_SHELL_PRIMITIVES) {
    if (pattern.test(command) || pattern.test(normalized)) return reason;
  }
  return null;
}

/**
 * Interprets command exit codes semantically for common CLI utilities where
 * non-zero exit codes signal informational outcomes rather than failures
 * (e.g. grep/rg/findstr exit 1 = no matches; Windows robocopy 0-7 = success).
 */
export function interpretShellExitCode(
  command: string,
  exitCode: number,
  platform: NodeJS.Platform = process.platform,
): { isError: boolean; note?: string } {
  const segments = command
    .split(/[;|]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const lastSeg = segments[segments.length - 1] ?? command.trim();
  const stripped = lastSeg.replace(/^[&.]\s+/, "");
  const firstToken = stripped.split(/\s+/)[0] ?? "";
  const unquoted = firstToken.replace(/^["']|["']$/g, "");
  const base = (unquoted.split(/[\\/]/).pop() ?? unquoted).toLowerCase().replace(/\.exe$/, "");

  if (base === "grep" || base === "rg" || base === "findstr") {
    if (exitCode === 1) return { isError: false, note: "No matches found" };
    return { isError: exitCode >= 2 };
  }
  if (base === "robocopy") {
    if (exitCode >= 0 && exitCode < 8) {
      return {
        isError: false,
        note: exitCode === 0 ? "No files copied (already in sync)" : "Robocopy completed without errors",
      };
    }
    return { isError: true };
  }
  if (platform !== "win32" && base === "diff") {
    if (exitCode === 1) return { isError: false, note: "Files differ" };
    return { isError: exitCode >= 2 };
  }
  return { isError: exitCode !== 0 };
}

function wrapPowerShellCommand(command: string, withChcp: boolean): string {
  // Use BOM-less UTF-8 (`UTF8Encoding($false)`) so Windows PowerShell 5.1 never injects `\ufeff` into Python/Node pipes
  const utf8Setup =
    "$__dcUtf8 = New-Object System.Text.UTF8Encoding $false; [Console]::InputEncoding = $__dcUtf8; [Console]::OutputEncoding = $__dcUtf8; $OutputEncoding = $__dcUtf8; $global:LASTEXITCODE = $null; $global:__dcOk = $true; ";
  const prefix = withChcp ? `chcp 65001 >$null; ${utf8Setup}` : utf8Setup;
  return `${prefix}& {\n${command}\n$global:__dcOk = $?\n}; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE } elseif (-not $global:__dcOk) { exit 1 }`;
}

function runSpawned(
  file: string,
  args: string[],
  options: SandboxExecOptions,
): Promise<SandboxExecResult> {
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd: options.cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
      env: buildSafeLocalShellEnv(process.env),
      detached: process.platform !== "win32",
    });

    const stdoutBuf = createBoundedStreamCollector(MAX_SANDBOX_STREAM_BYTES, options.onOutput);
    const stderrBuf = createBoundedStreamCollector(MAX_SANDBOX_STREAM_BYTES, options.onOutput);
    let timedOut = false;
    let settled = false;

    const signalTree = (sig: NodeJS.Signals) => {
      if (process.platform !== "win32" && child.pid) {
        try {
          process.kill(-child.pid, sig);
          return;
        } catch {
          // fallback to direct child kill
        }
      }
      try {
        child.kill(sig);
      } catch {
        // ignore
      }
    };

    const killTree = (forceSettleCode?: number) => {
      if (process.platform === "win32" && child.pid) {
        try {
          execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
            stdio: "ignore",
            timeout: 3000,
            windowsHide: true,
          });
        } catch {
          // process may have already exited
        }
      }
      signalTree("SIGTERM");
      setTimeout(() => {
        signalTree("SIGKILL");
        // Guarantee promise settles even if a grandchild keeps stdio pipes open
        if (forceSettleCode !== undefined && !settled) {
          try {
            child.stdout?.destroy();
            child.stderr?.destroy();
          } catch {
            // ignore
          }
          finish(forceSettleCode);
        }
      }, 1500).unref();
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(124);
    }, options.timeoutMs);

    const onAbort = () => {
      killTree(130);
    };
    if (options.abortSignal?.aborted) {
      onAbort();
    } else {
      options.abortSignal?.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout?.on("data", (d: Buffer) => stdoutBuf.push(d));
    child.stderr?.on("data", (d: Buffer) => stderrBuf.push(d));

    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.abortSignal?.removeEventListener("abort", onAbort);
      const stderr = stderrBuf.value();
      resolve({
        stdout: stdoutBuf.value(),
        stderr: timedOut ? `${stderr}\n[Command timed out after ${options.timeoutMs}ms]`.trim() : stderr,
        exitCode: timedOut ? 124 : code,
        timedOut,
      });
    };

    child.on("error", (err) => {
      stderrBuf.appendNote(`\n${err.message}`);
      finish(1);
    });
    child.on("close", (code) => {
      finish(code ?? 1);
    });
  });
}

/**
 * Default local guarded sandbox: runs in workspace cwd using OS shell (PowerShell on Windows).
 */
export class LocalGuardedSandbox implements SandboxBackend {
  readonly mode = "local" as const;

  constructor(private readonly customShellPath?: string) {}

  async exec(command: string, options: SandboxExecOptions): Promise<SandboxExecResult> {
    if (isCatastrophicCommand(command)) {
      return {
        stdout: "",
        stderr: "Blocked catastrophic shell command by local sandbox guard.",
        exitCode: 126,
        timedOut: false,
      };
    }

    const customShell = this.customShellPath?.trim();
    if (customShell && fs.existsSync(customShell)) {
      const lower = path.basename(customShell).toLowerCase();
      if (lower.includes("pwsh") || lower.includes("powershell")) {
        const utf8Wrapped = wrapPowerShellCommand(command, true);
        return runSpawned(customShell, ["-NoProfile", "-NonInteractive", "-Command", utf8Wrapped], options);
      }
      return runSpawned(customShell, ["-c", command], options);
    }

    if (process.platform === "win32") {
      const utf8Wrapped = wrapPowerShellCommand(command, true);
      return runSpawned(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", utf8Wrapped],
        options,
      );
    }
    return runSpawned("/bin/sh", ["-c", command], options);
  }
}

/**
 * Persistent session Docker container sandbox:
 * Lazily starts ONE isolated container (`--network none`) and reuses it via `docker exec`
 * across all tool calls in the session, then removes it cleanly on dispose().
 */
export interface DockerSandboxSecurityOptions {
  /** Allow outbound network access (default false -> `--network none`). */
  allowNetwork?: boolean;
  /** Container memory limit (default "2g"). */
  memoryLimit?: string;
  /** Container CPU limit (default "2"). */
  cpus?: string;
  /** Max PIDs to prevent fork bombs (default 256). */
  pidsLimit?: number;
  /** Bounded /tmp tmpfs size (default "256m"). */
  tmpfsSize?: string;
}

/**
 * Builds hardened `docker run` arguments for unattended sandboxed command execution:
 * drops all Linux capabilities, forbids privilege escalation, caps PIDs/RAM/CPU,
 * mounts bounded noexec /tmp, and defaults to `--network none`.
 */
export function buildDockerRunArgs(
  absWorkspace: string,
  image: string,
  security: DockerSandboxSecurityOptions = {},
): string[] {
  const memory = security.memoryLimit?.trim() || "2g";
  const cpus = security.cpus?.trim() || "2";
  const pids = Math.max(32, Math.min(security.pidsLimit ?? 256, 2048));
  const tmpfsSize = security.tmpfsSize?.trim() || "256m";

  const args = [
    "run",
    "-d",
    "--rm",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges:true",
    "--pids-limit",
    String(pids),
    "--memory",
    memory,
    "--memory-swap",
    memory,
    "--cpus",
    cpus,
    "--tmpfs",
    `/tmp:rw,noexec,nosuid,size=${tmpfsSize}`,
  ];
  if (!security.allowNetwork) {
    args.push("--network", "none");
  }
  args.push("-v", `${absWorkspace}:/workspace`, "-w", "/workspace", image, "sleep", "infinity");
  return args;
}

/**
 * Safely maps a host cwd inside `workspaceRoot` to its `/workspace/...` path inside Docker.
 * Rejects any path escaping outside the mounted workspace root.
 */
export function resolveContainerWorkdir(workspaceRoot: string, requestedCwd: string): string {
  const absRoot = path.resolve(workspaceRoot);
  const absCwd = path.resolve(requestedCwd);
  const rel = path.relative(absRoot, absCwd);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`DockerSandbox refused cwd outside mounted workspace: ${requestedCwd}`);
  }
  if (!rel || rel === ".") return "/workspace";
  return `/workspace/${rel.replace(/\\/g, "/")}`;
}

export class DockerSandbox implements SandboxBackend {
  readonly mode = "docker" as const;
  private containerId: string | null = null;
  private mountedCwd: string | null = null;

  constructor(
    private readonly image: string,
    private readonly security: DockerSandboxSecurityOptions = {},
  ) {}

  private ensureContainer(cwd: string): string {
    const absWorkspace = path.resolve(cwd);
    if (this.containerId && this.mountedCwd) {
      // Reuse existing container if requested cwd is inside the already-mounted workspace
      const rel = path.relative(this.mountedCwd, absWorkspace);
      if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
        return this.containerId;
      }
    }
    this.dispose();
    const out = execFileSync(
      "docker",
      buildDockerRunArgs(absWorkspace, this.image, this.security),
      { encoding: "utf8", windowsHide: true },
    ).trim();
    this.containerId = out.slice(0, 12);
    this.mountedCwd = absWorkspace;
    return this.containerId;
  }

  async exec(command: string, options: SandboxExecOptions): Promise<SandboxExecResult> {
    if (isCatastrophicCommand(command)) {
      return { stdout: "", stderr: "Blocked catastrophic shell command by Docker sandbox guard.", exitCode: 126, timedOut: false };
    }
    let cid: string;
    let containerWorkdir = "/workspace";
    try {
      cid = this.ensureContainer(options.cwd);
      if (this.mountedCwd) containerWorkdir = resolveContainerWorkdir(this.mountedCwd, options.cwd);
    } catch (err) {
      return { stdout: "", stderr: `Docker 沙盒启动失败（请确认 Docker Desktop 已启动或改用 local / os-sandbox 模式）: ${(err as Error).message}`, exitCode: 1, timedOut: false };
    }
    return runSpawned("docker", ["exec", "-e", "PYTHONUTF8=1", "-w", containerWorkdir, cid, "sh", "-c", command], options);
  }

  dispose(): void {
    if (!this.containerId) return;
    try {
      execFileSync("docker", ["rm", "-f", this.containerId], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      // ignore if container already exited
    }
    this.containerId = null;
    this.mountedCwd = null;
  }
}

/**
 * Strips sensitive secret/credential environment variables and redirects temp paths
 * to an isolated per-session scratch directory.
 */
export function sanitizeEnvForSandbox(isolatedTmpDir: string): NodeJS.ProcessEnv {
  const secretKeyRe =
    /(api_?key|token|secret|password|passwd|credential|private_?key|^aws_|^openai_|^anthropic_|^google_|^gemini_|^deepseek_|^minimax_|^dashscope_|^moonshot_|^zhipu_|^azure_|^dancoder_|^tavily_|^brave_|^github_token|^gh_token|^npm_token$|^pypi_|^ssh_auth_sock$|^docker_auth_config$)/i;
  const clean: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (secretKeyRe.test(k)) continue;
    clean[k] = v;
  }
  clean.TEMP = isolatedTmpDir; clean.TMP = isolatedTmpDir; clean.TMPDIR = isolatedTmpDir;
  clean.DANCODER_SANDBOX = "os-sandbox"; clean.PYTHONUTF8 = "1"; clean.PYTHONIOENCODING = "utf-8";
  return clean;
}

function killProcessTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      // ignore if already exited
    }
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // ignore
      }
    }
  }
}

function hasBinary(bin: string): boolean {
  try {
    execFileSync(process.platform === "win32" ? "where" : "which", [bin], {
      stdio: "ignore",
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

let bwrapUsableCache: boolean | null = null;

function canUseBwrap(): boolean {
  if (bwrapUsableCache !== null) return bwrapUsableCache;
  if (process.platform !== "linux" || !hasBinary("bwrap")) {
    bwrapUsableCache = false;
    return false;
  }
  try {
    // Probe whether user namespaces & AppArmor actually permit unprivileged bwrap
    execFileSync("bwrap", ["--ro-bind", "/", "/", "--unshare-net", "--", "true"], {
      stdio: "ignore",
      timeout: 3000,
    });
    bwrapUsableCache = true;
  } catch {
    bwrapUsableCache = false;
  }
  return bwrapUsableCache;
}

/**
 * Node: native_os_light_sandbox
 * Cross-platform No-Docker OS lightweight sandbox:
 *  - Strips all secret env vars (*_API_KEY / *_TOKEN / *_SECRET / AWS_* / OPENAI_* / DANCODER_*)
 *  - Isolates TEMP/TMP to a per-session directory
 *  - Enforces full child process-tree termination on timeout/abort (Windows taskkill /T /F or POSIX -pid)
 *  - Auto-enhances with Linux `bwrap --unshare-net` or macOS `sandbox-exec` when available
 */
export class NativeOsSandbox implements SandboxBackend {
  readonly mode = "os-sandbox" as const;
  private isolatedTmpDir: string | null = null;

  private ensureTmpDir(): string {
    if (!this.isolatedTmpDir || !fs.existsSync(this.isolatedTmpDir)) {
      this.isolatedTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-ossb-"));
    }
    return this.isolatedTmpDir;
  }

  async exec(command: string, options: SandboxExecOptions): Promise<SandboxExecResult> {
    if (isCatastrophicCommand(command)) {
      return {
        stdout: "",
        stderr: `Blocked catastrophic command: "${command}"`,
        exitCode: 126,
        timedOut: false,
      };
    }

    const tmpDir = this.ensureTmpDir();
    const env = sanitizeEnvForSandbox(tmpDir);
    const absCwd = path.resolve(options.cwd);

    let bin: string;
    let args: string[];

    if (canUseBwrap()) {
      bin = "bwrap";
      args = [
        "--ro-bind",
        "/",
        "/",
        "--bind",
        tmpDir,
        "/tmp",
        "--bind",
        absCwd,
        absCwd,
        "--unshare-net",
        "--die-with-parent",
        "--chdir",
        absCwd,
        "--",
        "sh",
        "-c",
        command,
      ];
    } else if (process.platform === "darwin" && fs.existsSync("/usr/bin/sandbox-exec")) {
      const escSeatbelt = (p: string) => p.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const profile = `(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath "${escSeatbelt(absCwd)}") (subpath "${escSeatbelt(tmpDir)}") (literal "/dev/null"))`;
      bin = "/usr/bin/sandbox-exec";
      args = ["-p", profile, "/bin/sh", "-c", command];
    } else if (process.platform === "win32") {
      const wrapped = wrapPowerShellCommand(command, true);
      bin = "powershell.exe";
      args = ["-NoProfile", "-NonInteractive", "-Command", wrapped];
    } else {
      bin = "sh";
      args = ["-c", command];
    }

    return new Promise((resolve) => {
      const child = spawn(bin, args, {
        cwd: absCwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32",
      });

      const stdoutBuf = createBoundedStreamCollector(MAX_SANDBOX_STREAM_BYTES, options.onOutput);
      const stderrBuf = createBoundedStreamCollector(MAX_SANDBOX_STREAM_BYTES, options.onOutput);
      let timedOut = false;
      let finished = false;

      const finish = (code: number) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        options.abortSignal?.removeEventListener("abort", onAbort);
        resolve({ stdout: stdoutBuf.value(), stderr: stderrBuf.value(), exitCode: code, timedOut });
      };

      const onAbort = () => {
        stderrBuf.appendNote("\n[Aborted by user]");
        killProcessTree(child.pid);
        finish(130);
      };

      const timer = setTimeout(() => {
        timedOut = true;
        stderrBuf.appendNote(`\n[os-sandbox timed out after ${options.timeoutMs}ms]`);
        killProcessTree(child.pid);
        finish(124);
      }, options.timeoutMs);

      if (options.abortSignal?.aborted) {
        onAbort();
        return;
      }
      options.abortSignal?.addEventListener("abort", onAbort, { once: true });

      child.stdout?.on("data", (buf: Buffer) => stdoutBuf.push(buf));
      child.stderr?.on("data", (buf: Buffer) => stderrBuf.push(buf));
      child.on("error", (err) => {
        stderrBuf.appendNote(`\n${err.message}`);
        finish(1);
      });
      child.on("close", (code) => {
        finish(code ?? 0);
      });
    });
  }

  dispose(): void {
    if (!this.isolatedTmpDir) return;
    try {
      fs.rmSync(this.isolatedTmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
    this.isolatedTmpDir = null;
  }
}

export function createSandboxBackend(config: DanCoderConfig): SandboxBackend {
  if (config.sandboxMode === "docker") {
    return new DockerSandbox(config.dockerImage);
  }
  if (config.sandboxMode === "os-sandbox") {
    return new NativeOsSandbox();
  }
  return new LocalGuardedSandbox(config.customShellPath);
}
