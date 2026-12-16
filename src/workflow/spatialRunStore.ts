import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface PersistedSpatialScene {
  version: 2;
  workspaceRoot: string;
  updatedAt: number;
  windows: Array<Record<string, unknown>>;
  edges: Array<Record<string, unknown>>;
}

export interface SpatialLoadResult {
  found: boolean;
  scene: PersistedSpatialScene | null;
  recoveredInterruptedCount: number;
  corruptBackupPath?: string;
  error?: string;
}

const SPATIAL_STATE_FILE = "spatial-workspace.json";

function getStateFilePath(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".dancoder", SPATIAL_STATE_FILE);
}

/**
 * Loads the project-scoped spatial workspace from `<workspaceRoot>/.dancoder/spatial-workspace.json`.
 * - Any window persisted in `status: "running"` (e.g. due to crash/close mid-run) is safely
 *   recovered to `status: "cancelled"` with an explicit recovery notice so it never hangs spinning.
 * - Prunes dangling edges whose source/target no longer exist.
 * - Backs up corrupt JSON instead of silently overwriting it.
 */
export function loadSpatialWorkspaceDiskState(workspaceRoot: string): SpatialLoadResult {
  const filePath = getStateFilePath(workspaceRoot);
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    const error = err as NodeJS.ErrnoException;
    return { found: false, scene: null, recoveredInterruptedCount: 0,
      error: error.code === "ENOENT" ? undefined : error.message };
  }

  try {
    const parsed = JSON.parse(raw) as Partial<PersistedSpatialScene>;
    if (!parsed || parsed.version !== 2 || !Number.isSafeInteger(parsed.updatedAt) || !parsed.updatedAt ||
        typeof parsed.workspaceRoot !== "string" || path.relative(workspaceRoot, parsed.workspaceRoot) !== "" ||
        !Array.isArray(parsed.windows) || !Array.isArray(parsed.edges) ||
        parsed.windows.some(w => !w || typeof w.id !== "string" || !w.id.trim()) ||
        new Set(parsed.windows.map(w => w.id)).size !== parsed.windows.length ||
        parsed.edges.some(e => !e || typeof e.source !== "string" || typeof e.target !== "string")) {
      throw new Error("Invalid spatial workspace structure");
    }

    let recoveredInterruptedCount = 0;
    const windows = parsed.windows
      .filter((w): w is Record<string, unknown> => Boolean(w && typeof w === "object" && typeof w.id === "string"))
      .map((w) => {
        if (w.status === "running") {
          recoveredInterruptedCount += 1;
          const prevMessages = Array.isArray(w.messages) ? w.messages : [];
          return {
            ...w,
            status: "cancelled",
            errorText: "上次运行因应用关闭或中断而中止，可点击「重试」继续。",
            messages: [
              ...prevMessages,
              {
                id: `m_recover_${Date.now()}_${recoveredInterruptedCount}`,
                role: "system",
                content: "检测到上次执行在应用退出前未完成，已自动恢复为空闲/已取消状态，可点击「重试」。",
                at: Date.now(),
              },
            ],
          };
        }
        return w;
      });

    const validIds = new Set(windows.map((w) => String(w.id)));
    const edges = parsed.edges.filter(
      (e): e is Record<string, unknown> =>
        Boolean(e && typeof e === "object" && validIds.has(String(e.source)) && validIds.has(String(e.target))),
    );

    return {
      found: true,
      scene: {
        version: 2,
        workspaceRoot,
        updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
        windows,
        edges,
      },
      recoveredInterruptedCount,
    };
  } catch {
    const contentHash = crypto.createHash("sha1").update(raw).digest("hex").slice(0, 8);
    const backupPath = `${filePath}.corrupt.${contentHash}.bak`;
    try {
      if (!fs.existsSync(backupPath)) {
        fs.copyFileSync(filePath, backupPath);
      }
    } catch {
      return { found: false, scene: null, recoveredInterruptedCount: 0, error: `画布损坏且无法备份，请检查 ${filePath}` };
    }
    return { found: false, scene: null, recoveredInterruptedCount: 0, corruptBackupPath: backupPath,
      error: `磁盘画布损坏或项目不匹配，原件未覆盖，请修复后重试。备份：${backupPath}` };
  }
}

/**
 * Atomically saves the project-scoped spatial workspace to disk (write tmp + rename).
 */
export function saveSpatialWorkspaceDiskState(
  workspaceRoot: string,
  windows: Array<Record<string, unknown>>,
  edges: Array<Record<string, unknown>>,
  expectedUpdatedAt?: number,
): { ok: true; updatedAt: number } | { ok: false; error: string; conflict?: boolean } {
  // Synchronous read/compare/rename: no other bridge request can interleave.
  const current = loadSpatialWorkspaceDiskState(workspaceRoot);
  if (current.error) return { ok: false, error: current.error };
  const previous = current.scene?.updatedAt ?? 0;
  if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== previous) {
    return { ok: false, conflict: true, error: "画布版本已变更，未覆盖磁盘上的新版本。" };
  }
  const filePath = getStateFilePath(workspaceRoot);
  const dir = path.dirname(filePath);
  let tmpPath = "";
  try {
    fs.mkdirSync(dir, { recursive: true });
    const validIds = new Set(windows.map((w) => String(w.id)));
    const cleanEdges = edges.filter((e) => validIds.has(String(e.source)) && validIds.has(String(e.target)));
    const updatedAt = Math.max(Date.now(), previous + 1);
    const payload: PersistedSpatialScene = {
      version: 2,
      workspaceRoot,
      updatedAt,
      windows,
      edges: cleanEdges,
    };
    tmpPath = `${filePath}.${process.pid}.${updatedAt}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
    return { ok: true, updatedAt };
  } catch (err) {
    if (tmpPath) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // best-effort tmp cleanup
      }
    }
    return { ok: false, error: (err as Error).message || String(err) };
  }
}
