import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import type { DanCoderConfig, LLMProvider, StreamChunk } from "../../contracts/types.js";
import { runSpatialFullAgentTurn } from "../spatialSessionRuntime.js";
import { TeamPlanStore } from "../teamPlanStore.js";
import { TeamWorkbenchService } from "../teamWorkbenchService.js";
import { GoalRunner, parseGoalCommandArgs } from "../goalRunner.js";
import { createIntegrationCopy, safeApplyWorktreeBranch } from "../../workflow/integrationWorktree.js";
import { createWorkflowWorktree } from "../../workflow/worktreeIsolation.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@local",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@local",
    },
  }).trim();
}

function makeBaseConfig(workspaceRoot: string): DanCoderConfig {
  return {
    workspaceRoot,
    sessionsDir: path.join(workspaceRoot, ".dancoder", "sessions"),
    apiKey: "test-key",
    baseUrl: "http://127.0.0.1:1/v1",
    model: "test-model",
    reasoningEffort: "none",
    permissionMode: "auto-edit",
    sandboxMode: "local",
    dockerImage: "node:22-alpine",
    maxContextTokens: 64_000,
    compactThresholdRatio: 0.8,
    maxStepsPerTurn: 4,
    toolOutputMaxLines: 100,
    toolOutputMaxBytes: 16_000,
    toolTimeoutMs: 5_000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
  };
}

