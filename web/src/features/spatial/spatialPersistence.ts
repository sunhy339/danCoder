import type { Edge } from "@xyflow/react";
import type { SpatialWindowState } from "./types";

export const LEGACY_SPATIAL_STORAGE_KEY = "dancoder:spatial-workspace:v1";
const V2_PREFIX = "dancoder:spatial-workspace:v2";
const DEFAULT_CANVAS_ID = "default";

export interface PersistedSpatialScene {
  version: 2;
  workspaceRoot: string;
  canvasId: string;
  updatedAt: number;
  pending?: boolean;
  diskRevision?: number;
  windows: SpatialWindowState[];
  edges: Edge[];
}

export interface LoadSceneResult {
  scene: PersistedSpatialScene;
  isFirstTimeForProject: boolean;
  hasLegacyCandidate: boolean;
  corruptWarning?: string;
}

export interface SaveSceneResult {
  ok: boolean;
  error?: string;
}

/**
 * Normalizes a workspace path so equivalent representations (trailing slash,
 * Windows backslash / drive letter casing) map to the exact same project key,
 * while distinct paths sharing the same folder basename stay isolated.
 */
export function normalizeWorkspaceIdentity(workspaceRoot: string): string {
  const trimmed = (workspaceRoot || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!trimmed) return "__unscoped__";
  // Normalize Windows drive letter casing (D:/foo == d:/foo) without collapsing Linux paths
  if (/^[A-Za-z]:\//.test(trimmed)) {
    return trimmed[0].toLowerCase() + trimmed.slice(1);
  }
  return trimmed;
}

