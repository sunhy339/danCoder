import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { SandboxBackend } from "../contracts/types.js";

const CODE_FILE_EXT_RE =
  /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|kts|cpp|cc|cxx|c|h|hpp|cs|rb|php|swift|scala|dart|zig|lua|ex|exs|sql|tf|hcl|sh|bash|ps1|proto|graphql|gql|yaml|yml|toml|dockerfile|json|css|scss|html|htm|vue|svelte)$/i;

const FRONTEND_UI_EXT_RE = /\.(?:tsx|jsx|html|htm|vue|svelte)$/i;

const IGNORED_BUILD_OUTPUT_DIR_RE =
  /(?:^|\/)(?:dist|build|\.next|\.nuxt|out|coverage|node_modules|\.vite|\.turbo|target|release)\//i;

export function isTrackedCodeFilePath(filePath: string): boolean {
  const norm = filePath.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!norm || IGNORED_BUILD_OUTPUT_DIR_RE.test(norm)) return false;
  return CODE_FILE_EXT_RE.test(norm);
}

export function isFrontendUiFilePath(filePath: string): boolean {
  return FRONTEND_UI_EXT_RE.test(filePath.trim());
}

const TRIVIAL_NON_VERIFY_CMD_RE =
  /^\s*(?:(?:node|python3?|npm|pnpm|yarn|bun|go|cargo|java|javac|mvn|gradle|dotnet|git)\s+(?:-v|--version|version|help|--help)|ls|dir|pwd|cd|echo|cat|type|head|tail|Get-Content|Get-ChildItem|git\s+(?:status|log|diff|branch))\b/i;

const REAL_VERIFY_CMD_RE =
  /\b(?:vitest|jest|pytest|unittest|py_compile|mypy|flake8|ruff\s+check|eslint|biome\s+check|tsc\b|playwright|cypress|mocha|ava\b|tap\b|bun\s+test|deno\s+(?:test|check)|npm(?:\.cmd)?\s+(?:test|run\s+(?:test|build|typecheck|lint|check|verify))|pnpm\s+(?:test|build|typecheck|lint|check|run\s+(?:test|build|typecheck|lint|check))|yarn\s+(?:test|build|typecheck|lint|check)|npx(?:\.cmd)?\s+(?:vitest|jest|tsc|eslint|biome|tsx\s+--test|playwright)|node(?:\.exe)?\s+(?:--test|--check|[^\s;|&]*\.(?:test|spec)\.[cm]?js\b)|(?:uv\s+run|poetry\s+run)\s+(?:pytest|mypy|ruff|unittest)|python3?\s+-m\s+(?:pytest|unittest|py_compile|mypy|ruff|flake8)|go\s+(?:test|vet|build)|cargo\s+(?:test|check|clippy|build)|mvn(?:\.cmd)?\b[^\n]*\b(?:test|verify|compile|test-compile|package|check)\b|(?:\.\/)?gradlew?(?:\.bat)?\b[^\n]*\b(?:test|check|build|compileJava|testClasses)\b|javac\b|dotnet\s+(?:test|build)|ctest\b|cmake\s+--build|make\s+(?:test|check|build)|just\s+(?:test|check|verify|build)|flutter\s+(?:test|analyze)|dart\s+(?:test|analyze)|zig\s+build\s+test|bazel\s+(?:test|build)|terraform\s+(?:validate|plan)|helm\s+lint|sqlfluff\s+lint|hadolint\b|rspec\b|phpunit\b|mix\s+test|swift\s+test)\b/i;

function matchesConfiguredVerifyCommand(command: string, configuredVerifyCommands?: string[]): boolean {
  if (!configuredVerifyCommands || configuredVerifyCommands.length === 0) return false;
  const normCmd = command.trim().replace(/\s+/g, " ").toLowerCase();
  if (!normCmd) return false;
  for (const cfg of configuredVerifyCommands) {
    const normCfg = cfg.trim().replace(/\s+/g, " ").toLowerCase();
    if (!normCfg) continue;
    if (normCmd === normCfg || normCmd.includes(normCfg)) return true;
  }
  return false;
}

/**
 * Returns true only for genuine build/compile/typecheck/lint/test shell commands
 * OR any project-configured `verifyCommands`, rejecting trivial info commands like
 * `node -v` while recognizing polyglot + IaC + custom-script ecosystems.
 */
