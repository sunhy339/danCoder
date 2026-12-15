import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildRedactedRetryPrompt,
  createIntegrationCopy,
  initWorkspaceGitRepo,
  safeApplyWorktreeBranch,
} from "../integrationWorktree.js";
import { createWorkflowWorktree } from "../worktreeIsolation.js";
import { runWorktreeVerification, type WorktreeVerificationReport } from "../worktreeVerification.js";

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_COMMON_DIR;
  return env;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: cleanGitEnv(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function makeTempRepo(): { repo: string; baseHead: string } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "dc-int-"));
  git(repo, ["init"]);
  git(repo, ["config", "user.email", "test@dancoder.local"]);
  git(repo, ["config", "user.name", "DanCoder Test"]);
  fs.writeFileSync(path.join(repo, "shared.txt"), "line1\nline2\n", "utf8");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-m", "init"]);
  return { repo, baseHead: git(repo, ["rev-parse", "HEAD"]) };
}

describe("P0 Tasks 14, 15, 18: Bounded Retry, Multi-Member Integration Copy & Safe Apply", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()!;
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("Task 14: retry is opt-in (default off), bounded to 1 attempt, stops on abort, and redacts secrets", () => {
    const failedReport: WorktreeVerificationReport = {
      worktreePath: "/tmp/wt",
      status: "failed",
      statusLabel: "验收失败",
      headSha: "abc123",
      artifactFingerprint: "112233445566",
      changedFiles: ["a.ts"],
      checks: [
        {
          id: "c1",
          label: "类型检查",
          command: "npm run typecheck",
          exitCode: 1,
          passed: false,
          timedOut: false,
          durationMs: 120,
          stdoutTail: "",
          stderrTail: "Error with sk-live-secret-999999999999",
          ranAt: 1,
        },
      ],
      unverifiedItems: [],
      ranAt: 1,
    };

    expect(buildRedactedRetryPrompt(failedReport, { attemptCount: 0 }).allowed).toBe(false);
    expect(buildRedactedRetryPrompt(failedReport, { enabled: true, attemptCount: 0, aborted: true }).allowed).toBe(false);
    expect(buildRedactedRetryPrompt(failedReport, { enabled: true, attemptCount: 1 }).allowed).toBe(false);

    const allowed = buildRedactedRetryPrompt(failedReport, { enabled: true, attemptCount: 0 });
    expect(allowed.allowed).toBe(true);
    expect(allowed.redactedPrompt).not.toContain("sk-live-secret-999999999999");
  });

  it("E08: merges two non-conflicting member branches into isolated integration copy, runs verification, and preserves conflicts on same-line edits", async () => {
    const { repo, baseHead } = makeTempRepo();
    tempDirs.push(repo);
    const defaultBranch = git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);

    // Member A modifies frontend.js
    git(repo, ["checkout", "-b", "member-fe"]);
    fs.writeFileSync(path.join(repo, "frontend.js"), "export const ui = 1;\n", "utf8");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "fe"]);

    // Member B modifies backend.js
    git(repo, ["checkout", defaultBranch]);
    git(repo, ["checkout", "-b", "member-be"]);
    fs.writeFileSync(path.join(repo, "backend.js"), "export const api = 2;\n", "utf8");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "be"]);

    // Return main workspace to base
    git(repo, ["checkout", defaultBranch]);

    const intRes = createIntegrationCopy(repo, ["member-fe", "member-be"], { baseCommit: baseHead });
    expect(intRes.ok).toBe(true);
    expect(intRes.status).toBe("ready_for_verification");
    expect(fs.existsSync(path.join(intRes.integrationPath, "frontend.js"))).toBe(true);
    expect(fs.existsSync(path.join(intRes.integrationPath, "backend.js"))).toBe(true);
    // Main workspace remains completely untouched!
    expect(fs.existsSync(path.join(repo, "frontend.js"))).toBe(false);
    expect(fs.existsSync(path.join(repo, "backend.js"))).toBe(false);

    // Run real verification inside integration copy
    const verify = await runWorktreeVerification({
      worktreePath: intRes.integrationPath,
      commands: [{ label: "联合校验", command: "node -e \"console.log('JOINT_OK')\"" }],
    });
    expect(verify.status).toBe("verified_unapplied");

    // Now test conflict preservation: two branches modify same line of shared.txt
    git(repo, ["checkout", "-b", "conflict-a"]);
    fs.writeFileSync(path.join(repo, "shared.txt"), "memberA\nline2\n", "utf8");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "ca"]);

    git(repo, ["checkout", defaultBranch]);
    git(repo, ["checkout", "-b", "conflict-b"]);
    fs.writeFileSync(path.join(repo, "shared.txt"), "memberB\nline2\n", "utf8");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "cb"]);
    git(repo, ["checkout", defaultBranch]);

    const conflictInt = createIntegrationCopy(repo, ["conflict-a", "conflict-b"], { baseCommit: baseHead });
    expect(conflictInt.ok).toBe(false);
    expect(conflictInt.status).toBe("conflicted");
    expect(conflictInt.conflictFiles).toContain("shared.txt");
    // Conflict markers preserved in integration copy
    const conflictedContent = fs.readFileSync(path.join(conflictInt.integrationPath, "shared.txt"), "utf8");
    expect(conflictedContent).toContain("<<<<<<<");
    expect(conflictedContent).toContain("memberA");
    expect(conflictedContent).toContain("memberB");
    // Main workspace STILL untouched!
    expect(fs.readFileSync(path.join(repo, "shared.txt"), "utf8").replace(/\r\n/g, "\n")).toBe("line1\nline2\n");
  }, 15_000);

  it("E11: safeApplyWorktreeBranch blocks dirty workspace & moved base commit, succeeds only when clean and matching", () => {
    const { repo, baseHead } = makeTempRepo();
    tempDirs.push(repo);
    const defaultBranch = git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);

    git(repo, ["checkout", "-b", "fix-branch"]);
    fs.writeFileSync(path.join(repo, "feature.txt"), "fixed\n", "utf8");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "fix"]);
    git(repo, ["checkout", defaultBranch]);

    // 1. User modifies a file locally in main workspace after preview -> MUST refuse overwrite
    fs.writeFileSync(path.join(repo, "shared.txt"), "user-local-edit\n", "utf8");
    const dirtyRes = safeApplyWorktreeBranch({ repoRoot: repo, branch: "fix-branch", expectedBaseCommit: baseHead });
    expect(dirtyRes.ok).toBe(false);
    expect(dirtyRes.code).toBe(409);
    expect(dirtyRes.reason).toBe("workspace_dirty");
    expect(dirtyRes.dirtyFiles).toContain("shared.txt");

    // 2. Restore local edit, test stale base commit -> MUST refuse
    fs.writeFileSync(path.join(repo, "shared.txt"), "line1\nline2\n", "utf8");
    const staleRes = safeApplyWorktreeBranch({ repoRoot: repo, branch: "fix-branch", expectedBaseCommit: "0000000" });
    expect(staleRes.ok).toBe(false);
    expect(staleRes.code).toBe(409);
    expect(staleRes.reason).toBe("base_moved");

    // 3. Clean workspace + matching base commit -> applies cleanly
    const okRes = safeApplyWorktreeBranch({ repoRoot: repo, branch: "fix-branch", expectedBaseCommit: baseHead });
    expect(okRes.ok).toBe(true);
    expect(okRes.code).toBe(200);
    expect(fs.readFileSync(path.join(repo, "feature.txt"), "utf8").replace(/\r\n/g, "\n")).toBe("fixed\n");
  });

  it("auto-initializes a plain empty folder so isolated worktrees work out of the box", () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-empty-"));
    tempDirs.push(emptyDir);
    expect(createWorkflowWorktree(emptyDir, "spatial", "w1")).toBeNull();

    const init = initWorkspaceGitRepo(emptyDir);
    expect(init.ok).toBe(true);
    expect(init.headSha).toBeTruthy();

    const wt = createWorkflowWorktree(emptyDir, "spatial", "w1");
    expect(wt).not.toBeNull();
    expect(fs.existsSync(wt!.worktreePath)).toBe(true);
  });
});
