import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { estimateUsageCostUsd } from "../../core/costEstimator.js";
import {
  REAL_REPO_BENCH_CASES,
  applyReferencePatch,
  materializeFixture,
  runFixtureOracle,
  type RealRepoBenchCase,
  type RealRepoCategory,
} from "./realRepoFixtures.js";

export interface RealRepoCaseResult {
  id: string;
  title: string;
  category: RealRepoCategory;
  passed: boolean;
  durationMs: number;
  tokens: number;
  cachedTokens: number;
  estimatedCostUsd: number;
  oracleExitCode: number;
  detail: string;
}

export interface RealRepoBenchSummary {
  model: string;
  effort?: string;
  dryRun: boolean;
  timestamp: string;
  totalCases: number;
  passedCases: number;
  passAt1: number;
  totalDurationMs: number;
  totalTokens: number;
  totalCachedTokens: number;
  cacheHitRatePct: number;
  totalEstimatedCostUsd: number;
  results: RealRepoCaseResult[];
}

export function summarizeRealRepoBench(params: {
  model: string;
  effort?: string;
  dryRun: boolean;
  results: RealRepoCaseResult[];
}): RealRepoBenchSummary {
  const { model, effort, dryRun, results } = params;
  const totalCases = results.length;
  const passedCases = results.filter((r) => r.passed).length;
  const totalDurationMs = results.reduce((acc, r) => acc + r.durationMs, 0);
  const totalTokens = results.reduce((acc, r) => acc + r.tokens, 0);
  const totalCachedTokens = results.reduce((acc, r) => acc + r.cachedTokens, 0);
  const totalEstimatedCostUsd = results.reduce((acc, r) => acc + r.estimatedCostUsd, 0);
  const passAt1 = totalCases > 0 ? Math.round((passedCases / totalCases) * 1000) / 10 : 0;
  const cacheHitRatePct = totalTokens > 0 ? Math.round((totalCachedTokens / totalTokens) * 1000) / 10 : 0;
  return {
    model,
    effort,
    dryRun,
    timestamp: new Date().toISOString(),
    totalCases,
    passedCases,
    passAt1,
    totalDurationMs,
    totalTokens,
    totalCachedTokens,
    cacheHitRatePct,
    totalEstimatedCostUsd: Math.round(totalEstimatedCostUsd * 10_000) / 10_000,
    results,
  };
}

export function formatRealRepoLeaderboardMarkdown(summary: RealRepoBenchSummary): string {
  const header = [
    `# DanCoder Real-Repo Coding Benchmark (${summary.dryRun ? "DRY-RUN ORACLE VERIFICATION" : summary.model})`,
    "",
    `- **Pass@1**: ${summary.passedCases}/${summary.totalCases} (${summary.passAt1.toFixed(1)}%)`,
    `- **Total Duration**: ${(summary.totalDurationMs / 1000).toFixed(1)}s`,
    `- **Tokens / Cache Hit**: ${summary.totalTokens.toLocaleString()} tokens (${summary.cacheHitRatePct.toFixed(1)}% cached)`,
    `- **Estimated Cost**: $${summary.totalEstimatedCostUsd.toFixed(4)}`,
    summary.effort ? `- **Reasoning Effort**: ${summary.effort}` : null,
    "",
    "| Case | Category | Result | Duration | Tokens | Detail |",
    "| --- | --- | --- | ---: | ---: | --- |",
  ].filter((line): line is string => line !== null);

  for (const r of summary.results) {
    const status = r.passed ? "PASS" : "FAIL";
    const sec = `${(r.durationMs / 1000).toFixed(1)}s`;
    const note = r.detail.replace(/\s+/g, " ").slice(0, 90);
    header.push(`| \`${r.id}\` | ${r.category} | **${status}** | ${sec} | ${r.tokens.toLocaleString()} | ${note} |`);
  }
  return header.join("\n");
}