export function isVerificationShellCommand(command: string, configuredVerifyCommands?: string[]): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  if (matchesConfiguredVerifyCommand(trimmed, configuredVerifyCommands)) return true;
  if (TRIVIAL_NON_VERIFY_CMD_RE.test(trimmed) && !/[;&|]/.test(trimmed)) {
    return false;
  }
  return REAL_VERIFY_CMD_RE.test(trimmed);
}

function isVerifierRoleLabel(role: string, verifierRoleNames?: ReadonlySet<string>): boolean {
  const norm = role.trim().toLowerCase();
  if (!norm) return false;
  if (verifierRoleNames?.has(norm)) return true;
  return norm === "verification" || /\b(?:verif|qa|tester|test-runner|audit)\b|验收|验货/.test(norm);
}

export function isBrowserVerificationTool(
  toolName: string,
  args: Record<string, unknown>,
  isError: boolean,
  options?: { verifierRoleNames?: ReadonlySet<string> },
): boolean {
  if (isError) return false;
  if (toolName === "web_smoke_check") {
    return true;
  }
  if (toolName === "web_browser_snapshot" || toolName === "web_browser_act") {
    return args.screenshot !== false;
  }
  if (toolName === "verify_work" && typeof args.smoke_url === "string" && args.smoke_url.trim().length > 0) {
    return true;
  }
  if (toolName === "delegate_subagent" && isVerifierRoleLabel(String(args.role ?? ""), options?.verifierRoleNames)) {
    return true;
  }
  return false;
}

export function needsUiBrowserVerification(modifiedPaths: string[], browserVerified: boolean): boolean {
  if (browserVerified) return false;
  const uiFiles = modifiedPaths.filter((p) => isFrontendUiFilePath(p));
  if (uiFiles.length === 0) return false;
  const hasHtmlEntry = uiFiles.some((p) => /\.html?$/i.test(p));
  return hasHtmlEntry || modifiedPaths.length >= 2;
}

export function buildUiBrowserGateReminder(modifiedPaths: string[]): string {
  const uiList = modifiedPaths.filter((p) => isFrontendUiFilePath(p)).slice(0, 5).join(", ");
  return (
    `<system-reminder>UI Browser Verification Gate: You built/modified frontend UI files [${uiList}] without observing the rendered page in a real headless browser. ` +
    `A build check alone cannot catch visual overlaps/clipping or dead buttons. ` +
    `Before giving your final answer, either dispatch delegate_subagent(role="Verification") or run headless web_browser_open -> web_browser_snapshot(screenshot=true) -> web_browser_act on the running loopback app to visually inspect the layout, verify 0 console/HTTP errors, and confirm zero [no-handler?] / NO-OP CLICK dead controls (then stop any temp server).</system-reminder>`
  );
}

/**
 * Unified language-agnostic signal determining whether a tool call counts as real
 * post-edit verification evidence.
 */
export function isVerificationToolResult(
  toolName: string,
  args: Record<string, unknown>,
  isError: boolean,
  options?: { configuredVerifyCommands?: string[]; verifierRoleNames?: ReadonlySet<string> },
): boolean {
  if (isError) return false;
  if (
    toolName === "lsp_diagnostics" ||
    toolName === "verify_work" ||
    toolName === "web_smoke_check" ||
    toolName === "web_browser_snapshot" ||
    toolName === "web_browser_act"
  ) {
    return true;
  }
  if (toolName === "delegate_subagent" && isVerifierRoleLabel(String(args.role ?? ""), options?.verifierRoleNames)) {
    return true;
  }
  if (toolName === "run_shell") {
    return isVerificationShellCommand(String(args.command ?? ""), options?.configuredVerifyCommands);
  }
  return false;
}

export interface ResolvedVerifyCommands {
  commands: string[];
  source: "config" | "manifest" | "none";
}

function isSafeNonInteractiveScript(script: string): boolean {
  const s = script.trim();
  if (!s || /no test specified/i.test(s)) return false;
  if (/\b(?:watch|dev|serve|start|preview)\b/i.test(s) && !/--watchAll=false|--run\b|vitest\s+run\b/i.test(s)) {
    return false;
  }
  return true;
}

