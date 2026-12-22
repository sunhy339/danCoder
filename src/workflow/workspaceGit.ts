import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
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

export function runShellCommand(
  command: string,
  opts: { cwd: string; timeoutMs?: number; abortSignal?: AbortSignal },
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    const isWin = process.platform === "win32";
    const shell = isWin ? "powershell.exe" : "/bin/sh";
    const args = isWin ? ["-NoProfile", "-Command", command] : ["-c", command];
    const child = spawn(shell, args, {
      cwd: opts.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: !isWin,
    });

    const MAX_BUF = 64 * 1024;
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      opts.abortSignal?.removeEventListener("abort", onAbort);
      fn();
    };

    const killTree = () => {
      try {
        if (isWin && child.pid) {
          execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
            stdio: "ignore",
            timeout: 2000,
            windowsHide: true,
          });
        } else if (!isWin && child.pid) {
          process.kill(-child.pid, "SIGKILL");
        } else {
          child.kill("SIGKILL");
        }
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    };

    const onAbort = () => {
      killTree();
      finish(() => reject(new Error("Shell command aborted.")));
    };

    if (opts.abortSignal?.aborted) {
      onAbort();
      return;
    }
    opts.abortSignal?.addEventListener("abort", onAbort, { once: true });

    const timeoutMs = Math.max(1000, opts.timeoutMs ?? 120_000);
    const timer = setTimeout(() => {
      killTree();
      finish(() => reject(new Error(`Shell command timed out after ${Math.round(timeoutMs / 1000)}s.`)));
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_BUF) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_BUF) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => finish(() => reject(err)));
    child.on("close", (code) => {
      finish(() => resolve({ stdout: stdout.trim(), stderr: stderr.trim(), exitCode: code ?? 1 }));
    });
  });
}
