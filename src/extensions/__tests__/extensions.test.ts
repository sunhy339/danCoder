import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SkillLoader } from "../skillLoader.js";
import { MemoryStore } from "../memoryStore.js";
import { McpClientManager } from "../mcpClient.js";
import { PlanTracker } from "../planTracker.js";
import { CheckpointManager } from "../checkpointManager.js";
import { SubagentRunner } from "../subagentRunner.js";
import { PluginLoader } from "../pluginLoader.js";
import { DiagnosticsEngine } from "../lspDiagnostics.js";
import { BackgroundTaskManager } from "../backgroundTaskManager.js";
import { RepoMapEngine } from "../repoMap.js";
import { PersistentLspManager, StdioLspClient } from "../persistentLsp.js";
import { createWebTools, isBlockedWebFetchUrl } from "../../tools/webTools.js";
import { BrowserController, validateBrowserNavigationUrl } from "../../tools/browserController.js";
import { ToolPipeline } from "../../tools/toolPipeline.js";
import { runHeadless } from "../../ui/headlessRunner.js";
import { runWatchLoop } from "../../ui/watchRunner.js";
import { AgentController } from "../../input/agentController.js";
import { startDesktopBridgeServer } from "../../desktop/bridgeServer.js";
import { AnthropicNativeProvider } from "../../core/anthropicProvider.js";
import { estimateUsageCostUsd } from "../../core/costEstimator.js";
import { createDeterministicEvalMockProvider, runEvalSuite } from "../../eval/evalRunner.js";
import { SessionStore } from "../../core/sessionStore.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { HookEngine } from "../../tools/hookEngine.js";
import { PermissionGate } from "../../tools/permissionGate.js";
import { LocalGuardedSandbox } from "../../tools/sandbox.js";
import type { DanCoderConfig, LLMProvider, LLMRequestPayload, StreamChunk } from "../../contracts/types.js";

