import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { VerificationEvidence, VerificationState } from "../contracts/types.js";

const MAX_DIFF_CHARS = 20_000;
const MAX_FILE_FALLBACK_CHARS = 4_800;

export interface WorkspaceDiffEvidence {
  text: string;
  complete: boolean;
  truncated: boolean;
  filesIncluded: number;
  filesTotal: number;
  charsIncluded: number;
  charsTotal: number;
  unreadableFiles: string[];
}

export function formatDiffCompletenessSummary(diff: WorkspaceDiffEvidence): string {
  const lines = [
    "Diff Completeness:",
    `- complete: ${diff.complete}`,
    `- truncated: ${diff.truncated}`,
    `- files included: ${diff.filesIncluded}/${diff.filesTotal}`,
    `- chars included: ${diff.charsIncluded}/${diff.charsTotal}`,
  ];
  if (diff.unreadableFiles.length > 0) {
    lines.push(`- unreadable files (${diff.unreadableFiles.length}): ${diff.unreadableFiles.slice(0, 6).join(", ")}`);
  }
  return lines.join("\n");
}

export function collectWorkspaceDiffEvidence(
  workspaceRoot: string,
  modifiedPaths: string[],
): WorkspaceDiffEvidence {
  const sections: string[] = [];
  let total = 0;
  let gitDiffText = "";
  let fullCharsTotal = 0;
  let truncated = false;
  const includedFiles = new Set<string>();
  const allTrackedPaths = new Set<string>(modifiedPaths.map((p) => p.replace(/\\/g, "/").replace(/^\.\//, "")));
  const unreadableFiles: string[] = [];

  try {
    const baseArgs = ["-c", "core.quotepath=false", "diff", "--unified=3"];
    const pathArgs = modifiedPaths.length > 0 ? ["--", ...modifiedPaths.slice(0, 12)] : [];
    const unstaged = execFileSync("git", [...baseArgs, ...pathArgs], {
      cwd: workspaceRoot,
      encoding: "utf8",
      timeout: 5000,
      maxBuffer: 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }).trim();
    const staged = execFileSync("git", [...baseArgs, "--cached", ...pathArgs], {
      cwd: workspaceRoot,
      encoding: "utf8",
      timeout: 5000,
      maxBuffer: 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }).trim();
    gitDiffText = [unstaged, staged].filter(Boolean).join("\n\n");
    if (gitDiffText) {
      fullCharsTotal += gitDiffText.length;
      for (const m of gitDiffText.matchAll(/^\+\+\+\s+b\/(.+)$/gm)) {
        if (m[1]) {
          includedFiles.add(m[1].trim());
          allTrackedPaths.add(m[1].trim());
        }
      }
      if (gitDiffText.length > MAX_DIFF_CHARS) truncated = true;
      const capped =
        gitDiffText.length > MAX_DIFF_CHARS
          ? `${gitDiffText.slice(0, MAX_DIFF_CHARS)}\n... [diff truncated]`
          : gitDiffText;
      sections.push(capped);
      total += capped.length;
    }
  } catch {
    // Non-git workspace or git unavailable: fall back to reading modified file excerpts directly
  }

  let candidatePaths = [...modifiedPaths];
  if (candidatePaths.length === 0) {
    try {
      const untracked = execFileSync("git", ["-c", "core.quotepath=false", "ls-files", "--others", "--exclude-standard"], {
        cwd: workspaceRoot,
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      })
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const u of untracked) allTrackedPaths.add(u.replace(/\\/g, "/"));
      candidatePaths = untracked.slice(0, 8);
    } catch {
      // ignore
    }
  }

  for (const rel of candidatePaths.slice(0, 8)) {
    const normRel = rel.replace(/\\/g, "/").replace(/^\.\//, "");
    allTrackedPaths.add(normRel);
    if (gitDiffText && (gitDiffText.includes(`b/${normRel}`) || gitDiffText.includes(`+++ b/${normRel}`))) {
      includedFiles.add(normRel);
      continue;
    }
    if (total >= MAX_DIFF_CHARS) {
      truncated = true;
      continue;
    }
    const abs = path.isAbsolute(rel) ? rel : path.resolve(workspaceRoot, rel);
    if (!fs.existsSync(abs)) {
      unreadableFiles.push(rel);
      continue;
    }
    try {
      const content = fs.readFileSync(abs, "utf8");
      fullCharsTotal += content.length;
      const remaining = MAX_DIFF_CHARS - total;
      if (remaining < 120) {
        truncated = true;
        break;
      }
      const slice = content.slice(0, Math.min(MAX_FILE_FALLBACK_CHARS, remaining - 80));
      if (content.length > slice.length) truncated = true;
      const block = `--- New / Untracked File: ${rel} ---\n${slice}${content.length > slice.length ? "\n... [truncated]" : ""}`;
      sections.push(block);
      total += block.length;
      includedFiles.add(normRel);
    } catch {
      unreadableFiles.push(rel);
    }
  }

  const filesTotal = Math.max(allTrackedPaths.size, includedFiles.size);
  if (filesTotal > includedFiles.size || modifiedPaths.length > 12) truncated = true;
  const text = sections.join("\n\n") || "(No diff or file excerpts available)";
  return {
    text,
    complete: !truncated && unreadableFiles.length === 0,
    truncated,
    filesIncluded: includedFiles.size,
    filesTotal,
    charsIncluded: total,
    charsTotal: Math.max(fullCharsTotal, total),
    unreadableFiles,
  };
}

export function deriveTurnVerificationState(params: {
  codeFilesModified: boolean;
  aborted: boolean;
  empiricalPassed: boolean;
  reminderExhausted: boolean;
  verifierState?: VerificationState;
}): VerificationState {
  if (!params.codeFilesModified) return "not_run";
  if (params.aborted) return "aborted";
  if (
    params.verifierState === "unavailable" ||
    params.verifierState === "malformed" ||
    params.verifierState === "blocked"
  ) {
    return params.verifierState;
  }
  if (params.reminderExhausted && !params.empiricalPassed) {
    return "reminder_exhausted";
  }
  if (params.empiricalPassed) return "empirical_passed";
  if (params.verifierState === "review_passed") return "review_passed";
  return "not_run";
}

export function makeCommandEvidence(
  command: string,
  exitCode: number,
  summary: string,
  opts?: boolean | { timedOut?: boolean; editEpoch?: number; kind?: "command" | "browser_smoke" },
): VerificationEvidence {
  const timedOut = typeof opts === "boolean" ? opts : Boolean(opts?.timedOut);
  const editEpoch = typeof opts === "object" ? opts.editEpoch : undefined;
  const kind = typeof opts === "object" && opts.kind ? opts.kind : "command";
  return {
    kind,
    command,
    exitCode,
    timedOut,
    ...(typeof editEpoch === "number" ? { editEpoch } : {}),
    complete: !timedOut,
    truncated: false,
    summary: summary.slice(0, 240),
  };
}

export function parseVerificationFailureMeta(content: string): { exitCode: number; timedOut: boolean } {
  const text = content || "";
  const timedOut = /\btimed?\s*out\b|timeout\s+exceeded/i.test(text);
  const match = text.match(/(?:exit(?:\s+code)?|EXIT_CODE)[\s:=]+(-?\d+)/i);
  const parsed = match ? Number.parseInt(match[1], 10) : NaN;
  const exitCode = Number.isFinite(parsed) && parsed !== 0 ? parsed : timedOut ? 124 : 1;
  return { exitCode, timedOut };
}

export function getCurrentEpochEvidence(
  evidence: readonly VerificationEvidence[],
  editEpoch: number,
): VerificationEvidence[] {
  return evidence.filter((ev) =>
    editEpoch === 0 ? ev.editEpoch === undefined || ev.editEpoch === 0 : ev.editEpoch === editEpoch,
  );
}

export function hasPassingEmpiricalEvidenceForEpoch(
  evidence: readonly VerificationEvidence[],
  editEpoch: number,
): boolean {
  const epochItems = getCurrentEpochEvidence(evidence, editEpoch).filter(
    (ev) => ev.kind === "command" || ev.kind === "browser_smoke",
  );
  let lastPassIdx = -1;
  for (let i = 0; i < epochItems.length; i++) {
    const ev = epochItems[i];
    const passed = !ev.timedOut && (ev.exitCode === 0 || (ev.kind === "browser_smoke" && ev.exitCode === undefined));
    if (passed) lastPassIdx = i;
  }
  if (lastPassIdx < 0) return false;
  for (let i = lastPassIdx + 1; i < epochItems.length; i++) {
    const ev = epochItems[i];
    if (ev.timedOut || (typeof ev.exitCode === "number" && ev.exitCode !== 0)) {
      return false;
    }
  }
  return true;
}