/**
 * Unified verification command resolver shared by Auto-Verification Sensor, Subagents, and /goal:
 * Priority 1: Project/user configured `verifyCommands` (100% repo-owned, zero rigidity).
 * Priority 2: Safe, non-interactive ecosystem manifest detection (Node/TS/Bun/Python/Java/Go/Rust/.NET).
 */
export function resolveWorkspaceVerifyCommands(
  workspaceRoot: string,
  configuredVerifyCommands?: string[],
  options?: { includeBuildWithTest?: boolean },
): ResolvedVerifyCommands {
  const configured = (configuredVerifyCommands ?? [])
    .map((c) => c.trim())
    .filter(Boolean);
  if (configured.length > 0) {
    return { commands: configured.slice(0, 3), source: "config" };
  }

  // 1. Node / JS / TS / Bun (package.json)
  const pkgPath = path.join(workspaceRoot, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> };
      const scripts = pkg.scripts ?? {};
      const testScript = String(scripts.test ?? "").trim();
      const buildScript = String(scripts.build ?? "").trim();
      const typecheckScript = String(scripts.typecheck ?? "").trim();

      const hasFastTest =
        isSafeNonInteractiveScript(testScript) &&
        /^(?:node\s+--test\b|npx\s+vitest\s+run\b|vitest\s+run\b|jest\b|npx\s+jest\b|bun\s+test\b|tsx\s+--test\b|mocha\b|ava\b|tap\b)/i.test(
          testScript,
        );
      const hasAnySafeTest = isSafeNonInteractiveScript(testScript);

      if (options?.includeBuildWithTest) {
        if (buildScript && hasAnySafeTest) {
          const combined =
            process.platform === "win32"
              ? "npm run build; if ($LASTEXITCODE -eq 0) { npm test }"
              : "npm run build && npm test";
          return { commands: [combined], source: "manifest" };
        }
        if (hasAnySafeTest) return { commands: ["npm test"], source: "manifest" };
        if (buildScript) return { commands: ["npm run build"], source: "manifest" };
        if (typecheckScript) return { commands: ["npm run typecheck"], source: "manifest" };
      } else {
        if (hasFastTest) return { commands: ["npm test"], source: "manifest" };
        if (typecheckScript) return { commands: ["npm run typecheck"], source: "manifest" };
      }
    } catch {
      // ignore malformed package.json
    }
  }

  // 2. Rust (Cargo.toml)
  if (fs.existsSync(path.join(workspaceRoot, "Cargo.toml"))) {
    return {
      commands: [options?.includeBuildWithTest ? "cargo check" : "cargo check --quiet"],
      source: "manifest",
    };
  }

  // 3. Go (go.mod)
  if (fs.existsSync(path.join(workspaceRoot, "go.mod"))) {
    return { commands: ["go test ./..."], source: "manifest" };
  }

  // 4. Java / Kotlin (Maven / Gradle)
  if (fs.existsSync(path.join(workspaceRoot, "pom.xml"))) {
    return {
      commands: [options?.includeBuildWithTest ? "mvn -q test" : "mvn -q test-compile"],
      source: "manifest",
    };
  }
  if (
    fs.existsSync(path.join(workspaceRoot, "build.gradle")) ||
    fs.existsSync(path.join(workspaceRoot, "build.gradle.kts"))
  ) {
    const hasWinWrapper = fs.existsSync(path.join(workspaceRoot, "gradlew.bat"));
    const hasUnixWrapper = fs.existsSync(path.join(workspaceRoot, "gradlew"));
    const gradleBin =
      process.platform === "win32" && hasWinWrapper
        ? ".\\gradlew.bat"
        : hasUnixWrapper
          ? "./gradlew"
          : "gradle";
    return {
      commands: [`${gradleBin} ${options?.includeBuildWithTest ? "test" : "testClasses"}`],
      source: "manifest",
    };
  }

  // 5. Python (pyproject.toml / pytest.ini / tests dir)
  const pyprojectPath = path.join(workspaceRoot, "pyproject.toml");
  if (fs.existsSync(pyprojectPath)) {
    try {
      const raw = fs.readFileSync(pyprojectPath, "utf8");
      if (/pytest/i.test(raw)) {
        return {
          commands: [options?.includeBuildWithTest ? "pytest" : "python -m pytest -q --maxfail=3"],
          source: "manifest",
        };
      }
    } catch {
      // ignore
    }
  }
  if (
    fs.existsSync(path.join(workspaceRoot, "pytest.ini")) ||
    (fs.existsSync(path.join(workspaceRoot, "tests")) && hasPyTestFiles(path.join(workspaceRoot, "tests")))
  ) {
    return {
      commands: [options?.includeBuildWithTest ? "pytest" : "python -m pytest -q --maxfail=3"],
      source: "manifest",
    };
  }

  // 6. .NET / C# (*.csproj / *.sln)
  try {
    const topEntries = fs.readdirSync(workspaceRoot);
    if (topEntries.some((f) => /\.(?:csproj|sln)$/i.test(f))) {
      return {
        commands: [options?.includeBuildWithTest ? "dotnet test --nologo" : "dotnet build --no-restore --nologo -v quiet"],
        source: "manifest",
      };
    }
  } catch {
    // ignore
  }

  return { commands: [], source: "none" };
}

