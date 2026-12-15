import {
  loadProjectSpatialScene, normalizeWorkspaceIdentity, sanitizeSceneGraph, saveProjectSpatialScene,
  type PersistedSpatialScene,
} from "./spatialPersistence";

type Graph = Pick<PersistedSpatialScene, "windows" | "edges">;

/** One instance per mounted project. Only user edits enter the write queue. */
export function createSceneSync(root: string, storage: Storage, callbacks: {
  apply: (graph: Graph) => void;
  warn: (message: string) => void;
  failure: (message: string | null) => void;
}) {
  const initial = loadProjectSpatialScene(storage, root);
  let graph: Graph = initial.scene;
  let dirty = !!initial.scene.pending;
  let revision = initial.scene.diskRevision;
  let loaded = false;
  let active = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<boolean> | undefined;

  function cache() {
    if (!active) return;
    const saved = saveProjectSpatialScene(storage, root, graph.windows, graph.edges, undefined,
      { pending: dirty, diskRevision: revision });
    if (!saved.ok) callbacks.warn(saved.error!);
  }

  async function hydrate() {
    const res = await fetch(`/api/spatial/state?workspaceRoot=${encodeURIComponent(root)}`, { cache: "no-store" });
    const data = await res.json();
    if (!res.ok || !data?.ok) throw new Error(data?.error || `读取失败 (${res.status})`);
    const disk = data.scene;
    const matches = (value: string) => normalizeWorkspaceIdentity(value) === normalizeWorkspaceIdentity(root);
    if (!matches(data.workspaceRoot) || typeof data.found !== "boolean" ||
        (data.found ? !disk || !matches(disk.workspaceRoot) || !Number.isSafeInteger(disk.updatedAt) ||
          !Array.isArray(disk.windows) || !Array.isArray(disk.edges) : disk !== null)) {
      throw new Error("磁盘画布项目或格式不匹配");
    }
    const current = disk?.updatedAt ?? 0;
    if (dirty && (revision ?? 0) !== current) {
      // A PUT can finish after unmount or lose its acknowledgement. Only clear
      // the retained draft if the server already contains that exact graph.
      const local = sanitizeSceneGraph(graph.windows, graph.edges);
      if (!disk || JSON.stringify(local) !== JSON.stringify(sanitizeSceneGraph(disk.windows, disk.edges))) {
        throw new Error("磁盘版本与本地草稿不一致，保留草稿，未覆盖磁盘。");
      }
      dirty = false;
    }
    revision = current;
    loaded = true;
    if (dirty || !disk || !active) return;
    graph = sanitizeSceneGraph(disk.windows, disk.edges);
    callbacks.apply(graph);
    if (!initial.corruptWarning) cache();
    if (data.recoveredInterruptedCount > 0) {
      callbacks.warn(`已从磁盘恢复项目画布，并将 ${data.recoveredInterruptedCount} 个上次中断的窗口标记为已取消（可点击重试）。`);
    }
  }

  async function drain() {
    try {
      if (!loaded) await hydrate();
      while (dirty) {
        const snapshot = graph;
        const res = await fetch("/api/spatial/state", {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ workspaceRoot: root, expectedUpdatedAt: revision,
            windows: snapshot.windows, edges: snapshot.edges }),
        });
        const data = await res.json();
        if (!res.ok || !data?.ok || !Number.isSafeInteger(data.updatedAt) || data.updatedAt <= revision!) {
          throw new Error(data?.error || `保存失败 (${res.status})`);
        }
        revision = data.updatedAt;
        dirty = snapshot !== graph;
        cache();
      }
      if (active) callbacks.failure(null);
      return true;
    } catch (err) {
      if (active) callbacks.failure(`画布同步失败：${(err as Error).message}`);
      return false;
    }
  }

  function flush(): Promise<boolean> {
    clearTimeout(timer);
    return inFlight ??= drain().finally(() => { inFlight = undefined; });
  }

  return {
    initial, flush,
    async beforeSwitch() {
      if (dirty) await flush();
      return active && !dirty;
    },
    start() {
      active = true;
      if (initial.corruptWarning) callbacks.warn(initial.corruptWarning);
      void flush();
      return () => {
        active = false;
        if (dirty) void flush();
      };
    },
    edit(next: Graph) {
      if (graph.windows === next.windows && graph.edges === next.edges) return;
      graph = next;
      dirty = true;
      cache();
      clearTimeout(timer);
      timer = setTimeout(flush, 350);
    },
    // Explicit conflict resolution: never discard a draft without a separate backup.
    async restoreDisk() {
      if (inFlight) await inFlight;
      if (!active) return;
      try {
        const key = `dancoder:spatial-recovery:${root}:${Date.now()}`;
        storage.setItem(key, JSON.stringify({ workspaceRoot: root, ...graph }));
        callbacks.warn(`当前草稿已备份至本地存储 ${key}`);
        const previous = graph;
        dirty = false;
        loaded = false;
        if (!(await flush()) && graph === previous) dirty = true;
        if (active && loaded && revision === 0 && graph === previous) {
          dirty = true;
          cache();
          callbacks.failure("磁盘上没有画布。草稿已保留，点击重试同步可创建磁盘画布。");
        }
      } catch (err) {
        callbacks.failure(`备份失败，未丢弃草稿：${(err as Error).message}`);
      }
    },
  };
}
