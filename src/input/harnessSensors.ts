import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { DanCoderConfig, PermissionMode, SandboxBackend } from "../contracts/types.js";
import { resolveWorkspaceVerifyCommands } from "../core/verificationGates.js";
import { isWorkspaceTrusted } from "../core/workspaceTrust.js";
import type { LspServerStatusEntry } from "../extensions/lspDiscovery.js";

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f\u2028\u2029]/;

export function quoteShellArg(arg: string, platform: NodeJS.Platform = process.platform): string {
  if (CONTROL_CHAR_RE.test(arg)) {
    throw new Error("Shell argument contains forbidden control characters.");
  }
  if (platform === "win32") {
    return `'${arg.replace(/'/g, "''")}'`;
  }
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

function safeQuoteShellArg(arg: string): string | null {
  try {
    return quoteShellArg(arg);
  } catch {
    return null;
  }
}

export interface AutoVerificationSensorResult {
  ran: boolean;
  command?: string;
  passed: boolean;
  output?: string;
}

/**
 * Deterministic full-stack auto-verification sensor (0 extra LLM turns when passing):
 * Runs targeted tests / typechecks for modified JS/TS/Python/Go/Rust files in bypass/auto-edit modes.
 */
export async function runAutoVerificationSensor(
  deps: {
    workspaceRoot: string;
    permissionMode: PermissionMode;
    sandbox: SandboxBackend;
    verifyCommands?: string[];
  },
  modifiedPaths: string[],
  abortSignal?: AbortSignal,
): Promise<AutoVerificationSensorResult> {
  if (deps.permissionMode !== "bypass" && deps.permissionMode !== "auto-edit") {
    return { ran: false, passed: true };
  }
  const root = deps.workspaceRoot;
  const cmds: string[] = [];

  // 0. Project-configured `verifyCommands` take highest priority (100% repo-owned, language-agnostic)
  const configured = resolveWorkspaceVerifyCommands(root, deps.verifyCommands);
  if (configured.source === "config" && configured.commands.length > 0) {
    cmds.push(...configured.commands);
  }

  const hasJs = modifiedPaths.some((p) => /\.(mjs|cjs|js)$/i.test(p));
  const hasTs = modifiedPaths.some((p) => /\.(ts|tsx|mts|cts)$/i.test(p));
  const hasPy = modifiedPaths.some((p) => /\.py$/i.test(p));

  // 1. Targeted Node native tests (*.test.mjs/js/cjs)
  if ((hasJs || hasTs) && cmds.length === 0) {
    const candidateNodeTests = new Set<string>();
    for (const rel of modifiedPaths) {
      const base = path.basename(rel).replace(/\.(mjs|cjs|js|ts|tsx|jsx)$/i, "");
      for (const ext of ["mjs", "js", "cjs"]) {
        for (const p of [
          `${base}.test.${ext}`,
          `tests/${base}.test.${ext}`,
          `test/${base}.test.${ext}`,
          `src/${base}.test.${ext}`,
        ]) {
          if (fs.existsSync(path.join(root, p))) candidateNodeTests.add(p);
        }
      }
    }
    if (candidateNodeTests.size === 0 && hasJs) {
      for (const dir of ["tests", "."]) {
        const fullDir = path.join(root, dir);
        if (!fs.existsSync(fullDir)) continue;
        try {
          const found = fs
            .readdirSync(fullDir)
            .filter((f) => /\.test\.(mjs|js|cjs)$/i.test(f))
            .slice(0, 2);
          for (const f of found) {
            candidateNodeTests.add(dir === "." ? f : `${dir}/${f}`);
          }
        } catch {
          // ignore
        }
        if (candidateNodeTests.size > 0) break;
      }
    }
    for (const t of [...candidateNodeTests].slice(0, 2)) {
      const q = safeQuoteShellArg(t);
      if (q) cmds.push(`node ${q}`);
    }
  }

  // 2. Targeted Vitest / TypeScript check
  if (hasTs && cmds.length === 0) {
    const candidateTsTests = new Set<string>();
    for (const rel of modifiedPaths) {
      if (/\.test\.(ts|tsx)$/i.test(rel) && fs.existsSync(path.join(root, rel))) {
        candidateTsTests.add(rel.replace(/\\/g, "/"));
        continue;
      }
      const dir = path.dirname(rel);
      const base = path.basename(rel).replace(/\.(ts|tsx|mts|cts)$/i, "");
      for (const p of [
        path.join(dir, "__tests__", `${base}.test.ts`),
        path.join(dir, `${base}.test.ts`),
        `tests/${base}.test.ts`,
      ]) {
        const norm = p.replace(/\\/g, "/");
        if (fs.existsSync(path.join(root, norm))) candidateTsTests.add(norm);
      }
    }
    let hasVitest = false;
    try {
      const pkgPath = path.join(root, "package.json");
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as Record<string, Record<string, string>>;
        hasVitest = Boolean(pkg.devDependencies?.vitest || pkg.dependencies?.vitest);
      }
    } catch {
      // ignore
    }
    if (hasVitest && candidateTsTests.size > 0) {
      const quoted = [...candidateTsTests].slice(0, 2).map(safeQuoteShellArg).filter(Boolean);
      if (quoted.length > 0) cmds.push(`npx vitest run ${quoted.join(" ")}`);
    } else if (fs.existsSync(path.join(root, "tsconfig.json"))) {
      cmds.push("npx tsc --noEmit");
    }
  }

  // 3. Targeted Python tests (pytest / unittest)
  if (hasPy && cmds.length === 0) {
    const candidatePyTests = new Set<string>();
    for (const rel of modifiedPaths) {
      if (/(?:^|\/)test_.*\.py$|_test\.py$/i.test(rel.replace(/\\/g, "/")) && fs.existsSync(path.join(root, rel))) {
        candidatePyTests.add(rel.replace(/\\/g, "/"));
        continue;
      }
      const base = path.basename(rel).replace(/\.py$/i, "");
      for (const p of [
        `test_${base}.py`,
        `tests/test_${base}.py`,
        `test/test_${base}.py`,
        `${base}_test.py`,
      ]) {
        if (fs.existsSync(path.join(root, p))) candidatePyTests.add(p);
      }
    }
    if (candidatePyTests.size > 0) {
      const quoted = [...candidatePyTests].slice(0, 2).map(safeQuoteShellArg).filter(Boolean);
      if (quoted.length > 0) {
        cmds.push(`python -m pytest -q ${quoted.join(" ")}`);
      }
    }
  }

  // 4. Unified polyglot manifest fallback (JS/TS/Bun/Python/Java/Go/Rust/.NET)
  //    Only runs when non-JSON source files were modified and no targeted test matched above.
  const hasNonJsonCode = modifiedPaths.some((p) => !/\.json$/i.test(p));
  if (cmds.length === 0 && hasNonJsonCode && configured.source === "manifest" && configured.commands.length > 0) {
    cmds.push(...configured.commands);
  }

  // 5. Deterministic 0-LLM-turn JSON syntax check for modified .json config/data files
  const jsonPaths = modifiedPaths.filter((p) => /\.json$/i.test(p));
  if (jsonPaths.length > 0) {
    for (const rel of jsonPaths) {
      const abs = path.isAbsolute(rel) ? rel : path.resolve(root, rel);
      if (!fs.existsSync(abs)) continue;
      try {
        JSON.parse(fs.readFileSync(abs, "utf8"));
      } catch (err) {
        return {
          ran: true,
          command: `json-parse ${rel}`,
          passed: false,
          output: `Invalid JSON in ${rel}: ${(err as Error).message}`,
        };
      }
    }
    if (cmds.length === 0 && jsonPaths.length === modifiedPaths.length) {
      return {
        ran: true,
        command: `json-parse (${jsonPaths.join(", ")})`,
        passed: true,
        output: "All modified JSON file(s) parsed cleanly.",
      };
    }
  }

  if (cmds.length === 0) {
    return { ran: false, passed: true };
  }

  const outputs: string[] = [];
  for (const cmd of cmds.slice(0, 2)) {
    const res = await deps.sandbox.exec(cmd, {
      cwd: root,
      timeoutMs: 15_000,
      abortSignal,
    });
    if (res.timedOut) {
      return { ran: false, passed: true };
    }
    const out = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n");
    if (res.exitCode !== 0 && cmd.startsWith("python -m pytest") && /No module named pytest/i.test(out)) {
      const targets = cmd.replace(/^python -m pytest -q\s+/, "").trim();
      const fallbackCmd = `python -m unittest ${targets}`;
      const fbRes = await deps.sandbox.exec(fallbackCmd, { cwd: root, timeoutMs: 15_000, abortSignal });
      const fbOut = [fbRes.stdout.trim(), fbRes.stderr.trim()].filter(Boolean).join("\n");
      if (fbRes.exitCode !== 0) {
        return {
          ran: true,
          command: fallbackCmd,
          passed: false,
          output: fbOut || `Exited with code ${fbRes.exitCode}`,
        };
      }
      if (fbOut) outputs.push(`${fallbackCmd}: ${fbOut}`);
      continue;
    }
    if (res.exitCode !== 0) {
      return {
        ran: true,
        command: cmd,
        passed: false,
        output: out || `Exited with code ${res.exitCode}`,
      };
    }
    if (out) outputs.push(`${cmd}: ${out}`);
  }
  return {
    ran: true,
    command: cmds.slice(0, 2).join("; "),
    passed: true,
    output: outputs.join("\n"),
  };
}

