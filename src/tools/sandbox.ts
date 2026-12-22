import crypto from "node:crypto";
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
import {
  buildWslBwrapArgs,
  ensureWindowsSandboxRunner,
  prepareWindowsSandboxWorkspace,
  resolveWindowsSandboxEngine,
} from "./windowsNativeSandbox.js";

export { getTrustedReadOnlyRoots, resolveSafePath, resolveSafeReadPath } from "./pathSafety.js";
import { createBoundedStreamCollector, isCatastrophicCommand, wrapPowerShellCommand } from "./sandboxShellGuards.js";
export {
  getDestructiveCommandWarning,
  getSensitiveTargetMutationBlockReason,
  hasDangerousShellPrimitive,
  interpretShellExitCode,
  isCatastrophicCommand,
  normalizePowerShellAltDashes,
} from "./sandboxShellGuards.js";
import { buildSafeLocalShellEnv } from "./securityPolicies.js";

const MAX_SANDBOX_STREAM_BYTES = 4 * 1024 * 1024;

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
    "run", "-d", "--rm", "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges:true",
    "--pids-limit", String(pids),
    "--memory", memory, "--memory-swap", memory,
    "--cpus", cpus,
    "--tmpfs", `/tmp:rw,noexec,nosuid,size=${tmpfsSize}`,
  ];
  if (!security.allowNetwork) args.push("--network", "none");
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
  const cmpRoot = process.platform === "win32" ? absRoot.toLowerCase() : absRoot;
  const cmpCwd = process.platform === "win32" ? absCwd.toLowerCase() : absCwd;
  const cmpRel = path.relative(cmpRoot, cmpCwd);
  if (cmpRel.startsWith("..") || path.isAbsolute(cmpRel)) {
    throw new Error(`DockerSandbox refused cwd outside mounted workspace: ${requestedCwd}`);
  }
  if (!cmpRel || cmpRel === ".") return "/workspace";
  const suffix = absCwd.slice(absRoot.length).replace(/^[\\/]+/, "").replace(/\\/g, "/");
  return `/workspace/${suffix || cmpRel.replace(/\\/g, "/")}`;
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
  clean.NPM_CONFIG_CACHE = path.join(isolatedTmpDir, "npm-cache");
  clean.PIP_CACHE_DIR = path.join(isolatedTmpDir, "pip-cache");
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
export type SandboxSafetyStatus = "isolated" | "write_isolated" | "degraded" | "not_supported";

export class NativeOsSandbox implements SandboxBackend {
  readonly mode = "os-sandbox" as const;
  private isolatedTmpDir: string | null = null;
  private cachedSafetyStatus: SandboxSafetyStatus | null = null;
  private prepareFailedReason: string | null = null;

  constructor(private readonly probeCommand?: (bin: string, args: string[]) => boolean) {}