function hasPyTestFiles(dirPath: string): boolean {
  try {
    return fs.readdirSync(dirPath).some((f) => /(?:^test_.*\.py$|_test\.py$)/i.test(f));
  } catch {
    return false;
  }
}

/**
 * Builds a strict, language-agnostic Verification Gate reminder with NO verbal escape hatch.
 */
export function buildHardVerificationGateReminder(
  attempt: number,
  modifiedPaths: string[],
  configuredVerifyCommands?: string[],
): string {
  const fileList = modifiedPaths.slice(0, 6).join(", ") || "code files";
  const cfgHint =
    configuredVerifyCommands && configuredVerifyCommands.length > 0
      ? ` Run configured verification command(s): ${configuredVerifyCommands.map((c) => `\`${c}\``).join(", ")}.`
      : " Inspect the workspace manifest (e.g. package.json, pom.xml, build.gradle, pyproject.toml, Cargo.toml, go.mod, Makefile, or .github/workflows) and run the relevant build, compile, typecheck, lint, or test command via `run_shell` (or `lsp_diagnostics` / `web_smoke_check`).";

  if (attempt >= 2) {
    return (
      `<system-reminder>Verification Gate (FINAL BLOCK ${attempt}/2): You replied with prose only without executing ANY verification tool after editing [${fileList}]. ` +
      `Do NOT claim changes are verified by reading them.${cfgHint} ` +
      `Execute a real verification tool call now and confirm exit code 0 before summarizing.</system-reminder>`
    );
  }
  return (
    `<system-reminder>Verification Gate: You modified [${fileList}] without running a build, compile, typecheck, lint, or test verification tool afterward.${cfgHint} ` +
    `Run a real verification command (tool execution, not prose confirmation) before giving your final answer.</system-reminder>`
  );
}

/**
 * Returns true ONLY when the assistant's draft final reply is genuinely handing control back
 * to the user (explicit confirmation/choice/blocker), rejecting bare rhetorical trailing `?`
 * that lazy models use to stop halfway through an active plan.
 */
export function isGenuineHandbackToUser(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const tail = trimmed.slice(-320);
  if (
    /(?:请确认|是否继续|要不要继续|是否需要我|请你选择|等你确认|待你确认|需要你的|请提供|已阻塞|无法继续|下一步.*(?:确认|决定|选择)|would you like|please confirm|let me know|before i proceed|shall i continue|ready for your review|blocked by|waiting for your)/i.test(
      tail,
    )
  ) {
    return true;
  }
  // Only treat a trailing question mark as handback when it asks for user input/decision,
  // not a generic sign-off like "你觉得怎么样？" or "还有其他需要吗？".
  if (/[?？]\s*$/.test(tail)) {
    const lastLine = tail.split(/\r?\n/).pop()?.trim() ?? tail;
    if (/(?:哪个|哪种|哪一个|哪项|是否|要不要|希望|方案|偏好|权限|密码|密钥|token|key|which|what should|how should|prefer|confirm|approve|proceed)/i.test(lastLine)) {
      return true;
    }
  }
  return false;
}

const MAX_FINGERPRINT_HASH_BYTES = 256 * 1024;

function computeFileFingerprint(workspaceRoot: string, relPath: string): string {
  try {
    const abs = path.resolve(workspaceRoot, relPath);
    const stat = fs.statSync(abs);
    if (!stat.isFile()) return "nonfile";
    if (stat.size <= MAX_FINGERPRINT_HASH_BYTES) {
      const hash = crypto.createHash("sha1").update(fs.readFileSync(abs)).digest("hex").slice(0, 16);
      return `${stat.size}:${hash}`;
    }
    return `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
  } catch {
    return "missing";
  }
}

