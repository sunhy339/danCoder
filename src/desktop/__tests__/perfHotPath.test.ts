import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  invalidateListing,
  readCachedSessionEngineTag,
  setCachedSessionEngineTag,
} from "../../core/sessionListing.js";
import { SkillLoader } from "../../extensions/skillLoader.js";

describe("Backend hot-path caches", () => {
  it("SkillLoader.reloadIfStale avoids redundant disk scans within TTL and caches buildPromptSection", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "dc-skill-perf-"));
    try {
      const loader = new SkillLoader(ws);
      const spy = vi.spyOn(loader, "reload");
      loader.reloadIfStale(30_000);
      expect(spy).not.toHaveBeenCalled();

      const first = loader.buildPromptSection();
      const second = loader.buildPromptSection();
      expect(first).toBe(second);

      loader.reloadIfStale(0);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it("readCachedSessionEngineTag caches negative/positive hits and invalidates cleanly", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "dc-eng-cache-"));
    try {
      const sid = "s-cache-1";
      expect(readCachedSessionEngineTag(root, sid)).toBeUndefined();

      const readSpy = vi.spyOn(fs, "readFileSync");
      expect(readCachedSessionEngineTag(root, sid)).toBeUndefined();
      expect(readSpy).not.toHaveBeenCalled();
      readSpy.mockRestore();

      setCachedSessionEngineTag(root, sid, "antigravity");
      expect(readCachedSessionEngineTag(root, sid)).toBe("antigravity");

      invalidateListing(root);
      expect(readCachedSessionEngineTag(root, sid)).toBeUndefined();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
