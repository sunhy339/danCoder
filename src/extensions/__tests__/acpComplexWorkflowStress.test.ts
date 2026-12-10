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

  it("7. pauses on human approval gate, propagates approval note on allow, and blocks downstream on reject", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-stress-7-"));
    try {
      let deployRan = 0;
      const mgr = new AcpHarnessManager(tmpDir, undefined, async (prompt) => {
        if (prompt.includes("DEPLOY_NOW")) {
          deployRan += 1;
          return { text: `DEPLOYED:${prompt.includes("注意限流")}` };
        }
        return { text: "PLAN_READY" };
      });

      const nodes: AcpWorkflowNode[] = [
        { id: "plan", name: "方案", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: [], promptTemplate: "PLAN" },
        { id: "approve", name: "发布审批", kind: "approval", agent: "dancoder", approvalPrompt: "确认上线？", dependsOn: ["plan"], promptTemplate: "" },
        { id: "deploy", name: "上线", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["approve"], promptTemplate: "DEPLOY_NOW {{node.approve.text}}" },
      ];

      // 7a: Allow with note
      const repAllow = await mgr.runPipeline({
        goal: "审批放行测试",
        nodes,
        onProgress: (ev) => {
          if (ev.type === "node_waiting_approval") {
            setTimeout(() => mgr.resolveApproval(ev.runId, ev.nodeId, true, "注意限流"), 20);
          }
        },
      });
      expect(repAllow.ok).toBe(true);
      expect(deployRan).toBe(1);
      expect(repAllow.nodes.find((n) => n.nodeId === "deploy")?.output).toContain("DEPLOYED:true");

      // 7b: Reject blocks deploy completely
      const repReject = await mgr.runPipeline({
        goal: "审批拒绝测试",
        nodes,
        onProgress: (ev) => {
          if (ev.type === "node_waiting_approval") {
            setTimeout(() => mgr.resolveApproval(ev.runId, ev.nodeId, false, "测试不足"), 20);
          }
        },
      });
      expect(repReject.ok).toBe(false);
      expect(deployRan).toBe(1); // still 1 — never ran on reject!
      expect(repReject.nodes.find((n) => n.nodeId === "deploy")?.status).toBe("skipped");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("8. runs self-healing Loop node across real verification failure -> auto-fix -> verification pass", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-stress-8-"));
    try {
      let attempts = 0;
      const mgr = new AcpHarnessManager(tmpDir, undefined, async (prompt) => {
        attempts += 1;
        if (attempts >= 2) {
          fs.writeFileSync(path.join(tmpDir, "fixed.txt"), "ok", "utf8");
          return { text: `FIXED_ON_ROUND_${attempts}|SAW_ERR=${prompt.includes("MISSING_FIXED_TXT")}` };
        }
        return { text: "FIRST_TRY_INCOMPLETE" };
      });

      const report = await mgr.runPipeline({
        goal: "自愈循环实测",
        nodes: [
          {
            id: "heal",
            name: "开发自愈",
            kind: "loop",
            agent: "dancoder",
            loopMaxIterations: 3,
            loopVerifyCommand: 'node -e "const fs=require(\'fs\'); if(!fs.existsSync(\'fixed.txt\')){console.error(\'MISSING_FIXED_TXT\'); process.exit(1);} console.log(\'ALL_GREEN\')"',
            dependsOn: [],
            promptTemplate: "round={{loop.iteration}} err={{loop.last_error}}",
          },
          {
            id: "end",
            name: "交付",
            kind: "end",
            agent: "dancoder",
            dependsOn: ["heal"],
            promptTemplate: "PASSED={{node.heal.passed}} | ITER={{node.heal.iterations}} | OUT={{node.heal.text}}",
          },
        ],
      });

      expect(report.ok).toBe(true);
      expect(attempts).toBe(2);
      const healNode = report.nodes.find((n) => n.nodeId === "heal");
      expect(healNode?.outputs?.passed).toBe(true);
      expect(healNode?.iterations).toBe(2);
      expect(report.finalOutput).toContain("PASSED=true | ITER=2");
      expect(report.finalOutput).toContain("SAW_ERR=true");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("9. evaluates chained nested IF/ELSE numeric conditions (gt & lt) and routes cleanly to End", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-stress-9-"));
    try {
      const mgr = new AcpHarnessManager(tmpDir, undefined, async (prompt) => ({ text: `HANDLED:${prompt.slice(-12)}` }), {
        runReview: async () => ({
          ok: true,
          markdown: "- **P1** 问题1\n- **P1** 问题2\n- **P2** 问题3",
        }),
      });

      const report = await mgr.runPipeline({
        goal: "嵌套数值分支测试",
        nodes: [
          { id: "rev", name: "审查", kind: "review", agent: "dancoder", dependsOn: [], promptTemplate: "" },
          { id: "has_issues", name: "有问题?", kind: "condition", agent: "dancoder", conditionVariable: "{{node.rev.issue_count}}", conditionMode: "gt", conditionPattern: "0", dependsOn: ["rev"], promptTemplate: "" },
          { id: "zero_ok", name: "零问题直通", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["has_issues"], dependsOnBranches: { has_issues: "false" }, promptTemplate: "ZERO_OK" },
          { id: "is_minor", name: "轻微(<5)?", kind: "condition", agent: "dancoder", conditionVariable: "{{node.rev.issue_count}}", conditionMode: "lt", conditionPattern: "5", dependsOn: ["has_issues"], dependsOnBranches: { has_issues: "true" }, promptTemplate: "" },
          { id: "minor_fix", name: "快速小修", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["is_minor"], dependsOnBranches: { is_minor: "true" }, promptTemplate: "MINOR_FIX" },
          { id: "major_block", name: "重大阻断", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["is_minor"], dependsOnBranches: { is_minor: "false" }, promptTemplate: "MAJOR_BLOCK" },
          { id: "end", name: "收敛交付", kind: "end", agent: "dancoder", dependsOn: ["zero_ok", "minor_fix", "major_block"], promptTemplate: "{{prev_output}}" },
        ],
      });

      expect(report.ok).toBe(true);
      expect(report.nodes.find((n) => n.nodeId === "rev")?.outputs?.issue_count).toBe(3);
      expect(report.nodes.find((n) => n.nodeId === "zero_ok")?.status).toBe("skipped");
      expect(report.nodes.find((n) => n.nodeId === "major_block")?.status).toBe("skipped");
      expect(report.nodes.find((n) => n.nodeId === "minor_fix")?.status).toBe("done");
      expect(report.finalOutput).toContain("MINOR_FIX");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("10. retries transient 503 with backoff to recover, and degrades to fallbackAgent after exhausting 502 retries", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-stress-10-"));
    try {
      const mgr = new AcpHarnessManager(tmpDir, undefined, async (prompt) => ({
        text: `FALLBACK_RECOVERED:${prompt.includes("TASK_B") ? "B" : "A"}`,
      }));
      let aCalls = 0;
      let bPrimaryCalls = 0;
      const origRunAgent = mgr.runAgent.bind(mgr);
      mgr.runAgent = async (agentId, prompt, opts) => {
        if (agentId === "antigravity" && prompt.includes("TASK_A")) {
          aCalls += 1;
          if (aCalls === 1) throw new Error("503 Service Unavailable");
          return { sessionId: "s", stopReason: "end_turn", text: "A_RECOVERED_ON_RETRY", thoughts: "", toolEvents: [], durationMs: 1 };
        }
        if (agentId === "claude-code" && prompt.includes("TASK_B")) {
          bPrimaryCalls += 1;
          throw new Error("502 Bad Gateway");
        }
        return origRunAgent(agentId, prompt, opts);
      };

      const report = await mgr.runPipeline({
        goal: "退避重试与降级测试",
        skipPreflight: true,
        nodes: [
          { id: "a", name: "瞬时恢复", kind: "agent", agent: "antigravity", permissionMode: "chat", retries: 2, dependsOn: [], promptTemplate: "TASK_A" },
          { id: "b", name: "重试耗尽降级", kind: "agent", agent: "claude-code", fallbackAgent: "dancoder", permissionMode: "chat", retries: 1, dependsOn: ["a"], promptTemplate: "TASK_B" },
        ],
      });

      expect(report.ok).toBe(true);
      expect(aCalls).toBe(2);
      expect(bPrimaryCalls).toBe(2);
      expect(report.nodes.find((n) => n.nodeId === "a")?.output).toBe("A_RECOVERED_ON_RETRY");
      const bNode = report.nodes.find((n) => n.nodeId === "b");
      expect(bNode?.agent).toBe("claude-code→dancoder");
      expect(bNode?.outputs?.fallback_used).toBe(true);
      expect(bNode?.output).toContain("FALLBACK_RECOVERED:B");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 15_000);

  it("11. enforces security boundaries: blocks End path traversal and illegal HTTP protocols", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-stress-11-"));
    try {
      const mgr = new AcpHarnessManager(tmpDir, undefined, async () => ({ text: "DATA" }));

      const badEnd = await mgr.runPipeline({
        goal: "越权写文件测试",
        nodes: [
          { id: "end", name: "越权输出", kind: "end", agent: "dancoder", outputFilePath: "../../evil_escape.md", dependsOn: [], promptTemplate: "SECRET" },
        ],
      });
      expect(badEnd.ok).toBe(false);
      expect(badEnd.nodes[0]?.error).toContain("不允许越出工作区");

      const badProto = await mgr.runPipeline({
        goal: "非法协议测试",
        nodes: [
          { id: "h", name: "非法协议", kind: "http", agent: "dancoder", httpMethod: "GET", httpUrl: "file:///C:/Windows/win.ini", dependsOn: [], promptTemplate: "" },
        ],
      });
      expect(badProto.ok).toBe(false);
      expect(badProto.nodes[0]?.error).toContain("仅支持 http/https");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("12. executes full 9-node kitchen-sink topology (Start[file+select] -> 3-way parallel -> Merge[json] -> ImageGen -> End file write)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-stress-12-"));
    try {
      const mgr = new AcpHarnessManager(
        tmpDir,
        undefined,
        async (prompt) => {
          if (prompt.includes("P_CHAT")) return { text: "CHAT_IDEA" };
          if (prompt.includes("P_RO")) return { text: "RO_AUDIT" };
          return { text: "FINAL_SYNTH" };
        },
        {
          runTool: async (name, args) => {
            expect(name).toBe("generate_image");
            return { ok: true, output: `Saved.\n![banner](${String(args.output_path || "assets/b.png")})` };
          },
        },
      );

      const report = await mgr.runPipeline({
        workflowId: "kitchen-sink",
        workflowName: "全功能综合压测",
        goal: "综合流水线",
        inputs: { env: "prod", ref_file: ".dancoder/uploads/prd.md" },
        nodes: [
          {
            id: "start",
            name: "入参",
            kind: "start",
            agent: "dancoder",
            dependsOn: [],
            promptTemplate: "",
            inputSchema: [
              { key: "env", label: "环境", type: "select", options: ["dev", "prod"], defaultValue: "dev" },
              { key: "ref_file", label: "PRD", type: "file" },
            ],
          },
          { id: "p1", name: "纯推理", kind: "agent", agent: "dancoder", permissionMode: "chat", dependsOn: ["start"], promptTemplate: "P_CHAT {{input.env}}" },
          { id: "p2", name: "只读", kind: "agent", agent: "dancoder", permissionMode: "readonly", dependsOn: ["start"], promptTemplate: "P_RO {{sys.files}}" },
          { id: "p3", name: "Shell", kind: "shell", agent: "dancoder", shellCommand: 'node -e "console.log(\'SHELL_OK\')"', dependsOn: ["start"], promptTemplate: "" },
          { id: "merge", name: "JSON合并", kind: "merge", agent: "dancoder", mergeStrategy: "json", dependsOn: ["p1", "p2", "p3"], promptTemplate: "" },
          { id: "art", name: "生图", kind: "image_gen", agent: "dancoder", imageOutputPath: "assets/banner.png", dependsOn: ["merge"], promptTemplate: "Banner for {{input.env}}" },
          { id: "end", name: "落盘交付", kind: "end", agent: "dancoder", outputFilePath: "deliverable/final_report.md", dependsOn: ["merge", "art"], promptTemplate: "# Report ({{input.env}})\n{{node.art.markdown}}\n```json\n{{node.merge.text}}\n```" },
        ],
      });

      expect(report.ok).toBe(true);
      const mergeJson = JSON.parse(report.nodes.find((n) => n.nodeId === "merge")?.output || "{}");
      expect(mergeJson.p1).toBe("CHAT_IDEA");
      expect(mergeJson.p2).toBe("RO_AUDIT");
      expect(String(mergeJson.p3)).toContain("SHELL_OK");

      const writtenPath = path.join(tmpDir, "deliverable", "final_report.md");
      expect(fs.existsSync(writtenPath)).toBe(true);
      const diskContent = fs.readFileSync(writtenPath, "utf8");
      expect(diskContent).toContain("# Report (prod)");
      expect(diskContent).toContain("![banner](assets/banner.png)");
      expect(mgr.listRunHistory(5).some((r) => r.runId === report.runId)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
