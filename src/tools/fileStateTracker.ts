import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface TrackedFileState {
  absPath: string;
  mtimeMs: number;
  sha1: string;
  isPartial: boolean;
  totalLines?: number;
  lastReadRange?: { startLine: number; endLine: number };
  lastAccessAt: number;
}

export interface FileMutationCheckResult {
  ok: boolean;
  reason?: string;
}

function normalizeFileKey(absPath: string): string {
  const resolved = path.resolve(absPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function sha1Of(content: string): string {
  return crypto.createHash("sha1").update(content, "utf8").digest("hex");
}

/**
 * Session-scoped file state & write-lock guard:
 * - Enforces read-before-edit / read-before-overwrite on existing non-empty files
 * - Detects external on-disk modifications using mtimeMs + SHA-1 fallback (avoids Windows AV/sync false positives)
 * - Serializes concurrent writes targeting the exact same normalized file path
 */
const NESTED_RULE_FILENAMES = ["DANCODER.md", "AGENTS.md", "CLAUDE.md"] as const;
const MAX_NESTED_RULE_CHARS = 4000;

export class FileStateTracker {
  private readonly states = new Map<string, TrackedFileState>();
  private readonly pathLocks = new Map<string, Promise<void>>();
  private readonly seenRuleFiles = new Set<string>();

  recordRead(
    absPath: string,
    content: string,
    mtimeMs: number,
    isPartial = false,
    readRange?: { startLine: number; endLine: number },
    totalLines?: number,
  ): void {
    const resolved = path.resolve(absPath);
    const key = normalizeFileKey(resolved);
    this.states.set(key, {
      absPath: resolved,
      mtimeMs: Math.floor(mtimeMs),
      sha1: sha1Of(content),
      isPartial,
      totalLines,
      lastReadRange: readRange,
      lastAccessAt: Date.now(),
    });
  }

  /**
   * Zero-I/O pre-read dedup check using only stat.mtimeMs + cached totalLines/lastReadRange.
   * Returns matched `{ startLine, endLine, totalLines }` if the requested range is identical
   * and the file has not changed on disk, avoiding `fs.readFileSync` and line splitting.
   */
  matchUnchangedReadPreStat(
    absPath: string,
    reqStart: number,
    reqEnd: number | undefined,
    diskMtimeMs: number,
  ): { startLine: number; endLine: number; totalLines: number } | null {
    const tracked = this.states.get(normalizeFileKey(absPath));
    if (!tracked?.lastReadRange || typeof tracked.totalLines !== "number") return null;
    if (Math.floor(diskMtimeMs) !== tracked.mtimeMs) return null;
    const clampedEnd = Math.min(
      tracked.totalLines,
      reqEnd ?? Math.min(tracked.totalLines, reqStart + 299),
    );
    if (
      tracked.lastReadRange.startLine === reqStart &&
      tracked.lastReadRange.endLine === clampedEnd
    ) {
      return { startLine: reqStart, endLine: clampedEnd, totalLines: tracked.totalLines };
    }
    return null;
  }

  /**
   * Returns true if the exact same line range was already read in this session
   * and the file's on-disk mtime has not changed since that read.
   */
  isUnchangedReadRange(absPath: string, startLine: number, endLine: number, diskMtimeMs: number): boolean {
    const tracked = this.states.get(normalizeFileKey(absPath));
    if (!tracked?.lastReadRange) return false;
    return (
      tracked.lastReadRange.startLine === startLine &&
      tracked.lastReadRange.endLine === endLine &&
      Math.floor(diskMtimeMs) === tracked.mtimeMs
    );
  }

  recordWrite(absPath: string, content: string): void {
    const resolved = path.resolve(absPath);
    const key = normalizeFileKey(resolved);
    let mtimeMs = Date.now();
    try {
      mtimeMs = fs.statSync(resolved).mtimeMs;
    } catch {
      // ignore if file removed immediately
    }
    this.states.set(key, {
      absPath: resolved,
      mtimeMs: Math.floor(mtimeMs),
      sha1: sha1Of(content),
      isPartial: false,
      lastReadRange: undefined,
      lastAccessAt: Date.now(),
    });
  }

  /**
   * Returns the most recently read/written file paths (newest first), used for
   * post-compaction working-set restoration.
   */
  getRecentFilePaths(limit = 5): string[] {
    return [...this.states.values()]
      .sort((a, b) => b.lastAccessAt - a.lastAccessAt)
      .slice(0, Math.max(0, limit))
      .map((s) => s.absPath);
  }

  hasSeen(absPath: string): boolean {
    return this.states.has(normalizeFileKey(absPath));
  }

  clear(): void {
    this.states.clear();
    this.seenRuleFiles.clear();
  }

  /**
   * Walks ancestor subdirectories strictly inside `workspaceRoot` (excluding the root itself,
   * whose rules are already embedded in `stablePrefix`) to discover nested monorepo rule files
   * (`DANCODER.md`, `AGENTS.md`, `CLAUDE.md`). Each rule file is returned at most once per session
   * so dynamic tool_result injection never mutates `stablePrefix` or busts KV-Cache.
   */
  consumeNestedRuleNotices(workspaceRoot: string, targetAbsPath: string): string {
    const root = path.resolve(workspaceRoot);
    const target = path.resolve(targetAbsPath);
    const relTarget = path.relative(root, target);
    if (!relTarget || relTarget.startsWith("..") || path.isAbsolute(relTarget)) return "";

    const dirs: string[] = [];
    let cur = path.dirname(target);
    const normRoot = normalizeFileKey(root);
    while (normalizeFileKey(cur) !== normRoot) {
      const relCur = path.relative(root, cur);
      if (!relCur || relCur.startsWith("..") || path.isAbsolute(relCur)) break;
      dirs.push(cur);
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    if (dirs.length === 0) return "";
    dirs.reverse(); // outermost subdirectory first, innermost last

    const targetKey = normalizeFileKey(target);
    const blocks: string[] = [];
    for (const dir of dirs) {
      for (const name of NESTED_RULE_FILENAMES) {
        const rulePath = path.join(dir, name);
        const key = normalizeFileKey(rulePath);
        if (this.seenRuleFiles.has(key)) continue;
        if (!fs.existsSync(rulePath)) continue;
        this.seenRuleFiles.add(key);
        if (key === targetKey) continue; // agent is directly reading this rule file
        try {
          const stat = fs.statSync(rulePath);
          if (!stat.isFile() || stat.size === 0) continue;
          const raw = fs.readFileSync(rulePath, "utf8").trim();
          if (!raw) continue;
          const relRule = path.relative(root, rulePath).replace(/\\/g, "/");
          const snippet = raw.length > MAX_NESTED_RULE_CHARS
            ? `${raw.slice(0, MAX_NESTED_RULE_CHARS)}\n... [truncated]`
            : raw;
          blocks.push(`<directory-rules path="${relRule}">\n${snippet}\n</directory-rules>`);
        } catch {
          // ignore unreadable rule file
        }
      }
    }
    return blocks.length > 0 ? `\n\n${blocks.join("\n\n")}` : "";
  }

  /**
   * Validates that an existing file has been read in this session and has not been externally modified on disk.
   * New files (ENOENT) or empty 0-byte placeholder files are always permitted.
   */
  assertSafeToMutate(absPath: string, displayPath: string, mode: "edit" | "overwrite"): FileMutationCheckResult {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(absPath);
    } catch {
      // New file — always safe to create
      return { ok: true };
    }

    if (stat.size === 0) {
      return { ok: true };
    }

    const key = normalizeFileKey(absPath);
    const tracked = this.states.get(key);
    if (!tracked) {
      return {
        ok: false,
        reason:
          mode === "edit"
            ? `Guard blocked edit_file(${displayPath}): file has not been read yet in this session. Call read_file("${displayPath}") first so your edit matches current disk contents.`
            : `Guard blocked write_file(${displayPath}): overwriting an existing file that has not been read yet in this session. Call read_file("${displayPath}") first to avoid accidentally losing existing code.`,
      };
    }

    if (mode === "overwrite" && tracked.isPartial) {
      return {
        ok: false,
        reason: `Guard blocked write_file(${displayPath}): only a partial range of this existing file has been read in this session. Use edit_file for targeted changes, or read the full file before overwriting it.`,
      };
    }

    const diskMtime = Math.floor(stat.mtimeMs);
    if (diskMtime > tracked.mtimeMs) {
      // Windows antivirus / cloud sync can bump mtime without changing content; verify SHA-1 before blocking
      try {
        const diskContent = fs.readFileSync(absPath, "utf8");
        const diskSha1 = sha1Of(diskContent);
        if (diskSha1 === tracked.sha1) {
          tracked.mtimeMs = diskMtime;
          return { ok: true };
        }
      } catch {
        // Fall through to stale-file error
      }
      return {
        ok: false,
        reason: `Guard blocked ${mode === "edit" ? "edit_file" : "write_file"}(${displayPath}): file was modified on disk since you last read it. Re-read "${displayPath}" with read_file before modifying it.`,
      };
    }

    return { ok: true };
  }

  /**
   * Acquires an exclusive in-process async lock for a single normalized file path.
   */
  async withPathLock<T>(absPath: string, fn: () => Promise<T> | T): Promise<T> {
    const key = normalizeFileKey(absPath);
    const prev = this.pathLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => current);
    this.pathLocks.set(key, tail);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.pathLocks.get(key) === tail) {
        this.pathLocks.delete(key);
      }
    }
  }
}