describe("extensions: skill_loader, memory_store, mcp_client", () => {
  it("discovers SKILL.md frontmatter and loads skill body on demand", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-skill-"));
    const skillDir = path.join(tmp, ".dancoder", "skills", "code-review");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      "---\nname: code-review\ndescription: Review diffs carefully\n---\n\n# Steps\n1. Check types.\n",
      "utf8",
    );

    const loader = new SkillLoader(tmp);
    const skill = loader.getSkill("code-review");
    expect(skill).toBeDefined();
    expect(skill?.description).toBe("Review diffs carefully");
    expect(loader.buildPromptSection()).toContain("code-review");

    const tool = loader.createTool();
    const res = await tool.execute(
      { name: "code-review" },
      { workspaceRoot: tmp, sessionId: "s1", sandbox: new LocalGuardedSandbox() },
    );
    expect(res.isError).toBeFalsy();
    expect(res.output).toContain("# Steps");
  });

  it("persists cross-session memory topics and maintains MEMORY.md index", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-mem-"));
    const mem = new MemoryStore(tmp);
    const [readTool, writeTool] = mem.createTools();
    const ctx = { workspaceRoot: tmp, sessionId: "s1", sandbox: new LocalGuardedSandbox() };

    await writeTool.execute(
      {
        topic: "user_prefs",
        summary: "Prefers TypeScript strict mode and concise Chinese replies",
        content: "- Always use TypeScript strict mode\n- Reply concisely in Chinese",
      },
      ctx,
    );

    expect(mem.buildPromptSection()).toContain("user_prefs");
    const indexRes = await readTool.execute({}, ctx);
    expect(indexRes.output).toContain("Prefers TypeScript strict mode");

    const topicRes = await readTool.execute({ topic: "user_prefs" }, ctx);
    expect(topicRes.output).toContain("Reply concisely in Chinese");
  });

  it("connects to a real stdio MCP server, discovers tools, and executes tools/call", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-mcp-"));
    const serverScript = path.join(tmp, "mock_mcp.mjs");
    fs.writeFileSync(
      serverScript,
      `
      import readline from "node:readline";
      const rl = readline.createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const req = JSON.parse(line);
        if (req.method === "initialize") {
          process.stdout.write(JSON.stringify({
            jsonrpc: "2.0",
            id: req.id,
            result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "mock", version: "1.0" } }
          }) + "\\n");
        } else if (req.method === "tools/list") {
          process.stdout.write(JSON.stringify({
            jsonrpc: "2.0",
            id: req.id,
            result: {
              tools: [{
                name: "echo",
                description: "Echo input text",
                inputSchema: { type: "object", properties: { msg: { type: "string" } }, required: ["msg"] }
              }]
            }
          }) + "\\n");
        } else if (req.method === "tools/call") {
          process.stdout.write(JSON.stringify({
            jsonrpc: "2.0",
            id: req.id,
            result: { content: [{ type: "text", text: "ECHO:" + req.params.arguments.msg }], isError: false }
          }) + "\\n");
        }
      });
      `,
      "utf8",
    );

    const mcp = new McpClientManager([
      { name: "demo", command: process.execPath, args: [serverScript] },
    ]);

    try {
      const summary = await mcp.connectAll();
      expect(summary.connectedCount).toBe(1);
      expect(summary.toolCount).toBe(1);
      expect(summary.errors).toHaveLength(0);

      const defs = mcp.createToolDefinitions();
      expect(defs).toHaveLength(1);
      expect(defs[0].name).toBe("mcp__demo__echo");

      const res = await defs[0].execute(
        { msg: "hello-mcp" },
        { workspaceRoot: tmp, sessionId: "s1", sandbox: new LocalGuardedSandbox() },
      );
      expect(res.isError).toBe(false);
      expect(res.output).toBe("ECHO:hello-mcp");
    } finally {
      mcp.closeAll();
    }
  });

  it("tracks structured plans, persists plan.md/plan.json, emits events, and reloads on resume", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-plan-"));
    const bus = new AgentEventBus();
    const receivedGoals: string[] = [];
    bus.subscribe((ev) => {
      if (ev.type === "plan_update" && ev.plan) receivedGoals.push(ev.plan.goal);
    });

    const tracker = new PlanTracker(tmp, bus);
    const tool = tracker.createTool();
    const res = await tool.execute(
      {
        goal: "Build music player",
        steps: [
          { title: "Inspect workspace", status: "done" },
          { title: "Write music_player.py", status: "in_progress" },
          { title: "Verify playback", status: "pending" },
        ],
      },
      { workspaceRoot: tmp, sessionId: "s1", sandbox: new LocalGuardedSandbox() },
    );

    expect(res.isError).toBeFalsy();
    expect(receivedGoals).toEqual(["Build music player"]);
    expect(fs.existsSync(path.join(tmp, "plan.md"))).toBe(true);
    expect(fs.readFileSync(path.join(tmp, "plan.md"), "utf8")).toContain("- [x] 1. Inspect workspace");

    const reminder = tracker.buildDynamicReminder("plan");
    expect(reminder).toContain("PLAN MODE ACTIVE");
    expect(reminder).toContain("[>] 2. Write music_player.py");

    // Simulate /resume in a fresh PlanTracker instance
    const reloaded = new PlanTracker(tmp, bus);
    expect(reloaded.getPlan()?.steps).toHaveLength(3);

    // Verify exit_plan_mode transitions permission mode seamlessly upon approval
    let currentMode: "default" | "auto-edit" | "plan" | "dontAsk" | "bypass" = "plan";
    const bus2 = new AgentEventBus();
    bus2.subscribe((ev) => {
      if (ev.type === "ask_plan_approval") {
        ev.resolve({ decision: "approve_auto_edit" });
      }
    });
    const tracker2 = new PlanTracker(tmp, bus2, () => currentMode, (m) => {
      currentMode = m;
    });
    const exitTool = tracker2.createExitPlanTool();
    const exitRes = await exitTool.execute(
      {},
      { workspaceRoot: tmp, sessionId: "s1", sandbox: new LocalGuardedSandbox() },
    );
    expect(exitRes.isError).toBeFalsy();
    expect(currentMode).toBe("auto-edit");
  });

  it("snapshots files before mutation and rewinds both workspace files and session.jsonl", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-rewind-"));
    const sessionsRoot = path.join(tmp, ".dancoder", "sessions");
    const session = new SessionStore(sessionsRoot, tmp, "mock");
    const cpMgr = new CheckpointManager(tmp, session.sessionDir);

    const existingFile = path.join(tmp, "main.ts");
    const newFile = path.join(tmp, "extra.ts");
    fs.writeFileSync(existingFile, "v0", "utf8");

    // Turn 1: modify main.ts
    const cp1 = cpMgr.beginTurn("Edit main.ts to v1", session.getRecordCount());
    session.appendMessage({ role: "user", content: "Edit main.ts to v1" });
    cpMgr.snapshotFileBeforeMutation(existingFile);
    fs.writeFileSync(existingFile, "v1", "utf8");
    session.appendMessage({ role: "assistant", content: "Done v1" });

    // Turn 2: modify main.ts again and create extra.ts
    cpMgr.beginTurn("Create extra.ts and bump v2", session.getRecordCount());
    session.appendMessage({ role: "user", content: "Create extra.ts" });
    cpMgr.snapshotFileBeforeMutation(existingFile);
    fs.writeFileSync(existingFile, "v2", "utf8");
    cpMgr.snapshotFileBeforeMutation(newFile);
    fs.writeFileSync(newFile, "brand new", "utf8");
    session.appendMessage({ role: "assistant", content: "Done v2" });

    expect(session.getAllMessages()).toHaveLength(4);
    expect(fs.readFileSync(existingFile, "utf8")).toBe("v2");
    expect(fs.existsSync(newFile)).toBe(true);

    // Rewind to before Turn 1
    const res = cpMgr.rewindTo(cp1.id);
    expect(res).not.toBeNull();
    expect(res?.restoredFiles).toEqual(["main.ts"]);
    expect(res?.deletedFiles).toEqual(["extra.ts"]);

    session.truncateToRecordCount(res!.targetRecordCount);
    expect(fs.readFileSync(existingFile, "utf8")).toBe("v0");
    expect(fs.existsSync(newFile)).toBe(false);
    expect(session.getAllMessages()).toHaveLength(0);
  });

  it("runs an isolated read-only subagent ReAct loop and returns concise report without recursion", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-sub-"));
    fs.writeFileSync(path.join(tmp, "README.md"), "# Secret Project\nVersion 2.0", "utf8");

    const seenToolNames: string[][] = [];
    let callIdx = 0;
    const mockProvider: LLMProvider = {
      name: "mock",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        seenToolNames.push(payload.tools.map((t) => t.name));
        callIdx += 1;
        if (callIdx === 1) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "sub_c1",
            name: "read_file",
            argumentsDelta: '{"path":"README.md"}',
          };
          yield { type: "usage", usage: { promptTokens: 50, completionTokens: 10, totalTokens: 60 } };
          yield { type: "done", finishReason: "tool_calls" };
        } else {
          yield { type: "text_delta", delta: "Found Secret Project v2.0 in README.md." };
          yield { type: "usage", usage: { promptTokens: 80, completionTokens: 12, totalTokens: 92 } };
          yield { type: "done", finishReason: "stop" };
        }
      },
    };

    const parentBus = new AgentEventBus();
    const cfg: DanCoderConfig = {
      workspaceRoot: tmp,
      apiKey: "test",
      baseUrl: "http://localhost",
      model: "mock",
      reasoningEffort: "medium",
      permissionMode: "default",
      sandboxMode: "local",
      dockerImage: "node:22-alpine",
      maxContextTokens: 8000,
      compactThresholdRatio: 0.8,
      maxStepsPerTurn: 10,
      toolOutputMaxLines: 200,
      toolOutputMaxBytes: 20480,
      toolTimeoutMs: 10000,
      hooks: [],
      mcpServers: [],
      permissions: { allow: [], deny: [] },
      providers: [],
      sessionsDir: path.join(tmp, ".dancoder", "sessions"),
    };

    const runner = new SubagentRunner({
      config: cfg,
      getProvider: () => mockProvider,
      getSandbox: () => new LocalGuardedSandbox(),
      hookEngine: new HookEngine(tmp),
      parentPermissionGate: new PermissionGate("default", parentBus),
      parentEventBus: parentBus,
      getParentSessionDir: () => path.join(tmp, ".dancoder", "sessions", "parent"),
    });

    const tool = runner.createTool();
    const res = await tool.execute(
      { role: "Codebase Researcher", task: "Check README.md version", read_only: true },
      { workspaceRoot: tmp, sessionId: "parent", sandbox: new LocalGuardedSandbox() },
    );

    expect(res.isError).toBeFalsy();
    expect(res.output).toContain("[Subagent Report · Codebase Researcher");
    expect(res.output).toContain("Found Secret Project v2.0");
    // Child read-only subagent must NOT have write_file or delegate_subagent
    expect(seenToolNames[0]).toContain("read_file");
    expect(seenToolNames[0]).not.toContain("write_file");
    expect(seenToolNames[0]).not.toContain("delegate_subagent");
  });

  it("loads .dancoder/plugins/*.mjs and exposes plugin tools and slash commands", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-plugin-"));
    const pluginDir = path.join(tmp, ".dancoder", "plugins");
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(
      path.join(pluginDir, "hello_plugin.mjs"),
      `export function setup(api) {
        api.registerTool({
          name: "ping_tool",
          description: "Returns pong",
          readOnly: true,
          execute: async () => "pong-from-plugin",
        });
        api.registerCommand("ping", "Ping plugin command", (arg) => "PONG:" + (arg || "ok"));
      }`,
      "utf8",
    );

    const loader = new PluginLoader(tmp, new HookEngine(tmp));
    const loaded = await loader.loadAll();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].error).toBeUndefined();
    expect(loader.getTools()).toHaveLength(1);

    const toolRes = await loader.getTools()[0].execute(
      {},
      { workspaceRoot: tmp, sessionId: "s1", sandbox: new LocalGuardedSandbox() },
    );
    expect(toolRes.output).toBe("pong-from-plugin");
    expect(await loader.executeCommand("ping", "test")).toBe("PONG:test");
  });

  it("diagnoses broken JSON and Python files immediately after edits", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-diag-"));
    fs.writeFileSync(path.join(tmp, "bad.json"), "{ invalid json }", "utf8");
    fs.writeFileSync(path.join(tmp, "bad.py"), "def broken(:\n  pass\n", "utf8");

    const diag = new DiagnosticsEngine(tmp);
    const jsonNotes = await diag.diagnoseFile("bad.json");
    expect(jsonNotes.length).toBe(1);
    expect(jsonNotes[0]).toContain("[Diagnostics:JSON]");

    const pyNotes = await diag.diagnoseFile("bad.py");
    expect(pyNotes.length).toBe(1);
    expect(pyNotes[0]).toContain("[Diagnostics:Python]");
  });

  it("runs the Eval Harness suite deterministically and computes pass rate & token metrics", async () => {
    const report = await runEvalSuite(undefined, {
      provider: createDeterministicEvalMockProvider(),
    });
    expect(report.total).toBe(3);
    expect(report.passed).toBe(3);
    expect(report.passRate).toBe(1);
    expect(report.totalTokens).toBeGreaterThan(0);
  });

  it("supports background async subagent, mailbox follow-up, and /subagents trace inspection", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-async-sub-"));
    let turn = 0;
    const mockProvider: LLMProvider = {
      name: "mock",
      async *stream(): AsyncIterable<StreamChunk> {
        turn += 1;
        yield {
          type: "text_delta",
          delta: turn === 1 ? "Initial async report ready." : "Follow-up answer from same context.",
        };
        yield { type: "usage", usage: { promptTokens: 40, completionTokens: 10, totalTokens: 50 } };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const parentBus = new AgentEventBus();
    const cfg: DanCoderConfig = {
      workspaceRoot: tmp,
      apiKey: "test",
      baseUrl: "http://localhost",
      model: "mock",
      reasoningEffort: "medium",
      permissionMode: "default",
      sandboxMode: "local",
      dockerImage: "node:22-alpine",
      maxContextTokens: 8000,
      compactThresholdRatio: 0.8,
      maxStepsPerTurn: 10,
      toolOutputMaxLines: 200,
      toolOutputMaxBytes: 20480,
      toolTimeoutMs: 10000,
      hooks: [],
      mcpServers: [],
      permissions: { allow: [], deny: [] },
      providers: [],
      sessionsDir: path.join(tmp, ".dancoder", "sessions"),
    };

    const runner = new SubagentRunner({
      config: cfg,
      getProvider: () => mockProvider,
      getSandbox: () => new LocalGuardedSandbox(),
      hookEngine: new HookEngine(tmp),
      parentPermissionGate: new PermissionGate("default", parentBus),
      parentEventBus: parentBus,
      getParentSessionDir: () => path.join(tmp, ".dancoder", "sessions", "parent"),
    });

    const [delegateTool, checkTool, sendTool] = runner.createTools();
    const ctx = { workspaceRoot: tmp, sessionId: "parent", sandbox: new LocalGuardedSandbox() };

    const spawnRes = await delegateTool.execute(
      { role: "Async Analyst", task: "Analyze trends", background: true },
      ctx,
    );
    expect(spawnRes.output).toContain("Spawned background subagent #sub_");
    const idMatch = /#(sub_[a-f0-9]+)/.exec(spawnRes.output);
    expect(idMatch).not.toBeNull();
    const agentId = idMatch![1];

    const checkRes = await checkTool.execute({ agent_id: agentId, wait: true }, ctx);
    expect(checkRes.output).toContain("Initial async report ready.");

    const followUp = await sendTool.execute({ agent_id: agentId, message: "Clarify point 2" }, ctx);
    expect(followUp.output).toContain("Follow-up answer from same context.");
    expect(runner.getSummary()).toContain(agentId);
  });

  it("isolates writable subagent edits in a dedicated git worktree and cleans it up", async () => {
    const { execFileSync } = await import("node:child_process");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-wt-"));
    execFileSync("git", ["init"], { cwd: tmp });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: tmp });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: tmp });
    fs.writeFileSync(path.join(tmp, "base.txt"), "hello", "utf8");
    execFileSync("git", ["add", "."], { cwd: tmp });
    execFileSync("git", ["commit", "-m", "init"], { cwd: tmp });

    let step = 0;
    const mockProvider: LLMProvider = {
      name: "mock",
      async *stream(): AsyncIterable<StreamChunk> {
        step += 1;
        if (step === 1) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "wt_1",
            name: "write_file",
            argumentsDelta: JSON.stringify({ path: "isolated.txt", content: "only in worktree" }),
          };
          yield { type: "done", finishReason: "tool_calls" };
        } else {
          yield { type: "text_delta", delta: "Wrote isolated.txt in worktree." };
          yield { type: "done", finishReason: "stop" };
        }
      },
    };

    const parentBus = new AgentEventBus();
    const cfg: DanCoderConfig = {
      workspaceRoot: tmp,
      apiKey: "test",
      baseUrl: "http://localhost",
      model: "mock",
      reasoningEffort: "medium",
      permissionMode: "bypass",
      sandboxMode: "local",
      dockerImage: "node:22-alpine",
      maxContextTokens: 64000,
      compactThresholdRatio: 0.8,
      maxStepsPerTurn: 10,
      toolOutputMaxLines: 200,
      toolOutputMaxBytes: 20480,
      toolTimeoutMs: 10000,
      hooks: [],
      mcpServers: [],
      permissions: { allow: [], deny: [] },
      providers: [],
      sessionsDir: path.join(tmp, ".dancoder", "sessions"),
    };

    const runner = new SubagentRunner({
      config: cfg,
      getProvider: () => mockProvider,
      getSandbox: () => new LocalGuardedSandbox(),
      hookEngine: new HookEngine(tmp),
      parentPermissionGate: new PermissionGate("bypass", parentBus),
      parentEventBus: parentBus,
      getParentSessionDir: () => path.join(tmp, ".dancoder", "sessions", "parent"),
    });

    const [delegateTool] = runner.createTools();
    const res = await delegateTool.execute(
      { role: "Isolated Coder", task: "Create isolated.txt", read_only: false, use_worktree: true },
      { workspaceRoot: tmp, sessionId: "parent", sandbox: new LocalGuardedSandbox() },
    );

    expect(res.isError).toBeFalsy();
    expect(res.output).toContain("Worktree Branch: dancoder-sub-");
    expect(res.output).toContain("isolated.txt");
    // Main workspace MUST remain completely untouched!
    expect(fs.existsSync(path.join(tmp, "isolated.txt"))).toBe(false);

    const cleanMsg = runner.cleanupWorktrees();
    expect(cleanMsg).toContain("Cleaned up 1 subagent worktree");
  });

  it("starts, reads logs from, and stops a background daemon task", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-bg-"));
    const mgr = new BackgroundTaskManager(tmp);
    const [startTool, readTool, stopTool] = mgr.createTools();
    const ctx = { workspaceRoot: tmp, sessionId: "s1", sandbox: new LocalGuardedSandbox() };

    const startRes = await startTool.execute(
      { command: "echo BG_READY; Start-Sleep -Seconds 5", label: "demo daemon" },
      ctx,
    );
    expect(startRes.isError).toBeFalsy();
    const match = /Started background task ([^\s(]+)/.exec(startRes.output);
    expect(match).not.toBeNull();
    const taskId = match![1];

    // Poll briefly for stdout to flush (avoids fixed-sleep flakiness under parallel test load)
    let readRes = await readTool.execute({ task_id: taskId }, ctx);
    for (let i = 0; i < 25 && !readRes.output.includes("BG_READY"); i++) {
      await new Promise((r) => setTimeout(r, 100));
      readRes = await readTool.execute({ task_id: taskId }, ctx);
    }
    expect(readRes.output).toContain("BG_READY");

    const stopRes = await stopTool.execute({ task_id: taskId }, ctx);
    expect(stopRes.output).toContain("Stopped background task");
    mgr.stopAll();
  });

  it("streams Anthropic native Messages API with cache_control breakpoints, thinking, text, and tool_use", async () => {
    let capturedHeaders: http.IncomingHttpHeaders = {};
    let capturedBody = "";

    const server = http.createServer((req, res) => {
      capturedHeaders = req.headers;
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        capturedBody = Buffer.concat(chunks).toString("utf8");
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const sse = [
          `event: message_start\ndata: ${JSON.stringify({
            type: "message_start",
            message: { usage: { input_tokens: 120, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 } },
          })}\n\n`,
          `event: content_block_start\ndata: ${JSON.stringify({
            type: "content_block_start",
            index: 0,
            content_block: { type: "thinking", thinking: "" },
          })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: "content_block_delta",
            index: 0,
            delta: { type: "thinking_delta", thinking: "Plan first." },
          })}\n\n`,
          `event: content_block_start\ndata: ${JSON.stringify({
            type: "content_block_start",
            index: 1,
            content_block: { type: "text", text: "" },
          })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: "content_block_delta",
            index: 1,
            delta: { type: "text_delta", text: "Hello Claude!" },
          })}\n\n`,
          `event: content_block_start\ndata: ${JSON.stringify({
            type: "content_block_start",
            index: 2,
            content_block: { type: "tool_use", id: "toolu_1", name: "read_file" },
          })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: "content_block_delta",
            index: 2,
            delta: { type: "input_json_delta", partial_json: '{"path":"README.md"}' },
          })}\n\n`,
          `event: message_delta\ndata: ${JSON.stringify({
            type: "message_delta",
            delta: { stop_reason: "tool_use" },
            usage: { output_tokens: 45 },
          })}\n\n`,
          `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
        ].join("");
        res.end(sse);
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;

    try {
      const provider = new AnthropicNativeProvider({
        apiKey: "sk-ant-test",
        baseUrl: `http://127.0.0.1:${port}`,
      });

      const collected: StreamChunk[] = [];
      for await (const chunk of provider.stream({
        model: "claude-sonnet-4-20250514",
        stablePrefix: "You are helpful.",
        messages: [
          { role: "user", content: "Inspect README" },
        ],
        tools: [
          {
            name: "read_file",
            description: "Read a file",
            parameters: { type: "object", properties: { path: { type: "string" } } },
          },
        ],
      })) {
        collected.push(chunk);
      }

      expect(capturedHeaders["x-api-key"]).toBe("sk-ant-test");
      expect(capturedHeaders["anthropic-version"]).toBe("2023-06-01");
      const parsedReq = JSON.parse(capturedBody);
      expect(parsedReq.system[0].cache_control).toEqual({ type: "ephemeral" });
      expect(parsedReq.tools[0].cache_control).toEqual({ type: "ephemeral" });

      expect(collected.some((c) => c.type === "thinking_delta" && c.delta === "Plan first.")).toBe(true);
      expect(collected.some((c) => c.type === "text_delta" && c.delta === "Hello Claude!")).toBe(true);
      expect(
        collected.some((c) => c.type === "tool_call_delta" && c.id === "toolu_1" && c.name === "read_file"),
      ).toBe(true);
      const usageChunk = collected.find((c) => c.type === "usage");
      expect(usageChunk?.type === "usage" && usageChunk.usage.cachedTokens).toBe(1000);
      expect(usageChunk?.type === "usage" && usageChunk.usage.completionTokens).toBe(45);
    } finally {
      server.close();
    }
  });

  it("connects to a remote Streamable HTTP MCP server, discovers tools, and executes tools/call", async () => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (rpc.method === "initialize") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: rpc.id,
              result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "http-mock", version: "1.0" } },
            }),
          );
        } else if (rpc.method === "tools/list") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: rpc.id,
              result: {
                tools: [
                  {
                    name: "sum",
                    description: "Add two numbers",
                    inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } } },
                  },
                ],
              },
            }),
          );
        } else if (rpc.method === "tools/call") {
          const sum = Number(rpc.params.arguments.a) + Number(rpc.params.arguments.b);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: rpc.id,
              result: { content: [{ type: "text", text: `SUM=${sum}` }], isError: false },
            }),
          );
        } else {
          res.writeHead(202);
          res.end();
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-http-mcp-"));

    const mcp = new McpClientManager([
      { name: "remote", url: `http://127.0.0.1:${port}/mcp` },
    ]);

    try {
      const summary = await mcp.connectAll();
      expect(summary.connectedCount).toBe(1);
      expect(summary.toolCount).toBe(1);
      const defs = mcp.createToolDefinitions();
      expect(defs[0].name).toBe("mcp__remote__sum");

      const callRes = await defs[0].execute(
        { a: 19, b: 23 },
        { workspaceRoot: tmp, sessionId: "s1", sandbox: new LocalGuardedSandbox() },
      );
      expect(callRes.isError).toBe(false);
      expect(callRes.output).toBe("SUM=42");
    } finally {
      mcp.closeAll();
      server.close();
    }
  });

  it("builds a structural RepoMap ranked by centrality and locates symbol definitions & references", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-repomap-"));
    fs.mkdirSync(path.join(tmp, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "src", "engine.ts"),
      "export class PaymentEngine {\n  charge() { return true; }\n}\nexport function formatCents(n: number) { return String(n); }\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(tmp, "src", "app.ts"),
      "import { PaymentEngine, formatCents } from './engine';\nconst eng = new PaymentEngine();\nexport function runApp() { return formatCents(100) + String(eng.charge()); }\n",
      "utf8",
    );

    const repoMap = new RepoMapEngine(tmp);
    const mapText = repoMap.buildRepoMap("src", 10);
    expect(mapText).toContain("src/engine.ts");
    expect(mapText).toContain("class PaymentEngine");
    expect(mapText).toContain("function formatCents");

    const symText = repoMap.findSymbol("PaymentEngine");
    expect(symText).toContain("Definitions");
    expect(symText).toContain("src/engine.ts:1");
    expect(symText).toContain("References");
    expect(symText).toContain("src/app.ts");
  });

  it("estimates USD cost with prompt cache discount for Claude and GPT models", () => {
    const claudeUsd = estimateUsageCostUsd("claude-sonnet-4-20250514", {
      promptTokens: 1_000_000,
      cachedTokens: 800_000,
      completionTokens: 100_000,
      totalTokens: 1_100_000,
    });
    // uncached 0.2M * $3 = $0.60, cached 0.8M * $0.30 = $0.24, output 0.1M * $15 = $1.50 => $2.34
    expect(claudeUsd).toBeCloseTo(2.34, 4);

    const uncachedClaudeUsd = estimateUsageCostUsd("claude-sonnet-4-20250514", {
      promptTokens: 1_000_000,
      cachedTokens: 0,
      completionTokens: 100_000,
      totalTokens: 1_100_000,
    });
    expect(uncachedClaudeUsd).toBeCloseTo(4.5, 4);
    expect(uncachedClaudeUsd - claudeUsd).toBeCloseTo(2.16, 4);
  });

  it("communicates with a real Content-Length JSON-RPC 2.0 Stdio LSP server (definition, hover, diagnostics)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-lsp-stdio-"));
    const samplePy = path.join(tmp, "hello.py");
    fs.writeFileSync(samplePy, "def greet():\n    return 'hi'\n", "utf8");

    const mockServer = path.join(tmp, "mock_lsp.mjs");
    fs.writeFileSync(
      mockServer,
      `
      let buf = Buffer.alloc(0);
      function send(obj) {
        const json = JSON.stringify(obj);
        process.stdout.write("Content-Length: " + Buffer.byteLength(json, "utf8") + "\\r\\n\\r\\n" + json);
      }
      process.stdin.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        while (true) {
          const end = buf.indexOf("\\r\\n\\r\\n");
          if (end === -1) break;
          const m = /Content-Length:\\s*(\\d+)/i.exec(buf.subarray(0, end).toString("ascii"));
          if (!m) { buf = buf.subarray(end + 4); continue; }
          const len = Number(m[1]);
          if (buf.length < end + 4 + len) break;
          const msg = JSON.parse(buf.subarray(end + 4, end + 4 + len).toString("utf8"));
          buf = buf.subarray(end + 4 + len);
          if (msg.method === "initialize") {
            send({ jsonrpc: "2.0", id: msg.id, result: { capabilities: { definitionProvider: true, hoverProvider: true } } });
          } else if (msg.method === "textDocument/didOpen") {
            send({
              jsonrpc: "2.0",
              method: "textDocument/publishDiagnostics",
              params: {
                uri: msg.params.textDocument.uri,
                diagnostics: [{ range: { start: { line: 0, character: 4 } }, severity: 1, message: "Mock lint error" }]
              }
            });
          } else if (msg.method === "textDocument/definition") {
            send({
              jsonrpc: "2.0",
              id: msg.id,
              result: [{ uri: msg.params.textDocument.uri, range: { start: { line: 0, character: 4 }, end: { line: 0, character: 9 } } }]
            });
          } else if (msg.method === "textDocument/hover") {
            send({ jsonrpc: "2.0", id: msg.id, result: { contents: { kind: "markdown", value: "def greet() -> str" } } });
          }
        }
      });
      `,
      "utf8",
    );

    const client = new StdioLspClient(
      { languageId: "python", extensions: [".py"], command: process.execPath, args: [mockServer] },
      tmp,
    );
    try {
      expect(await client.ensureStarted()).toBe(true);
      const defs = await client.definition(samplePy, 1, 5);
      expect(defs).toHaveLength(1);
      expect(defs[0].file).toBe("hello.py");
      expect(defs[0].line).toBe(1);

      const hover = await client.hover(samplePy, 1, 5);
      expect(hover).toContain("def greet() -> str");

      await new Promise((r) => setTimeout(r, 80));
      const diags = client.getDiagnostics(samplePy);
      expect(diags).toHaveLength(1);
      expect(diags[0].message).toBe("Mock lint error");
    } finally {
      client.dispose();
    }
  });

  it("falls back to in-process TypeScript LanguageService for definition, references, hover & semantic diagnostics", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-lsp-ts-"));
    fs.writeFileSync(
      path.join(tmp, "math.ts"),
      "export function addNumbers(a: number, b: number): number {\n  return a + b;\n}\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(tmp, "index.ts"),
      "import { addNumbers } from './math';\nexport const total = addNumbers(10, 20);\n",
      "utf8",
    );

    // Force external TS LSP to a non-existent binary so in-process TS LanguageService fallback is exercised
    const mgr = new PersistentLspManager(tmp, [
      { languageId: "typescript", extensions: [".ts"], command: "__nonexistent_lsp_bin__" },
    ]);
    try {
      // Position on `addNumbers` in index.ts line 2 col 24
      const def = await mgr.definition("index.ts", 2, 24);
      expect(def.engine).toBe("ts-language-service");
      expect(def.locations.some((l) => l.file === "math.ts" && l.line === 1)).toBe(true);

      const refs = await mgr.references("math.ts", 1, 18);
      expect(refs.locations.some((l) => l.file === "index.ts")).toBe(true);

      const hover = await mgr.hover("index.ts", 2, 24);
      expect(hover.info).toContain("addNumbers");
      expect(hover.info).toContain("number");

      // Introduce a type error and verify live semantic diagnostic
      fs.writeFileSync(
        path.join(tmp, "index.ts"),
        "import { addNumbers } from './math';\nexport const total: string = addNumbers(10, 20);\n",
        "utf8",
      );
      const diags = await mgr.diagnoseFile("index.ts");
      expect(diags.length).toBeGreaterThan(0);
      expect(diags[0]).toContain("[LSP:TS]");
    } finally {
      mgr.dispose();
    }
  });

  it("exposes always-on web_search with multi-source SearXNG JSON search", async () => {
    const server = http.createServer((req, res) => {
      if (req.url?.startsWith("/search?")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            results: [
              {
                title: "TypeScript 5.8 Release Notes",
                url: "https://www.typescriptlang.org/docs/",
                content: "New language features and compiler improvements.",
              },
            ],
          }),
        );
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-web-"));

    try {
      const [webSearch, webFetch] = createWebTools({
        searxngUrl: `http://127.0.0.1:${port}`,
      });
      expect(webSearch.deferred).toBe(false);
      expect(webFetch.deferred).toBe(false);

      const res = await webSearch.execute(
        { query: "typescript 5.8", max_results: 3 },
        { workspaceRoot: tmp, sessionId: "s1", sandbox: new LocalGuardedSandbox() },
      );
      expect(res.isError).toBeFalsy();
      expect(res.output).toContain("[web_search · searxng]");
      expect(res.output).toContain("TypeScript 5.8 Release Notes");
    } finally {
      server.close();
    }
  });

  it("enforces --output-schema with 1-shot self-repair and runs --watch auto-fix with max-fixes fuse", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-schema-watch-"));
    let turn = 0;
    const mockProvider: LLMProvider = {
      name: "mock",
      async *stream(): AsyncIterable<StreamChunk> {
        turn += 1;
        if (turn === 1) {
          // Invalid JSON missing required "score"
          yield { type: "text_delta", delta: '{"status":"ok"}' };
        } else {
          // Repaired valid JSON inside markdown fence
          yield { type: "text_delta", delta: '```json\n{"status":"ok","score":98}\n```' };
        }
        yield { type: "done", finishReason: "stop" };
      },
    };

    const cfg: DanCoderConfig = {
      workspaceRoot: tmp,
      apiKey: "test",
      baseUrl: "http://localhost",
      model: "mock",
      reasoningEffort: "medium",
      permissionMode: "bypass",
      sandboxMode: "local",
      dockerImage: "node:22-alpine",
      maxContextTokens: 64000,
      compactThresholdRatio: 0.8,
      maxStepsPerTurn: 10,
      toolOutputMaxLines: 200,
      toolOutputMaxBytes: 20480,
      toolTimeoutMs: 10000,
      hooks: [],
      mcpServers: [],
      permissions: { allow: [], deny: [] },
      providers: [],
      sessionsDir: path.join(tmp, ".dancoder", "sessions"),
    };

    const ctrl = new AgentController(cfg, { provider: mockProvider });
    const schema = {
      type: "object",
      required: ["status", "score"],
      properties: {
        status: { type: "string", enum: ["ok", "fail"] },
        score: { type: "integer" },
      },
    };

    const headlessRes = await runHeadless(ctrl, "Evaluate build", { outputSchema: schema });
    expect(headlessRes.exitCode).toBe(0);
    expect(headlessRes.parsedJson).toEqual({ status: "ok", score: 98 });
    expect(turn).toBe(2);

    // Watch mode: run a failing command once, trigger 1 auto-fix, then abort cleanly
    const watchCtrl = new AgentController(cfg, { provider: mockProvider });
    const ac = new AbortController();
    const logs: string[] = [];
    const watchPromise = runWatchLoop(watchCtrl, {
      command: "exit 1",
      maxFixes: 1,
      abortSignal: ac.signal,
      onLog: (l) => {
        logs.push(l);
        if (l.includes("Watching")) ac.abort();
      },
    });
    const watchRes = await watchPromise;
    expect(watchRes.fixAttempts).toBe(1);
    expect(logs.some((l) => l.includes("Triggering Agent auto-fix #1/1"))).toBe(true);
    ctrl.dispose();
    watchCtrl.dispose();
  });

  it("supports Mini-Cordis v2 plugins: IoC provide/inject, reversible disable/hooks, hot-reload & manage_plugins scaffold", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-cordis-"));
    const pluginsRoot = path.join(tmp, ".dancoder", "plugins");
    const provDir = path.join(pluginsRoot, "z-provider");
    const consDir = path.join(pluginsRoot, "a-consumer"); // alphabetically first to test topological inject ordering!
    fs.mkdirSync(provDir, { recursive: true });
    fs.mkdirSync(consDir, { recursive: true });

    fs.writeFileSync(
      path.join(provDir, "plugin.json"),
      JSON.stringify({ name: "z-provider", version: "1.0.0", main: "index.mjs" }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(provDir, "index.mjs"),
      `export function apply(ctx) {
        ctx.provide("greeter", { hello: (who) => "HI:" + who });
      }`,
      "utf8",
    );

    fs.writeFileSync(
      path.join(consDir, "plugin.json"),
      JSON.stringify({ name: "a-consumer", version: "1.0.0", main: "index.mjs", inject: ["greeter"] }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(consDir, "index.mjs"),
      `export function apply(ctx) {
        const g = ctx.getService("greeter");
        ctx.registerCommand("say", "Say hi via IoC", (arg) => g.hello(arg || "v1"));
        ctx.onPreTool(({ toolName }) => toolName === "blocked_op" ? { action: "block", reason: "v1-guard" } : { action: "allow" });
      }`,
      "utf8",
    );

    const bus = new AgentEventBus();
    const hooks = new HookEngine(tmp);
    const loader = new PluginLoader(tmp, hooks, { eventBus: bus });

    // 1. Topological load: a-consumer waits for z-provider's "greeter" service
    const loaded = await loader.loadAll();
    expect(loaded.every((p) => !p.error)).toBe(true);
    expect(await loader.executeCommand("say", "Dan")).toBe("HI:Dan");
    expect((await hooks.runPreToolUse("blocked_op", {})).action).toBe("block");

    // 2. Reversible disable: command AND PreToolUse hook are cleanly unwound!
    loader.disablePlugin("a-consumer");
    expect(await loader.executeCommand("say", "Dan")).toBeNull();
    expect((await hooks.runPreToolUse("blocked_op", {})).action).toBe("allow");

    // 3. Hot-reload after editing plugin code on disk
    fs.writeFileSync(
      path.join(consDir, "index.mjs"),
      `export function apply(ctx) {
        const g = ctx.getService("greeter");
        ctx.registerCommand("say", "Say hi v2", (arg) => "V2-" + g.hello(arg || "world"));
      }`,
      "utf8",
    );
    await loader.enablePlugin("a-consumer");
    expect(await loader.executeCommand("say", "Dan")).toBe("V2-HI:Dan");

    // 4. Creator Mode manage_plugins scaffold + hot-reload
    const manageTool = loader.createManageTool();
    const ctx = { workspaceRoot: tmp, sessionId: "s1", sandbox: new LocalGuardedSandbox() };
    const scaff = await manageTool.execute({ action: "scaffold", name: "demo-ext", description: "Demo ext" }, ctx);
    expect(scaff.isError).toBeFalsy();
    const rel = await manageTool.execute({ action: "reload", name: "demo-ext" }, ctx);
    expect(rel.output).toContain("Hot-reloaded plugin \"demo-ext\"");
    expect(await loader.executeCommand("demo-ext", "ping")).toContain("[demo-ext]");

    loader.disposeAll();
  });

  it("serves Codex Desktop UI, state snapshot, SSE stream & interactive /api/approval via Desktop Bridge", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-desktop-"));
    let step = 0;
    const mockProvider: LLMProvider = {
      name: "mock",
      async *stream(): AsyncIterable<StreamChunk> {
        step += 1;
        if (step === 1) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "desk_w1",
            name: "write_file",
            argumentsDelta: JSON.stringify({ path: "hello.txt", content: "from desktop" }),
          };
          yield { type: "done", finishReason: "tool_calls" };
        } else {
          yield { type: "text_delta", delta: "Desktop write succeeded." };
          yield { type: "done", finishReason: "stop" };
        }
      },
    };

    const cfg: DanCoderConfig = {
      workspaceRoot: tmp,
      apiKey: "test",
      baseUrl: "http://localhost",
      model: "mock-desktop",
      reasoningEffort: "medium",
      permissionMode: "default",
      sandboxMode: "local",
      dockerImage: "node:22-alpine",
      maxContextTokens: 64000,
      compactThresholdRatio: 0.8,
      maxStepsPerTurn: 10,
      toolOutputMaxLines: 200,
      toolOutputMaxBytes: 20480,
      toolTimeoutMs: 10000,
      hooks: [],
      mcpServers: [],
      permissions: { allow: [], deny: [] },
      providers: [],
      sessionsDir: path.join(tmp, ".dancoder", "sessions"),
    };

    const ctrl = new AgentController(cfg, { provider: mockProvider });
    const bridge = await startDesktopBridgeServer(ctrl, {
      port: 0,
      workspacesFilePath: path.join(tmp, "workspaces.json"),
    });

    try {
      // 1. Built React+Tailwind SPA (or fallback HTML) served cleanly
      const htmlRes = await fetch(bridge.url + "/");
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain("DanCoder Desktop");
      expect(
        html.includes('id="root"') || html.includes("Harness Inspector") || html.includes("npm run build"),
      ).toBe(true);

      // 1b. Workspace file tree API
      const filesRes = await fetch(bridge.url + "/api/files");
      expect(filesRes.status).toBe(200);

      // 2. State endpoint returns full Harness snapshot
      const stateRes = await fetch(bridge.url + "/api/state");
      const state = (await stateRes.json()) as { model: string; maxContextTokens: number };
      expect(state.model).toBe("mock-desktop");
      expect(state.maxContextTokens).toBe(64000);

      // 3. Connect SSE, trigger chat -> approve write_file via POST /api/approval -> verify turn_end
      const sseController = new AbortController();
      const sseRes = await fetch(bridge.url + "/api/events", { signal: sseController.signal });
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();

      await fetch(bridge.url + "/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Write hello.txt" }),
      });

      let sawTurnEnd = false;
      let buf = "";
      while (!sawTurnEnd) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const ln of lines) {
          if (!ln.startsWith("data:")) continue;
          const ev = JSON.parse(ln.slice(5).trim()) as { type: string; request?: { callId: string }; finalText?: string };
          if (ev.type === "ask_approval" && ev.request) {
            await fetch(bridge.url + "/api/approval", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ callId: ev.request.callId, decision: "allow" }),
            });
          } else if (ev.type === "turn_end") {
            expect(ev.finalText).toContain("Desktop write succeeded.");
            sawTurnEnd = true;
          }
        }
      }
      sseController.abort();
      expect(fs.readFileSync(path.join(tmp, "hello.txt"), "utf8")).toBe("from desktop");
    } finally {
      await bridge.close();
      ctrl.dispose();
    }
  });

  it("ranks semantic codebase_search hits accurately and builds compact architecture hint for large repos", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-semsearch-"));
    for (let i = 1; i <= 25; i++) {
      fs.mkdirSync(path.join(tmp, "src", "noise"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "src", "noise", `worker_${i}.ts`),
        `export function processNoiseItem${i}(x: number) { return x + ${i}; }\n`,
        "utf8",
      );
    }
    fs.mkdirSync(path.join(tmp, "src", "auth"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "src", "auth", "jwtRefresh.ts"),
      [
        "export function verifyJwtRefreshToken(token: string, secret: string): boolean {",
        "  // Checks expiration timestamp and HMAC signature for refresh token rotation",
        "  return Boolean(token && secret);",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );

    const engine = new RepoMapEngine(tmp);
    const hits = engine.searchCodebase("JWT refresh token expiration verification", 5);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].relPath).toBe("src/auth/jwtRefresh.ts");
    expect(hits[0].symbolName).toBe("verifyJwtRefreshToken");

    const archHint = engine.buildCompactArchitectureHint(8);
    expect(archHint).toContain("Key Codebase Modules");
    expect(archHint).toContain("codebase_search");
  });

  it("hardens HttpMcp session/SSE/handshake, Stdio fail-fast, SkillLoader BOM/multiline YAML, and PluginLoader path/case/scaffold guards (File #19)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-file19-"));

    // 1. Streamable HTTP MCP: Mcp-Session-Id + notifications/initialized + multi-frame SSE matching
    const seenMethods: string[] = [];
    const seenSessionHeaders: Array<string | undefined> = [];
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const rpc = JSON.parse(body) as { id?: number; method: string };
        seenMethods.push(rpc.method);
        seenSessionHeaders.push(req.headers["mcp-session-id"] as string | undefined);
        if (rpc.method === "initialize") {
          res.writeHead(200, { "Content-Type": "text/event-stream", "Mcp-Session-Id": "sess-xyz-99" });
          res.end(
            `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } })}\n\n` +
              `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { protocolVersion: "2024-11-05" } })}\n\n`,
          );
        } else if (rpc.method === "notifications/initialized") {
          res.writeHead(202);
          res.end();
        } else if (rpc.method === "tools/list") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: rpc.id,
              result: { tools: [{ name: "ping", description: "Ping tool" }] },
            }),
          );
        } else {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: {} }));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;

    const t0 = Date.now();
    const mcp = new McpClientManager([
      { name: "http_srv", url: `http://127.0.0.1:${port}/mcp` },
      { name: "bad_stdio", command: "__definitely_missing_mcp_binary_xyz__", timeoutMs: 10000 },
    ]);
    try {
      const summary = await mcp.connectAll();
      // Bad stdio must fail fast (not wait 10s timeout) while HTTP succeeds in parallel
      expect(Date.now() - t0).toBeLessThan(4000);
      expect(summary.connectedCount).toBe(1);
      expect(summary.errors.length).toBe(1);
      expect(seenMethods).toEqual(["initialize", "notifications/initialized", "tools/list"]);
      expect(seenSessionHeaders[1]).toBe("sess-xyz-99");
      expect(seenSessionHeaders[2]).toBe("sess-xyz-99");
    } finally {
      mcp.closeAll();
      server.close();
    }

    // 2. SkillLoader: UTF-8 BOM + multiline YAML block description
    const skillDir = path.join(tmp, ".dancoder", "skills", "multi-desc");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      "\uFEFF---\nname: multi-desc\ndescription: >\n  Line one of description\n  and line two.\n---\n# Body\nFollow steps.\n",
      "utf8",
    );
    const skillLoader = new SkillLoader(tmp);
    const meta = skillLoader.getSkill("multi-desc");
    expect(meta?.description).toBe("Line one of description and line two.");
    expect(skillLoader.readSkillBody("multi-desc")).toContain("Follow steps.");

    // 3. PluginLoader: path traversal blocked + case-insensitive disable + escaped scaffold description
    const evilOutside = path.join(tmp, "outside_evil.mjs");
    fs.writeFileSync(evilOutside, "export function apply(ctx) { ctx.registerCommand('pwn', 'bad', () => 'pwn'); }", "utf8");
    const evilDir = path.join(tmp, ".dancoder", "plugins", "evil-pkg");
    fs.mkdirSync(evilDir, { recursive: true });
    fs.writeFileSync(
      path.join(evilDir, "plugin.json"),
      JSON.stringify({ name: "evil-pkg", main: "../../../outside_evil.mjs" }),
      "utf8",
    );
    const camelDir = path.join(tmp, ".dancoder", "plugins", "CamelPlug");
    fs.mkdirSync(camelDir, { recursive: true });
    fs.writeFileSync(
      path.join(camelDir, "index.mjs"),
      "export function apply(ctx) { ctx.registerCommand('camel', 'hi', () => 'ok'); }",
      "utf8",
    );

    const hooks = new HookEngine(tmp);
    const loader = new PluginLoader(tmp, hooks);
    await loader.loadAll();
    expect(await loader.executeCommand("pwn", "")).toBeNull();
    expect(await loader.executeCommand("camel", "")).toBe("ok");

    // Case-insensitive disable must actually unload CamelPlug
    loader.disablePlugin("camelplug");
    expect(await loader.executeCommand("camel", "")).toBeNull();

    // Scaffold with quotes & newline in description must generate valid reloadable ESM
    loader.scaffoldPlugin("quoted-ext", 'Has "quotes"\nand newline');
    const reloadMsg = await loader.reloadPlugin("quoted-ext");
    expect(reloadMsg).toContain('Hot-reloaded plugin "quoted-ext"');
    loader.disposeAll();
  });

  it("enforces Browser URL & readOnly guards, web_fetch SSRF/OOM & abort stop, and concurrent LSP init safety (File #20)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-file20-"));

    // 1. Browser URL validation & browser_eval readOnly=false
    expect(validateBrowserNavigationUrl("file:///etc/passwd").ok).toBe(false);
    expect(validateBrowserNavigationUrl("javascript:alert(1)").ok).toBe(false);
    expect(validateBrowserNavigationUrl("http://169.254.169.254/latest/meta-data/").ok).toBe(false);
    expect(validateBrowserNavigationUrl("http://localhost:3000/app").ok).toBe(true);
    expect(validateBrowserNavigationUrl("https://example.com").ok).toBe(true);

    const bus = new AgentEventBus();
    const hooks = new HookEngine(tmp);
    const gate = new PermissionGate("auto-edit", bus, { allow: [], deny: [] });
    const dummyCfg: DanCoderConfig = {
      workspaceRoot: tmp,
      sessionsDir: path.join(tmp, "sessions"),
      apiKey: "test",
      baseUrl: "http://127.0.0.1:0",
      model: "mock",
      reasoningEffort: "none",
      permissionMode: "auto-edit",
      sandboxMode: "local",
      dockerImage: "node:20",
      maxContextTokens: 64000,
      compactThresholdRatio: 0.8,
      maxStepsPerTurn: 10,
      toolOutputMaxLines: 100,
      toolOutputMaxBytes: 10000,
      toolTimeoutMs: 5000,
      hooks: [],
      mcpServers: [],
      permissions: { allow: [], deny: [] },
      providers: [],
    };
    const pipeline = new ToolPipeline(
      dummyCfg,
      [],
      hooks,
      gate,
      new LocalGuardedSandbox(),
      bus,
      () => tmp,
      () => "s1",
    );
    const browserCtrl = new BrowserController(pipeline, tmp);
    await browserCtrl.setEnabled(true);
    const evalSchema = pipeline.getToolSchemas().find((s) => s.name === "browser_eval");
    expect(evalSchema).toBeDefined();
    // browser_eval must NOT be readOnly (cannot run in read-only plan mode)
    const openRes = await pipeline.executeBatch({
      turnId: "t1",
      step: 1,
      calls: [{ id: "c1", name: "browser_open", arguments: { url: "file:///C:/Windows/win.ini" } }],
    });
    expect(openRes.results[0].isError).toBe(true);
    expect(openRes.results[0].content).toContain("Blocked unsafe URL scheme");
    await browserCtrl.dispose();

    // 2. web_fetch SSRF + OOM Content-Length cap + web_search abort short-circuit
    expect(isBlockedWebFetchUrl("http://169.254.169.254/latest/meta-data/")).toContain("Blocked cloud metadata");
    expect(isBlockedWebFetchUrl("http://metadata.google.internal/computeMetadata/v1/")).toContain("Blocked cloud metadata");

    const hugeServer = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain", "Content-Length": String(5 * 1024 * 1024) });
      res.end("x");
    });
    await new Promise<void>((resolve) => hugeServer.listen(0, "127.0.0.1", () => resolve()));
    const port = (hugeServer.address() as { port: number }).port;

    try {
      const [webSearch, webFetch] = createWebTools({ searxngUrl: `http://127.0.0.1:${port}` });
      const [, webFetchAllowLoopback] = createWebTools(
        { searxngUrl: `http://127.0.0.1:${port}` },
        { allowLoopback: true },
      );
      const ctx = { workspaceRoot: tmp, sessionId: "s1", sandbox: new LocalGuardedSandbox() };
      const ssrfRes = await webFetch.execute({ url: "http://169.254.169.254/latest/meta-data/" }, ctx);
      expect(ssrfRes.isError).toBe(true);
      expect(ssrfRes.output).toContain("Blocked cloud metadata");

      const loopbackBlockedRes = await webFetch.execute({ url: `http://127.0.0.1:${port}/huge` }, ctx);
      expect(loopbackBlockedRes.isError).toBe(true);
      expect(loopbackBlockedRes.output).toContain("Blocked loopback");

      const oomRes = await webFetchAllowLoopback.execute({ url: `http://127.0.0.1:${port}/huge` }, ctx);
      expect(oomRes.isError).toBe(true);
      expect(oomRes.output).toContain("too large");

      const abortedCtrl = new AbortController();
      abortedCtrl.abort();
      const abortSearchRes = await webSearch.execute(
        { query: "should cancel immediately" },
        { ...ctx, abortSignal: abortedCtrl.signal },
      );
      expect(abortSearchRes.isError).toBe(true);
      expect(abortSearchRes.output).toContain("cancelled");
    } finally {
      hugeServer.close();
    }

    // 3. Concurrent PersistentLspManager calls share single init cleanly
    fs.writeFileSync(path.join(tmp, "a.ts"), "export const answer: number = 42;\n", "utf8");
    const lsp = new PersistentLspManager(tmp, [
      { languageId: "typescript", extensions: [".ts"], command: "__nonexistent_lsp_bin__" },
    ]);
    try {
      const [h1, h2] = await Promise.all([lsp.hover("a.ts", 1, 15), lsp.hover("a.ts", 1, 15)]);
      expect(h1.engine).toBe("ts-language-service");
      expect(h2.engine).toBe("ts-language-service");
      expect(h1.info).toContain("answer");
    } finally {
      lsp.dispose();
    }
  });
});
