import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface FileBackupRecord {
  existed: boolean;
  snapshotFile?: string;
}

export interface CheckpointEntry {
  id: string;
  turnIndex: number;
  promptPreview: string;
  recordCountBefore: number;
  createdAt: number;
  files: Record<string, FileBackupRecord>;
}

export interface RewindResult {
  checkpointId: string;
  promptPreview: string;
  targetRecordCount: number;
  restoredFiles: string[];
  deletedFiles: string[];
}

/**
 * Node: checkpoint_rewind
 * Zero-interference Copy-On-Write file snapshot manager bound to each Turn.
 * Never touches the user's .git repository; restores files + session history atomically on /rewind.
 */
export class CheckpointManager {
  private checkpoints: CheckpointEntry[] = [];
  private activeCheckpointId: string | null = null;
  private sessionDir: string;

  constructor(
    private readonly workspaceRoot: string,
    sessionDir: string,
  ) {
    this.sessionDir = sessionDir;
    this.load();
  }

  switchSessionDir(sessionDir: string): void {
    this.sessionDir = sessionDir;
    this.activeCheckpointId = null;
    this.load();
  }

  private getMetaPath(): string {
    return path.join(this.sessionDir, "checkpoints.json");
  }

  private getSnapshotsDir(): string {
    return path.join(this.sessionDir, "checkpoints");
  }

  private load(): void {
    const metaPath = this.getMetaPath();
    if (!fs.existsSync(metaPath)) {
      this.checkpoints = [];
      return;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8")) as CheckpointEntry[];
      this.checkpoints = Array.isArray(parsed) ? parsed : [];
    } catch {
      this.checkpoints = [];
    }
  }

