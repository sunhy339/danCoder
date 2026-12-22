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

export class InvalidRequiredFilePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidRequiredFilePathError";
  }
}

function isInsideCanonicalDir(rootCanonical: string, candidateCanonical: string): boolean {
  const normRoot = process.platform === "win32" ? rootCanonical.toLowerCase() : rootCanonical;
  const normCand = process.platform === "win32" ? candidateCanonical.toLowerCase() : candidateCanonical;
  const rel = path.relative(normRoot, normCand);
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Resolves a `requiredFiles` entry strictly inside `targetDir`, rejecting `../` traversal,
 * absolute external paths, and symlink/NTFS-junction escapes outside `targetDir`.
 */
export function resolveContainedWorktreeFile(targetDir: string, relPath: string): string {
  const root = path.resolve(targetDir);
  const resolved = path.resolve(root, relPath);
  if (!isInsideCanonicalDir(root, resolved)) {
    throw new InvalidRequiredFilePathError(`requiredFiles 路径越界，拒绝检查目标目录外文件: "${relPath}"`);
  }
  const canonicalRoot = fs.existsSync(root) ? fs.realpathSync(root) : root;
  if (fs.existsSync(resolved)) {
    const canonicalTarget = fs.realpathSync(resolved);
    if (!isInsideCanonicalDir(canonicalRoot, canonicalTarget)) {
      throw new InvalidRequiredFilePathError(`requiredFiles 符号链接逃逸，拒绝检查目标目录外文件: "${relPath}"`);
    }
  }
  return resolved;
}

const MAX_FULL_HASH_BYTES = 2 * 1024 * 1024;

function hashFileContentStable(absPath: string): string {
  try {
    const st = fs.lstatSync(absPath);
    if (st.isSymbolicLink()) return `symlink:${fs.readlinkSync(absPath)}`;
    if (!st.isFile()) return `nonfile:${st.size}`;
    if (st.size <= MAX_FULL_HASH_BYTES) {
      return `sha256:${crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex")}`;
    }
    const fd = fs.openSync(absPath, "r");
    try {
      const head = Buffer.alloc(65536);
      const tail = Buffer.alloc(65536);
      fs.readSync(fd, head, 0, head.length, 0);
      fs.readSync(fd, tail, 0, tail.length, Math.max(0, st.size - tail.length));
      const h = crypto.createHash("sha256").update(String(st.size)).update(head).update(tail).digest("hex");
      return `large:${st.size}:${h}`;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "missing";
  }
}

export function computeWorktreeArtifactFingerprint(worktreePath: string): {
  headSha: string | null;
  changedFiles: string[];
  fingerprint: string;
} {
  const headSha = safeGit(worktreePath, ["rev-parse", "HEAD"]);
  const porcelain = safeGit(worktreePath, ["status", "--porcelain", "-uall"], false) ?? "";
  const changedFiles = porcelain
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0 && !line.includes(".dancoder/"))
    .map((line) => line.slice(3).trim().replace(/^"(.*)"$/, "$1"))
    .sort()
    .slice(0, 200);

  const hasher = crypto.createHash("sha256");
  hasher.update(`HEAD:${headSha ?? "nogit"}\n`);
  hasher.update(`PORCELAIN:\n${porcelain}\n`);

  const root = path.resolve(worktreePath);
  const canonicalRoot = fs.existsSync(root) ? fs.realpathSync(root) : root;
  for (const rel of changedFiles) {
    const abs = path.resolve(root, rel);
    if (!isInsideCanonicalDir(root, abs)) continue;
    let contentDigest = "missing";
    if (fs.existsSync(abs)) {
      try {
        const realAbs = fs.realpathSync(abs);
        contentDigest = isInsideCanonicalDir(canonicalRoot, realAbs) ? hashFileContentStable(abs) : "external-symlink";
      } catch {
        contentDigest = "unreadable";
      }
    }
    hasher.update(`FILE:${rel}=${contentDigest}\n`);
  }

  return { headSha, changedFiles, fingerprint: hasher.digest("hex").slice(0, 12) };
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
  const beforeSnap = computeWorktreeArtifactFingerprint(targetDir);
  const checks: VerificationCheckEvidence[] = [];
  const unverifiedItems: string[] = [];

  // 1. Optional required file existence checks (strictly contained inside targetDir)
  if (Array.isArray(input.requiredFiles) && input.requiredFiles.length > 0) {
    const start = Date.now();
    const resolvedEntries = input.requiredFiles.map((rel) => ({
      rel,
      abs: resolveContainedWorktreeFile(targetDir, rel),
    }));
    const missing = resolvedEntries.filter((e) => !fs.existsSync(e.abs)).map((e) => e.rel);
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

  // 3. Recompute content fingerprint AFTER verification commands so mutations during verification invalidate evidence
  const afterSnap = computeWorktreeArtifactFingerprint(targetDir);
  if (validCommands.length > 0 && beforeSnap.fingerprint !== afterSnap.fingerprint) {
    checks.push({
      id: "check_fingerprint_stability",
      label: "验收产物内容一致性复核",
      command: "recompute-worktree-content-fingerprint",
      exitCode: 1,
      passed: false,
      timedOut: false,
      durationMs: 0,
      stdoutTail: "",
      stderrTail: `验收期间工作树内容发生变化（${beforeSnap.fingerprint} -> ${afterSnap.fingerprint}），旧验收证据已失效，请重新验收。`,
      ranAt: Date.now(),
    });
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
    headSha: afterSnap.headSha,
    artifactFingerprint: afterSnap.fingerprint,
    changedFiles: afterSnap.changedFiles,
    checks,
    unverifiedItems,
    ranAt,
  };
}
