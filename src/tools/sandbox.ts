import path from "node:path";
import { spawn } from "node:child_process";
import type {
  DanCoderConfig,
  SandboxBackend,
  SandboxExecOptions,
  SandboxExecResult,
} from "../contracts/types.js";

/**
 * Resolves a path strictly inside workspaceRoot, blocking path traversal escapes.
 */
export function resolveSafePath(workspaceRoot: string, targetPath: string): string {
  const root = path.resolve(workspaceRoot);
  const resolved = path.resolve(root, targetPath);
  const rel = path.relative(root, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path escape blocked: "${targetPath}" resolves outside workspace root.`);
  }
  return resolved;
}

const CATASTROPHIC_PATTERNS: RegExp[] = [
  /\brm\s+-rf\s+\/(\s|$)/i,
  /\bdel\s+\/s\s+\/q\s+[a-z]:\\/i,
  /\bformat\s+[a-z]:/i,
  /\bmkfs\./i,
  /\bdd\s+if=.*of=\/dev\//i,
];

export function isCatastrophicCommand(command: string): boolean {
  return CATASTROPHIC_PATTERNS.some((re) => re.test(command));
}

function runSpawned(
  file: string,
  args: string[],
  options: SandboxExecOptions,
): Promise<SandboxExecResult> {
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd: options.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const killTree = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 1500).unref();
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, options.timeoutMs);

    const onAbort = () => {
      killTree();
    };
    if (options.abortSignal?.aborted) {
      onAbort();
    } else {
      options.abortSignal?.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout?.on("data", (d: Buffer) => {
      const text = d.toString("utf8");
      stdout += text;
      options.onOutput?.(text);
    });
    child.stderr?.on("data", (d: Buffer) => {
      const text = d.toString("utf8");
      stderr += text;
      options.onOutput?.(text);
    });

    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.abortSignal?.removeEventListener("abort", onAbort);
      resolve({
        stdout,
        stderr: timedOut ? `${stderr}\n[Command timed out after ${options.timeoutMs}ms]`.trim() : stderr,
        exitCode: timedOut ? 124 : code,
        timedOut,
      });
    };

    child.on("error", (err) => {
      stderr += `\n${err.message}`;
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

  async exec(command: string, options: SandboxExecOptions): Promise<SandboxExecResult> {
    if (isCatastrophicCommand(command)) {
      return {
        stdout: "",
        stderr: "Blocked catastrophic shell command by local sandbox guard.",
        exitCode: 126,
        timedOut: false,
      };
    }

    if (process.platform === "win32") {
      const utf8Wrapped = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ${command}`;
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
 * Optional Docker container sandbox: mounts workspace at /workspace with --network none.
 */
export class DockerSandbox implements SandboxBackend {
  readonly mode = "docker" as const;

  constructor(private readonly image: string) {}

  async exec(command: string, options: SandboxExecOptions): Promise<SandboxExecResult> {
    const absWorkspace = path.resolve(options.cwd);
    const args = [
      "run",
      "--rm",
      "--network",
      "none",
      "-v",
      `${absWorkspace}:/workspace`,
      "-w",
      "/workspace",
      this.image,
      "sh",
      "-c",
      command,
    ];
    return runSpawned("docker", args, options);
  }
}

export function createSandboxBackend(config: DanCoderConfig): SandboxBackend {
  if (config.sandboxMode === "docker") {
    return new DockerSandbox(config.dockerImage);
  }
  return new LocalGuardedSandbox();
}
