import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkUnmentionedSubprojectWrite,
  detectWorkspaceLayout,
} from "../workspaceBoundary.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("workspaceBoundary", () => {
  it("treats a standard single-project repo (with package.json or .git) as non-container", () => {
    const root = makeTempDir("dc-wb-single-");
    fs.writeFileSync(path.join(root, "package.json"), '{"name":"app"}');
    fs.mkdirSync(path.join(root, "Orbit", "frontend"), { recursive: true });
    fs.writeFileSync(path.join(root, "Orbit", "frontend", "package.json"), '{"name":"orbit-fe"}');

    const layout = detectWorkspaceLayout(root);
    expect(layout.isContainer).toBe(false);
    expect(layout.subprojects).toEqual([]);

    const guard = checkUnmentionedSubprojectWrite(
      root,
      "Orbit/frontend/src/main.tsx",
      ["搞一个类似淘宝的网站"],
    );
    expect(guard.guarded).toBe(false);
  });

  it("detects a multi-project container directory and guards writes to unmentioned subprojects", () => {
    const root = makeTempDir("dc-wb-container-");
    fs.mkdirSync(path.join(root, "Orbit", "backend"), { recursive: true });
    fs.writeFileSync(path.join(root, "Orbit", "backend", "pom.xml"), "<project/>");
    fs.mkdirSync(path.join(root, "Orbit", "frontend"), { recursive: true });
    fs.writeFileSync(path.join(root, "Orbit", "frontend", "package.json"), '{"name":"orbit"}');

    const layout = detectWorkspaceLayout(root);
    expect(layout.isGitRepo).toBe(false);
    expect(layout.isContainer).toBe(true);
    expect(layout.subprojects).toEqual(["Orbit"]);

    // 1. Unmentioned subproject -> MUST guard
    const blocked = checkUnmentionedSubprojectWrite(
      root,
      "Orbit/frontend/src/main.tsx",
      ["/arch-grower 搞一个类似淘宝的网站"],
    );
    expect(blocked.guarded).toBe(true);
    expect(blocked.subproject).toBe("Orbit");

    // 2. Writing into a brand-new sibling folder -> ALLOWED
    const newProject = checkUnmentionedSubprojectWrite(
      root,
      "taobao-mall/package.json",
      ["/arch-grower 搞一个类似淘宝的网站"],
    );
    expect(newProject.guarded).toBe(false);

    // 3. Explicitly mentioning Orbit -> ALLOWED
    const mentioned = checkUnmentionedSubprojectWrite(
      root,
      "Orbit/frontend/src/main.tsx",
      ["帮我优化一下 Orbit 项目的前端布局"],
    );
    expect(mentioned.guarded).toBe(false);

    // 4. Previously approved in session -> ALLOWED
    const approved = checkUnmentionedSubprojectWrite(
      root,
      "Orbit/backend/src/Main.java",
      ["搞一个类似淘宝的网站"],
      new Set(["orbit"]),
    );
    expect(approved.guarded).toBe(false);
  });
});
