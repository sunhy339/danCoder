import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { resolveSafePath } from "../tools/sandbox.js";
import { buildSafeSpawnSpec } from "./winSpawnHelper.js";

function runQuickCheck(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs = 8000,
): Promise<{ exitCode: number; output: string }> {
  return new Promise((resolve) => {
    let spec: ReturnType<typeof buildSafeSpawnSpec>;
    try {
      spec = buildSafeSpawnSpec(command, args);
    } catch {
      resolve({ exitCode: 0, output: "" });
      return;
    }
    const child = spawn(spec.file, spec.args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
    });
    const MAX_OUT = 256 * 1024;
    let out = "";
    const timer = setTimeout(() => {
      try {
        if (process.platform === "win32" && child.pid) {
          execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {}).unref();
        } else {
          child.kill("SIGKILL");
        }
      } catch {
        // ignore
      }
      resolve({ exitCode: 124, output: "" });
    }, timeoutMs);

    child.stdout?.on("data", (d: Buffer) => {
      if (out.length < MAX_OUT) out += d.toString("utf8");
    });
    child.stderr?.on("data", (d: Buffer) => {
      if (out.length < MAX_OUT) out += d.toString("utf8");
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ exitCode: 0, output: "" });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? 0, output: out.trim() });
    });
  });
}

/**
 * Node: lsp_diagnostics
 * Provides immediate post-edit syntax/type diagnostics for JSON, Python, and TypeScript
 * via PostToolUse middleware so the LLM self-corrects on the very next step.
 */
export class DiagnosticsEngine {
  constructor(private readonly workspaceRoot: string) {}

  async diagnoseFile(rawPath: string): Promise<string[]> {
    let abs: string;
    try {
      abs = resolveSafePath(this.workspaceRoot, rawPath);
    } catch {
      return [];
    }
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return [];

    const ext = path.extname(abs).toLowerCase();

    // 1. JSON instant in-process validation
    if (ext === ".json") {
      try {
        JSON.parse(fs.readFileSync(abs, "utf8"));
        return [];
      } catch (err) {
        return [`[Diagnostics:JSON] ${rawPath}: ${(err as Error).message}`];
      }
    }

    // 2. Python syntax validation via py_compile
    if (ext === ".py") {
      const res = await runQuickCheck("python", ["-m", "py_compile", abs], this.workspaceRoot, 5000);
      if (res.exitCode !== 0 && res.output) {
        return [`[Diagnostics:Python]\n${res.output.slice(0, 1200)}`];
      }
      return [];
    }

    // 3. TypeScript / TSX validation via local tsc --noEmit filtered to the edited file
    if ((ext === ".ts" || ext === ".tsx") && fs.existsSync(path.join(this.workspaceRoot, "tsconfig.json"))) {
      const localTsc = path.join(
        this.workspaceRoot,
        "node_modules",
        ".bin",
        process.platform === "win32" ? "tsc.cmd" : "tsc",
      );
      if (!fs.existsSync(localTsc)) return [];

      const res = await runQuickCheck(localTsc, ["--noEmit", "--pretty", "false"], this.workspaceRoot, 10000);
      if (res.exitCode !== 0 && res.output) {
        const relNorm = path.relative(this.workspaceRoot, abs).replace(/\\/g, "/").toLowerCase();
        const fileErrors = res.output
          .split(/\r?\n/)
          .filter((line) => line.replace(/\\/g, "/").toLowerCase().includes(relNorm))
          .slice(0, 10);
        if (fileErrors.length > 0) {
          return [`[Diagnostics:TypeScript]\n${fileErrors.join("\n")}`];
        }
      }
    }

    // 4. Go fallback check via `go vet`
    if (ext === ".go" && fs.existsSync(path.join(this.workspaceRoot, "go.mod"))) {
      const res = await runQuickCheck("go", ["vet", "./..."], this.workspaceRoot, 8000);
      if (res.exitCode !== 0 && res.output) {
        return [`[Diagnostics:Go]\n${res.output.slice(0, 1200)}`];
      }
    }

    // 5. Rust fallback check via `cargo check`
    if (ext === ".rs" && fs.existsSync(path.join(this.workspaceRoot, "Cargo.toml"))) {
      const res = await runQuickCheck("cargo", ["check", "--quiet", "--message-format=short"], this.workspaceRoot, 10000);
      if (res.exitCode !== 0 && res.output) {
        return [`[Diagnostics:Rust]\n${res.output.slice(0, 1200)}`];
      }
    }

    return [];
  }
}