function parseCliArgs(argv: string[]): {
  model?: string;
  effort?: string;
  caseFilter?: Set<string>;
  timeoutSec: number;
  dryRun: boolean;
  outPath?: string;
} {
  let model: string | undefined;
  let effort: string | undefined;
  let caseFilter: Set<string> | undefined;
  let timeoutSec = 240;
  let dryRun = false;
  let outPath: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--dry-run") {
      dryRun = true;
    } else if (a === "--model" && argv[i + 1]) {
      model = argv[++i];
    } else if (a.startsWith("--model=")) {
      model = a.slice("--model=".length);
    } else if (a === "--effort" && argv[i + 1]) {
      effort = argv[++i];
    } else if (a.startsWith("--effort=")) {
      effort = a.slice("--effort=".length);
    } else if (a === "--cases" && argv[i + 1]) {
      caseFilter = new Set(argv[++i]!.split(",").map((s) => s.trim()).filter(Boolean));
    } else if (a.startsWith("--cases=")) {
      caseFilter = new Set(a.slice("--cases=".length).split(",").map((s) => s.trim()).filter(Boolean));
    } else if (a === "--timeout-sec" && argv[i + 1]) {
      timeoutSec = Math.max(30, Number(argv[++i]) || 240);
    } else if (a === "--out" && argv[i + 1]) {
      outPath = argv[++i];
    }
  }
  return { model, effort, caseFilter, timeoutSec, dryRun, outPath };
}

/**
 * Strips unrelated host secrets (AWS, GitHub, NPM, PyPI, SSH, Docker, DB passwords)
 * before spawning an eval child process so untrusted benchmark fixtures cannot exfiltrate
 * unrelated developer credentials while keeping DanCoder CLI functional.
 */
export function buildSanitizedEvalEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const stripRe =
    /(^aws_|^github_token$|^gh_token$|^npm_token$|^pypi_|^ssh_auth_sock$|^docker_auth_config$|^azure_client_secret$|_secret$|_password$|_passwd$|^private_key$|^kubeconfig$)/i;
  const clean: NodeJS.ProcessEnv = { NO_COLOR: "1" };
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue;
    if (stripRe.test(k)) continue;
    clean[k] = v;
  }
  return clean;
}

function runDanCoderCli(params: {
  cliEntry: string;
  cwd: string;
  prompt: string;
  model?: string;
  effort?: string;
  timeoutMs: number;
}): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean }> {
  const args = [params.cliEntry, "--mode", "bypass", "--json", "-p", params.prompt];
  if (params.model) args.push("--model", params.model);
  if (params.effort) args.push("--effort", params.effort);

  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: params.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: buildSanitizedEvalEnv(process.env),
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (d) => { stdout += String(d); });
    child.stderr.on("data", (d) => { stderr += String(d); });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, params.timeoutMs);

    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? 1, stdout, stderr, timedOut });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ exitCode: 1, stdout, stderr: `${stderr}\n${err.message}`, timedOut });
    });
  });
}

function parseTokenTelemetry(
  stdout: string,
  stderr: string,
  model: string,
): { tokens: number; cachedTokens: number; costUsd: number } {
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let cachedTokens = 0;

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const ev = JSON.parse(trimmed) as {
        type?: string;
        usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number; cachedTokens?: number };
      };
      if ((ev.type === "turn_end" || ev.type === "status_update") && ev.usage) {
        const u = ev.usage;
        if (typeof u.totalTokens === "number" && u.totalTokens >= totalTokens) {
          promptTokens = u.promptTokens ?? promptTokens;
          completionTokens = u.completionTokens ?? completionTokens;
          totalTokens = u.totalTokens;
          cachedTokens = u.cachedTokens ?? cachedTokens;
        }
      }
    } catch {
      // ignore non-JSON line
    }
  }

  if (totalTokens > 0) {
    const costUsd = estimateUsageCostUsd(model, { promptTokens, completionTokens, totalTokens, cachedTokens });
    return { tokens: totalTokens, cachedTokens, costUsd };
  }

  const combined = `${stdout}\n${stderr}`;
  const tokenMatch = combined.match(/tokens[=:\s]+([\d,]+)/i);
  const cachedMatch = combined.match(/cached[=:\s]+([\d,]+)/i);
  const costMatch = combined.match(/\$([0-9]+(?:\.[0-9]+)?)/);
  const toNum = (m: RegExpMatchArray | null) => (m ? Number(m[1]!.replace(/,/g, "")) || 0 : 0);
  return {
    tokens: toNum(tokenMatch),
    cachedTokens: toNum(cachedMatch),
    costUsd: costMatch ? Number(costMatch[1]) || 0 : 0,
  };
}

