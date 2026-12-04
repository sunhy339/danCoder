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

  private save(): void {
    fs.mkdirSync(this.sessionDir, { recursive: true });
    fs.writeFileSync(this.getMetaPath(), JSON.stringify(this.checkpoints, null, 2), "utf8");
  }

  beginTurn(promptText: string, recordCountBefore: number): CheckpointEntry {
    const turnIndex = this.checkpoints.length + 1;
    const id = `cp_${turnIndex}_${crypto.randomBytes(2).toString("hex")}`;
    const entry: CheckpointEntry = {
      id,
      turnIndex,
      promptPreview: promptText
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
    const entry = this.checkpoints.find((c) => c.id === this.activeCheckpointId);
    if (!entry) return;

    const rel = path.relative(this.workspaceRoot, absPath).replace(/\\/g, "/");
    if (entry.files[rel]) return; // already backed up before first edit in this turn

    if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
      fs.mkdirSync(this.getSnapshotsDir(), { recursive: true });
      const hash = crypto.createHash("sha1").update(rel).digest("hex").slice(0, 10);
      const snapName = `${entry.id}_${hash}.bak`;
      const snapPath = path.join(this.getSnapshotsDir(), snapName);
      fs.copyFileSync(absPath, snapPath);
      entry.files[rel] = { existed: true, snapshotFile: snapName };
    } else {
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

    // Replay backups in reverse order from latest turn back to targetIdx
    for (let i = this.checkpoints.length - 1; i >= targetIdx; i--) {
      const cp = this.checkpoints[i];
      for (const [rel, rec] of Object.entries(cp.files)) {
        const abs = path.resolve(this.workspaceRoot, rel);
        if (rec.existed && rec.snapshotFile) {
          const snapPath = path.join(this.getSnapshotsDir(), rec.snapshotFile);
          if (fs.existsSync(snapPath)) {
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            fs.copyFileSync(snapPath, abs);
            restoredSet.add(rel);
            deletedSet.delete(rel);
          }
        } else if (!rec.existed) {
          if (fs.existsSync(abs)) {
            fs.unlinkSync(abs);
            deletedSet.add(rel);
            restoredSet.delete(rel);
          }
        }
      }
    }

    this.checkpoints = this.checkpoints.slice(0, targetIdx);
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
