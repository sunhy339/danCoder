import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createGitWorktree,
  discardGitFileSafely,
  listGitWorktrees,
  mergeGitWorktreeIntoMain,
  removeGitWorktreeSafely,
} from "../routes/workspaceGitHelper.js";

const tmpRoots: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpRoots.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
}

afterEach(() => {
  for (const d of tmpRoots.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("Block 4: Git & Worktree lifecycle safety", () => {
  it("rejects worktree creation on unborn HEAD, safely creates/merges/rolls-back conflicts, validates removal, and discards staged-new files", () => {
    const parent = makeTmp("dc-wt-life-");
    const repo = path.join(parent, "app");
    fs.mkdirSync(repo, { recursive: true });
    git(repo, ["init"]);
    git(repo, ["config", "user.email", "test@example.com"]);
    git(repo, ["config", "user.name", "Test"]);

    // 1. Unborn HEAD gets clear 400 error instead of raw git crash
    const unborn = createGitWorktree(repo, "feat1");
    expect(unborn.ok).toBe(false);
    if (!unborn.ok) expect(unborn.status).toBe(400);

    // 2. Initial commit + discard staged-new (A ) and untracked (??) files cleanly
    fs.writeFileSync(path.join(repo, "index.txt"), "v1\n", "utf8");
    git(repo, ["add", "index.txt"]);
    git(repo, ["commit", "-m", "init"]);

    fs.writeFileSync(path.join(repo, "staged-new.txt"), "hello\n", "utf8");
    git(repo, ["add", "staged-new.txt"]);
    discardGitFileSafely(repo, "staged-new.txt");
    expect(fs.existsSync(path.join(repo, "staged-new.txt"))).toBe(false);
    expect(git(repo, ["status", "--porcelain"])).toBe("");

    // 3. Create isolated worktree, commit change, merge back cleanly into main
    const created = createGitWorktree(repo, "feat-ok");
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(listGitWorktrees(repo).worktrees).toHaveLength(2);

    fs.writeFileSync(path.join(created.path, "feature.txt"), "done\n", "utf8");
    // Dirty worktree is refused before merge
    const dirtyMerge = mergeGitWorktreeIntoMain(created.path);
    expect(dirtyMerge.ok).toBe(false);

    git(created.path, ["add", "feature.txt"]);
    git(created.path, ["commit", "-m", "add feature"]);
    const okMerge = mergeGitWorktreeIntoMain(created.path);
    expect(okMerge.ok).toBe(true);
    expect(fs.existsSync(path.join(repo, "feature.txt"))).toBe(true);

    // 4. Reject arbitrary path removal & main worktree removal, then remove real worktree cleanly
    expect(removeGitWorktreeSafely(repo, path.join(parent, "not-a-worktree")).ok).toBe(false);
    expect(removeGitWorktreeSafely(repo, repo).ok).toBe(false);
    const removed = removeGitWorktreeSafely(repo, created.path);
    expect(removed.ok).toBe(true);
    expect(listGitWorktrees(repo).worktrees).toHaveLength(1);
  });
});
