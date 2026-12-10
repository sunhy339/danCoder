import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AcpHarnessManager,
  budgetTextValue,
  buildExternalAcpByokEnv,
  classifyWorkflowError,
  extractWorkspaceImages,
  validateWorkflowDag,
  type AcpWorkflowNode,
} from "../acpHarnessManager.js";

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

  it("executes image_gen node and passes image_path & markdown to downstream nodes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-acp-img-"));
    try {
      const toolCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
      const mgr = new AcpHarnessManager(
        tmpDir,
        [],
        async (prompt) => ({ text: `DOWNSTREAM_USED:${prompt}` }),
        {
          runTool: async (name, args) => {
            toolCalls.push({ name, args });
            return {
              ok: true,
              output: `Image generated and saved to \`assets/hero.png\`\n\n![hero](assets/hero.png)`,
            };
          },
        },
      );

      const report = await mgr.runPipeline({
        workflowName: "img-flow-test",
        goal: "a glowing cyberpunk cat",
        nodes: [
          { id: "start", name: "开始", kind: "start", agent: "dancoder", dependsOn: [], promptTemplate: "" },
          {
            id: "gen_img",
            name: "图片生成",
            kind: "image_gen",
            agent: "dancoder",
            dependsOn: ["start"],
            imageSize: "1536x1024",
            imageOutputPath: "assets/hero.png",
            promptTemplate: "Draw {{goal}}",
          },
          {
            id: "use_img",
            name: "下游使用图片",
            kind: "agent",
            agent: "dancoder",
            permissionMode: "chat",
            dependsOn: ["gen_img"],
            promptTemplate: "PATH={{node.gen_img.image_path}} MD={{node.gen_img.markdown}}",
          },
          {
            id: "end",
            name: "交付",
            kind: "end",
            agent: "dancoder",
            dependsOn: ["use_img"],
            promptTemplate: "{{node.use_img.text}}",
          },
        ],
      });

      expect(report.ok).toBe(true);
      expect(toolCalls).toEqual([
        {
          name: "generate_image",
          args: { prompt: "Draw a glowing cyberpunk cat", size: "1536x1024", output_path: "assets/hero.png" },
        },
      ]);
      const imgRes = report.nodes.find((n) => n.nodeId === "gen_img");
      expect(imgRes?.outputs?.image_path).toBe("assets/hero.png");
      expect(imgRes?.outputs?.markdown).toBe("![hero](assets/hero.png)");
      expect(imgRes?.outputs?.changed_files).toEqual(["assets/hero.png"]);

      const useRes = report.nodes.find((n) => n.nodeId === "use_img");
      expect(useRes?.output).toContain("PATH=assets/hero.png");
      expect(useRes?.output).toContain("MD=![hero](assets/hero.png)");

      // Resume with pinned image_gen output (plain pinnedOutputs fallback auto-parses image_path & markdown)
      const resumed = await mgr.runPipeline({
        goal: "续跑复用生图节点",
        pinnedOutputs: {
          gen_img: "Image generated successfully.\n![hero](assets/hero.png)",
        },
        nodes: [
          {
            id: "gen_img",
            name: "生成英雄海报",
            kind: "image_gen",
            agent: "dancoder",
            dependsOn: [],
            promptTemplate: "Draw a glowing cyberpunk cat",
          },
          {
            id: "end",
            name: "交付",
            kind: "end",
            agent: "dancoder",
            dependsOn: ["gen_img"],
            promptTemplate: "PATH={{node.gen_img.image_path}} | MD={{node.gen_img.markdown}}",
          },
        ],
      });
      expect(resumed.ok).toBe(true);
      expect(resumed.finalOutput).toBe("PATH=assets/hero.png | MD=![hero](assets/hero.png)");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("classifies errors, skips non-retryable retries, degrades to fallbackAgent, budgets huge context, and serializes same-cwd writes", async () => {
    expect(classifyWorkflowError("Authentication required").retryable).toBe(false);
    expect(classifyWorkflowError("Authentication required").category).toBe("auth");
    expect(classifyWorkflowError("429 Too Many Requests").retryable).toBe(true);
    expect(classifyWorkflowError("429 Too Many Requests").category).toBe("rate_limit");

    const clipped = budgetTextValue("A".repeat(1000) + "B".repeat(1000), 200);
    expect(clipped).toContain("上下文预算保护");
    expect(clipped.startsWith("A")).toBe(true);
    expect(clipped.endsWith("B")).toBe(true);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-resilience-"));
    try {
      let concurrentWrites = 0;
      let maxConcurrentWrites = 0;

      const mgr = new AcpHarnessManager(tmpDir, undefined, async (prompt) => {
        if (prompt.includes("WRITE_TASK_")) {
          concurrentWrites += 1;
          maxConcurrentWrites = Math.max(maxConcurrentWrites, concurrentWrites);
          await new Promise((r) => setTimeout(r, 35));
          concurrentWrites -= 1;
          return { text: `DONE:${prompt.includes("WRITE_TASK_1") ? "1" : "2"}` };
        }
        if (prompt.includes("HUGE_CONSUMER")) {
          return { text: `LEN=${prompt.length}|HAS_GUARD=${prompt.includes("上下文预算保护")}` };
        }
        return { text: `FALLBACK_OK|CHAT=${prompt.includes("前期决策：用SQLite")}` };
      });

      // Pre-flight check rejects nonexistent cwd and unknown agent without fallback
      const pfBad = mgr.preflightCheckPipeline([
        { id: "a", name: "坏目录", kind: "agent", agent: "dancoder", cwd: "no_such_dir_xyz", promptTemplate: "{{goal}}" },
        { id: "b", name: "未知底座", kind: "agent", agent: "no_such_agent", promptTemplate: "{{goal}}" },
      ]);
      expect(pfBad.ok).toBe(false);
      expect(pfBad.errors.length).toBe(2);

      // Stub external runAgent failure for primary "claude-code" -> should NOT retry auth error and should fallback to dancoder!
      let primaryAttempts = 0;
      const origRunAgent = mgr.runAgent.bind(mgr);
      mgr.runAgent = async (agentId, prompt, opts) => {
        if (agentId === "claude-code") {
          primaryAttempts += 1;
          throw new Error("Authentication required");
        }
        return origRunAgent(agentId, prompt, opts);
      };

      const report = await mgr.runPipeline({
        workflowId: "resilience-test",
        workflowName: "健壮性测试",
        goal: "验证降级、预算、并发写串行与会话摘要",
        chatSummary: "前期决策：用SQLite",
        skipPreflight: true,
        nodes: [
          {
            id: "primary_with_fb",
            name: "自动降级节点",
            kind: "agent",
            agent: "claude-code",
            fallbackAgent: "dancoder",
            permissionMode: "chat",
            retries: 2,
            dependsOn: [],
            promptTemplate: "摘要={{sys.chat_summary}}",
          },
          {
            id: "w1",
            name: "并发写1",
            kind: "agent",
            agent: "dancoder",
            permissionMode: "workspace-write",
            dependsOn: ["primary_with_fb"],
            promptTemplate: "WRITE_TASK_1",
          },
          {
            id: "w2",
            name: "并发写2",
            kind: "agent",
            agent: "dancoder",
            permissionMode: "workspace-write",
            dependsOn: ["primary_with_fb"],
            promptTemplate: "WRITE_TASK_2",
          },
          {
            id: "huge_consumer",
            name: "大上下文消费",
            kind: "agent",
            agent: "dancoder",
            permissionMode: "chat",
            dependsOn: ["w1", "w2"],
            promptTemplate: "HUGE_CONSUMER {{input.huge}}",
          },
        ],
        inputs: {
          huge: "X".repeat(45_000),
        },
      });

      expect(report.ok).toBe(true);
      // Auth error must NOT waste retries (only 1 primary attempt before falling back!)
      expect(primaryAttempts).toBe(1);
      const fbNode = report.nodes.find((n) => n.nodeId === "primary_with_fb");
      expect(fbNode?.status).toBe("done");
      expect(fbNode?.agent).toBe("claude-code→dancoder");
      expect(fbNode?.outputs?.fallback_used).toBe(true);
      expect(fbNode?.output).toContain("FALLBACK_OK|CHAT=true");

      // Same-cwd parallel write nodes must be serialized (maxConcurrentWrites === 1)
      expect(maxConcurrentWrites).toBe(1);

      // Huge rendered prompt must be protected by context budget guard
      const hugeNode = report.nodes.find((n) => n.nodeId === "huge_consumer");
      expect(hugeNode?.output).toContain("HAS_GUARD=true");
      expect(report.workflowId).toBe("resilience-test");
      expect(report.inProgress).toBe(false);

      // Uploaded files (both Start type="file" input & runPipeline files[]) merge cleanly into {{sys.files}}
      const fileReport = await mgr.runPipeline({
        goal: "分析上传文件 @README.md",
        files: [".dancoder/uploads/external_spec.pdf"],
        inputs: { ref_doc: ".dancoder/uploads/design_notes.md" },
        nodes: [
          {
            id: "start",
            name: "输入",
            kind: "start",
            agent: "dancoder",
            dependsOn: [],
            promptTemplate: "",
            inputSchema: [{ key: "ref_doc", label: "参考文档", type: "file" }],
          },
          {
            id: "end",
            name: "输出",
            kind: "end",
            agent: "dancoder",
            dependsOn: ["start"],
            promptTemplate: "FILES={{sys.files}} | REF={{input.ref_doc}}",
          },
        ],
      });
      expect(fileReport.ok).toBe(true);
      expect(fileReport.finalOutput).toContain(".dancoder/uploads/external_spec.pdf");
      expect(fileReport.finalOutput).toContain(".dancoder/uploads/design_notes.md");
      expect(fileReport.finalOutput).toContain("README.md");
      expect(fileReport.finalOutput).toContain("REF=.dancoder/uploads/design_notes.md");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("supports M1 image Vision pass-through, M2 bounded cross-node loopback, and M3 HTTP webhook node with SSRF guard", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-m123-"));
    let server: http.Server | null = null;
    try {
      // M1: Create a tiny valid 1x1 PNG in workspace
      const imgDir = path.join(tmpDir, "assets");
      fs.mkdirSync(imgDir, { recursive: true });
      const pngBytes = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
        "base64",
      );
      fs.writeFileSync(path.join(imgDir, "ui_mock.png"), pngBytes);
      fs.writeFileSync(path.join(imgDir, "系统 架构图.png"), pngBytes);

      const ext = extractWorkspaceImages(["请参考 assets/ui_mock.png 和 ../escape.png", "assets/系统 架构图.png"], tmpDir);
      expect(ext.images.length).toBe(2);
      expect(ext.images[0]?.path).toBe("assets/ui_mock.png");
      expect(ext.images[1]?.path).toBe("assets/系统 架构图.png");
      expect(ext.images[0]?.mimeType).toBe("image/png");
      expect(ext.images[0]?.dataUrl.startsWith("data:image/png;base64,")).toBe(true);

      // M2: validateWorkflowDag rejects non-ancestor loopback targets
      const badLoop = validateWorkflowDag([
        { id: "a", name: "A", kind: "agent", agent: "dancoder", dependsOn: [], promptTemplate: "" },
        { id: "c", name: "C", kind: "condition", agent: "dancoder", dependsOn: ["a"], loopbackTargetNodeId: "b", promptTemplate: "" },
        { id: "b", name: "B", kind: "agent", agent: "dancoder", dependsOn: ["c"], promptTemplate: "" },
      ]);
      expect(badLoop.ok).toBe(false);

      // M3: Spin up local HTTP webhook server to test both SSRF block and httpAllowLocal success
      let lastWebhookBody = "";
      server = http.createServer((req, res) => {
        let data = "";
        req.on("data", (chunk) => {
          data += chunk;
        });
        req.on("end", () => {
          lastWebhookBody = data;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ received: true, len: data.length }));
        });
      });
      await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
      const addr = server.address() as { port: number };
      const webhookUrl = `http://127.0.0.1:${addr.port}/hook`;

      let designRuns = 0;
      let devRuns = 0;
      let receivedVisionCount = 0;
      let sawLoopFeedback = false;

      const mgr = new AcpHarnessManager(tmpDir, undefined, async (prompt, _sig, opts) => {
        if (prompt.includes("STAGE_DESIGN")) {
          designRuns += 1;
          receivedVisionCount = opts?.images?.length ?? 0;
          return { text: "SPEC_READY" };
        }
        if (prompt.includes("STAGE_DEV")) {
          devRuns += 1;
          if (prompt.includes("P0: 缺少错误码")) sawLoopFeedback = true;
          return { text: devRuns === 1 ? "DEV_V1" : "DEV_V2_FIXED" };
        }
        if (prompt.includes("STAGE_REVIEW")) {
          return { text: prompt.includes("DEV_V2_FIXED") ? "VERDICT: PASS\n全部通过" : "VERDICT: REJECT\nP0: 缺少错误码" };
        }
        return { text: "OK" };
      });

      // SSRF guard must block 127.0.0.1 when httpAllowLocal is false
      const ssrfRep = await mgr.runPipeline({
        goal: "SSRF 测试",
        nodes: [
          { id: "h", name: "HTTP", kind: "http", agent: "dancoder", httpMethod: "POST", httpUrl: webhookUrl, promptTemplate: "{}" },
        ],
      });
      expect(ssrfRep.ok).toBe(false);
      expect(ssrfRep.nodes[0]?.error).toContain("拦截内网/本机地址");

      // Full M1 + M2 + M3 integrated pipeline!
      const report = await mgr.runPipeline({
        goal: "按设计稿实现功能",
        files: ["assets/ui_mock.png"],
        nodes: [
          {
            id: "design",
            name: "看图设计",
            kind: "agent",
            agent: "dancoder",
            permissionMode: "chat",
            visionEnabled: true,
            dependsOn: [],
            promptTemplate: "STAGE_DESIGN {{sys.files}}",
          },
          {
            id: "dev",
            name: "开发",
            kind: "agent",
            agent: "dancoder",
            permissionMode: "chat",
            dependsOn: ["design"],
            promptTemplate: "STAGE_DEV round={{loop.iteration}} fb={{loop.last_error}}",
          },
          {
            id: "review",
            name: "验收",
            kind: "agent",
            agent: "dancoder",
            permissionMode: "chat",
            dependsOn: ["dev"],
            promptTemplate: "STAGE_REVIEW {{node.dev.text}}",
          },
          {
            id: "gate",
            name: "验收门控",
            kind: "condition",
            agent: "dancoder",
            conditionVariable: "{{node.review.text}}",
            conditionMode: "regex",
            conditionPattern: "VERDICT:\\s*PASS",
            loopbackTargetNodeId: "dev",
            loopbackBranch: "false",
            loopbackMaxRounds: 2,
            dependsOn: ["review"],
            promptTemplate: "",
          },
          {
            id: "notify",
            name: "Webhook 通知",
            kind: "http",
            agent: "dancoder",
            httpMethod: "POST",
            httpUrl: webhookUrl,
            httpAllowLocal: true,
            httpBodyTemplate: '{"summary":"{{node.dev.text}}"}',
            dependsOn: ["gate"],
            dependsOnBranches: { gate: "true" },
            promptTemplate: "",
          },
        ],
      });

      expect(report.ok).toBe(true);
      // M1: design node received 1 vision image even in pure chat mode
      expect(receivedVisionCount).toBe(1);
      // M2: design ran ONCE (cached across loopback!), dev ran TWICE, round 2 saw round 1's review feedback!
      expect(designRuns).toBe(1);
      expect(devRuns).toBe(2);
      expect(sawLoopFeedback).toBe(true);
      // M3: HTTP webhook fired after PASS with final dev output
      const notifyNode = report.nodes.find((n) => n.nodeId === "notify");
      expect(notifyNode?.status).toBe("done");
      expect(notifyNode?.outputs?.status_code).toBe(200);
      expect(lastWebhookBody).toBe('{"summary":"DEV_V2_FIXED"}');

      // BYOK env injection maps selected model/provider cleanly per external ACP harness
      const ccEnv = buildExternalAcpByokEnv("claude-code", {
        apiKey: "sk-test-cc",
        baseUrl: "https://relay.example.com/v1/",
        model: "claude-sonnet-4-5",
      });
      expect(ccEnv.ANTHROPIC_API_KEY).toBe("sk-test-cc");
      expect(ccEnv.ANTHROPIC_BASE_URL).toBe("https://relay.example.com");
      expect(ccEnv.ANTHROPIC_MODEL).toBe("claude-sonnet-4-5");
      expect(ccEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("claude-sonnet-4-5");
      expect(ccEnv.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe("claude-sonnet-4-5");
      expect(ccEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe("claude-sonnet-4-5");
      expect(ccEnv.ANTHROPIC_SMALL_FAST_MODEL).toBe("claude-sonnet-4-5");

      const codexEnv = buildExternalAcpByokEnv("codex", {
        apiKey: "sk-test-cx",
        baseUrl: "https://relay.example.com/v1/",
        model: "gpt-5-codex",
      });
      expect(codexEnv.OPENAI_API_KEY).toBe("sk-test-cx");
      expect(codexEnv.OPENAI_BASE_URL).toBe("https://relay.example.com/v1");
      expect(codexEnv.CODEX_MODEL).toBe("gpt-5-codex");

      const gemEnv = buildExternalAcpByokEnv("gemini", {
        apiKey: "sk-test-gm",
        baseUrl: "https://relay.example.com/gemini",
        model: "gemini-2.5-pro",
      });
      expect(gemEnv.GEMINI_API_KEY).toBe("sk-test-gm");
      expect(gemEnv.GOOGLE_GEMINI_BASE_URL).toBe("https://relay.example.com/gemini");
      expect(gemEnv.GEMINI_MODEL).toBe("gemini-2.5-pro");
    } finally {
      if (server) server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