/**
 * Captures dirty/untracked code files with content fingerprints via `git status --porcelain`
 * so `run_shell` commands that modify already-dirty or untracked source files cannot bypass
 * editEpoch invalidation or Verification Gate tracking.
 */
export function snapshotGitDirtyFiles(workspaceRoot: string): Set<string> | null {
  try {
    const out = execFileSync("git", ["-c", "core.quotepath=false", "status", "--porcelain", "-uall"], {
      cwd: workspaceRoot,
      encoding: "utf8",
      timeout: 1500,
      maxBuffer: 512 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const set = new Set<string>();
    for (const line of out.split(/\r?\n/)) {
      if (line.length < 4) continue;
      const rawPath = line.slice(3).trim().replace(/^"(.*)"$/, "$1");
      const target = rawPath.includes(" -> ") ? rawPath.split(" -> ").pop()!.trim() : rawPath;
      if (target && isTrackedCodeFilePath(target)) {
        const fp = computeFileFingerprint(workspaceRoot, target);
        set.add(`${line.slice(0, 2)}:${target}|${fp}`);
      }
    }
    return set;
  } catch {
    return null;
  }
}

export function detectShellCodeEdits(
  workspaceRoot: string,
  baseline: Set<string> | null,
): { changedPaths: string[]; nextSnapshot: Set<string> | null } {
  if (!baseline) return { changedPaths: [], nextSnapshot: null };
  const current = snapshotGitDirtyFiles(workspaceRoot);
  if (!current) return { changedPaths: [], nextSnapshot: baseline };
  const changedPaths = new Set<string>();
  const extractPath = (entry: string): string => {
    const colon = entry.indexOf(":");
    const rest = colon >= 0 ? entry.slice(colon + 1) : entry;
    const pipe = rest.lastIndexOf("|");
    return pipe >= 0 ? rest.slice(0, pipe) : rest;
  };
  for (const entry of current) {
    if (!baseline.has(entry)) {
      const rel = extractPath(entry);
      if (rel) changedPaths.add(rel);
    }
  }
  for (const entry of baseline) {
    if (!current.has(entry)) {
      const rel = extractPath(entry);
      if (rel) changedPaths.add(rel);
    }
  }
  return { changedPaths: [...changedPaths], nextSnapshot: current };
}

/**
 * Lightweight verification runner for writable subagents:
 * Runs project-configured `verifyCommands` (or fast manifest command) under a 15s timeout guard.
 */
export async function runLightweightVerifySensor(
  workspaceRoot: string,
  configuredVerifyCommands: string[] | undefined,
  sandbox: SandboxBackend,
  abortSignal?: AbortSignal,
): Promise<{ ran: boolean; command?: string; passed: boolean; exitCode?: number; timedOut?: boolean; output?: string }> {
  const resolved = resolveWorkspaceVerifyCommands(workspaceRoot, configuredVerifyCommands);
  if (resolved.commands.length === 0) return { ran: false, passed: true };
  const outputs: string[] = [];
  for (const cmd of resolved.commands.slice(0, 2)) {
    const res = await sandbox.exec(cmd, { cwd: workspaceRoot, timeoutMs: 15_000, abortSignal });
    const out = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n");
    if (res.timedOut) {
      return {
        ran: true,
        command: cmd,
        passed: false,
        exitCode: res.exitCode || 124,
        timedOut: true,
        output: out || "Verification command timed out after 15000ms",
      };
    }
    if (res.exitCode !== 0) {
      return {
        ran: true,
        command: cmd,
        passed: false,
        exitCode: res.exitCode,
        timedOut: false,
        output: out || `Exited with code ${res.exitCode}`,
      };
    }
    if (out) outputs.push(`${cmd}: ${out}`);
  }
  return { ran: true, command: resolved.commands.slice(0, 2).join("; "), passed: true, exitCode: 0, timedOut: false, output: outputs.join("\n") };
}
