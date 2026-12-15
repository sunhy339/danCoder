import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadSpatialWorkspaceDiskState, saveSpatialWorkspaceDiskState } from "../spatialRunStore.js";

describe("Spatial workspace backend disk persistence & crash recovery", () => {
  it("atomically saves & loads empty/populated scenes and prunes dangling edges", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-spatial-disk-"));
    try {
      const saved = saveSpatialWorkspaceDiskState(
        tmp,
        [{ id: "w1", title: "前端", status: "done" }],
        [
          { id: "e1", source: "w1", target: "w1" },
          { id: "e_bad", source: "w1", target: "missing" },
        ],
      );
      expect(saved.ok).toBe(true);

      const loaded = loadSpatialWorkspaceDiskState(tmp);
      expect(loaded.found).toBe(true);
      expect(loaded.recoveredInterruptedCount).toBe(0);
      expect(loaded.scene?.windows).toHaveLength(1);
      expect(loaded.scene?.edges).toHaveLength(1);
      expect(loaded.scene?.edges[0]?.id).toBe("e1");

      // Empty canvas is preserved verbatim
      const savedEmpty = saveSpatialWorkspaceDiskState(tmp, [], []);
      expect(savedEmpty.ok).toBe(true);
      const loadedEmpty = loadSpatialWorkspaceDiskState(tmp);
      expect(loadedEmpty.found).toBe(true);
      expect(loadedEmpty.scene?.windows).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects stale writes and refuses to overwrite a foreign or corrupt file", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-scene-cas-"));
    try {
      const first = saveSpatialWorkspaceDiskState(tmp, [{ id: "a" }], [], 0);
      if (!first.ok) throw new Error(first.error);
      const cleared = saveSpatialWorkspaceDiskState(tmp, [], [], first.updatedAt);
      if (!cleared.ok) throw new Error(cleared.error);
      expect(cleared.updatedAt).toBeGreaterThan(first.updatedAt);
      expect(saveSpatialWorkspaceDiskState(tmp, [{ id: "late" }], [], first.updatedAt))
        .toMatchObject({ ok: false, conflict: true });
      expect(loadSpatialWorkspaceDiskState(tmp).scene?.windows).toEqual([]);
      const file = path.join(tmp, ".dancoder", "spatial-workspace.json");
      for (const raw of ["{", JSON.stringify({ ...loadSpatialWorkspaceDiskState(tmp).scene, workspaceRoot: tmp + "-other" })]) {
        fs.writeFileSync(file, raw);
        expect(saveSpatialWorkspaceDiskState(tmp, [], [], 0).ok).toBe(false);
        expect(fs.readFileSync(file, "utf8")).toBe(raw);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("recovers mid-crash running windows to cancelled with an explicit notice and backs up corrupt JSON", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-spatial-recover-"));
    try {
      saveSpatialWorkspaceDiskState(
        tmp,
        [
          { id: "w1", title: "后端开发", status: "running", messages: [] },
          { id: "w2", title: "前端开发", status: "done", messages: [] },
        ],
        [],
      );

      const loaded = loadSpatialWorkspaceDiskState(tmp);
      expect(loaded.found).toBe(true);
      expect(loaded.recoveredInterruptedCount).toBe(1);
      const w1 = loaded.scene?.windows.find((w) => w.id === "w1");
      expect(w1?.status).toBe("cancelled");
      expect(String(w1?.errorText ?? "")).toContain("重试");

      // Corrupt JSON is backed up instead of silently overwritten
      const stateFile = path.join(tmp, ".dancoder", "spatial-workspace.json");
      fs.writeFileSync(stateFile, "{corrupt json", "utf8");
      const corruptRes = loadSpatialWorkspaceDiskState(tmp);
      expect(corruptRes.found).toBe(false);
      expect(corruptRes.corruptBackupPath).toBeTruthy();
      expect(fs.existsSync(corruptRes.corruptBackupPath!)).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
