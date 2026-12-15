import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runWorktreeVerification } from "../worktreeVerification.js";

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_COMMON_DIR;
  return env;
}

function makeTempGitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-verify-"));
  const opts = { cwd: dir, env: cleanGitEnv(), stdio: "ignore" as const };
  execFileSync("git", ["init"], opts);
  execFileSync("git", ["config", "user.email", "test@dancoder.local"], opts);
  execFileSync("git", ["config", "user.name", "DanCoder Test"], opts);
  fs.writeFileSync(path.join(dir, "app.js"), "export const ok = true;\n", "utf8");
  execFileSync("git", ["add", "."], opts);
  execFileSync("git", ["commit", "-m", "init"], opts);
  return dir;
}

describe("P0 Task 13: Real Worktree Engineering Verification", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()!;
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("reports 'unverified' when no verification commands are provided", async () => {
    const repo = makeTempGitRepo();
    tempDirs.push(repo);
    const report = await runWorktreeVerification({ worktreePath: repo, commands: [] });
    expect(report.status).toBe("unverified");
    expect(report.statusLabel).toBe("已生成，未验证");
    expect(report.unverifiedItems.length).toBeGreaterThan(0);
    expect(report.artifactFingerprint.length).toBe(12);
  });

  it("E05: fails on non-zero exit code, redacts secrets in logs, and passes after fix with updated fingerprint", async () => {
    const repo = makeTempGitRepo();
    tempDirs.push(repo);

    // Simulate broken file + secret leak in stderr
    fs.writeFileSync(path.join(repo, "app.js"), "export const ok = false;\n", "utf8");
    const failReport = await runWorktreeVerification({
      worktreePath: repo,
      commands: [
        {
          id: "test_check",
          label: "语法与断言检查",
          command: "node -e \"console.error('Authorization: Bearer sk-secret-1234567890abcdef'); process.exit(1)\"",
        },
      ],
    });

    expect(failReport.status).toBe("failed");
    expect(failReport.statusLabel).toBe("验收失败");
    expect(failReport.changedFiles).toContain("app.js");
    expect(failReport.checks[0]?.exitCode).toBe(1);
    expect(failReport.checks[0]?.passed).toBe(false);
    expect(failReport.checks[0]?.stderrTail).not.toContain("sk-secret-1234567890abcdef");

    // Fix file and re-verify
    fs.writeFileSync(path.join(repo, "app.js"), "export const ok = true;\nexport const fixed = 1;\n", "utf8");
    const passReport = await runWorktreeVerification({
      worktreePath: repo,
      commands: [
        {
          id: "test_check",
          label: "语法与断言检查",
          command: "node -e \"console.log('ALL_OK')\"",
        },
      ],
    });

    expect(passReport.status).toBe("verified_unapplied");
    expect(passReport.statusLabel).toBe("验收通过，尚未应用");
    expect(passReport.checks[0]?.exitCode).toBe(0);
    expect(passReport.checks[0]?.passed).toBe(true);
    expect(passReport.artifactFingerprint).not.toBe(failReport.artifactFingerprint);
  });
});
