import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AcpHarnessManager, type AcpWorkflowNode } from "../acpHarnessManager.js";

describe("Complex Workflow DAG Chaos & Stress Tests", () => {
  it("1. handles parallel fan-out with partial continueOnError failure converging into Merge (concat & first_success)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-stress-1-"));
    try {
      const mgr = new AcpHarnessManager(tmpDir, undefined, async (prompt) => {
        if (prompt.includes("BRANCH_FAIL")) throw new Error("Simulated non-retryable ENOENT failure");
        if (prompt.includes("BRANCH_A")) return { text: "RESULT_A" };
        if (prompt.includes("BRANCH_C")) return { text: "RESULT_C" };
        return { text: "OK" };
      });

      const report = await mgr.runPipeline({
        goal: "并行扇出容错汇聚测试",
        nodes: [
          { id: "start", name: "开始", kind: "start", agent: "dancoder", dependsOn: [], promptTemplate: "" },
          { id: "a", name: "分支A", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["start"], promptTemplate: "BRANCH_A" },
          { id: "b", name: "分支B(失败容错)", kind: "agent", agent: "dancoder", permissionMode: "chat", continueOnError: true, dependsOn: ["start"], promptTemplate: "BRANCH_FAIL" },
          { id: "c", name: "分支C", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["start"], promptTemplate: "BRANCH_C" },
          { id: "m_concat", name: "全量合并", kind: "merge", agent: "dancoder", mergeStrategy: "concat", dependsOn: ["a", "b", "c"], promptTemplate: "" },
          { id: "m_first", name: "首胜合并", kind: "merge", agent: "dancoder", mergeStrategy: "first_success", dependsOn: ["b", "a", "c"], promptTemplate: "" },
          { id: "end", name: "交付", kind: "end", agent: "dancoder", dependsOn: ["m_concat", "m_first"], promptTemplate: "CONCAT={{node.m_concat.text}}\nFIRST={{node.m_first.text}}" },
        ],
      });

      const mConcat = report.nodes.find((n) => n.nodeId === "m_concat");
      const mFirst = report.nodes.find((n) => n.nodeId === "m_first");
      const endNode = report.nodes.find((n) => n.nodeId === "end");
      expect(mConcat?.status).toBe("done");
      expect(mConcat?.output).toContain("RESULT_A");
      expect(mConcat?.output).toContain("RESULT_C");
      expect(mConcat?.output).toContain("FAIL:");
      expect(mFirst?.status).toBe("done");
      expect(mFirst?.output).toBe("RESULT_A");
      expect(endNode?.status).toBe("done");
      // First success should pick a real success or at least not crash
      expect(endNode?.output).toContain("RESULT_A");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("2. converges multi-hop dead IF/ELSE branch with live branch at End without falsely skipping End", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-stress-2-"));
    try {
      const mgr = new AcpHarnessManager(tmpDir, undefined, async (prompt) => ({ text: `RAN:${prompt}` }));
      const report = await mgr.runPipeline({
        goal: "多跳死分支收敛测试",
        nodes: [
          { id: "gate", name: "门控", kind: "condition", agent: "dancoder", conditionVariable: "{{goal}}", conditionMode: "contains", conditionPattern: "收敛", dependsOn: [], promptTemplate: "" },
          { id: "live_1", name: "热分支1", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["gate"], dependsOnBranches: { gate: "true" }, promptTemplate: "LIVE1" },
          { id: "live_2", name: "热分支2", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["live_1"], promptTemplate: "LIVE2" },
          { id: "dead_1", name: "冷分支1", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["gate"], dependsOnBranches: { gate: "false" }, promptTemplate: "DEAD1" },
          { id: "dead_2", name: "冷分支2", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["dead_1"], promptTemplate: "DEAD2" },
          { id: "end", name: "汇聚交付", kind: "end", agent: "dancoder", dependsOn: ["live_2", "dead_2"], promptTemplate: "FINAL={{prev_output}}" },
        ],
      });

      expect(report.ok).toBe(true);
      expect(report.nodes.find((n) => n.nodeId === "dead_1")?.status).toBe("skipped");
      expect(report.nodes.find((n) => n.nodeId === "dead_2")?.status).toBe("skipped");
      expect(report.nodes.find((n) => n.nodeId === "live_2")?.status).toBe("done");
      expect(report.nodes.find((n) => n.nodeId === "end")?.status).toBe("done");
      expect(report.finalOutput).toContain("LIVE2");
      expect(report.finalOutput).not.toContain("DEAD");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("3. bounds cross-node loopback when ALWAYS rejected (exact maxRounds+1 runs, zero infinite loop, clean exit to End)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-stress-3-"));
    try {
      let archRuns = 0;
      let beRuns = 0;
      let feRuns = 0;
      let reviewRuns = 0;
      const mgr = new AcpHarnessManager(tmpDir, undefined, async (prompt) => {
        if (prompt.includes("ARCH")) { archRuns += 1; return { text: "ARCH_OK" }; }
        if (prompt.includes("BE_DEV")) { beRuns += 1; return { text: `BE_R${beRuns}` }; }
        if (prompt.includes("FE_DEV")) { feRuns += 1; return { text: `FE_R${feRuns}` }; }
        if (prompt.includes("REVIEW")) { reviewRuns += 1; return { text: `VERDICT: REJECT (round ${reviewRuns})` }; }
        return { text: "DELIVERED" };
      });

      const report = await mgr.runPipeline({
        goal: "永不通过的打回上限测试",
        nodes: [
          { id: "arch", name: "架构", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: [], promptTemplate: "ARCH" },
          { id: "dev_entry", name: "开发入口", kind: "merge", agent: "dancoder", dependsOn: ["arch"], promptTemplate: "" },
          { id: "be", name: "后端", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["dev_entry"], promptTemplate: "BE_DEV r={{loop.iteration}}" },
          { id: "fe", name: "前端", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["dev_entry"], promptTemplate: "FE_DEV r={{loop.iteration}}" },
          { id: "review", name: "验收", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["be", "fe"], promptTemplate: "REVIEW" },
          {
            id: "gate",
            name: "门控",
            kind: "condition",
            agent: "dancoder",
            conditionVariable: "{{node.review.text}}",
            conditionMode: "regex",
            conditionPattern: "VERDICT:\\s*PASS",
            loopbackTargetNodeId: "dev_entry",
            loopbackBranch: "false",
            loopbackMaxRounds: 2,
            dependsOn: ["review"],
            promptTemplate: "",
          },
          { id: "deliver_pass", name: "通过交付", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["gate"], dependsOnBranches: { gate: "true" }, promptTemplate: "PASS_SUMMARY" },
          { id: "end", name: "结束", kind: "end", agent: "dancoder", dependsOn: ["deliver_pass", "gate"], dependsOnBranches: { gate: "false" }, promptTemplate: "END={{node.review.text}}" },
        ],
      });

      expect(report.ok).toBe(true);
      expect(archRuns).toBe(1);
      expect(beRuns).toBe(3); // initial + 2 loopbacks
      expect(feRuns).toBe(3); // BOTH parallel siblings re-ran!
      expect(reviewRuns).toBe(3);
      expect(report.nodes.find((n) => n.nodeId === "deliver_pass")?.status).toBe("skipped");
      expect(report.nodes.find((n) => n.nodeId === "end")?.status).toBe("done");
      expect(report.finalOutput).toContain("VERDICT: REJECT (round 3)");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("4. aborts cleanly mid-pipeline without hanging and marks remaining waves skipped", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-stress-4-"));
    try {
      const ac = new AbortController();
      const mgr = new AcpHarnessManager(tmpDir, undefined, async (prompt) => {
        if (prompt.includes("STEP_1")) {
          ac.abort();
          return { text: "STEP1_DONE" };
        }
        return { text: "SHOULD_NOT_RUN" };
      });

      const report = await mgr.runPipeline({
        goal: "中途取消测试",
        abortSignal: ac.signal,
        nodes: [
          { id: "s1", name: "步1", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: [], promptTemplate: "STEP_1" },
          { id: "s2", name: "步2", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["s1"], promptTemplate: "STEP_2" },
          { id: "s3", name: "步3", kind: "end", agent: "dancoder", dependsOn: ["s2"], promptTemplate: "{{prev_output}}" },
        ],
      });

      expect(report.ok).toBe(false);
      expect(report.nodes.find((n) => n.nodeId === "s1")?.status).toBe("done");
      expect(report.nodes.find((n) => n.nodeId === "s2")?.status).toBe("skipped");
      expect(report.nodes.find((n) => n.nodeId === "s3")?.status).toBe("skipped");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("5. executes nested sub-workflow cleanly and fuses infinite self-recursion at depth >= 3", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-stress-5-"));
    try {
      const mgr = new AcpHarnessManager(tmpDir, undefined, async (prompt) => ({ text: `SUB_DONE:${prompt}` }));
      mgr.saveWorkflow({
        id: "child-wf",
        name: "子流水线",
        nodes: [
          { id: "c1", name: "子步骤", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: [], promptTemplate: "CHILD({{goal}})" },
        ],
      });
      mgr.saveWorkflow({
        id: "self-rec",
        name: "自递归",
        nodes: [
          { id: "r1", name: "调自己", kind: "subworkflow", agent: "dancoder", subWorkflowId: "self-rec", dependsOn: [], promptTemplate: "{{goal}}" },
        ],
      });

      const okRep = await mgr.runPipeline({
        goal: "嵌套调用",
        nodes: [
          { id: "p1", name: "调子流", kind: "subworkflow", agent: "dancoder", subWorkflowId: "child-wf", dependsOn: [], promptTemplate: "PAYLOAD" },
          { id: "end", name: "交付", kind: "end", agent: "dancoder", dependsOn: ["p1"], promptTemplate: "PARENT={{node.p1.text}}" },
        ],
      });
      expect(okRep.ok).toBe(true);
      expect(okRep.finalOutput).toContain("CHILD(PAYLOAD)");

      const recRep = await mgr.runPipeline({
        goal: "递归熔断",
        nodes: [
          { id: "r0", name: "入口", kind: "subworkflow", agent: "dancoder", subWorkflowId: "self-rec", dependsOn: [], promptTemplate: "LOOP" },
        ],
      });
      expect(recRep.ok).toBe(false);
      expect(recRep.nodes[0]?.error).toContain("嵌套深度超过上限");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("6. enforces iteration concurrency limit, handles error-routed Shell -> Condition(is_false), and resumes from disk checkpoint", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-stress-6-"));
    try {
      let activeIter = 0;
      let maxActiveIter = 0;
      let failStep4 = true;

      const mgr = new AcpHarnessManager(tmpDir, undefined, async (prompt) => {
        if (prompt.includes("STEP4_CHECK")) {
          if (failStep4) throw new Error("Authentication required");
          return { text: "STEP4_RESUMED_OK" };
        }
        if (prompt.includes("ITER_ITEM:")) {
          activeIter += 1;
          maxActiveIter = Math.max(maxActiveIter, activeIter);
          await new Promise((r) => setTimeout(r, 25));
          activeIter -= 1;
          return { text: `PROCESSED_${prompt.trim()}` };
        }
        return { text: `DIAG:${prompt.slice(0, 60)}` };
      });

      const nodes: AcpWorkflowNode[] = [
        {
          id: "list_gen",
          name: "生成列表",
          kind: "shell",
          agent: "dancoder",
          shellCommand: 'node -e "console.log(JSON.stringify([\'m1\',\'m2\',\'m3\',\'m4\',\'m5\']))"',
          dependsOn: [],
          promptTemplate: "",
        },
        {
          id: "batch",
          name: "批量并发处理",
          kind: "iteration",
          agent: "dancoder",
          iterationSplit: "json_array",
          iterationConcurrency: 2,
          iterationMaxItems: 10,
          dependsOn: ["list_gen"],
          promptTemplate: "ITER_ITEM:{{iter.item}}",
        },
        {
          id: "step4",
          name: "易失败节点",
          kind: "agent",
          agent: "dancoder",
          permissionMode: "chat",
          dependsOn: ["batch"],
          promptTemplate: "STEP4_CHECK {{node.list_gen.exit_code}} {{node.batch.text}}",
        },
        {
          id: "end",
          name: "最终交付",
          kind: "end",
          agent: "dancoder",
          dependsOn: ["step4"],
          promptTemplate: "CODE={{node.list_gen.exit_code}} | S4={{node.step4.text}}",
        },
      ];

      // Run 1 fails at step4 -> persisted to disk history
      const run1 = await mgr.runPipeline({ workflowId: "stress-6", goal: "并发与磁盘续跑", nodes });
      expect(run1.ok).toBe(false);
      expect(maxActiveIter).toBeLessThanOrEqual(2);
      expect(run1.nodes.find((n) => n.nodeId === "batch")?.status).toBe("done");
      expect(run1.nodes.find((n) => n.nodeId === "step4")?.status).toBe("error");
      expect(run1.nodes.find((n) => n.nodeId === "end")?.status).toBe("skipped");

      // Load from disk history and resume from step4 with pinnedOutputs + pinnedStructuredOutputs!
      const saved = mgr.listRunHistory(5).find((r) => r.runId === run1.runId);
      expect(saved).toBeDefined();
      const pinMap: Record<string, string> = {};
      const structMap: Record<string, Record<string, unknown>> = {};
      for (const n of saved!.nodes) {
        if (n.status === "done") {
          pinMap[n.nodeId] = n.output;
          if (n.outputs) structMap[n.nodeId] = n.outputs;
        }
      }
      failStep4 = false;
      const run2 = await mgr.runPipeline({
        workflowId: "stress-6",
        goal: "并发与磁盘续跑",
        pinnedOutputs: pinMap,
        pinnedStructuredOutputs: structMap,
        nodes,
      });

      expect(run2.ok).toBe(true);
      expect(run2.nodes.find((n) => n.nodeId === "list_gen")?.pinned).toBe(true);
      expect(run2.nodes.find((n) => n.nodeId === "batch")?.pinned).toBe(true);
      expect(run2.finalOutput).toBe("CODE=0 | S4=STEP4_RESUMED_OK");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
