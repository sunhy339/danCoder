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
  if (!fs.existsSync(filePath)) {
    return { found: false, scene: null, recoveredInterruptedCount: 0 };
  }

  let raw = "";
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return { found: false, scene: null, recoveredInterruptedCount: 0 };
  }

  try {
    const parsed = JSON.parse(raw) as Partial<PersistedSpatialScene>;
    if (!parsed || !Array.isArray(parsed.windows) || !Array.isArray(parsed.edges)) {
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
    const backupPath = `${filePath}.corrupt.${Date.now()}.bak`;
    try {
      fs.copyFileSync(filePath, backupPath);
    } catch {
      // best-effort backup
    }
    return { found: false, scene: null, recoveredInterruptedCount: 0, corruptBackupPath: backupPath };
  }
}

/**
 * Atomically saves the project-scoped spatial workspace to disk (write tmp + rename).
 */
export function saveSpatialWorkspaceDiskState(
  workspaceRoot: string,
  windows: Array<Record<string, unknown>>,
  edges: Array<Record<string, unknown>>,
): { ok: true; updatedAt: number } | { ok: false; error: string } {
  const filePath = getStateFilePath(workspaceRoot);
  const dir = path.dirname(filePath);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const validIds = new Set(windows.map((w) => String(w.id)));
    const cleanEdges = edges.filter((e) => validIds.has(String(e.source)) && validIds.has(String(e.target)));
    const updatedAt = Date.now();
    const payload: PersistedSpatialScene = {
      version: 2,
      workspaceRoot,
      updatedAt,
      windows,
      edges: cleanEdges,
    };
    const tmpPath = `${filePath}.${process.pid}.${updatedAt}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
    return { ok: true, updatedAt };
  } catch (err) {
    return { ok: false, error: (err as Error).message || String(err) };
  }
}
