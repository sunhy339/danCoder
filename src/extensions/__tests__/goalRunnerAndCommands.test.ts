import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GoalRunner, detectWorkspaceVerifyCommand, parseGoalCommandArgs } from "../goalRunner.js";
import { SessionLoopManager, parseLoopCommandArgs } from "../sessionLoopManager.js";
import { computeUsageInsights, formatInsightsMarkdown } from "../insightsAnalyzer.js";
import { SessionStore } from "../../core/sessionStore.js";

const tmpDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dancoder-${prefix}-`));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore cleanup race on Windows
    }
  }
});

describe("GoalRunner & SessionStore.fork", () => {
  it("parses /goal flags (--verify, --max-iter, --budget) and subcommands accurately", () => {
    const parsed = parseGoalCommandArgs(
      '重构认证模块并补齐单测 --verify "npm test && npm run build" --max-iter 8 --budget $1.5',
    );
    expect(parsed.subcommand).toBe("start");
    expect(parsed.goalText).toBe("重构认证模块并补齐单测");
    expect(parsed.verifyCommand).toBe("npm test && npm run build");
    expect(parsed.maxIterations).toBe(8);
    expect(parsed.budgetUsd).toBe(1.5);

    expect(parseGoalCommandArgs("status").subcommand).toBe("status");
    expect(parseGoalCommandArgs("pause").subcommand).toBe("pause");
    expect(parseGoalCommandArgs("stop").subcommand).toBe("stop");
    expect(parseGoalCommandArgs("list").subcommand).toBe("list");
    const resume = parseGoalCommandArgs("resume goal_abc");
    expect(resume.subcommand).toBe("resume");
    expect(resume.targetId).toBe("goal_abc");
  });

  it("blocks premature completion when verification fails and completes after self-repair", async () => {
    const ws = makeTmpDir("goal-gate");
    const runner = new GoalRunner(ws);
    const parsed = parseGoalCommandArgs('修复测试 --verify "npm test" --max-iter 4');
    const rec = runner.createRecord(parsed);

    const prompts: string[] = [];
    let turnIdx = 0;
    let compacted = false;

    const finalRec = await runner.runGoal(rec, {
      workspaceRoot: ws,
      runTurn: async (prompt) => {
        prompts.push(prompt);
        turnIdx += 1;
        return { finalText: `第 ${turnIdx} 轮已完成修改 <goal_complete>`, aborted: false };
      },
      runVerifyShell: async () => {
        if (turnIdx === 1) {
          return { exitCode: 1, output: "FAIL src/auth.test.ts: expected 200 got 401" };
        }
        return { exitCode: 0, output: "All tests passed" };
      },
      getContextRatio: () => (turnIdx >= 1 ? 0.75 : 0.2),
      compactContext: async () => {
        compacted = true;
      },
      getCurrentCostUsd: () => turnIdx * 0.02,
      onProgress: vi.fn(),
    });

    expect(finalRec.status).toBe("completed");
    expect(finalRec.iteration).toBe(2);
    expect(compacted).toBe(true);
    expect(prompts[1]).toContain("expected 200 got 401");
    expect(fs.existsSync(path.join(ws, ".dancoder", "goals", `${rec.id}.json`))).toBe(true);
    expect(fs.existsSync(path.join(ws, ".dancoder", "goals", `${rec.id}.md`))).toBe(true);
  });

  it("pauses cleanly when USD budget fuse is exceeded", async () => {
    const ws = makeTmpDir("goal-budget");
    const runner = new GoalRunner(ws);
    const parsed = parseGoalCommandArgs("长任务 --max-iter 5 --budget 0.05");
    const rec = runner.createRecord(parsed);

    let cost = 0;
    const finalRec = await runner.runGoal(rec, {
      workspaceRoot: ws,
      runTurn: async () => {
        cost += 0.06;
        return { finalText: "仍在推进中", aborted: false };
      },
      runVerifyShell: async () => ({ exitCode: 0, output: "ok" }),
      getContextRatio: () => 0.1,
      compactContext: async () => {},
      getCurrentCostUsd: () => cost,
      onProgress: vi.fn(),
    });

    expect(finalRec.status).toBe("paused");
    expect(finalRec.iteration).toBe(1);
    expect(finalRec.lastError).toContain("费用熔断上限");
  });

  it("forks a SessionStore into a parallel branch preserving full message history", () => {
    const root = makeTmpDir("session-fork");
    const sessionsDir = path.join(root, "sessions");
    const orig = new SessionStore(sessionsDir, root, "gpt-5");
    orig.appendMessage({ role: "user", content: "原始问题 A" });
    orig.appendMessage({ role: "assistant", content: "原始回答 A" });

    const branch = orig.fork("实验分支 B");
    expect(branch.sessionId).not.toBe(orig.sessionId);
    expect(branch.getActiveViewMessages().map((m) => m.content)).toEqual(["原始问题 A", "原始回答 A"]);

    branch.appendMessage({ role: "user", content: "仅在分支中的尝试" });
    expect(branch.getActiveViewMessages()).toHaveLength(3);
    expect(orig.getActiveViewMessages()).toHaveLength(2);
    expect(fs.readFileSync(path.join(branch.sessionDir, "title.txt"), "utf8")).toBe("实验分支 B");
  });

  it("parses /loop intervals and manages recurring session timers cleanly", () => {
    const p1 = parseLoopCommandArgs("15m /review");
    expect(p1.action).toBe("start");
    expect(p1.intervalMs).toBe(15 * 60 * 1000);
    expect(p1.command).toBe("/review");

    const p2 = parseLoopCommandArgs("检查部署状态");
    expect(p2.action).toBe("start");
    expect(p2.intervalLabel).toBe("5m");
    expect(p2.command).toBe("检查部署状态");

    expect(parseLoopCommandArgs("stop all").action).toBe("stop");
    expect(parseLoopCommandArgs("list").action).toBe("list");

    const mgr = new SessionLoopManager();
    const job = mgr.start(60_000, "1m", "/diff", () => true);
    expect(mgr.list()).toHaveLength(1);
    expect(mgr.formatStatusMarkdown()).toContain(job.id);
    expect(mgr.stop(job.id)).toBe(1);
    expect(mgr.list()).toHaveLength(0);
    mgr.dispose();
  });

  it("computes deterministic /insights metrics from session JSONL files", () => {
    const root = makeTmpDir("insights");
    const sessionsDir = path.join(root, "sessions");
    const store = new SessionStore(sessionsDir, root, "gpt-5");
    store.appendMessage({ role: "user", content: "测试问题" });
    store.appendMessage(
      {
        role: "assistant",
        content: "处理中",
        toolCalls: [{ id: "tc_1", name: "read_file", arguments: { path: "a.ts" } }],
      },
      { promptTokens: 1000, completionTokens: 200, cachedTokens: 600, totalTokens: 1200 },
    );
    store.appendMessage({ role: "tool", toolCallId: "tc_1", content: "Error: ENOENT" });

    const report = computeUsageInsights(sessionsDir, 7);
    expect(report.sessionCount).toBe(1);
    expect(report.userTurns).toBe(1);
    expect(report.cacheHitRatePct).toBe(60);
    expect(report.topTools[0]).toEqual({ name: "read_file", count: 1, errors: 1 });
    const md = formatInsightsMarkdown(report);
    expect(md).toContain("使用洞察报告（最近 7 天）");
    expect(md).toContain("`read_file` · 1 次 · 失败 1");
  });

  it("auto-detects workspace verify command, enforces independent Verifier review, and pauses gracefully", async () => {
    const ws = makeTmpDir("goal-deep");
    fs.writeFileSync(
      path.join(ws, "package.json"),
      JSON.stringify({ name: "demo", scripts: { build: "tsc", test: "vitest run" } }),
      "utf8",
    );
    const expectedVerifyCmd =
      process.platform === "win32"
        ? "npm run build; if ($LASTEXITCODE -eq 0) { npm test }"
        : "npm run build && npm test";
    expect(detectWorkspaceVerifyCommand(ws)).toBe(expectedVerifyCmd);

    const runner = new GoalRunner(ws);
    const rec = runner.createRecord(parseGoalCommandArgs("补全音效系统 --max-iter 4"));
    expect(rec.verifyCommand).toBe(expectedVerifyCmd);
    expect(rec.autoDetectedVerify).toBe(true);

    const prompts: string[] = [];
    let turn = 0;
    let verifierCalls = 0;
    const finalRec = await runner.runGoal(rec, {
      workspaceRoot: ws,
      runTurn: async (prompt) => {
        prompts.push(prompt);
        turn += 1;
        return { finalText: `完成第 ${turn} 轮 <goal_complete>`, aborted: false };
      },
      runVerifyShell: async () => ({ exitCode: 0, output: "ok" }),
      runIndependentVerifier: async () => {
        verifierCalls += 1;
        if (verifierCalls === 1) {
          return { passed: false, feedback: "缺少背景音乐切换逻辑与音量渐变" };
        }
        return { passed: true, feedback: "全部达标" };
      },
      getContextRatio: () => 0.2,
      compactContext: async () => {},
      getCurrentCostUsd: () => 0.01 * turn,
      onProgress: vi.fn(),
    });

    expect(finalRec.status).toBe("completed");
    expect(finalRec.iteration).toBe(2);
    expect(prompts[1]).toContain("缺少背景音乐切换逻辑与音量渐变");

    // Graceful pause finishes current turn cleanly instead of aborting mid-turn
    const rec2 = runner.createRecord(parseGoalCommandArgs("长任务暂停测试 --max-iter 4"), false);
    const pausedRec = await runner.runGoal(rec2, {
      workspaceRoot: ws,
      runTurn: async () => {
        runner.requestPause();
        return { finalText: "本轮已完成一半", aborted: false };
      },
      runVerifyShell: async () => ({ exitCode: 0, output: "ok" }),
      getContextRatio: () => 0.1,
      compactContext: async () => {},
      getCurrentCostUsd: () => 0.01,
      onProgress: vi.fn(),
    });
    expect(pausedRec.status).toBe("paused");
    expect(pausedRec.iteration).toBe(1);
  });

  it("triggers strategy pivot on 2 identical failures and auto-pauses on 3rd consecutive failure (stagnation guard)", async () => {
    const ws = makeTmpDir("goal-stagnation");
    const runner = new GoalRunner(ws);
    const rec = runner.createRecord(parseGoalCommandArgs('修复构建 --verify "npm test" --max-iter 6'));

    const prompts: string[] = [];
    let compactReceivedSignal = false;
    const finalRec = await runner.runGoal(rec, {
      workspaceRoot: ws,
      runTurn: async (prompt) => {
        prompts.push(prompt);
        return { finalText: "尝试修复中 <goal_complete>", aborted: false };
      },
      runVerifyShell: async () => ({
        exitCode: 1,
        output: "TypeError: Cannot read properties of undefined (reading 'foo')\nDuration: 123ms",
      }),
      getContextRatio: () => 0.8,
      compactContext: async (_focus, signal) => {
        if (signal) compactReceivedSignal = true;
      },
      getCurrentCostUsd: () => 0.01,
      onProgress: vi.fn(),
    });

    expect(finalRec.status).toBe("paused");
    expect(finalRec.iteration).toBe(3);
    expect(finalRec.lastError).toContain("停滞保护触发");
    expect(prompts[2]).toContain("停滞预警");
    expect(prompts[2]).toContain("最近轮次台账");
    expect(compactReceivedSignal).toBe(true);
  });
});