  private isWithinWorkspace(absPath: string): boolean {
    const resolvedRoot = path.resolve(this.workspaceRoot);
    const resolvedTarget = path.resolve(absPath);
    if (process.platform === "win32") {
      const rootLow = resolvedRoot.toLowerCase();
      const targetLow = resolvedTarget.toLowerCase();
      return targetLow === rootLow || targetLow.startsWith(rootLow + path.sep);
    }
    return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + path.sep);
  }

  private save(): void {
    fs.mkdirSync(this.sessionDir, { recursive: true });
    const metaPath = this.getMetaPath();
    const tmpPath = `${metaPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.checkpoints, null, 2), "utf8");
    fs.renameSync(tmpPath, metaPath);
  }

  beginTurn(promptText: string, recordCountBefore: number): CheckpointEntry {
    const turnIndex = this.checkpoints.length + 1;
    const id = `cp_${turnIndex}_${crypto.randomBytes(2).toString("hex")}`;
    const entry: CheckpointEntry = {
      id,
      turnIndex,
      promptPreview: promptText
        .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
        .replace(/<relevant-memories>[\s\S]*?<\/relevant-memories>/gi, "")
        .replace(/<hook-context>[\s\S]*?<\/hook-context>/gi, "")
        .replace(/<agent_team_directive>[\s\S]*?<\/agent_team_directive>/gi, "")
        .replace(/<attached_(?:directory|file)\b[\s\S]*$/i, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 60),
      recordCountBefore,
      createdAt: Date.now(),
      files: {},
    };
    this.checkpoints.push(entry);
    this.activeCheckpointId = id;
    this.save();
    return entry;
  }

  /**
   * Called by PreToolUse middleware before write_file / edit_file mutates a workspace file.
   * Only backs up each file once per turn (first pre-mutation state).
   */
  snapshotFileBeforeMutation(absPath: string): void {
    if (!this.activeCheckpointId) return;
    if (!this.isWithinWorkspace(absPath)) return;
    const entry = this.checkpoints.find((c) => c.id === this.activeCheckpointId);
    if (!entry) return;

    const rel = path.relative(this.workspaceRoot, absPath).replace(/\\/g, "/");
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return;
    if (entry.files[rel]) return; // already backed up before first edit in this turn

    let stat: fs.Stats | null = null;
    try {
      stat = fs.lstatSync(absPath);
    } catch {
      stat = null;
    }
    if (stat?.isSymbolicLink()) return;
    if (stat?.isFile()) {
      fs.mkdirSync(this.getSnapshotsDir(), { recursive: true });
      const hash = crypto.createHash("sha1").update(rel).digest("hex").slice(0, 10);
      const snapName = `${entry.id}_${hash}.bak`;
      const snapPath = path.join(this.getSnapshotsDir(), snapName);
      fs.copyFileSync(absPath, snapPath);
      entry.files[rel] = { existed: true, snapshotFile: snapName };
    } else if (!stat) {
      entry.files[rel] = { existed: false };
    }
    this.save();
  }

  listCheckpoints(): CheckpointEntry[] {
    return [...this.checkpoints].reverse();
  }

  /**
   * Rewinds workspace files and returns the target session.jsonl record count to truncate to.
   */
  rewindTo(checkpointId: string): RewindResult | null {
    const targetIdx = this.checkpoints.findIndex((c) => c.id === checkpointId);
    if (targetIdx === -1) return null;

    const target = this.checkpoints[targetIdx];
    const restoredSet = new Set<string>();
    const deletedSet = new Set<string>();
    const discardedSnapFiles = new Set<string>();

    // Replay backups in reverse order from latest turn back to targetIdx
    for (let i = this.checkpoints.length - 1; i >= targetIdx; i--) {
      const cp = this.checkpoints[i];
      for (const [rel, rec] of Object.entries(cp.files)) {
        if (rec.snapshotFile) discardedSnapFiles.add(rec.snapshotFile);
        const abs = path.resolve(this.workspaceRoot, rel);
        if (!this.isWithinWorkspace(abs)) continue;
        let existingLstat: fs.Stats | null = null;
        try {
          existingLstat = fs.lstatSync(abs);
        } catch {
          existingLstat = null;
        }
        // Never follow symlinks when restoring or deleting checkpoint targets
        if (existingLstat?.isSymbolicLink()) continue;
        if (rec.existed && rec.snapshotFile) {
          const snapPath = path.join(this.getSnapshotsDir(), path.basename(rec.snapshotFile));
          if (fs.existsSync(snapPath)) {
            const parentDir = path.dirname(abs);
            let probe = parentDir;
            while (!fs.existsSync(probe)) {
              const up = path.dirname(probe);
              if (up === probe) break;
              probe = up;
            }
            try {
              const realRoot = fs.realpathSync(this.workspaceRoot);
              const realProbe = fs.existsSync(probe) ? fs.realpathSync(probe) : realRoot;
              const relReal = path.relative(realRoot, realProbe);
              if (relReal.startsWith("..") || path.isAbsolute(relReal)) continue;
            } catch {
              continue;
            }
            fs.mkdirSync(parentDir, { recursive: true });
            fs.copyFileSync(snapPath, abs);
            restoredSet.add(rel);
            deletedSet.delete(rel);
          }
        } else if (!rec.existed) {
          if (existingLstat) {
            fs.unlinkSync(abs);
            deletedSet.add(rel);
            restoredSet.delete(rel);
          }
        }
      }
    }

    const kept = this.checkpoints.slice(0, targetIdx);
    const keptSnapFiles = new Set<string>();
    for (const cp of kept) {
      for (const rec of Object.values(cp.files)) {
        if (rec.snapshotFile) keptSnapFiles.add(rec.snapshotFile);
      }
    }
    for (const snap of discardedSnapFiles) {
      if (keptSnapFiles.has(snap)) continue;
      const snapPath = path.join(this.getSnapshotsDir(), path.basename(snap));
      try {
        if (fs.existsSync(snapPath)) fs.unlinkSync(snapPath);
      } catch {
        // best-effort orphan cleanup
      }
    }

    this.checkpoints = kept;
    this.activeCheckpointId = null;
    this.save();

    return {
      checkpointId: target.id,
      promptPreview: target.promptPreview,
      targetRecordCount: target.recordCountBefore,
      restoredFiles: [...restoredSet].sort(),
      deletedFiles: [...deletedSet].sort(),
    };
  }
}
