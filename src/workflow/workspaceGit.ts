import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { CommandSource, SandboxBackend } from "../contracts/types.js";
import type { PermissionGate } from "../tools/permissionGate.js";
import { createCommandExecutionPolicy } from "../tools/commandExecutionPolicy.js";
import { budgetTextValue } from "./templateResolver.js";

export interface WorkspaceGitSnapshot {
  branch: string;
  changedFiles: string[];
  changedFilesTotal?: number;
  diff: string;
  diffTruncated?: boolean;
  complete: boolean;
  error?: string;
  fileSignatures: Map<string, string>;
}

export function getWorkspaceGitSnapshot(cwd: string): WorkspaceGitSnapshot {
  try {
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd,
      encoding: "utf8",
      timeout: 2500,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    }).trim();
    const statusRaw = execFileSync("git", ["-c", "core.quotepath=false", "status", "--porcelain"], {
      cwd,
      encoding: "utf8",
      timeout: 2500,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const fileSignatures = new Map<string, string>();
    const changedFiles: string[] = [];
    let changedFilesTotal = 0;
    for (const rawLine of statusRaw.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (!line.trim()) continue;
      const statusCode = line.slice(0, 2);
      const fileRel = line.replace(/^\s*[MADRCU?!]{1,2}\s+/, "").trim().replace(/^"|"$/g, "");
      if (!fileRel) continue;
      changedFilesTotal += 1;
      if (changedFiles.length < 60) changedFiles.push(fileRel);
      let statSig = "";
      try {
        const st = fs.statSync(path.resolve(cwd, fileRel));
        statSig = `${st.size}:${Math.trunc(st.mtimeMs)}`;
      } catch {
        statSig = "deleted";
      }
      fileSignatures.set(fileRel, `${statusCode}|${statSig}`);
    }
    let diff = "";
    let diffTruncated = false;
    if (changedFiles.length > 0) {
      const rawDiff = execFileSync("git", ["diff", "--no-color"], {
        cwd,
        encoding: "utf8",
        timeout: 3000,
        maxBuffer: 256 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
      diffTruncated = rawDiff.length > 12_000;
      diff = diffTruncated ? budgetTextValue(rawDiff, 12_000) : rawDiff;
    }
    return {
      branch,
      changedFiles,
      changedFilesTotal,
      diff,
      diffTruncated,
      complete: !diffTruncated && changedFilesTotal === changedFiles.length,
      fileSignatures,
    };
  } catch (err) {
    return {
      branch: "",
      changedFiles: [],
      changedFilesTotal: 0,
      diff: "",
      diffTruncated: false,
      complete: false,
      error: err instanceof Error ? err.message : String(err),
      fileSignatures: new Map(),
    };
  }
}

export function getWorkspaceGitDelta(
  cwd: string,
  preSnap?: WorkspaceGitSnapshot,
): { branch: string; changedFiles: string[]; diff: string } {
  const postSnap = getWorkspaceGitSnapshot(cwd);
  if (!preSnap) {
    return { branch: postSnap.branch, changedFiles: postSnap.changedFiles, diff: postSnap.diff };
  }
  const deltaFiles: string[] = [];
  for (const [file, sig] of postSnap.fileSignatures.entries()) {
    if (preSnap.fileSignatures.get(file) !== sig) {
      deltaFiles.push(file);
    }
  }
  if (deltaFiles.length === 0) {
    return { branch: postSnap.branch, changedFiles: [], diff: "" };
  }
  let diff = "";
  try {
    const rawDiff = execFileSync("git", ["diff", "--no-color", "--", ...deltaFiles.slice(0, 40)], {
      cwd,
      encoding: "utf8",
      timeout: 3000,
      maxBuffer: 256 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    diff = rawDiff.length > 12_000 ? budgetTextValue(rawDiff, 12_000) : rawDiff;
  } catch {
    diff = postSnap.diff;
  }
  return { branch: postSnap.branch, changedFiles: deltaFiles.slice(0, 60), diff };
}

export async function runShellCommand(
  command: string,
  opts: {
    cwd: string;
    timeoutMs?: number;
    abortSignal?: AbortSignal;
    workspaceRoot?: string;
    allowedRoots?: string[];
    permissionGate?: PermissionGate;
    sandbox?: SandboxBackend;
    source?: CommandSource;
  },
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const policy = createCommandExecutionPolicy({
    workspaceRoot: opts.workspaceRoot,
    allowedRoots: opts.allowedRoots,
    permissionGate: opts.permissionGate,
    sandbox: opts.sandbox,
  });
  const res = await policy.execute({
    command,
    cwd: opts.cwd,
    source: opts.source ?? "workflow",
    timeoutMs: opts.timeoutMs,
    abortSignal: opts.abortSignal,
  });
  if (res.aborted) {
    throw new Error("Shell command aborted.");
  }
  if (res.timedOut) {
    throw new Error(`Shell command timed out after ${Math.round(Math.max(1000, opts.timeoutMs ?? 120_000) / 1000)}s.`);
  }
  if (res.decision.decision === "catastrophic" || res.decision.decision === "deny") {
    throw new Error(res.stderr || res.decision.reason);
  }
  return { stdout: res.stdout, stderr: res.stderr, exitCode: res.exitCode };
}
