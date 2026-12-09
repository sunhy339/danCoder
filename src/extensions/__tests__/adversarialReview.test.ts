import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { LLMProvider, LLMRequestPayload, StreamChunk } from "../../contracts/types.js";
import {
  collectGitDiff,
  formatAdversarialReviewMarkdown,
  mergeAndRankFindings,
  parseReviewCommandArgs,
  runAdversarialReview,
} from "../adversarialReview.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeProvider(
  name: string,
  handler: (req: LLMRequestPayload) => string | Error,
): LLMProvider {
  return {
    name,
    async *stream(req: LLMRequestPayload): AsyncGenerator<StreamChunk> {
      const res = handler(req);
      if (res instanceof Error) throw res;
      yield { type: "text_delta", delta: res };
      yield { type: "done", finishReason: "stop" };
    },
  };
}

describe("Stage 4: Adversarial Multi-Model Review (/review & /ultrareview)", () => {
  it("parses /review and /ultrareview arguments cleanly", () => {
    expect(parseReviewCommandArgs("main --staged --models claude:sonnet,openai:gpt-5", "ultrareview")).toEqual({
      mode: "ultrareview",
      target: "main",
      staged: true,
      models: ["claude:sonnet", "openai:gpt-5"],
    });
    expect(parseReviewCommandArgs("--model=deepseek-reasoner HEAD~2", "review")).toEqual({
      mode: "review",
      target: "HEAD~2",
      staged: false,
      models: ["deepseek-reasoner"],
    });
  });

  it("clusters overlapping findings into consensus hits, filters low-confidence nitpicks, and ranks properly", () => {
    const merged = mergeAndRankFindings([
      {
        file: "src/auth.ts",
        line: 42,
        severity: "high",
        category: "security",
        title: "Missing token expiration check",
        evidence: "verifyToken does not check exp",
        fix: "Verify payload.exp > Date.now()",
        confidence: 0.8,
        source: "security-edge@claude",
      },
      {
        file: "./src/auth.ts",
        line: 43,
        severity: "critical",
        category: "security",
        title: "Missing token expiration check",
        evidence: "verifyToken accepts expired JWT indefinitely",
        fix: "Check payload.exp against current timestamp and reject expired tokens",
        confidence: 0.92,
        source: "logic-arch@openai",
      },
      {
        file: "src/ui.tsx",
        line: 10,
        severity: "low",
        category: "style",
        title: "Prefer single quotes",
        evidence: "line 10 uses double quotes",
        fix: "use single quotes",
        confidence: 0.25,
        source: "logic-arch@claude",
      },
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      file: "src/auth.ts",
      severity: "critical",
      consensusCount: 2,
      confidence: 0.92,
    });
    expect(merged[0].sources).toEqual(["security-edge@claude", "logic-arch@openai"]);
  });

  it("runs cross-model ultrareview across heterogeneous providers, degrades gracefully on single-channel error, and persists report", async () => {
    const dir = makeTempDir("dancoder-review-multi-");
    try {
      const primaryProvider = makeProvider("primary", (req) => {
        if (req.stablePrefix.includes("测试覆盖")) {
          throw new Error("Simulated transient 503 on one perspective");
        }
        return JSON.stringify({
          findings: [
            {
              file: "src/api.ts",
              line: 15,
              severity: "high",
              category: "security",
              title: "未校验重定向目标 URL",
              evidence: "res.redirect(req.query.next)",
              fix: "仅允许同源相对路径",
              confidence: 0.9,
            },
          ],
        });
      });

      const secondaryProvider = makeProvider("secondary", () =>
        JSON.stringify({
          findings: [
            {
              file: "src/api.ts",
              line: 16,
              severity: "critical",
              category: "security",
              title: "未校验重定向目标 URL",
              evidence: "开放重定向漏洞，可被钓鱼利用",
              fix: "使用白名单校验目标域名",
              confidence: 0.95,
            },
          ],
        }),
      );

      const report = await runAdversarialReview({
        workspaceRoot: dir,
        config: {
          model: "model-a",
          baseUrl: "https://provider-a.example/v1",
          providers: [
            {
              name: "provider-b",
              baseUrl: "https://provider-b.example/v1",
              apiKey: "sk-b",
              defaultModel: "model-b",
            },
          ],
        },
        primaryProvider,
        providerFactory: () => secondaryProvider,
        mode: "ultrareview",
        diffOverride: "diff --git a/src/api.ts b/src/api.ts\n+res.redirect(req.query.next);\n",
      });

      // 2 models × 3 perspectives = 6 reviewers; 1 failed, 5 succeeded
      expect(report.reviewersRun).toHaveLength(6);
      expect(report.reviewersRun.filter((r) => !r.ok)).toHaveLength(1);
      expect(report.challengerRan).toBe(false);
      expect(report.findings).toHaveLength(1);
      expect(report.findings[0].severity).toBe("critical");
      expect(report.findings[0].consensusCount).toBeGreaterThanOrEqual(2);

      const md = formatAdversarialReviewMarkdown(report);
      expect(md).toContain("深度多模型对抗审查 (/ultrareview)");
      expect(md).toContain("[共识 ×");
      expect(md).toContain("src/api.ts:15");
      expect(md).toContain("降级提示");

      // Persisted JSON exists
      expect(fs.existsSync(path.join(dir, ".dancoder", "reviews", `${report.id}.json`))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs Challenger false-positive filter in single-model ultrareview and short-circuits empty diffs", async () => {
    const dir = makeTempDir("dancoder-review-chal-");
    try {
      let calls = 0;
      const singleProvider = makeProvider("single", (req) => {
        calls += 1;
        if (req.stablePrefix.includes("Challenger Reviewer")) {
          return JSON.stringify({ dismissIndices: [1] });
        }
        if (req.stablePrefix.includes("安全与边界")) {
          return JSON.stringify({
            findings: [
              {
                file: "src/db.ts",
                line: 20,
                severity: "high",
                category: "security",
                title: "SQL 字符串拼接注入",
                evidence: "db.query('SELECT ' + id)",
                fix: "使用参数化查询",
                confidence: 0.9,
              },
              {
                file: "src/db.ts",
                line: 40,
                severity: "medium",
                category: "edge",
                title: "疑似空值误报",
                evidence: "speculative null",
                fix: "check null",
                confidence: 0.6,
              },
            ],
          });
        }
        return JSON.stringify({ findings: [] });
      });

      // Empty diff short-circuit -> 0 LLM calls
      const empty = await runAdversarialReview({
        workspaceRoot: dir,
        config: { model: "m1", baseUrl: "https://a.example/v1", providers: [] },
        primaryProvider: singleProvider,
        mode: "ultrareview",
        diffOverride: "   ",
      });
      expect(calls).toBe(0);
      expect(empty.findings).toHaveLength(0);
      expect(empty.summary).toContain("未检测到待审查");

      // Single-model ultrareview -> 3 perspectives + 1 challenger pass = 4 calls, index 1 dismissed
      const report = await runAdversarialReview({
        workspaceRoot: dir,
        config: { model: "m1", baseUrl: "https://a.example/v1", providers: [] },
        primaryProvider: singleProvider,
        mode: "ultrareview",
        diffOverride: "diff --git a/src/db.ts b/src/db.ts\n+db.query('SELECT ' + id);\n",
      });
      expect(calls).toBe(4);
      expect(report.challengerRan).toBe(true);
      expect(report.findings).toHaveLength(1);
      expect(report.findings[0].title).toBe("SQL 字符串拼接注入");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("collects real git diff (working tree, staged, and untracked files)", () => {
    const dir = makeTempDir("dancoder-review-git-");
    try {
      const git = (args: string[]) =>
        execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      git(["init"]);
      git(["config", "user.email", "test@example.com"]);
      git(["config", "user.name", "Test"]);
      fs.writeFileSync(path.join(dir, "a.ts"), "export const x = 1;\n", "utf8");
      git(["add", "a.ts"]);
      git(["commit", "-m", "init"]);

      fs.writeFileSync(path.join(dir, "a.ts"), "export const x = 2;\n", "utf8");
      fs.writeFileSync(path.join(dir, "newfile.ts"), "export const y = 3;\n", "utf8");

      const wt = collectGitDiff(dir);
      expect(wt.filesChanged).toBe(2);
      expect(wt.diff).toContain("export const x = 2;");
      expect(wt.diff).toContain("export const y = 3;");

      git(["add", "a.ts"]);
      const staged = collectGitDiff(dir, { staged: true });
      expect(staged.filesChanged).toBe(1);
      expect(staged.diff).toContain("export const x = 2;");
      expect(staged.diff).not.toContain("newfile.ts");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
