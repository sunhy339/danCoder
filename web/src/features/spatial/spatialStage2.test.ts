import { describe, expect, it } from "vitest";
import {
  LEGACY_SPATIAL_STORAGE_KEY,
  getSpatialStorageKey,
  loadProjectSpatialScene,
  saveProjectSpatialScene,
} from "./spatialPersistence";
import {
  applyLeadPlanToScene,
  applyTemplateToScene,
  findCanvasEntryRunTargets,
  findNoteDispatchTargets,
} from "./spatialSceneOps";
import { SPATIAL_TEMPLATES } from "./spatialTemplates";
import type { SpatialWindowState } from "./types";

function createMemoryStorage(throwOnSet = false): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.has(k) ? map.get(k)! : null;
    },
    key(idx: number) {
      return [...map.keys()][idx] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      if (throwOnSet) throw new Error("QuotaExceededError");
      map.set(k, v);
    },
  };
}

function makeWindow(id: string, status: SpatialWindowState["status"] = "idle"): SpatialWindowState {
  return {
    id,
    kind: "agent",
    title: id,
    agent: "dancoder",
    isolateWorktree: true,
    status,
    activeTab: "chat",
    messages: [],
    position: { x: 60, y: 80 },
  };
}

describe("Stage 2 (P1-4 & P1-5): Project-Scoped Persistence & Lead/Template Guards", () => {
  it("isolates projects by full path (including same basename under different paths) and preserves empty canvas", () => {
    const storage = createMemoryStorage();
    const projA = "D:\\work\\alpha\\app";
    const projB = "D:\\work\\beta\\app";

    expect(getSpatialStorageKey(projA)).not.toBe(getSpatialStorageKey(projB));
    // Equivalent Windows path casing/slash resolves to the same project key
    expect(getSpatialStorageKey("d:/work/alpha/app/")).toBe(getSpatialStorageKey(projA));

    // Save 1 window in A and an explicitly EMPTY canvas in B
    saveProjectSpatialScene(storage, projA, [makeWindow("win_a")], [
      { id: "e_dangling", source: "win_a", target: "missing_node" },
    ]);
    saveProjectSpatialScene(storage, projB, [], []);

    const loadedA = loadProjectSpatialScene(storage, projA);
    expect(loadedA.scene.windows.map((w) => w.id)).toEqual(["win_a"]);
    // Dangling edge pointing to missing_node must be pruned
    expect(loadedA.scene.edges).toHaveLength(0);

    // Empty canvas must remain empty on reload (NOT reset to default 2 windows)
    const loadedB = loadProjectSpatialScene(storage, projB);
    expect(loadedB.scene.windows).toHaveLength(0);
    expect(loadedB.isFirstTimeForProject).toBe(false);
  });

  it("does NOT auto-bind legacy global cache and backs up corrupt cache without silent overwrite", () => {
    const storage = createMemoryStorage();
    storage.setItem(
      LEGACY_SPATIAL_STORAGE_KEY,
      JSON.stringify({ windows: [makeWindow("legacy_win")], edges: [] }),
    );

    const firstLoad = loadProjectSpatialScene(storage, "D:\\proj\\fresh");
    expect(firstLoad.hasLegacyCandidate).toBe(true);
    expect(firstLoad.scene.windows.some((w) => w.id === "legacy_win")).toBe(false);

    // Corrupt project entry should emit warning and preserve raw content in backup key
    const key = getSpatialStorageKey("D:\\proj\\broken");
    storage.setItem(key, "{not-valid-json");
    const broken = loadProjectSpatialScene(storage, "D:\\proj\\broken");
    expect(broken.corruptWarning).toBeTruthy();
    expect(storage.getItem(`${key}:corrupt-backup`)).toBe("{not-valid-json");

    // Storage write error should surface cleanly
    const fullStorage = createMemoryStorage(true);
    const saveRes = saveProjectSpatialScene(fullStorage, "D:\\proj\\full", [], []);
    expect(saveRes.ok).toBe(false);
    expect(saveRes.error).toContain("QuotaExceededError");
  });

  it("defaults Lead plan to non-destructive append and blocks replace while windows are running", () => {
    const existing = [makeWindow("w_running", "running")];
    const tasks = [
      { id: "t1", title: "后端", agent: "codex", prompt: "do backend", isolateWorktree: true },
      { id: "t2", title: "前端", agent: "antigravity", prompt: "do frontend", isolateWorktree: true },
    ];

    const blockedReplace = applyLeadPlanToScene({
      existingWindows: existing,
      existingEdges: [],
      goal: "add login",
      tasks,
      mode: "replace",
      stamp: "s1",
    });
    expect(blockedReplace.ok).toBe(false);

    const appended = applyLeadPlanToScene({
      existingWindows: existing,
      existingEdges: [],
      goal: "add login",
      tasks,
      mode: "append",
      stamp: "s1",
    });
    expect(appended.ok).toBe(true);
    if (appended.ok) {
      // Keeps original running window + 1 PRD note + 2 child tasks = 4 windows
      expect(appended.windows).toHaveLength(4);
      expect(appended.windows[0].id).toBe("w_running");
      expect(appended.createdTasks).toHaveLength(2);
    }

    // Template replace is also blocked while a window is running
    const tplBlocked = applyTemplateToScene({
      existingWindows: existing,
      existingEdges: [],
      templateWindows: [makeWindow("tpl_1")],
      templateEdges: [],
      mode: "replace",
    });
    expect(tplBlocked.ok).toBe(false);
  });

  it("builds templates with ready agents, dependency auto-handoff edges, and 1-click entry dispatch targets", () => {
    const fullstack = SPATIAL_TEMPLATES.find((t) => t.id === "fullstack-parallel")!;
    const built = fullstack.build(["dancoder", "antigravity"]);
    const agents = built.windows.filter((w) => w.kind === "agent");
    expect(agents.every((a) => a.agent === "dancoder" || a.agent === "antigravity")).toBe(true);
    expect(agents.every((a) => Boolean(a.autoRunPrompt))).toBe(true);

    const revEdges = built.edges.filter((e) => e.target === "tpl_review");
    expect(revEdges).toHaveLength(2);
    expect(revEdges.every((e) => (e.data as { edgeKind?: string })?.edgeKind === "dependency")).toBe(true);

    const entries = findCanvasEntryRunTargets(built.windows, built.edges);
    expect(entries.map((e) => e.windowId).sort()).toEqual(["tpl_backend", "tpl_frontend"]);

    const noteTargets = findNoteDispatchTargets("tpl_prd", built.windows, built.edges);
    expect(noteTargets.map((e) => e.windowId).sort()).toEqual(["tpl_backend", "tpl_frontend"]);
  });
});
