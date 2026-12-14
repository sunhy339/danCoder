import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createWorkflowWorktree,
  inspectWorktreeDiff,
  prepareAgentExecutionCwd,
  removeWorkflowWorktree,
  validateWorkflowDag,
} from "../../workflow/index.js";
import { AcpHarnessManager } from "../acpHarnessManager.js";

function initTempGitRepo(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@dancoder.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "DanCoder Test"], { cwd: dir, stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "app.ts"), "export const version = 'base';\n", "utf8");
  execFileSync("git", ["add", "app.ts"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
  return dir;
}

describe("Stage 6: Multi-Agent Joint Acceptance Suite (Temp Git Repo)", () => {
  it("1. isolates two parallel dev nodes editing the same file without touching main workspace", async () => {
    const repoDir = initTempGitRepo("dancoder-joint-1-");
    const createdWorktrees: string[] = [];
    try {
      const observedCwds = new Map<string, string>();
      let activeConcurrent = 0;
      let maxConcurrent = 0;
      const mgr = new AcpHarnessManager(repoDir, undefined, async (prompt, _signal, runOpts) => {
        const cwd = runOpts?.cwd ?? repoDir;
        activeConcurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, activeConcurrent);
        await new Promise((r) => setTimeout(r, 80));
        try {
          if (prompt.includes("TASK_DEV_A")) {
            observedCwds.set("dev_a", cwd);
            fs.writeFileSync(path.join(cwd, "app.ts"), "export const version = 'dev_a';\n", "utf8");
            return { text: "DEV_A_DONE" };
          }
          if (prompt.includes("TASK_DEV_B")) {
            observedCwds.set("dev_b", cwd);
            fs.writeFileSync(path.join(cwd, "app.ts"), "export const version = 'dev_b';\n", "utf8");
            return { text: "DEV_B_DONE" };
          }
          return { text: "OK" };
        } finally {
          activeConcurrent -= 1;
        }
      });

      const report = await mgr.runPipeline({
        goal: "并行修改同名文件隔离验收",
        nodes: [
          { id: "start", name: "开始", kind: "start", agent: "dancoder", dependsOn: [], promptTemplate: "" },
          {
            id: "dev_a",
            name: "前端开发",
            kind: "agent",
            agent: "dancoder",
            isolateWorktree: true,
            dependsOn: ["start"],
            promptTemplate: "TASK_DEV_A",
          },
          {
            id: "dev_b",
            name: "后端开发",
            kind: "agent",
            agent: "dancoder",
            isolateWorktree: true,
            dependsOn: ["start"],
            promptTemplate: "TASK_DEV_B",
          },
          {
            id: "end",
            name: "汇聚",
            kind: "end",
            agent: "dancoder",
            dependsOn: ["dev_a", "dev_b"],
            promptTemplate: "A={{node.dev_a.text}} | B={{node.dev_b.text}}",
          },
        ],
      });

      expect(report.ok).toBe(true);
      expect(maxConcurrent).toBe(2); // isolated worktree siblings MUST run in true parallel, not serialized!
      const resA = report.nodes.find((n) => n.nodeId === "dev_a");
      const resB = report.nodes.find((n) => n.nodeId === "dev_b");
      expect(resA?.worktreePath).toBeTruthy();
      expect(resB?.worktreePath).toBeTruthy();
      expect(resA?.worktreePath).not.toBe(resB?.worktreePath);
      expect(observedCwds.get("dev_a")).toBe(resA?.worktreePath);
      expect(observedCwds.get("dev_b")).toBe(resB?.worktreePath);
      if (resA?.worktreePath) createdWorktrees.push(resA.worktreePath);
      if (resB?.worktreePath) createdWorktrees.push(resB.worktreePath);

      // Main workspace MUST remain completely untouched
      expect(fs.readFileSync(path.join(repoDir, "app.ts"), "utf8")).toBe("export const version = 'base';\n");

      // Both isolated worktrees have inspectable diffs for app.ts
      const diffA = inspectWorktreeDiff(resA!.worktreePath!);
      const diffB = inspectWorktreeDiff(resB!.worktreePath!);
      expect(diffA.changedFiles.map((f) => f.path)).toContain("app.ts");
      expect(diffB.changedFiles.map((f) => f.path)).toContain("app.ts");
      expect(diffA.diffText).toContain("dev_a");
      expect(diffB.diffText).toContain("dev_b");
    } finally {
      for (const wt of createdWorktrees) removeWorkflowWorktree(repoDir, wt);
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  }, 15_000);

  it("2. preserves uncommitted worktree files on loopback rerun and stops cleanly at loopbackMaxRounds", async () => {
    const repoDir = initTempGitRepo("dancoder-joint-2-");
    let wtPath = "";
    try {
      let devRuns = 0;
      let preservedOnRerun = false;
      const mgr = new AcpHarnessManager(repoDir, undefined, async (prompt, _signal, runOpts) => {
        const cwd = runOpts?.cwd ?? repoDir;
        if (prompt.includes("DEV_IMPL")) {
          devRuns += 1;
          wtPath = cwd;
          const marker = path.join(cwd, "uncommitted.txt");
          if (devRuns === 1) {
            fs.writeFileSync(marker, "round-1-work", "utf8");
          } else if (fs.existsSync(marker) && fs.readFileSync(marker, "utf8") === "round-1-work") {
            preservedOnRerun = true;
          }
          return { text: `DEV_R${devRuns}` };
        }
        return { text: "FAIL_TESTS" };
      });

      const report = await mgr.runPipeline({
        goal: "回跳成果保护验收",
        nodes: [
          { id: "dev", name: "开发", kind: "agent", agent: "dancoder", isolateWorktree: true, dependsOn: [], promptTemplate: "DEV_IMPL" },
          {
            id: "check",
            name: "测试门禁",
            kind: "condition",
            agent: "dancoder",
            dependsOn: ["dev"],
            conditionVariable: "{{node.dev.text}}",
            conditionMode: "contains",
            conditionPattern: "NEVER_MATCH",
            loopbackTargetNodeId: "dev",
            loopbackBranch: "false",
            loopbackMaxRounds: 1,
            promptTemplate: "",
          },
          {
            id: "end",
            name: "结束",
            kind: "end",
            agent: "dancoder",
            dependsOn: ["check"],
            dependsOnBranches: { check: "false" },
            promptTemplate: "DONE={{node.dev.text}}",
          },
        ],
      });

      expect(devRuns).toBe(2); // initial + 1 loopback round, then stopped cleanly
      expect(preservedOnRerun).toBe(true);
      expect(report.nodes.find((n) => n.nodeId === "end")?.status).toBe("done");

      // Different runIds MUST NOT share the same worktree directory
      const wtRunA = createWorkflowWorktree(repoDir, "runA", "dev");
      const wtRunB = createWorkflowWorktree(repoDir, "runB", "dev");
      expect(wtRunA?.worktreePath).toBeTruthy();
      expect(wtRunB?.worktreePath).toBeTruthy();
      expect(wtRunA!.worktreePath).not.toBe(wtRunB!.worktreePath);
      removeWorkflowWorktree(repoDir, wtRunA!.worktreePath);
      removeWorkflowWorktree(repoDir, wtRunB!.worktreePath);
    } finally {
      if (wtPath && wtPath !== repoDir) removeWorkflowWorktree(repoDir, wtPath);
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it("3. fails closed when isolation is requested in a non-Git dir and rejects invalid condition branch mappings", () => {
    const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-joint-3-nongit-"));
    try {
      expect(() =>
        prepareAgentExecutionCwd(
          nonGitDir,
          nonGitDir,
          "run_iso_fail",
          { id: "n1", name: "写入节点", kind: "agent", agent: "dancoder", isolateWorktree: true, promptTemplate: "hi" },
          () => {},
        ),
      ).toThrow(/隔离/);

      const badDag = validateWorkflowDag([
        { id: "a", name: "普通节点", kind: "agent", agent: "dancoder", dependsOn: [], promptTemplate: "A" },
        {
          id: "b",
          name: "下游",
          kind: "agent",
          agent: "dancoder",
          dependsOn: ["a"],
          dependsOnBranches: { a: "true" },
          promptTemplate: "B",
        },
      ]);
      expect(badDag.ok).toBe(false);
    } finally {
      fs.rmSync(nonGitDir, { recursive: true, force: true });
    }
  });

  it("4. keeps single-node testNode input identical to production pipeline under matching structured snapshot", async () => {
    const repoDir = initTempGitRepo("dancoder-joint-4-");
    try {
      const capturedPrompts: string[] = [];
      const mgr = new AcpHarnessManager(repoDir, undefined, async (prompt) => {
        capturedPrompts.push(prompt);
        if (prompt.includes("REVIEW_STEP")) return { text: "REVIEW_PASSED" };
        return { text: "DEPLOY_OK" };
      });

      const deployNode = {
        id: "deploy",
        name: "部署",
        kind: "agent" as const,
        agent: "dancoder",
        permissionMode: "chat" as const,
        dependsOn: ["start", "review"],
        promptTemplate: "WS={{node.start.workspace}} | REV={{node.review.text}} | ENV={{input.env}}",
      };

      const pipeReport = await mgr.runPipeline({
        goal: "一致性验证",
        inputs: { env: "prod" },
        nodes: [
          { id: "start", name: "开始", kind: "start", agent: "dancoder", dependsOn: [], promptTemplate: "" },
          { id: "review", name: "审查", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["start"], promptTemplate: "REVIEW_STEP" },
          deployNode,
        ],
      });
      expect(pipeReport.ok).toBe(true);
      const prodDeployPrompt = capturedPrompts[capturedPrompts.length - 1];
      const startOutputs = pipeReport.nodes.find((n) => n.nodeId === "start")?.outputs ?? {};
      const reviewNodeRes = pipeReport.nodes.find((n) => n.nodeId === "review");

      const testRes = await mgr.testNode({
        node: deployNode,
        goal: "一致性验证",
        inputs: { env: "prod" },
        mockUpstreamByNode: { review: reviewNodeRes?.output ?? "" },
        mockStructuredByNode: {
          start: startOutputs,
          review: reviewNodeRes?.outputs ?? { text: reviewNodeRes?.output ?? "" },
        },
      });
      expect(testRes.status).toBe("done");
      const testDeployPrompt = capturedPrompts[capturedPrompts.length - 1];
      expect(testDeployPrompt).toBe(prodDeployPrompt);
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it("5. handles approval rejection and mid-run abort cleanly, then allows subsequent runs without slot leaks", async () => {
    const repoDir = initTempGitRepo("dancoder-joint-5-");
    try {
      const ac = new AbortController();
      const mgr = new AcpHarnessManager(repoDir, undefined, async (prompt, abortSignal) => {
        if (prompt.includes("SLOW_STEP")) {
          return await new Promise((resolve, reject) => {
            if (abortSignal?.aborted) {
              reject(new Error("Pipeline aborted."));
              return;
            }
            const t = setTimeout(() => resolve({ text: "TOO_LATE" }), 5000);
            abortSignal?.addEventListener("abort", () => {
              clearTimeout(t);
              reject(new Error("Pipeline aborted."));
            });
          });
        }
        return { text: "FAST_OK" };
      });

      // 5a: Approval rejected blocks downstream
      const rejectedReport = await mgr.runPipeline({
        goal: "审批拒绝验收",
        onProgress: (ev) => {
          if (ev.type === "node_waiting_approval") {
            setTimeout(() => mgr.resolveApproval(ev.runId, ev.nodeId, false, "需要补充测试"), 15);
          }
        },
        nodes: [
          { id: "ap", name: "发布审批", kind: "approval", agent: "dancoder", dependsOn: [], promptTemplate: "", approvalPrompt: "确认发布？" },
          { id: "after", name: "发布执行", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["ap"], promptTemplate: "DEPLOY" },
        ],
      });
      expect(rejectedReport.ok).toBe(false);
      expect(rejectedReport.nodes.find((n) => n.nodeId === "after")?.status).toBe("skipped");

      // 5b: Abort mid-run exits cleanly without hanging
      setTimeout(() => ac.abort(), 60);
      const abortedReport = await mgr.runPipeline({
        goal: "中途取消验收",
        abortSignal: ac.signal,
        nodes: [
          { id: "slow", name: "慢节点", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: [], promptTemplate: "SLOW_STEP" },
          { id: "next", name: "后续", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["slow"], promptTemplate: "NEXT" },
        ],
      });
      expect(abortedReport.ok).toBe(false);
      expect(abortedReport.nodes.find((n) => n.nodeId === "next")?.status).toBe("skipped");

      // 5c: Subsequent run immediately succeeds (execution slots cleanly released)
      const freshReport = await mgr.runPipeline({
        goal: "恢复后新运行",
        nodes: [
          { id: "ok", name: "恢复节点", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: [], promptTemplate: "FAST" },
        ],
      });
      expect(freshReport.ok).toBe(true);
      expect(freshReport.finalOutput).toBe("FAST_OK");
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
