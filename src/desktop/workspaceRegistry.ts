import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface WorkspaceEntry {
  path: string;
  name: string;
  pinned?: boolean;
  lastOpenedAt: number;
}

interface WorkspaceRegistryFile {
  workspaces: WorkspaceEntry[];
}

export interface WorkspaceRegistryOptions {
  filePath?: string;
}

function normalizeKey(dirPath: string): string {
  const resolved = path.resolve(dirPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function deriveWorkspaceName(absPath: string): string {
  const base = path.basename(absPath);
  return base || absPath;
}

function isInsideTempDir(absPath: string): boolean {
  const tmpRoot = normalizeKey(os.tmpdir());
  const norm = normalizeKey(absPath);
  return norm === tmpRoot || norm.startsWith(tmpRoot + path.sep);
}

/**
 * Node: electron_desktop_shell
 * Persistent multi-workspace registry shared by Electron, `--app`, and `--web` modes.
 * Stores recent & pinned project directories in `~/.dancoder/workspaces.json`.
 */
export class WorkspaceRegistry {
  readonly filePath: string;
  private readonly isDefaultFile: boolean;
  private entries: WorkspaceEntry[] = [];

  constructor(options: WorkspaceRegistryOptions = {}) {
    this.isDefaultFile = !options.filePath;
    this.filePath =
      options.filePath ?? path.join(os.homedir(), ".dancoder", "workspaces.json");
    this.load();
  }

  private load(): void {
    if (!fs.existsSync(this.filePath)) {
      this.entries = [];
      return;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<WorkspaceRegistryFile>;
      const list = Array.isArray(raw.workspaces) ? raw.workspaces : [];
      const seen = new Set<string>();
      const cleaned: WorkspaceEntry[] = [];
      let pruned = false;
      for (const item of list) {
        if (!item || typeof item.path !== "string" || !item.path.trim()) {
          pruned = true;
          continue;
        }
        const abs = path.resolve(item.path);
        const key = normalizeKey(abs);
        if (seen.has(key)) {
          pruned = true;
          continue;
        }
        // Automatically prune deleted directories or accidental OS temp directories from default registry
        if (!fs.existsSync(abs) || (this.isDefaultFile && !item.pinned && isInsideTempDir(abs))) {
          pruned = true;
          continue;
        }
        seen.add(key);
        cleaned.push({
          path: abs,
          name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : deriveWorkspaceName(abs),
          pinned: Boolean(item.pinned) || undefined,
          lastOpenedAt: typeof item.lastOpenedAt === "number" && Number.isFinite(item.lastOpenedAt)
            ? item.lastOpenedAt
            : Date.now(),
        });
      }
      this.entries = cleaned;
      if (pruned) {
        this.save();
      }
    } catch {
      this.entries = [];
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const payload: WorkspaceRegistryFile = { workspaces: this.list() };
    fs.writeFileSync(this.filePath, JSON.stringify(payload, null, 2), "utf8");
  }

  list(): WorkspaceEntry[] {
    return [...this.entries]
      .sort((a, b) => {
        const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
        if (pinDiff !== 0) return pinDiff;
        return b.lastOpenedAt - a.lastOpenedAt;
      })
      .map((e) => ({ ...e }));
  }

  add(dirPath: string, options?: { touch?: boolean }): WorkspaceEntry {
    const abs = path.resolve(dirPath);
    const now = Date.now();
    const shouldTouch = options?.touch ?? true;
    // Never pollute the global user workspace list with ephemeral OS temp dirs (e.g. from automated tests)
    if (this.isDefaultFile && isInsideTempDir(abs)) {
      return {
        path: abs,
        name: deriveWorkspaceName(abs),
        lastOpenedAt: now,
      };
    }
    const key = normalizeKey(abs);
    const existingIdx = this.entries.findIndex((e) => normalizeKey(e.path) === key);
    let entry: WorkspaceEntry;
    if (existingIdx >= 0) {
      const prev = this.entries[existingIdx];
      entry = {
        path: abs,
        name: deriveWorkspaceName(abs),
        pinned: prev.pinned || undefined,
        lastOpenedAt: shouldTouch ? now : prev.lastOpenedAt,
      };
      this.entries[existingIdx] = entry;
      if (!shouldTouch) {
        return { ...entry };
      }
    } else {
      entry = {
        path: abs,
        name: deriveWorkspaceName(abs),
        lastOpenedAt: now,
      };
      this.entries.push(entry);
    }
    this.save();
    return { ...entry };
  }

  /**
   * Promote a workspace to the top of the recency list (called when a real chat turn is started).
   */
  touch(dirPath: string): WorkspaceEntry {
    return this.add(dirPath, { touch: true });
  }

  remove(dirPath: string): boolean {
    const key = normalizeKey(dirPath);
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => normalizeKey(e.path) !== key);
    if (this.entries.length === before) return false;
    this.save();
    return true;
  }

  togglePin(dirPath: string): WorkspaceEntry | null {
    const key = normalizeKey(dirPath);
    const target = this.entries.find((e) => normalizeKey(e.path) === key);
    if (!target) return null;
    target.pinned = target.pinned ? undefined : true;
    this.save();
    return { ...target };
  }
}
