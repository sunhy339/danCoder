import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AcpHarnessManager, type AcpWorkflowNode } from "../acpHarnessManager.js";

describe("AcpHarnessManager typed I/O outputs, variable resolution & condition routing", () => {
  it("resolves sys.*, context, node.<id>.<field>, shell exit_code/stdout, and typed condition branching end-to-end", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-acp-typed-"));
    try {
      const receivedPrompts: string[] = [];
      const mgr = new AcpHarnessManager(
        tmpDir,
        [],
        async (prompt) => {
          receivedPrompts.push(prompt);
          return { text: `AGENT_OK:${prompt.length}` };
        },
      );

      const nodes: AcpWorkflowNode[] = [
        {
          id: "start",
          name: "开始",
          kind: "start",
          agent: "dancoder",
          dependsOn: [],
          promptTemplate: "",
          inputSchema: [{ key: "module", label: "模块", type: "text", defaultValue: "auth" }],
        },
        {
          id: "check_cmd",
          name: "命令检查",
          kind: "shell",
          agent: "dancoder",
          dependsOn: ["start"],
          promptTemplate: "",
          shellCommand: "echo hello-typed-{{input.module}}",
        },
        {
          id: "gate",
          name: "退出码判断",
          kind: "condition",
          agent: "dancoder",
          dependsOn: ["check_cmd"],
          promptTemplate: "",
          conditionVariable: "{{node.check_cmd.exit_code}}",
          conditionMode: "equals",
          conditionPattern: "0",
        },
        {
          id: "worker",
          name: "Agent 处理",
          kind: "agent",
          agent: "dancoder",
          dependsOn: ["gate"],
          dependsOnBranches: { gate: "true" },
          contextVariable: "{{node.check_cmd.stdout}}",
          promptTemplate: "目标={{sys.goal}} 模块={{input.module}} 退出码={{node.check_cmd.exit_code}}",
        },
        {
          id: "fallback",
          name: "失败兜底",
          kind: "agent",
          agent: "dancoder",
          dependsOn: ["gate"],
          dependsOnBranches: { gate: "false" },
          promptTemplate: "不应该被执行",
        },
        {
          id: "end",
          name: "交付汇总",
          kind: "end",
          agent: "dancoder",
          dependsOn: ["worker"],
          contextVariable: "{{node.worker.text}}",
          promptTemplate: "{{node.worker.text}}",
          outputFilePath: "out/result.md",
        },
      ];

      const report = await mgr.runPipeline({
        workflowName: "typed-io-test",
        goal: "验证强类型工作流",
        inputs: { module: "billing" },
        nodes,
      });

      expect(report.ok).toBe(true);
      expect(report.inputs).toEqual({ module: "billing" });
      expect(report.finalOutput).toContain("AGENT_OK:");
      expect(report.finalOutput).toContain("[已写入文件: out/result.md]");

      const startRes = report.nodes.find((n) => n.nodeId === "start");
      expect(startRes?.outputs?.goal).toBe("验证强类型工作流");
      expect(startRes?.outputs?.workspace).toBe(tmpDir);

      const shellRes = report.nodes.find((n) => n.nodeId === "check_cmd");
      expect(shellRes?.outputs?.exit_code).toBe(0);
      expect(shellRes?.outputs?.passed).toBe(true);
      expect(String(shellRes?.outputs?.stdout)).toContain("hello-typed-billing");

      const gateRes = report.nodes.find((n) => n.nodeId === "gate");
      expect(gateRes?.branchResult).toBe("true");
      expect(gateRes?.outputs?.matched).toBe(true);

      const fallbackRes = report.nodes.find((n) => n.nodeId === "fallback");
      expect(fallbackRes?.status).toBe("skipped");

      const workerRes = report.nodes.find((n) => n.nodeId === "worker");
      expect(workerRes?.status).toBe("done");
      expect(workerRes?.outputs?.isSuccess).toBe(true);
      expect(workerRes?.renderedInput).toContain("<context>");
      expect(workerRes?.renderedInput).toContain("hello-typed-billing");
      expect(workerRes?.renderedInput).toContain("目标=验证强类型工作流 模块=billing 退出码=0");
      expect(receivedPrompts.length).toBe(1);

      const endRes = report.nodes.find((n) => n.nodeId === "end");
      expect(endRes?.outputFilePath).toBe("out/result.md");
      expect(fs.existsSync(path.join(tmpDir, "out/result.md"))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
