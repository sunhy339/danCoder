import { describe, expect, it } from "vitest";
import { resolveRovingTreeKeyAction, type TreeNavRow } from "./useRovingTree";

const SAMPLE_ROWS: TreeNavRow[] = [
  { path: "src", depth: 0, isDir: true, expanded: true },
  { path: "src/index.ts", depth: 1, isDir: false },
  { path: "src/tools", depth: 1, isDir: true, expanded: false },
  { path: "README.md", depth: 0, isDir: false },
];

describe("resolveRovingTreeKeyAction", () => {
  it("moves vertically with ArrowDown / ArrowUp and clamps at boundaries", () => {
    expect(resolveRovingTreeKeyAction(SAMPLE_ROWS, "src", "ArrowDown")).toEqual({
      type: "focus",
      path: "src/index.ts",
    });
    expect(resolveRovingTreeKeyAction(SAMPLE_ROWS, "src", "ArrowUp")).toEqual({
      type: "focus",
      path: "src",
    });
    expect(resolveRovingTreeKeyAction(SAMPLE_ROWS, "README.md", "ArrowDown")).toEqual({
      type: "focus",
      path: "README.md",
    });
  });

  it("expands closed dirs on ArrowRight and descends into open dirs", () => {
    expect(resolveRovingTreeKeyAction(SAMPLE_ROWS, "src/tools", "ArrowRight")).toEqual({
      type: "toggle",
      path: "src/tools",
    });
    expect(resolveRovingTreeKeyAction(SAMPLE_ROWS, "src", "ArrowRight")).toEqual({
      type: "focus",
      path: "src/index.ts",
    });
  });

  it("collapses open dirs on ArrowLeft and ascends to parent from child rows", () => {
    expect(resolveRovingTreeKeyAction(SAMPLE_ROWS, "src", "ArrowLeft")).toEqual({
      type: "toggle",
      path: "src",
    });
    expect(resolveRovingTreeKeyAction(SAMPLE_ROWS, "src/index.ts", "ArrowLeft")).toEqual({
      type: "focus",
      path: "src",
    });
  });

  it("handles Home, End, Enter, and Space", () => {
    expect(resolveRovingTreeKeyAction(SAMPLE_ROWS, "src/tools", "Home")).toEqual({
      type: "focus",
      path: "src",
    });
    expect(resolveRovingTreeKeyAction(SAMPLE_ROWS, "src", "End")).toEqual({
      type: "focus",
      path: "README.md",
    });
    expect(resolveRovingTreeKeyAction(SAMPLE_ROWS, "README.md", "Enter")).toEqual({
      type: "activate",
      path: "README.md",
    });
    expect(resolveRovingTreeKeyAction(SAMPLE_ROWS, "src/tools", " ")).toEqual({
      type: "activate",
      path: "src/tools",
    });
  });
});
