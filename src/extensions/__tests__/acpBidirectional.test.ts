import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { AcpClient, AcpServer } from "../acpProtocol.js";
import {
  AcpHarnessManager,
  parsePipeShorthand,
  validateWorkflowDag,
} from "../acpHarnessManager.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeMockAcpAgentScript(dir: string, agentTag: string): string {
  const scriptPath = path.join(dir, `mock-acp-${agentTag}.mjs`);
  fs.writeFileSync(
    scriptPath,
    `
let buf = "";
let permReqId = 900;
let pendingPerm = null;
function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\\n");
}
process.stdin.on("data", (chunk) => {
  buf += chunk.toString("utf8");
  let nl = buf.indexOf("\\n");
  while (nl !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    nl = buf.indexOf("\\n");
    if (!line) continue;
    const msg = JSON.parse(line);

    if (pendingPerm && msg.id === pendingPerm.id && !msg.method) {
      const outcome = msg.result?.outcome?.optionId || msg.result?.outcome?.outcome || "unknown";
      const { promptId, sessionId, text } = pendingPerm;
      pendingPerm = null;
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking-" + ${JSON.stringify(agentTag)} } } }
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId, update: { sessionUpdate: "tool_call", toolCallId: "tc1", title: "read_file", status: "completed" } }
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "[" + ${JSON.stringify(agentTag)} + "|perm=" + outcome + "] " + text } } }
      });
      send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
      continue;
    }

    if (msg.method === "initialize") {
      send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: ${JSON.stringify(agentTag)}, version: "1.0.0" } } });
    } else if (msg.method === "session/new") {
      send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess_" + ${JSON.stringify(agentTag)} + "_1" } });
    } else if (msg.method === "session/prompt") {
      const text = (msg.params?.prompt || []).map((p) => p.text || "").join("");
      const pid = ++permReqId;
      pendingPerm = { id: pid, promptId: msg.id, sessionId: msg.params.sessionId, text };
      send({
        jsonrpc: "2.0",
        id: pid,
        method: "session/request_permission",
        params: {
          sessionId: msg.params.sessionId,
          toolCall: { title: "edit_file" },
          options: [
            { optionId: "allow_once", name: "Allow", kind: "allow_once" },
            { optionId: "reject_once", name: "Reject", kind: "reject_once" }
          ]
        }
      });
    }
  }
});
`,
    "utf8",
  );
  return scriptPath;
}

