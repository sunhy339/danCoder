import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  WorktreeDiffDrawer,
  parseUnifiedDiffFiles,
  type WorktreeDiffPayload,
} from "./WorktreeDiffDrawer";

const SAMPLE_DIFF = [
  "diff --git a/src/api.ts b/src/api.ts",
  "index 111111..222222 100644",
  "--- a/src/api.ts",
  "+++ b/src/api.ts",
  "@@ -1,3 +1,4 @@",
  " export const version = 1;",
  "-export const route = '/old';",
  "+export const route = '/api/items';",
  "+export const ok = true;",
  "diff --git a/src/ui.tsx b/src/ui.tsx",
  "new file",
  "--- /dev/null",
  "+++ b/src/ui.tsx",
  "@@ -0,0 +1 @@",
  "+export const Panel = () => null;",
].join("\n");

describe("WorktreeDiffDrawer", () => {
  it("parses multi-file unified diff with accurate add/remove counts", () => {
    const files = parseUnifiedDiffFiles(SAMPLE_DIFF);
    expect(files).toHaveLength(2);
    expect(files[0]!.filePath).toBe("src/api.ts");
    expect(files[0]!.added).toBe(2);
    expect(files[0]!.removed).toBe(1);
    expect(files[1]!.filePath).toBe("src/ui.tsx");
    expect(files[1]!.added).toBe(1);
    expect(files[1]!.removed).toBe(0);
  });

  it("renders file pills, colored diff lines, and Merge/Discard buttons when active", () => {
    const payload: WorktreeDiffPayload = {
      available: true,
      branchName: "dancoder-sub-backend",
      worktreePath: "/tmp/wt/backend",
      changedFiles: [
        { path: "src/api.ts", status: "M" },
        { path: "src/ui.tsx", status: "A" },
      ],
      diff: SAMPLE_DIFF,
      hasChanges: true,
    };
    const html = renderToStaticMarkup(
      <WorktreeDiffDrawer
        open
        agentId="sub_backend"
        memberName="Backend Dev"
        branchName="dancoder-sub-backend"
        initialDiff={payload}
        onClose={() => {}}
      />,
    );
    expect(html).toContain("Worktree 变更审查 · Backend Dev");
    expect(html).toContain("dancoder-sub-backend");
    expect(html).toContain("src/api.ts");
    expect(html).toContain("src/ui.tsx");
    expect(html).toContain("+3");
    expect(html).toContain("-1");
    expect(html).toContain("合入主分支");
    expect(html).toContain("丢弃分支");
  });

  it("hides Merge/Discard footer and shows 已合入 badge once merged", () => {
    const html = renderToStaticMarkup(
      <WorktreeDiffDrawer
        open
        agentId="sub_done"
        memberName="Frontend Dev"
        branchName="dancoder-sub-fe"
        worktreeMerged
        initialDiff={{
          available: false,
          merged: true,
          branchName: "dancoder-sub-fe",
          changedFiles: [],
          diff: "",
          hasChanges: false,
          error: "该子代理 Worktree 已合入主分支并清理。",
        }}
        onClose={() => {}}
      />,
    );
    expect(html).toContain("已合入");
    expect(html).not.toContain("丢弃分支");
    expect(html).not.toContain(">合入主分支<");
  });
});