describe("Track 3 Hardening: Spatial, Team, Worktree & GoalRunner", () => {
  it("spatialSessionRuntime resolves ask_approval cleanly without deadlock when isolateWorktree is false", async () => {
    const ws = makeTempDir("dancoder-spatial-no-deadlock-");
    let step = 0;
    const provider: LLMProvider = {
      name: "spatial-mock",
      async *stream(): AsyncIterable<StreamChunk> {
        step += 1;
        if (step === 1) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "sp_shell_1",
            name: "run_shell",
            argumentsDelta: JSON.stringify({ command: "node -e \"console.log(123)\"" }),
          };
          yield { type: "tool_call_done", index: 0 };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        yield { type: "text_delta", delta: "Handled denial gracefully." };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const progressLines: string[] = [];
    const res = await runSpatialFullAgentTurn({
      windowId: "win-1",
      workspaceRoot: ws,
      effectiveCwd: ws,
      isolateWorktree: false,
      prompt: "run a shell command",
      baseConfig: makeBaseConfig(ws),
      provider,
      onEvent: (ev) => {
        if (ev.kind === "progress") progressLines.push(ev.line);
      },
    });

    expect(res.text).toContain("Handled denial gracefully.");
    expect(progressLines.some((l) => l.includes("独立工作副本") || l.includes("拒绝"))).toBe(true);
  });

  it("TeamPlanStore.revise re-wires downstream review dependencies when removing test step", () => {
    const store = new TeamPlanStore();
    const plan = store.createDraft({
      projectRoot: "/tmp/demo",
      prompt: "实现用户登录接口并补齐测试",
      model: "test-model",
    });

    const hasTest = plan.steps.some((s) => s.scope === "test");
    const reviewBefore = plan.steps.find((s) => s.scope === "review" || s.owner === "reviewer");
    expect(hasTest).toBe(true);
    expect(reviewBefore).toBeDefined();
    expect(reviewBefore!.dependsOn.length).toBeGreaterThan(0);

    const revised = store.revise(plan.planId, "不要测试");
    expect(revised.ok).toBe(true);
    if (!revised.ok) throw new Error(revised.error);
    const updatedPlan = revised.plan;
    const reviewAfter = updatedPlan.steps.find((s) => s.id === reviewBefore!.id);
    expect(reviewAfter).toBeDefined();
    // Review must still wait for upstream implementation steps rather than having empty dependsOn
    expect(reviewAfter!.dependsOn.length).toBeGreaterThan(0);
    for (const dep of reviewAfter!.dependsOn) {
      expect(updatedPlan.steps.some((s) => s.id === dep)).toBe(true);
    }
  });

  it("TeamWorkbenchService restores persisted nested SessionStore messages after restart", () => {
    const ws = makeTempDir("dancoder-team-transcript-");
    const service = new TeamWorkbenchService({
      dancoderTeamsDir: path.join(ws, ".dancoder", "teams"),
    });
    const parentSessionDir = path.join(ws, ".dancoder", "sessions", "sess-parent");
    const subDir = path.join(parentSessionDir, "subagents", "sub_1");
    fs.mkdirSync(subDir, { recursive: true });

    // Write real SessionStore format ({ type: "message", message: { role, content }, timestamp })
    const lines = [
      JSON.stringify({ type: "meta", sessionId: "sub_1", timestamp: Date.now() }),
      JSON.stringify({
        type: "message",
        message: { role: "user", content: "Investigate login bug" },
        timestamp: 1700000000000,
      }),
      JSON.stringify({
        type: "message",
        message: { role: "assistant", content: "Found root cause in auth.ts" },
        timestamp: 1700000005000,
      }),
    ];
    fs.writeFileSync(path.join(subDir, "session.jsonl"), lines.join("\n") + "\n", "utf8");

    // Persist a minimal archived team snapshot on disk so getMemberTranscript resolves the member
    const teamDir = path.join(ws, ".dancoder", "teams", "alpha");
    fs.mkdirSync(teamDir, { recursive: true });
    fs.writeFileSync(
      path.join(teamDir, "archive.json"),
      JSON.stringify({
        version: "1.0",
        source: "archive",
        generatedAt: new Date().toISOString(),
        team: {
          name: "alpha",
          title: "Test team",
          leadAgentId: "coordinator",
          createdAt: new Date().toISOString(),
          members: [
            {
              agentId: "agent_1",
              name: "backend",
              role: "backend",
              status: "done",
              activity: "stopped",
              sessionId: "sub_1",
            },
          ],
        },
        tasks: [],
        messages: [],
      }),
      "utf8",
    );

    const stubRunner = {
      listSummaries: () => [],
      listAgents: () => [],
      getAgent: () => undefined,
      teamHub: {
        listTasks: () => [],
        listAllMessages: () => [],
      },
    } as never;
    const transcript = service.getMemberTranscript("alpha", "agent_1", {
      parentSessionDir,
      sessionId: "sess-parent",
      subagentRunner: stubRunner,
    });
    expect(transcript).not.toBeNull();
    expect(transcript!.messages).toHaveLength(2);
    expect(transcript!.messages[0]!.role).toBe("user");
    expect(transcript!.messages[0]!.content).toBe("Investigate login bug");
    expect(transcript!.messages[1]!.role).toBe("assistant");
    expect(transcript!.messages[1]!.content).toBe("Found root cause in auth.ts");
  });

  it("createIntegrationCopy and safeApplyWorktreeBranch auto-commit uncommitted worktree edits", () => {
    const repo = makeTempDir("dancoder-wt-autocommit-");
    git(repo, ["init", "-b", "main"]);
    fs.writeFileSync(path.join(repo, "README.md"), "# Init\n", "utf8");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "initial commit"]);

    const wt1 = createWorkflowWorktree(repo, "run1", "nodeA");
    expect(wt1).not.toBeNull();
    // Write uncommitted file directly inside worktree (simulating agent edits without git commit)
    fs.writeFileSync(path.join(wt1!.worktreePath, "feature_a.txt"), "from nodeA\n", "utf8");

    const wt2 = createWorkflowWorktree(repo, "run1", "nodeB");
    expect(wt2).not.toBeNull();
    fs.writeFileSync(path.join(wt2!.worktreePath, "feature_b.txt"), "from nodeB\n", "utf8");

    const integrated = createIntegrationCopy(repo, [wt1!.branch, wt2!.branch]);
    expect(integrated.ok).toBe(true);
    expect(integrated.integrationPath).toBeTruthy();
    expect(fs.readFileSync(path.join(integrated.integrationPath!, "feature_a.txt"), "utf8").trim()).toBe("from nodeA");
    expect(fs.readFileSync(path.join(integrated.integrationPath!, "feature_b.txt"), "utf8").trim()).toBe("from nodeB");

    const applied = safeApplyWorktreeBranch({
      repoRoot: repo,
      branch: integrated.integrationBranch!,
    });
    expect(applied.ok).toBe(true);
    expect(fs.readFileSync(path.join(repo, "feature_a.txt"), "utf8").trim()).toBe("from nodeA");
    expect(fs.readFileSync(path.join(repo, "feature_b.txt"), "utf8").trim()).toBe("from nodeB");
  });

  it("GoalRunner transitions to stopped (never completed) when aborted during verifier review", async () => {
    const ws = makeTempDir("dancoder-goal-abort-");
    const runner = new GoalRunner(ws);
    const rec = runner.createRecord(parseGoalCommandArgs("完成重构 --max-iter 3"));

    const finalRec = await runner.runGoal(rec, {
      workspaceRoot: ws,
      runTurn: async () => ({ finalText: "done <goal_complete>", aborted: false }),
      runVerifyShell: async () => ({ exitCode: 0, output: "ok" }),
      runIndependentVerifier: async (_goal, _summary, _verifyOut, signal) => {
        runner.requestStop();
        expect(signal.aborted).toBe(true);
        throw new Error("Aborted by user");
      },
      getContextRatio: () => 0.2,
      compactContext: async () => {},
      getCurrentCostUsd: () => 0,
      onProgress: () => {},
    });

    expect(finalRec.status).toBe("stopped");
  });
});