describe("Stage 5: Bidirectional ACP Protocol & Multi-Harness DAG Pipeline", () => {
  it("communicates with an external ACP agent over real stdio NDJSON (initialize, session/new, prompt, streaming updates, permission policy)", async () => {
    const dir = makeTempDir("dancoder-acp-client-");
    const mockScript = writeMockAcpAgentScript(dir, "mock-claude");

    const clientAllow = new AcpClient(
      {
        id: "mock-claude",
        name: "Mock Claude ACP",
        command: process.execPath,
        args: [mockScript],
        permissionPolicy: "auto-allow",
      },
      dir,
    );
    const clientDeny = new AcpClient(
      {
        id: "mock-claude-deny",
        name: "Mock Claude Deny",
        command: process.execPath,
        args: [mockScript],
        permissionPolicy: "deny",
      },
      dir,
    );

    try {
      const sid = await clientAllow.createSession(dir);
      expect(sid).toBe("sess_mock-claude_1");
      expect(clientAllow.getAgentInfo().name).toBe("mock-claude");

      const res = await clientAllow.prompt(sid, "Refactor auth module");
      expect(res.stopReason).toBe("end_turn");
      expect(res.text).toBe("[mock-claude|perm=allow_once] Refactor auth module");
      expect(res.thoughts).toBe("thinking-mock-claude");
      expect(res.toolEvents).toEqual([{ toolName: "read_file", status: "completed" }]);

      const sid2 = await clientDeny.createSession(dir);
      const res2 = await clientDeny.prompt(sid2, "Delete file");
      expect(res2.text).toBe("[mock-claude|perm=reject_once] Delete file");
    } finally {
      clientAllow.dispose();
      clientDeny.dispose();
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
      } catch {
        // best-effort on Windows
      }
    }
  }, 15_000);

  it("exposes DanCoder as a standard ACP Server (initialize -> session/new -> session/prompt -> session/update)", async () => {
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();

    const server = new AcpServer(clientToServer, serverToClient, {
      createSession: () => "dc_sess_42",
      runPrompt: async (_sid, promptText, emitUpdate) => {
        emitUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Echo: ${promptText}` } });
        return { stopReason: "end_turn" };
      },
    });
    server.start();

    const received: Array<Record<string, unknown>> = [];
    let buf = "";
    serverToClient.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        nl = buf.indexOf("\n");
        if (line) received.push(JSON.parse(line) as Record<string, unknown>);
      }
    });

    const waitForCount = async (n: number) => {
      for (let i = 0; i < 40 && received.length < n; i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
    };

    clientToServer.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } }) + "\n");
    clientToServer.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: process.cwd() } }) + "\n");
    clientToServer.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "session/prompt",
        params: { sessionId: "dc_sess_42", prompt: [{ type: "text", text: "Hello ACP" }] },
      }) + "\n",
    );

    await waitForCount(4);
    server.dispose();

    expect(received.find((m) => m.id === 1)).toMatchObject({ id: 1, result: { protocolVersion: 1, agentInfo: { name: "dancoder" } } });
    expect(received.find((m) => m.id === 2)).toMatchObject({ id: 2, result: { sessionId: "dc_sess_42" } });
    expect(received.find((m) => m.method === "session/update")).toMatchObject({
      method: "session/update",
      params: {
        sessionId: "dc_sess_42",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Echo: Hello ACP" } },
      },
    });
    expect(received.find((m) => m.id === 3)).toMatchObject({ id: 3, result: { stopReason: "end_turn" } });
  });

  it("executes multi-harness DAG node workflows with parallel waves, upstream template substitution, cycle validation, and persistence", async () => {
    const dir = makeTempDir("dancoder-acp-dag-");
    const geminiScript = writeMockAcpAgentScript(dir, "gemini");
    const claudeScript = writeMockAcpAgentScript(dir, "claude");

    // 1. Validate cycle detection & shorthand parser
    expect(
      validateWorkflowDag([
        { id: "a", name: "A", agent: "dancoder", promptTemplate: "x", dependsOn: ["b"] },
        { id: "b", name: "B", agent: "dancoder", promptTemplate: "y", dependsOn: ["a"] },
      ]).ok,
    ).toBe(false);
    expect(parsePipeShorthand("gemini -> claude-code -> codex :: 实现限流")).toEqual({
      agents: ["gemini", "claude-code", "codex"],
      goal: "实现限流",
    });

    const mgr = new AcpHarnessManager(
      dir,
      [
        { id: "gemini", name: "Mock Gemini", command: process.execPath, args: [geminiScript] },
        { id: "claude-code", name: "Mock Claude", command: process.execPath, args: [claudeScript] },
      ],
      async (prompt) => ({ text: `[dancoder-local] ${prompt}` }),
    );

    try {
      // Save custom DAG workflow and reload
      const saved = mgr.saveWorkflow({
        id: "diamond-dev",
        name: "菱形多 Harness 协同",
        nodes: [
          { id: "design", name: "架构设计", agent: "gemini", promptTemplate: "DESIGN:{{goal}}" },
          { id: "impl", name: "编码实现", agent: "claude-code", dependsOn: ["design"], promptTemplate: "IMPL({{node.design.output}})" },
          { id: "tests", name: "并行测试设计", agent: "dancoder", dependsOn: ["design"], promptTemplate: "TEST({{prev_output}})" },
          {
            id: "merge",
            name: "最终验收",
            agent: "dancoder",
            dependsOn: ["impl", "tests"],
            promptTemplate: "MERGE[{{node.impl.output}} + {{node.tests.output}}]",
          },
        ],
      });
      expect(saved.ok).toBe(true);
      expect(mgr.listWorkflows().some((w) => w.id === "diamond-dev")).toBe(true);

      // Run the diamond DAG workflow and verify real-time onProgress event stream
      const wf = mgr.listWorkflows().find((w) => w.id === "diamond-dev")!;
      const progressTypes: string[] = [];
      const report = await mgr.runPipeline({
        workflowName: wf.name,
        goal: "RateLimiter",
        nodes: wf.nodes,
        onProgress: (ev) => progressTypes.push(ev.type),
      });

      expect(report.ok).toBe(true);
      expect(progressTypes[0]).toBe("pipeline_start");
      expect(progressTypes[progressTypes.length - 1]).toBe("pipeline_done");
      expect(progressTypes.filter((t) => t === "node_start")).toHaveLength(4);
      expect(progressTypes.filter((t) => t === "node_done")).toHaveLength(4);
      expect(report.nodes).toHaveLength(4);
      expect(report.nodes.every((n) => n.status === "done")).toBe(true);

      const mergeNode = report.nodes.find((n) => n.nodeId === "merge")!;
      expect(mergeNode.output).toContain("DESIGN:RateLimiter");
      expect(mergeNode.output).toContain("claude|perm=allow_once");
      expect(mergeNode.output).toContain("TEST([gemini|perm=allow_once] DESIGN:RateLimiter)");

      // Run trace persisted
      expect(fs.existsSync(path.join(dir, ".dancoder", "acp-runs", `${report.runId}.json`))).toBe(true);

      // AI natural-language workflow generation (with unknown agent fallback to dancoder)
      const mockGenProvider = {
        name: "mock-gen",
        async *stream() {
          yield {
            type: "text_delta" as const,
            delta: JSON.stringify({
              id: "ai-fullstack",
              name: "全栈协同开发",
              description: "先设计再前后端并行最后审查",
              nodes: [
                { id: "design", name: "方案设计", agent: "gemini", dependsOn: [], promptTemplate: "{{goal}}" },
                { id: "be", name: "后端实现", agent: "claude-code", dependsOn: ["design"], promptTemplate: "{{prev_output}}" },
                { id: "fe", name: "前端实现", agent: "unknown-harness", dependsOn: ["design"], promptTemplate: "{{prev_output}}" },
                { id: "rev", name: "审查", agent: "codex", dependsOn: ["be", "fe"], promptTemplate: "{{prev_output}}" },
              ],
            }),
          };
          yield { type: "done" as const, finishReason: "stop" };
        },
      };
      const genRes = await mgr.generateWorkflowFromDescription("设计后前后端并行最后审查", mockGenProvider, "mock");
      expect(genRes.ok).toBe(true);
      expect(genRes.workflow?.nodes).toHaveLength(4);
      expect(genRes.workflow?.nodes.find((n) => n.id === "fe")?.agent).toBe("dancoder");

      // Delete custom workflow (and refuse built-in deletion)
      expect(mgr.deleteWorkflow("diamond-dev").ok).toBe(true);
      expect(mgr.deleteWorkflow("design-code-review").ok).toBe(false);
    } finally {
      mgr.dispose();
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
      } catch {
        // best-effort on Windows
      }
    }
  }, 15_000);

  it("supports shell, condition, human approval gate, automatic retries, and single-node testNode", async () => {
    const dir = makeTempDir("acp-rich");
    let flakyAttempts = 0;
    const mgr = new AcpHarnessManager(dir, [], async (prompt) => {
      if (prompt.includes("FLAKY")) {
        flakyAttempts += 1;
        if (flakyAttempts === 1) throw new Error("transient network glitch");
        return { text: "ALL_TESTS_PASSED" };
      }
      return { text: `DONE:${prompt}` };
    });

    try {
      const report = await mgr.runPipeline({
        workflowName: "rich-nodes",
        goal: "FLAKY",
        nodes: [
          {
            id: "sh",
            name: "Shell Check",
            kind: "shell",
            agent: "dancoder",
            promptTemplate: "",
            shellCommand: "echo SHELL_OK",
          },
          {
            id: "cond",
            name: "Gate Check",
            kind: "condition",
            agent: "dancoder",
            dependsOn: ["sh"],
            promptTemplate: "",
            conditionMode: "contains",
            conditionPattern: "SHELL_OK",
          },
          {
            id: "appr",
            name: "Human Gate",
            kind: "approval",
            agent: "dancoder",
            dependsOn: ["cond"],
            promptTemplate: "",
            approvalPrompt: "请确认继续",
          },
          {
            id: "ag",
            name: "Flaky Agent",
            kind: "agent",
            agent: "dancoder",
            permissionMode: "readonly",
            retries: 1,
            dependsOn: ["appr"],
            promptTemplate: "{{goal}} :: {{prev_output}}",
          },
        ],
        onProgress: (ev) => {
          if (ev.type === "node_waiting_approval") {
            setTimeout(() => {
              mgr.resolveApproval(ev.runId, ev.nodeId, true, "LGTM");
            }, 20);
          }
        },
      });

      expect(report.ok).toBe(true);
      expect(flakyAttempts).toBe(2);
      expect(report.nodes.find((n) => n.nodeId === "sh")?.output).toContain("SHELL_OK");
      expect(report.nodes.find((n) => n.nodeId === "appr")?.output).toContain("LGTM");
      expect(report.nodes.find((n) => n.nodeId === "ag")?.output).toBe("ALL_TESTS_PASSED");

      // Single-node isolated testNode
      const single = await mgr.testNode({
        node: {
          id: "cond_test",
          name: "Regex Gate",
          kind: "condition",
          agent: "dancoder",
          dependsOn: ["prev"],
          promptTemplate: "",
          conditionMode: "regex",
          conditionPattern: "passed\\s+\\d+",
        },
        goal: "check",
        mockUpstream: "Summary: passed 42 tests",
      });
      expect(single.status).toBe("done");
    } finally {
      mgr.dispose();
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
      } catch {
        // best-effort
      }
    }
  }, 15_000);

  it("executes V2.1 control flows: Start structured inputs, self-healing Loop, true IF/ELSE dual routing, Merge, and End file output", async () => {
    const dir = makeTempDir("acp-v21");
    let loopCalls = 0;
    const mgr = new AcpHarnessManager(dir, [], async (prompt) => {
      if (prompt.includes("SELF_HEAL")) {
        loopCalls += 1;
        // Pass on round 2
        return { text: loopCalls >= 2 ? "FIXED_OK" : "FIRST_TRY_BROKEN" };
      }
      return { text: `OUT:${prompt.slice(0, 60)}` };
    });

    try {
      const progressMsgs: string[] = [];
      const report = await mgr.runPipeline({
        workflowName: "v21-e2e",
        goal: "SELF_HEAL",
        inputs: { module: "auth" },
        nodes: [
          {
            id: "start",
            name: "Start",
            kind: "start",
            agent: "dancoder",
            promptTemplate: "",
            inputSchema: [{ key: "module", label: "Module", type: "text", defaultValue: "core" }],
          },
          {
            id: "heal",
            name: "Self-Heal Loop",
            kind: "loop",
            agent: "dancoder",
            dependsOn: ["start"],
            loopMaxIterations: 3,
            loopStopPattern: "FIXED_OK",
            promptTemplate: "SELF_HEAL module={{input.module}} iter={{loop.iteration}} err={{loop.last_error}}",
          },
          {
            id: "branch",
            name: "IF/ELSE",
            kind: "condition",
            agent: "dancoder",
            dependsOn: ["heal"],
            promptTemplate: "",
            conditionMode: "contains",
            conditionPattern: "FIXED_OK",
          },
          {
            id: "ok_branch",
            name: "True Path",
            kind: "agent",
            agent: "dancoder",
            dependsOn: ["branch"],
            dependsOnBranches: { branch: "true" },
            promptTemplate: "TRUE_PATH:{{input.module}}",
          },
          {
            id: "fail_branch",
            name: "False Path",
            kind: "agent",
            agent: "dancoder",
            dependsOn: ["branch"],
            dependsOnBranches: { branch: "false" },
            promptTemplate: "FALSE_PATH",
          },
          {
            id: "merge",
            name: "Merge",
            kind: "merge",
            agent: "dancoder",
            dependsOn: ["ok_branch", "fail_branch"],
            mergeStrategy: "concat",
            promptTemplate: "",
          },
          {
            id: "end",
            name: "End Write",
            kind: "end",
            agent: "dancoder",
            dependsOn: ["merge"],
            outputFilePath: "reports/out.md",
            promptTemplate: "# Report\n{{node.merge.output}}",
          },
        ],
        onProgress: (ev) => {
          if (ev.type === "node_progress") progressMsgs.push(ev.message);
        },
      });

      expect(report.ok).toBe(true);
      expect(loopCalls).toBe(2);
      expect(progressMsgs.length).toBeGreaterThanOrEqual(2);
      expect(report.nodes.find((n) => n.nodeId === "branch")?.branchResult).toBe("true");
      expect(report.nodes.find((n) => n.nodeId === "ok_branch")?.status).toBe("done");
      expect(report.nodes.find((n) => n.nodeId === "fail_branch")?.status).toBe("skipped");
      expect(report.nodes.find((n) => n.nodeId === "merge")?.status).toBe("done");
      expect(report.nodes.find((n) => n.nodeId === "end")?.status).toBe("done");

      const written = fs.readFileSync(path.join(dir, "reports", "out.md"), "utf8");
      expect(written).toContain("TRUE_PATH:auth");
    } finally {
      mgr.dispose();
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
      } catch {
        // best-effort
      }
    }
  }, 15_000);

  it("supports V2.2 pinnedOutputs resume, run history listing, deterministic tool/review nodes, and batch Iteration", async () => {
    const dir = makeTempDir("acp-v22");
    let step1Calls = 0;
    const mgr = new AcpHarnessManager(
      dir,
      [],
      async (prompt) => {
        if (prompt.includes("STEP1")) {
          step1Calls += 1;
          return { text: "a.ts\nb.ts\nc.ts" };
        }
        return { text: `PROCESSED(${prompt.trim()})` };
      },
      {
        runTool: async (name, args) => ({ ok: true, output: `TOOL:${name}:${JSON.stringify(args)}` }),
        runReview: async (opts) => ({ ok: true, markdown: `REVIEW_OK(staged=${Boolean(opts.staged)})` }),
      },
    );

    try {
      const report = await mgr.runPipeline({
        workflowName: "v22-e2e",
        goal: "audit",
        pinnedOutputs: { step1: "file1.ts\nfile2.ts" },
        nodes: [
          { id: "step1", name: "Pinned Source", kind: "agent", agent: "dancoder", promptTemplate: "STEP1" },
          {
            id: "iter",
            name: "Batch Map",
            kind: "iteration",
            agent: "dancoder",
            dependsOn: ["step1"],
            iterationSplit: "lines",
            iterationConcurrency: 2,
            promptTemplate: "ITEM={{iter.item}}#{{iter.index}}",
          },
          {
            id: "t1",
            name: "MCP Tool",
            kind: "tool",
            agent: "dancoder",
            dependsOn: ["iter"],
            promptTemplate: "",
            toolName: "codebase_search",
            toolArgsJson: '{"query":"{{goal}}"}',
          },
          {
            id: "rev",
            name: "Adversarial Review",
            kind: "review",
            agent: "dancoder",
            dependsOn: ["t1"],
            promptTemplate: "",
            reviewStaged: true,
          },
        ],
      });

      expect(report.ok).toBe(true);
      // step1 was pinned, so localRunner must NOT have been called for STEP1
      expect(step1Calls).toBe(0);
      expect(report.nodes.find((n) => n.nodeId === "step1")?.pinned).toBe(true);
      expect(report.nodes.find((n) => n.nodeId === "iter")?.iterations).toBe(2);
      expect(report.nodes.find((n) => n.nodeId === "iter")?.output).toContain("ITEM=file1.ts#1");
      expect(report.nodes.find((n) => n.nodeId === "iter")?.output).toContain("ITEM=file2.ts#2");
      expect(report.nodes.find((n) => n.nodeId === "t1")?.output).toContain('TOOL:codebase_search:{"query":"audit"}');
      expect(report.nodes.find((n) => n.nodeId === "rev")?.output).toContain("REVIEW_OK(staged=true)");

      const history = mgr.listRunHistory(10);
      expect(history.length).toBeGreaterThanOrEqual(1);
      expect(history[0]?.runId).toBe(report.runId);

      // Sub-workflow invocation
      mgr.saveWorkflow({
        id: "mini-sub",
        name: "Mini Sub",
        nodes: [{ id: "s1", name: "Sub Step", kind: "agent", agent: "dancoder", promptTemplate: "SUB:{{goal}}" }],
      });
      const parentReport = await mgr.runPipeline({
        workflowName: "parent-wf",
        goal: "HELLO_SUB",
        nodes: [
          {
            id: "call_sub",
            name: "Invoke Sub",
            kind: "subworkflow",
            agent: "dancoder",
            subWorkflowId: "mini-sub",
            promptTemplate: "{{goal}}",
          },
        ],
      });
      expect(parentReport.ok).toBe(true);
      expect(parentReport.nodes[0]?.output).toContain("SUB:HELLO_SUB");
    } finally {
      mgr.dispose();
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
      } catch {
        // best-effort
      }
    }
  }, 15_000);
});
