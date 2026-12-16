import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { maskSensitiveText } from "./templateResolver.js";
import { runShellCommand } from "./workspaceGit.js";

export type DeliveryVerificationStatus =
  | "unverified"
  | "failed"
  | "verified_unapplied"
  | "applied";

export interface VerificationCommandSpec {
  id?: string;
  label: string;
  command: string;
  timeoutMs?: number;
}

export interface VerificationCheckEvidence {
  id: string;
  label: string;
  command: string;
  exitCode: number;
  passed: boolean;
  timedOut: boolean;
  durationMs: number;
  stdoutTail: string;
  stderrTail: string;
  ranAt: number;
}

export interface WorktreeVerificationReport {
  worktreePath: string;
  status: DeliveryVerificationStatus;
  statusLabel: string;
  headSha: string | null;
  artifactFingerprint: string;
  changedFiles: string[];
  checks: VerificationCheckEvidence[];
  unverifiedItems: string[];
  ranAt: number;
}

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_COMMON_DIR;
  return env;
}

function safeGit(cwd: string, args: string[], trimLeading = true): string | null {
  try {
    const out = execFileSync("git", args, {
      cwd,
      env: cleanGitEnv(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
      windowsHide: true,
    });
    return trimLeading ? out.trim() : out.trimEnd();
  } catch {
    return null;
  }
}

export function computeWorktreeArtifactFingerprint(worktreePath: string): {
  headSha: string | null;
  changedFiles: string[];
  fingerprint: string;
} {
  const headSha = safeGit(worktreePath, ["rev-parse", "HEAD"]);
  const porcelain = safeGit(worktreePath, ["status", "--porcelain"], false) ?? "";
  const diffStat = safeGit(worktreePath, ["diff", "--stat"]) ?? "";
  const changedFiles = porcelain
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0 && !line.includes(".dancoder/"))
    .map((line) => line.slice(3).trim().replace(/^"(.*)"$/, "$1"))
    .slice(0, 80);

  const hash = crypto
    .createHash("sha256")
    .update(`${headSha ?? "nogit"}\n${porcelain}\n${diffStat}`)
    .digest("hex")
    .slice(0, 12);

  return { headSha, changedFiles, fingerprint: hash };
}

function tailAndRedact(raw: string, maxChars = 1200): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const sliced = trimmed.length > maxChars ? `…${trimmed.slice(trimmed.length - maxChars)}` : trimmed;
  return maskSensitiveText(sliced);
}

export function getDeliveryStatusLabel(status: DeliveryVerificationStatus): string {
  switch (status) {
    case "unverified":
      return "已生成，未验证";
    case "failed":
      return "验收失败";
    case "verified_unapplied":
      return "验收通过，尚未应用";
    case "applied":
      return "已应用";
  }
}

/**
 * Execute explicit engineering verification commands inside a target worktree/directory.
 * Never treats model self-reports as verification; records real exit codes, redacted logs,
 * changed files, and artifact fingerprint (P0 Task 13).
 */
export async function runWorktreeVerification(input: {
  worktreePath: string;
  commands: VerificationCommandSpec[];
  requiredFiles?: string[];
  abortSignal?: AbortSignal;
}): Promise<WorktreeVerificationReport> {
  const ranAt = Date.now();
  const targetDir = path.resolve(input.worktreePath);
  const { headSha, changedFiles, fingerprint } = computeWorktreeArtifactFingerprint(targetDir);
  const checks: VerificationCheckEvidence[] = [];
  const unverifiedItems: string[] = [];

  // 1. Optional required file existence checks
  if (Array.isArray(input.requiredFiles) && input.requiredFiles.length > 0) {
    const start = Date.now();
    const missing = input.requiredFiles.filter((rel) => !fs.existsSync(path.resolve(targetDir, rel)));
    checks.push({
      id: "check_required_files",
      label: "关键文件存在性检查",
      command: `check-files(${input.requiredFiles.join(", ")})`,
      exitCode: missing.length === 0 ? 0 : 1,
      passed: missing.length === 0,
      timedOut: false,
      durationMs: Date.now() - start,
      stdoutTail: missing.length === 0 ? `全部 ${input.requiredFiles.length} 个文件存在` : "",
      stderrTail: missing.length > 0 ? `缺少文件: ${missing.join(", ")}` : "",
      ranAt: Date.now(),
    });
  }

  // 2. Explicit shell verification commands (typecheck, build, test, etc.)
  const validCommands = (input.commands ?? []).filter((c) => c.command && c.command.trim().length > 0);
  if (validCommands.length === 0) {
    unverifiedItems.push("尚未运行自动化类型、构建或回归测试命令");
  }

  for (let i = 0; i < validCommands.length; i += 1) {
    const spec = validCommands[i]!;
    const started = Date.now();
    const id = spec.id?.trim() || `check_${i + 1}`;
    try {
      const res = await runShellCommand(spec.command, {
        cwd: targetDir,
        timeoutMs: Math.min(300_000, Math.max(2000, spec.timeoutMs ?? 60_000)),
        abortSignal: input.abortSignal,
      });
      checks.push({
        id,
        label: spec.label || spec.command,
        command: spec.command,
        exitCode: res.exitCode,
        passed: res.exitCode === 0,
        timedOut: false,
        durationMs: Date.now() - started,
        stdoutTail: tailAndRedact(res.stdout),
        stderrTail: tailAndRedact(res.stderr),
        ranAt: Date.now(),
      });
    } catch (err) {
      const msg = (err as Error).message || String(err);
      const timedOut = /timed out/i.test(msg);
      checks.push({
        id,
        label: spec.label || spec.command,
        command: spec.command,
        exitCode: timedOut ? 124 : 1,
        passed: false,
        timedOut,
        durationMs: Date.now() - started,
        stdoutTail: "",
        stderrTail: tailAndRedact(msg),
        ranAt: Date.now(),
      });
    }
  }

  let status: DeliveryVerificationStatus;
  if (checks.length === 0) {
    status = "unverified";
  } else if (checks.some((c) => !c.passed)) {
    status = "failed";
  } else if (validCommands.length === 0) {
    status = "unverified";
  } else {
    status = "verified_unapplied";
  }

  return {
    worktreePath: targetDir,
    status,
    statusLabel: getDeliveryStatusLabel(status),
    headSha,
    artifactFingerprint: fingerprint,
    changedFiles,
    checks,
    unverifiedItems,
    ranAt,
  };
}