async function runSingleCase(
  caseDef: RealRepoBenchCase,
  options: { cliEntry: string; model?: string; effort?: string; timeoutMs: number; dryRun: boolean },
): Promise<RealRepoCaseResult> {
  const repoDir = materializeFixture(caseDef);
  const started = Date.now();
  try {
    if (options.dryRun) {
      const before = await runFixtureOracle(caseDef, repoDir);
      if (before.passed) {
        return {
          id: caseDef.id,
          title: caseDef.title,
          category: caseDef.category,
          passed: false,
          durationMs: Date.now() - started,
          tokens: 0,
          cachedTokens: 0,
          estimatedCostUsd: 0,
          oracleExitCode: 0,
          detail: "INVALID FIXTURE: unpatched baseline unexpectedly passed oracle",
        };
      }
      applyReferencePatch(caseDef, repoDir);
      const after = await runFixtureOracle(caseDef, repoDir);
      return {
        id: caseDef.id,
        title: caseDef.title,
        category: caseDef.category,
        passed: after.passed,
        durationMs: Date.now() - started,
        tokens: 0,
        cachedTokens: 0,
        estimatedCostUsd: 0,
        oracleExitCode: after.exitCode,
        detail: after.passed ? "baseline=FAIL -> reference=PASS" : `reference failed: ${after.output.slice(0, 120)}`,
      };
    }

    const cliRes = await runDanCoderCli({
      cliEntry: options.cliEntry,
      cwd: repoDir,
      prompt: caseDef.prompt,
      model: options.model,
      effort: options.effort,
      timeoutMs: options.timeoutMs,
    });
    const oracle = await runFixtureOracle(caseDef, repoDir);
    const telemetry = parseTokenTelemetry(cliRes.stdout, cliRes.stderr, options.model ?? "default");
    return {
      id: caseDef.id,
      title: caseDef.title,
      category: caseDef.category,
      passed: oracle.passed,
      durationMs: Date.now() - started,
      tokens: telemetry.tokens,
      cachedTokens: telemetry.cachedTokens,
      estimatedCostUsd: telemetry.costUsd,
      oracleExitCode: oracle.exitCode,
      detail: oracle.passed
        ? "oracle passed"
        : cliRes.timedOut
          ? "agent timed out"
          : oracle.output.slice(0, 120) || `exit ${oracle.exitCode}`,
    };
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const cliEntry = path.join(repoRoot, "dist", "cli.js");
  if (!opts.dryRun && !fs.existsSync(cliEntry)) {
    console.error(`Missing ${cliEntry}. Run "npm run build" before executing live real-repo benchmarks.`);
    process.exit(1);
  }

  const selected = opts.caseFilter
    ? REAL_REPO_BENCH_CASES.filter((c) => opts.caseFilter!.has(c.id))
    : REAL_REPO_BENCH_CASES;

  const results: RealRepoCaseResult[] = [];
  for (const c of selected) {
    const res = await runSingleCase(c, {
      cliEntry,
      model: opts.model,
      effort: opts.effort,
      timeoutMs: opts.timeoutSec * 1000,
      dryRun: opts.dryRun,
    });
    results.push(res);
  }

  const summary = summarizeRealRepoBench({
    model: opts.model ?? "default-configured",
    effort: opts.effort,
    dryRun: opts.dryRun,
    results,
  });
  const markdown = formatRealRepoLeaderboardMarkdown(summary);
  console.log(markdown);

  if (opts.outPath) {
    const absOut = path.resolve(opts.outPath);
    fs.mkdirSync(path.dirname(absOut), { recursive: true });
    fs.writeFileSync(absOut, absOut.endsWith(".json") ? JSON.stringify(summary, null, 2) : markdown, "utf8");
  }
  if (summary.passedCases < summary.totalCases) {
    process.exit(1);
  }
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  void main();
}