  private checkBin(bin: string, args: string[]): boolean {
    if (this.probeCommand) return this.probeCommand(bin, args);
    try {
      execFileSync(bin, args, { stdio: "ignore", timeout: 1500, windowsHide: true });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Honestly reports OS-level isolation active on the current host:
   * - Linux (`bwrap`) / macOS (`sandbox-exec`) / Windows (`wsl-bwrap`) -> "isolated" (full FS + network)
   * - Windows native kernel (`native-mic`: Low Integrity S-1-16-4096 + Restricted Token + Job Object) -> "write_isolated"
   * - Fallback without kernel guard -> "degraded" (if Docker available) or "not_supported"
   */
  getSafetyStatus(): SandboxSafetyStatus {
    if (this.prepareFailedReason) return "degraded";
    if (this.cachedSafetyStatus !== null) return this.cachedSafetyStatus;
    if (process.platform === "linux") {
      this.cachedSafetyStatus = canUseBwrap() ? "isolated" : "not_supported";
    } else if (process.platform === "darwin") {
      this.cachedSafetyStatus = fs.existsSync("/usr/bin/sandbox-exec") ? "isolated" : "not_supported";
    } else if (process.platform === "win32") {
      const engine = resolveWindowsSandboxEngine(this.probeCommand);
      if (engine === "wsl-bwrap") {
        this.cachedSafetyStatus = "isolated";
      } else if (engine === "native-mic") {
        this.cachedSafetyStatus = "write_isolated";
      } else {
        this.cachedSafetyStatus = this.checkBin("docker", ["info"]) ? "degraded" : "not_supported";
      }
    } else {
      this.cachedSafetyStatus = "not_supported";
    }
    return this.cachedSafetyStatus;
  }

  private ensureTmpDir(): string {
    if (!this.isolatedTmpDir || !fs.existsSync(this.isolatedTmpDir)) {
      this.isolatedTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-ossb-"));
    }
    return this.isolatedTmpDir;
  }

  async exec(command: string, options: SandboxExecOptions): Promise<SandboxExecResult> {
    if (isCatastrophicCommand(command)) {
      return { stdout: "", stderr: `Blocked catastrophic command: "${command}"`, exitCode: 126, timedOut: false };
    }

    const winEngine = process.platform === "win32" ? resolveWindowsSandboxEngine(this.probeCommand) : "none";
    if (
      process.platform === "win32" &&
      winEngine !== "wsl-bwrap" &&
      (process.env.DANCODER_SANDBOX_FORCE_FAIL_WINDOWS === "1" || process.env.DANCODER_SANDBOX_STRICT_OS === "1")
    ) {
      return {
        stdout: "",
        stderr:
          "Blocked by strict os-sandbox policy: full network+FS namespace isolation on Windows requires WSL2+bwrap or sandboxMode='docker'.",
        exitCode: 126,
        timedOut: false,
      };
    }

    const tmpDir = this.ensureTmpDir();
    const env = sanitizeEnvForSandbox(tmpDir);
    const absCwd = path.resolve(options.cwd);

    let bin: string;
    let args: string[];
    let tempScriptPath: string | null = null;

    if (canUseBwrap()) {
      bin = "bwrap";
      args = ["--ro-bind", "/", "/", "--bind", tmpDir, "/tmp", "--bind", absCwd, absCwd, "--unshare-net", "--die-with-parent", "--chdir", absCwd, "--", "sh", "-c", command];
    } else if (process.platform === "darwin" && fs.existsSync("/usr/bin/sandbox-exec")) {
      const escSeatbelt = (p: string) => p.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const profile = `(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath "${escSeatbelt(absCwd)}") (subpath "${escSeatbelt(tmpDir)}") (literal "/dev/null"))`;
      bin = "/usr/bin/sandbox-exec";
      args = ["-p", profile, "/bin/sh", "-c", command];
    } else if (process.platform === "win32") {
      if (winEngine === "wsl-bwrap") {
        bin = "wsl.exe";
        args = buildWslBwrapArgs(absCwd, command);
      } else {
        const runnerExe = winEngine === "native-mic" ? ensureWindowsSandboxRunner() : null;
        const wrapped = wrapPowerShellCommand(command, true);
        if (runnerExe) {
          const prep = prepareWindowsSandboxWorkspace(absCwd, tmpDir);
          if (!prep.ok) {
            this.prepareFailedReason = `Failed to apply Low Mandatory Integrity label on: ${prep.failedPaths.join(", ")}`;
            return {
              stdout: "",
              stderr: `[os-sandbox] Refused to silently degrade: ${this.prepareFailedReason}. Check NTFS permissions or switch sandboxMode to "docker" / "local".`,
              exitCode: 126,
              timedOut: false,
            };
          }
          this.prepareFailedReason = null;
          tempScriptPath = path.join(tmpDir, `sb-${crypto.randomBytes(6).toString("hex")}.ps1`);
          fs.writeFileSync(tempScriptPath, `\uFEFF${wrapped}`, "utf8");
          bin = runnerExe;
          args = [absCwd, "powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", tempScriptPath];
        } else {
          this.prepareFailedReason = "Windows native sandbox runner unavailable";
          return {
            stdout: "",
            stderr: `[os-sandbox] Windows native sandbox runner is unavailable (no WSL2+bwrap and no native MIC runner). Switch sandboxMode to "docker" or "local" explicitly.`,
            exitCode: 126,
            timedOut: false,
          };
        }
      }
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
        if (tempScriptPath) {
          try { fs.rmSync(tempScriptPath, { force: true }); } catch { /* ignore */ }
        }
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