/** Deterministic 64-bit-ish hex hash (FNV-1a pair) suitable for browser localStorage keys. */
export function hashWorkspaceIdentity(workspaceRoot: string): string {
  const norm = normalizeWorkspaceIdentity(workspaceRoot);
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < norm.length; i++) {
    const c = norm.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function getSpatialStorageKey(workspaceRoot: string, canvasId = DEFAULT_CANVAS_ID): string {
  return `${V2_PREFIX}:${hashWorkspaceIdentity(workspaceRoot)}:${canvasId}`;
}

export function sanitizeSceneGraph(
  windows: SpatialWindowState[],
  edges: Edge[],
): { windows: SpatialWindowState[]; edges: Edge[] } {
  const validWindows: SpatialWindowState[] = [];
  const seenIds = new Set<string>();
  for (const w of windows) {
    if (!w || typeof w !== "object" || typeof w.id !== "string" || !w.id.trim()) continue;
    if (seenIds.has(w.id)) continue;
    seenIds.add(w.id);
    validWindows.push({
      ...w,
      status: w.status === "running" ? "idle" : w.status,
      messages: Array.isArray(w.messages) ? w.messages : [],
      position:
        w.position && typeof w.position.x === "number" && typeof w.position.y === "number"
          ? w.position
          : { x: 60, y: 80 },
    });
  }
  const validEdges = (Array.isArray(edges) ? edges : []).filter(
    (e) =>
      e &&
      typeof e === "object" &&
      typeof e.source === "string" &&
      typeof e.target === "string" &&
      seenIds.has(e.source) &&
      seenIds.has(e.target),
  );
  return { windows: validWindows, edges: validEdges };
}

export function createDefaultProjectScene(workspaceRoot: string, canvasId = DEFAULT_CANVAS_ID): PersistedSpatialScene {
  const w1: SpatialWindowState = {
    id: "win_plan",
    kind: "agent",
    title: "方案设计",
    agent: "antigravity",
    isolateWorktree: false,
    status: "idle",
    activeTab: "chat",
    messages: [],
    position: { x: 60, y: 80 },
  };
  const w2: SpatialWindowState = {
    id: "win_build",
    kind: "agent",
    title: "编码实现",
    agent: "dancoder",
    isolateWorktree: true,
    status: "idle",
    activeTab: "chat",
    messages: [],
    position: { x: 620, y: 80 },
  };
  return {
    version: 2,
    workspaceRoot: normalizeWorkspaceIdentity(workspaceRoot),
    canvasId,
    updatedAt: Date.now(),
    windows: [w1, w2],
    edges: [
      {
        id: "e_plan_build",
        source: w1.id,
        target: w2.id,
        style: { stroke: "#71717a", strokeWidth: 1.8 },
      },
    ],
  };
}

export function readLegacySpatialScene(storage: Storage): { windows: SpatialWindowState[]; edges: Edge[] } | null {
  try {
    const raw = storage.getItem(LEGACY_SPATIAL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { windows?: unknown; edges?: unknown };
    if (!Array.isArray(parsed.windows)) return null;
    return sanitizeSceneGraph(parsed.windows as SpatialWindowState[], (parsed.edges as Edge[]) ?? []);
  } catch {
    return null;
  }
}

export function loadProjectSpatialScene(
  storage: Storage,
  workspaceRoot: string,
  canvasId = DEFAULT_CANVAS_ID,
): LoadSceneResult {
  const key = getSpatialStorageKey(workspaceRoot, canvasId);
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch (err) {
    return { scene: createDefaultProjectScene(workspaceRoot, canvasId), isFirstTimeForProject: false,
      hasLegacyCandidate: false, corruptWarning: `无法读取本地画布缓存：${String(err)}` };
  }
  const hasLegacyCandidate = Boolean(readLegacySpatialScene(storage)?.windows.length);

  if (raw === null) {
    return {
      scene: createDefaultProjectScene(workspaceRoot, canvasId),
      isFirstTimeForProject: true,
      hasLegacyCandidate,
    };
  }

  try {
    const parsed = JSON.parse(raw) as Partial<PersistedSpatialScene>;
    if (!parsed || parsed.version !== 2 || parsed.workspaceRoot !== normalizeWorkspaceIdentity(workspaceRoot) ||
        parsed.canvasId !== canvasId || !Array.isArray(parsed.windows) || !Array.isArray(parsed.edges) ||
        parsed.windows.some(w => !w || typeof w.id !== "string" || !w.id.trim()) ||
        new Set(parsed.windows.map(w => w.id)).size !== parsed.windows.length ||
        parsed.edges.some(e => !e || typeof e.source !== "string" || typeof e.target !== "string")) {
      throw new Error("画布缓存格式无效");
    }
    // Preserve empty canvas explicitly: do NOT fall back to default windows when windows === []
    const cleaned = sanitizeSceneGraph(parsed.windows, Array.isArray(parsed.edges) ? parsed.edges : []);
    return {
      scene: {
        version: 2,
        workspaceRoot: normalizeWorkspaceIdentity(workspaceRoot),
        canvasId,
        pending: parsed.pending === true,
        diskRevision: parsed.diskRevision,
        updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
        windows: cleaned.windows,
        edges: cleaned.edges,
      },
      isFirstTimeForProject: false,
      hasLegacyCandidate: false,
    };
  } catch {
    // Preserve corrupt raw data under a backup key instead of silently overwriting
    try {
      storage.setItem(`${key}:corrupt-backup`, raw);
    } catch {
      // ignore backup quota errors
    }
    return {
      scene: {
        version: 2,
        workspaceRoot: normalizeWorkspaceIdentity(workspaceRoot),
        canvasId,
        updatedAt: Date.now(),
        windows: [],
        edges: [],
      },
      isFirstTimeForProject: false,
      hasLegacyCandidate,
      corruptWarning: "检测到当前项目的空间画布缓存已损坏，原内容已保留在备份键中，未做静默覆盖。",
    };
  }
}

export function saveProjectSpatialScene(
  storage: Storage,
  workspaceRoot: string,
  windows: SpatialWindowState[],
  edges: Edge[],
  canvasId = DEFAULT_CANVAS_ID,
  sync?: Pick<PersistedSpatialScene, "pending" | "diskRevision">,
): SaveSceneResult {
  const key = getSpatialStorageKey(workspaceRoot, canvasId);
  const cleaned = sanitizeSceneGraph(windows, edges);
  const payload: PersistedSpatialScene = {
    ...sync,
    version: 2,
    workspaceRoot: normalizeWorkspaceIdentity(workspaceRoot),
    canvasId,
    updatedAt: Date.now(),
    windows: cleaned.windows,
    edges: cleaned.edges,
  };
  try {
    storage.setItem(key, JSON.stringify(payload));
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: `画布持久化保存失败（可能超出本地存储配额）：${(err as Error).message || String(err)}`,
    };
  }
}


const spatialDiskWriteQueues = new Map<string, Promise<void>>();

export function buildSpatialStateUrl(workspaceRoot: string): string {
  return workspaceRoot && workspaceRoot !== "__default__"
    ? `/api/spatial/state?root=${encodeURIComponent(workspaceRoot)}`
    : "/api/spatial/state";
}

/**
 * Serializes PUT /api/spatial/state writes per project URL so rapid edits
 * never race out-of-order, while letting 409 (project switched) fail silently.
 */
export function enqueueSpatialDiskSave(
  workspaceRoot: string,
  payload: { windows: unknown[]; edges: unknown[] },
  onError?: () => void,
): void {
  const url = buildSpatialStateUrl(workspaceRoot);
  const pending = (spatialDiskWriteQueues.get(url) ?? Promise.resolve())
    .then(async () => {
      const r = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!r.ok && r.status !== 409) onError?.();
    })
    .catch(() => {});
  spatialDiskWriteQueues.set(url, pending);
  void pending.finally(() => {
    if (spatialDiskWriteQueues.get(url) === pending) spatialDiskWriteQueues.delete(url);
  });
}
