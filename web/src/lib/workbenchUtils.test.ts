import { describe, expect, it } from "vitest";
import {
  computePlanProgress,
  getBlockingStepIds,
  getFileBadge,
  normalizeWorkspaceFullPath,
  resolveBrowserTarget,
} from "./workbenchUtils";
import type { PlanStep } from "../types";

describe("Block 8: Workbench & Living Plan Utilities", () => {
  it("resolves safe preview URLs and blocks executable javascript/data schemes", () => {
    expect(resolveBrowserTarget("")).toBe("");
    expect(resolveBrowserTarget("javascript:alert(1)")).toBe("");
    expect(resolveBrowserTarget("vbscript:msgbox(1)")).toBe("");
    expect(resolveBrowserTarget("data:text/html,<script>x</script>")).toBe("");

    expect(resolveBrowserTarget("https://docs.example.com")).toBe("https://docs.example.com");
    expect(resolveBrowserTarget("localhost:5173/app")).toBe("http://localhost:5173/app");
    expect(resolveBrowserTarget("127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    expect(resolveBrowserTarget("example.com/path")).toBe("https://example.com/path");
    expect(resolveBrowserTarget("gomoku/index.html")).toBe("/api/preview/gomoku/index.html");
    expect(resolveBrowserTarget("/api/preview/dist/index.html")).toBe("/api/preview/dist/index.html");
  });

  it("computes accurate file badges and normalized workspace paths", () => {
    expect(getFileBadge("src/App.tsx", "file")).toEqual({ label: "TSX", colorClass: "text-indigo-600" });
    expect(getFileBadge("src/App.tsx", "diff")).toEqual({ label: "DIFF", colorClass: "text-emerald-600" });
    expect(getFileBadge("README.md", "file").label).toBe("MD");
    expect(normalizeWorkspaceFullPath("D:\\py\\demo\\", "/src/index.ts")).toBe("D:\\py\\demo/src/index.ts");
    expect(normalizeWorkspaceFullPath("D:/py/demo/")).toBe("D:/py/demo");
  });

  it("computes Living Plan progress and unresolved blockedBy dependencies accurately", () => {
    const steps: PlanStep[] = [
      { id: "s1", title: "Analyze codebase", status: "done" },
      { id: "s2", title: "Refactor store", status: "in_progress", blockedBy: ["s1"] },
      { id: "s3", title: "Add unit tests", status: "pending", blockedBy: ["s1", "s2"] },
      { id: "s4", title: "Final verify", status: "pending", blockedBy: ["s2", "s3"] },
    ];

    expect(getBlockingStepIds(steps[0], steps)).toEqual([]);
    // s1 is done, so s2 is unblocked
    expect(getBlockingStepIds(steps[1], steps)).toEqual([]);
    // s3 waits only on s2 (s1 is already done)
    expect(getBlockingStepIds(steps[2], steps)).toEqual(["s2"]);
    // s4 waits on both s2 and s3
    expect(getBlockingStepIds(steps[3], steps)).toEqual(["s2", "s3"]);

    expect(computePlanProgress(steps)).toEqual({
      total: 4,
      done: 1,
      inProgress: 1,
      failed: 0,
      blocked: 2,
      percent: 25,
    });
  });
});