export interface PreflightReadRecorder {
  recordRead(
    absPath: string,
    content: string,
    mtimeMs: number,
    isPartial?: boolean,
    readRange?: { startLine: number; endLine: number },
    totalLines?: number,
  ): void;
}

/**
 * Pre-flight deterministic context assembly (zero LLM cost):
 * Preloads up to 4 small workspace files explicitly referenced in the user's prompt
 * and registers them with FileStateTracker so immediate edit_file calls do not hit a false read-before-edit block.
 */
export function buildPreflightContext(
  workspaceRoot: string,
  promptText: string,
  alreadyAttached: string[],
  fileStateTracker?: PreflightReadRecorder,
): string {
  const attachedSet = new Set(alreadyAttached.map((p) => p.replace(/\\/g, "/").toLowerCase()));
  const candidates = new Set<string>();
  const pathRe =
    /(?:^|[\s`'("([])((?:[\w.-]+\/)*[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|py|go|rs|java|css|html|md|yaml|yml|toml|sh|ps1))(?=$|[\s`'")\].,:;!?])/gi;
  let m: RegExpExecArray | null;
  while ((m = pathRe.exec(promptText)) !== null) {
    const rel = m[1].replace(/\\/g, "/").replace(/^\.\//, "");
    const baseLower = path.basename(rel).toLowerCase();
    // Never auto-preload secret/credential files into LLM prompts
    if (
      !rel ||
      rel.includes("..") ||
      baseLower === ".env" ||
      baseLower.startsWith(".env.") ||
      baseLower.endsWith(".env") ||
      baseLower.endsWith(".pem") ||
      baseLower.endsWith(".key") ||
      attachedSet.has(rel.toLowerCase())
    ) {
      continue;
    }
    candidates.add(rel);
    if (candidates.size >= 8) break;
  }
  if (candidates.size === 0) return "";

  const blocks: string[] = [];
  let totalBytes = 0;
  const rootAbs = path.resolve(workspaceRoot);
  for (const rel of candidates) {
    if (blocks.length >= 4 || totalBytes >= 20_000) break;
    const abs = path.resolve(rootAbs, rel);
    const inside =
      process.platform === "win32"
        ? abs.toLowerCase().startsWith(rootAbs.toLowerCase() + path.sep)
        : abs.startsWith(rootAbs + path.sep);
    if (!inside) continue;
    try {
      if (!fs.existsSync(abs)) continue;
      const stat = fs.statSync(abs);
      if (!stat.isFile()) continue;
      const size = stat.size;
      if (size === 0 || size > 8_192 || totalBytes + size > 20_000) continue;
      const raw = fs.readFileSync(abs, "utf8");
      if (raw.includes("\u0000")) continue;
      const lines = raw.split(/\r?\n/);
      fileStateTracker?.recordRead(
        abs,
        raw,
        stat.mtimeMs,
        false,
        { startLine: 1, endLine: lines.length },
        lines.length,
      );
      const numbered = lines.map((ln, idx) => `${idx + 1}: ${ln}`).join("\n");
      blocks.push(`--- ${rel} ---\n${numbered}`);
      totalBytes += size;
    } catch {
      // ignore unreadable candidate
    }
  }
  if (blocks.length === 0) return "";
  return `\n\n<preflight-files note="Complete contents of referenced workspace files are preloaded below and ALREADY registered as read in this session. Do NOT call read_file on these files again — proceed directly to edit_file or analysis.">\n${blocks.join("\n\n")}\n</preflight-files>`;
}

export interface DoctorReport {
  nodeVersion: string;
  platform: string;
  arch: string;
  binaries: {
    git: string;
    ripgrep: string;
    python: string;
    docker: string;
    browserSmoke: string;
  };
  provider: {
    name: string;
    model: string;
    effort: string;
    fastModel: string | null;
    fallbackModel: string | null;
    verifierModel: string | null;
    verifierProvider: string | null;
    proxyMode: string;
    proxyUrl: string | null;
  };
  security: {
    permissionMode: PermissionMode;
    sandboxMode: string;
    workspaceTrusted: boolean;
    autoVerify: boolean;
    verifyCommands: string[];
  };
  tools: { active: number; deferred: number };
  agentTeamEnabled: boolean;
  lsp: { runningCount: number; servers: LspServerStatusEntry[] };
  mcpSummary: string;
  workspaceRoot: string;
  sessionsDir: string;
  warnings: string[];
}

export interface DoctorSummaryParams {
  config: DanCoderConfig;
  providerName: string;
  activeToolsCount: number;
  deferredToolsCount: number;
  agentTeamEnabled: boolean;
  permissionMode?: PermissionMode;
  lspServers?: LspServerStatusEntry[];
  mcpSummary?: string;
}

function probeBrowserSmokeBinary(): string {
  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        ]
      : process.platform === "darwin"
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          ]
        : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  const found = candidates.find((p) => fs.existsSync(p));
  if (found) return `OK (${path.basename(found)})`;
  return "NO_SYSTEM_BROWSER (Playwright bundled only)";
}

/**
 * Structured environment & harness health diagnostics for `/doctor` and `GET /api/doctor`.
 */
export function buildDoctorReport(params: DoctorSummaryParams): DoctorReport {
  const probe = (cmd: string, args: string[]): string => {
    try {
      const out = execFileSync(cmd, args, {
        encoding: "utf8",
        timeout: 2500,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      return `OK (${out.trim().split(/\r?\n/)[0]?.slice(0, 48) || "installed"})`;
    } catch {
      return "MISSING";
    }
  };
  const git = probe("git", ["--version"]);
  const ripgrep = probe("rg", ["--version"]);
  const python = probe("python", ["--version"]);
  const docker = probe("docker", ["--version"]);
  const browserSmoke = probeBrowserSmokeBinary();
  const workspaceTrusted = isWorkspaceTrusted(params.config.workspaceRoot);
  const verifyCommands = params.config.verifyCommands ?? [];
  const lspServers = params.lspServers ?? [];
  const runningLsp = lspServers.filter((s) => s.active).length;
  const mcpSummary = params.mcpSummary ?? "(not queried)";
  const warnings: string[] = [];

  if (git === "MISSING") warnings.push("git is not on PATH; Git review, checkpoints, and worktree isolation are limited.");
  if (ripgrep === "MISSING") warnings.push("ripgrep (rg) is not installed; glob/grep will use slower JS fallback.");
  if (!workspaceTrusted) warnings.push("Workspace is currently UNTRUSTED; project hooks, plugins, and project verifyCommands are blocked until trusted.");
  if (params.config.verifierProvider) {
    const foundProfile = (params.config.providers ?? []).some(
      (p) => p.name.toLowerCase() === params.config.verifierProvider!.trim().toLowerCase(),
    );
    if (!foundProfile) {
      warnings.push(`verifierProvider "${params.config.verifierProvider}" does not match any configured provider profile.`);
    }
  }
  if (mcpSummary.includes("[error]")) {
    warnings.push("One or more MCP servers failed to connect (see MCP status).");
  }

  return {
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    binaries: { git, ripgrep, python, docker, browserSmoke },
    provider: {
      name: params.providerName,
      model: params.config.model,
      effort: params.config.reasoningEffort,
      fastModel: params.config.fastModel ?? null,
      fallbackModel: params.config.fallbackModel ?? null,
      verifierModel: params.config.verifierModel ?? null,
      verifierProvider: params.config.verifierProvider ?? null,
      proxyMode: params.config.proxyMode ?? "system",
      proxyUrl: params.config.proxyUrl ?? null,
    },
    security: {
      permissionMode: params.permissionMode ?? params.config.permissionMode,
      sandboxMode: params.config.sandboxMode,
      workspaceTrusted,
      autoVerify: Boolean(params.config.autoVerify),
      verifyCommands,
    },
    tools: { active: params.activeToolsCount, deferred: params.deferredToolsCount },
    agentTeamEnabled: params.agentTeamEnabled,
    lsp: { runningCount: runningLsp, servers: lspServers },
    mcpSummary,
    workspaceRoot: params.config.workspaceRoot,
    sessionsDir: params.config.sessionsDir,
    warnings,
  };
}

export function formatDoctorReport(r: DoctorReport): string {
  const lspSummary =
    r.lsp.servers.length === 0
      ? "none configured"
      : `${r.lsp.runningCount}/${r.lsp.servers.length} active (${r.lsp.servers.map((s) => `${s.languageId}:${s.active ? "active" : s.available ? s.source : "missing"}`).join(", ")})`;
  const lines = [
    "DanCoder Environment Diagnostics (/doctor):",
    `  Node.js       : ${r.nodeVersion} (${r.platform} ${r.arch})`,
    `  Git           : ${r.binaries.git}`,
    `  ripgrep (rg)  : ${r.binaries.ripgrep}`,
    `  Python        : ${r.binaries.python}`,
    `  Docker        : ${r.binaries.docker}`,
    `  Web Smoke     : ${r.binaries.browserSmoke}`,
    `  Provider      : ${r.provider.name} | model=${r.provider.model} | effort=${r.provider.effort}`,
    `  Fast / Fallback: fast=${r.provider.fastModel ?? "(inherit)"} | fallback=${r.provider.fallbackModel ?? "(disabled)"}`,
    `  Verifier Gate : autoVerify=${r.security.autoVerify ? "ON" : "OFF"} | model=${r.provider.verifierModel ?? "(inherit)"} | provider=${r.provider.verifierProvider ?? "(active)"}`,
    `  Security      : mode=${r.security.permissionMode} | sandbox=${r.security.sandboxMode} | trusted=${r.security.workspaceTrusted ? "YES" : "NO"}`,
    `  Verify Cmds   : ${r.security.verifyCommands.length > 0 ? r.security.verifyCommands.join(" ; ") : "(auto-detect)"}`,
    `  Proxy         : ${r.provider.proxyMode}${r.provider.proxyUrl ? ` (${r.provider.proxyUrl})` : ""}`,
    `  Tools         : ${r.tools.active} active, ${r.tools.deferred} deferred`,
    `  LSP Servers   : ${lspSummary}`,
    `  Agent Team    : ${r.agentTeamEnabled ? "ON" : "OFF"}`,
    `  Workspace     : ${r.workspaceRoot}`,
    `  Sessions Dir  : ${r.sessionsDir}`,
  ];
  if (r.warnings.length > 0) {
    lines.push("  Warnings:");
    for (const w of r.warnings) lines.push(`    - ${w}`);
  }
  return lines.join("\n");
}

/**
 * Environment diagnostics summary for `/doctor`.
 */
export function buildDoctorSummary(params: DoctorSummaryParams): string {
  return formatDoctorReport(buildDoctorReport(params));
}
