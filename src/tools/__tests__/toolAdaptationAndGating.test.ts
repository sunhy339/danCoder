import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type {
  DanCoderConfig,
  LLMProvider,
  LLMRequestPayload,
  PermissionMode,
  StreamChunk,
  ToolDefinition,
} from "../../contracts/types.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { ContextManager } from "../../core/contextManager.js";
import { ReActLoop } from "../../core/reactLoop.js";
import { SessionStore } from "../../core/sessionStore.js";
import { PlanTracker } from "../../extensions/planTracker.js";
import {
  ImBotManager,
  generateShortApprovalCode,
  parseImApprovalReply,
} from "../../desktop/imBotManager.js";
import { HookEngine } from "../hookEngine.js";
import {
  PermissionGate,
  detectShadowedAllowRules,
  isSafeReadOnlyShellCommand,
} from "../permissionGate.js";
import { SkillLoader } from "../../extensions/skillLoader.js";
import { NativeOsSandbox } from "../sandbox.js";
import {
  normalizeReadFileRange,
  normalizeToolArguments,
  resolveCanonicalToolName,
  tryRepairMalformedJson,
} from "../../core/toolCallAdapter.js";
import { createBuiltinTools } from "../builtinTools.js";
import { ToolPipeline } from "../toolPipeline.js";

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function makeConfig(workspaceRoot: string, permissionMode: PermissionMode = "default"): DanCoderConfig {
  return {
    apiKey: "test-key",
    baseUrl: "https://example.invalid/v1",
    model: "test-model",
    workspaceRoot,
    sessionsDir: path.join(workspaceRoot, "sessions"),
    reasoningEffort: "none",
    permissionMode,
    sandboxMode: "local",
    dockerImage: "node:20",
    maxContextTokens: 64_000,
    compactThresholdRatio: 0.85,
    maxStepsPerTurn: 10,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 16_000,
    toolTimeoutMs: 10_000,
    hooks: [],
    permissions: { allow: [], deny: [] },
    providers: [],
    mcpServers: [],
    lspServers: [],
  };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

describe("toolCallAdapter", () => {
  it("resolves cross-model tool name aliases deterministically", () => {
    expect(resolveCanonicalToolName("Read")).toBe("read_file");
    expect(resolveCanonicalToolName("file_read")).toBe("read_file");
    expect(resolveCanonicalToolName("str_replace")).toBe("edit_file");
    expect(resolveCanonicalToolName("Bash")).toBe("run_shell");
    expect(resolveCanonicalToolName("spawn_subagent")).toBe("delegate_subagent");
    expect(resolveCanonicalToolName("EnterPlanMode")).toBe("enter_plan_mode");
    expect(resolveCanonicalToolName("custom_mcp_tool")).toBe("custom_mcp_tool");
  });

  it("repairs markdown-fenced and trailing-comma JSON objects", () => {
    expect(tryRepairMalformedJson('```json\n{"path": "a.ts",}\n```')).toEqual({ path: "a.ts" });
    expect(tryRepairMalformedJson('Here is args: {"command": "npm test",}')).toEqual({
      command: "npm test",
    });
    expect(tryRepairMalformedJson("[1, 2, 3]")).toBeNull();
    expect(tryRepairMalformedJson("not json at all")).toBeNull();
  });

  it("normalizes cross-model argument aliases without clobbering canonical keys", () => {
    expect(
      normalizeToolArguments("read_file", { file_path: "src/a.ts", offset: 10, limit: 20 }),
    ).toEqual({ path: "src/a.ts", start_line: 10, end_line: 29 });

    expect(
      normalizeToolArguments("edit_file", {
        filepath: "src/a.ts",
        old_string: "foo",
        new_string: "bar",
        replaceAll: true,
      }),
    ).toEqual({ path: "src/a.ts", old_str: "foo", new_str: "bar", replace_all: true });

    expect(
      normalizeToolArguments("edit_file", {
        path: "src/a.ts",
        edits: [{ old_text: "a", new_text: "b" }],
      }),
    ).toEqual({ path: "src/a.ts", edits: [{ old_str: "a", new_str: "b" }] });

    expect(
      normalizeToolArguments("delegate_subagent", {
        subagent_type: "Explore",
        prompt: "inspect src",
        run_in_background: true,
      }),
    ).toEqual({ role: "Explore", task: "inspect src", background: true });

    expect(
      normalizeToolArguments("delegate_subagent", {
        role: "Explore",
        task: "inspect src",
        name: "",
        model: "",
        reasoning_effort: "   ",
        max_steps: 0,
      }),
    ).toEqual({ role: "Explore", task: "inspect src" });

    expect(
      normalizeToolArguments("run_shell", { command: "npm test", cwd: "", timeout_ms: 0 }),
    ).toEqual({ command: "npm test" });

    expect(
      normalizeToolArguments("grep", { pattern: "foo", dir: "", file_pattern: "" }),
    ).toEqual({ pattern: "foo" });

    expect(
      normalizeToolArguments("glob", { pattern: "**/*.ts", dir: "" }),
    ).toEqual({ pattern: "**/*.ts" });

    expect(
      normalizeToolArguments("check_subagent", { agent_id: "sub_1", timeout_sec: 0 }),
    ).toEqual({ agent_id: "sub_1" });

    expect(
      normalizeToolArguments("delegate_acp_agent", {
        agent: "codex",
        prompt: "review",
        model: "",
        effort: "",
        provider: "",
        cwd: "",
        timeout_ms: 0,
      }),
    ).toEqual({ agent: "codex", prompt: "review" });

    expect(normalizeToolArguments("codebase_search", { query: "auth", top_k: 0 })).toEqual({ query: "auth" });
    expect(normalizeToolArguments("tool_search", { query: "browser", limit: 0 })).toEqual({ query: "browser" });
    expect(normalizeToolArguments("read_task_output", { task_id: "t1", tail_lines: 0 })).toEqual({ task_id: "t1" });
    expect(normalizeToolArguments("web_smoke_check", { url: "http://127.0.0.1:3000", timeout_ms: 0 })).toEqual({ url: "http://127.0.0.1:3000" });
    expect(normalizeToolArguments("verify_work", { goal: "check", model: "", smoke_url: "" })).toEqual({ goal: "check" });

    // Reverse protection: legitimate empty strings, false booleans, 0 context_lines, and negative numbers stay intact
    expect(normalizeToolArguments("edit_file", { path: "a.ts", old_str: "x", new_str: "" })).toEqual({ path: "a.ts", old_str: "x", new_str: "" });
    expect(normalizeToolArguments("write_file", { path: "empty.ts", content: "" })).toEqual({ path: "empty.ts", content: "" });
    expect(normalizeToolArguments("grep", { pattern: "foo", context_lines: 0 })).toEqual({ pattern: "foo", context_lines: 0 });
    expect(normalizeToolArguments("delegate_subagent", { role: "Explore", task: "x", background: false, max_steps: -1 })).toEqual({
      role: "Explore",
      task: "x",
      background: false,
      max_steps: -1,
    });
  });

  it("supports read_file absolute end_line and line-count limit cleanly with explicit errors", async () => {
    expect(normalizeReadFileRange({ start_line: 10, end_line: 20 })).toEqual({ startLine: 10, endLine: 20 });
    expect(normalizeReadFileRange({ start_line: 10, limit: 11 })).toEqual({ startLine: 10, endLine: 20, limit: 11 });
    expect(normalizeReadFileRange({ limit: 5 })).toEqual({ startLine: 1, endLine: 5, limit: 5 });
    const both = normalizeReadFileRange({ start_line: 10, end_line: 20, limit: 5 });
    expect(both.endLine).toBe(20);
    expect(both.warning).toContain("end_line is absolute");
    expect(normalizeReadFileRange({ start_line: 20, end_line: 10 }).error).toContain("less than start_line");
    expect(normalizeReadFileRange({ start_line: 1, limit: 0 }).error).toContain("positive integer");

    const ws = makeTempDir("dc-read-limit-");
    const sample = Array.from({ length: 30 }, (_, i) => `line-${i + 1}`).join("\n");
    fs.writeFileSync(path.join(ws, "sample.txt"), sample, "utf8");
    const readTool = createBuiltinTools().find((t) => t.name === "read_file")!;
    const ctx = { workspaceRoot: ws, sessionId: "s1", sandbox: new NativeOsSandbox(), abortSignal: new AbortController().signal };

    const byLimit = await readTool.execute({ path: "sample.txt", start_line: 10, limit: 5 }, ctx);
    expect(byLimit.isError).toBeFalsy();
    expect(byLimit.output).toContain("lines 10-14 of 30");
    expect(byLimit.output).toContain("10: line-10");
    expect(byLimit.output).toContain("14: line-14");
    expect(byLimit.output).not.toContain("15: line-15");

    const byEnd = await readTool.execute({ path: "sample.txt", start_line: 10, end_line: 14 }, ctx);
    expect(byEnd.isError).toBeFalsy();
    expect(byEnd.output).toContain("lines 10-14 of 30");

    const badRange = await readTool.execute({ path: "sample.txt", start_line: 20, end_line: 5 }, ctx);
    expect(badRange.isError).toBe(true);
    expect(badRange.output).toContain("less than start_line");
  });
});

describe("ToolPipeline capability gating & multi-model adaptation", () => {
  it("physically removes write/shell tools in plan mode and toggles enter/exit plan tools", () => {
    const ws = makeTempDir("dc-plan-gate-");
    const eventBus = new AgentEventBus();
    const config = makeConfig(ws, "plan");
    const gate = new PermissionGate("plan", eventBus);
    const planTracker = new PlanTracker(
      ws,
      eventBus,
      () => gate.getMode(),
      (m) => gate.setMode(m),
    );

    const readTool: ToolDefinition<{ path: string }> = {
      name: "read_file",
      description: "read",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({ path: z.string() }),
      jsonSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      execute: async () => ({ output: "ok" }),
    };
    const writeTool: ToolDefinition<{ path: string; content: string }> = {
      name: "write_file",
      description: "write",
      readOnly: false,
      riskLevel: "moderate",
      schema: z.object({ path: z.string(), content: z.string() }),
      jsonSchema: {
        type: "object",
        properties: { path: { type: "string" }, content: { type: "string" } },
        required: ["path", "content"],
      },
      execute: async () => ({ output: "wrote" }),
    };
    const shellTool: ToolDefinition<{ command: string }> = {
      name: "run_shell",
      description: "shell",
      readOnly: false,
      riskLevel: "high",
      schema: z.object({ command: z.string() }),
      jsonSchema: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"],
      },
      execute: async () => ({ output: "ran" }),
    };

    const pipeline = new ToolPipeline(
      config,
      [
        readTool,
        writeTool,
        shellTool,
        planTracker.createTool(),
        { ...planTracker.createEnterPlanTool(), deferred: true },
        { ...planTracker.createExitPlanTool(), deferred: true },
      ],
      new HookEngine(ws),
      gate,
      new NativeOsSandbox(),
      eventBus,
      () => ws,
      () => "sess-1",
    );

    const planSchemas = pipeline.getToolSchemas().map((s) => s.name);
    expect(planSchemas).toContain("read_file");
    expect(planSchemas).toContain("update_plan");
    expect(planSchemas).toContain("exit_plan_mode");
    expect(planSchemas).not.toContain("write_file");
    expect(planSchemas).not.toContain("run_shell");
    expect(planSchemas).not.toContain("enter_plan_mode");

    gate.setMode("auto-edit");
    const execSchemas = pipeline.getToolSchemas().map((s) => s.name);
    expect(execSchemas).toContain("read_file");
    expect(execSchemas).toContain("write_file");
    expect(execSchemas).toContain("run_shell");
    expect(execSchemas).not.toContain("exit_plan_mode");
  });

  it("executes aliased tool names with aliased params and repaired JSON seamlessly", async () => {
    const ws = makeTempDir("dc-alias-exec-");
    const eventBus = new AgentEventBus();
    const config = makeConfig(ws, "bypass");
    const gate = new PermissionGate("bypass", eventBus);
    const received: Array<Record<string, unknown>> = [];

    const readTool: ToolDefinition<{ path: string; start_line?: number; end_line?: number }> = {
      name: "read_file",
      description: "read",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        path: z.string().min(1),
        start_line: z.number().int().positive().optional(),
        end_line: z.number().int().positive().optional(),
      }),
      jsonSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      execute: async (args) => {
        received.push(args);
        return { output: `read:${args.path}:${args.start_line ?? 1}-${args.end_line ?? 0}` };
      },
    };

    const pipeline = new ToolPipeline(
      config,
      [readTool],
      new HookEngine(ws),
      gate,
      new NativeOsSandbox(),
      eventBus,
      () => ws,
      () => "sess-2",
    );

    const batch = await pipeline.executeBatch({
      turnId: "t1",
      step: 1,
      calls: [
        {
          id: "c1",
          name: "Read",
          arguments: { file_path: "README.md", offset: 5, limit: 10 },
        },
        {
          id: "c2",
          name: "file_read",
          arguments: { __parseError: "Unexpected token" },
          rawArguments: '```json\n{"filepath": "package.json",}\n```',
        },
      ],
    });

    expect(batch.results).toHaveLength(2);
    expect(batch.results[0]!.isError).toBe(false);
    expect(batch.results[0]!.content).toBe("read:README.md:5-14");
    expect(batch.results[1]!.isError).toBe(false);
    expect(batch.results[1]!.content).toBe("read:package.json:1-0");
    expect(received).toHaveLength(2);
  });

  it("switches to plan mode via enter_plan_mode tool", async () => {
    const ws = makeTempDir("dc-enter-plan-");
    const eventBus = new AgentEventBus();
    let currentMode: PermissionMode = "default";
    const tracker = new PlanTracker(
      ws,
      eventBus,
      () => currentMode,
      (m) => {
        currentMode = m;
      },
    );
    const enterTool = tracker.createEnterPlanTool();
    const res = await enterTool.execute(
      { reason: "design refactor" },
      { workspaceRoot: ws, sessionId: "s1", sandbox: new NativeOsSandbox() },
    );
    expect(currentMode).toBe("plan");
    expect(res.output).toContain("Switched to read-only Plan mode");
  });
});

describe("ReActLoop repeat-failure circuit breaker", () => {
  it("warns on 2nd identical failure and short-circuits 3rd identical call without re-running tool", async () => {
    const ws = makeTempDir("dc-breaker-");
    const eventBus = new AgentEventBus();
    const config = makeConfig(ws, "bypass");
    const session = new SessionStore(config.sessionsDir, ws, config.model);
    const ctxMgr = new ContextManager(config);
    const execSpy = vi.fn(async () => ({
      turnId: "t",
      step: 1,
      results: [
        {
          callId: "placeholder",
          toolName: "run_shell",
          content: "Command failed with exit code 1",
          isError: true,
          durationMs: 5,
        },
      ],
    }));

    let llmCall = 0;
    const provider: LLMProvider = {
      name: "mock",
      async *stream(_payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        llmCall += 1;
        if (llmCall <= 3) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: `call_${llmCall}`,
            name: "run_shell",
            argumentsDelta: JSON.stringify({ command: "npm run broken" }),
          };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        yield { type: "text_delta", delta: "Switched strategy after circuit breaker." };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const loop = new ReActLoop(
      config,
      ctxMgr,
      provider,
      {
        getToolSchemas: () => [],
        executeBatch: async (batch) => {
          await execSpy();
          return {
            turnId: batch.turnId,
            step: batch.step,
            results: batch.calls.map((c) => ({
              callId: c.id,
              toolName: c.name,
              content: "Command failed with exit code 1",
              isError: true,
              durationMs: 5,
            })),
          };
        },
      },
      eventBus,
      () => [],
      () => 0,
    );

    const res = await loop.runTurn(session, "run broken command", new AbortController().signal);
    expect(res.finalText).toContain("Switched strategy");
    // Tool executed on step 1 & step 2; step 3 was short-circuited by the circuit breaker
    expect(execSpy).toHaveBeenCalledTimes(2);
    expect(res.transitions).toContain("repeat_failure_circuit_breaker");

    const toolMsgs = session.getAllMessages().filter((m) => m.role === "tool");
    expect(toolMsgs).toHaveLength(3);
    expect(toolMsgs[1]!.content).toContain("RepeatFailureWarning");
    expect(toolMsgs[2]!.content).toContain("CircuitBreaker:");
  });
});

describe("Stage 4: dontAsk PermissionMode, decisionSource & IM Permission Relay", () => {
  it("silently denies approval-required tools in dontAsk mode without prompting and populates decisionSource", async () => {
    const eventBus = new AgentEventBus();
    const askSpy = vi.fn();
    eventBus.subscribe((ev) => {
      if (ev.type === "ask_approval") askSpy();
    });

    const gate = new PermissionGate("dontAsk", eventBus, {
      allow: ["run_shell:git status"],
      deny: ["run_shell:rm"],
    });

    const shellTool: ToolDefinition<{ command: string }> = {
      name: "run_shell",
      description: "shell",
      readOnly: false,
      riskLevel: "high",
      schema: z.object({ command: z.string() }),
      jsonSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
      execute: async () => ({ output: "ok" }),
    };
    const readTool: ToolDefinition<{ path: string }> = {
      name: "read_file",
      description: "read",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({ path: z.string() }),
      jsonSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      execute: async () => ({ output: "ok" }),
    };

    // Read-only allowed with decisionSource='read_only'
    const r1 = await gate.authorize({ id: "c1", name: "read_file", arguments: { path: "a.ts" } }, readTool, { path: "a.ts" });
    expect(r1.decision).toBe("allow");
    expect(r1.decisionSource).toBe("read_only");

    // Static allow rule honored even in dontAsk mode
    const r2 = await gate.authorize({ id: "c2", name: "run_shell", arguments: { command: "git status" } }, shellTool, { command: "git status" });
    expect(r2.decision).toBe("allow");
    expect(r2.decisionSource).toBe("allow_rule");

    // Static deny rule wins with decisionSource='static_deny'
    const r3 = await gate.authorize({ id: "c3", name: "run_shell", arguments: { command: "rm foo.txt" } }, shellTool, { command: "rm foo.txt" });
    expect(r3.decision).toBe("deny");
    expect(r3.decisionSource).toBe("static_deny");

    // Unlisted side-effect command is immediately denied with decisionSource='dont_ask' without firing ask_approval
    const r4 = await gate.authorize({ id: "c4", name: "run_shell", arguments: { command: "npm publish" } }, shellTool, { command: "npm publish" });
    expect(r4.decision).toBe("deny");
    expect(r4.decisionSource).toBe("dont_ask");
    expect(askSpy).not.toHaveBeenCalled();
  });

  it("relays approval requests with 5-letter phone-friendly codes and resolves via IM without false positives", () => {
    const code = generateShortApprovalCode("call_abc_123");
    expect(code).toMatch(/^[a-km-z]{5}$/);
    expect(code).not.toContain("l");

    expect(parseImApprovalReply(`yes ${code}`)).toEqual({ behavior: "allow", code });
    expect(parseImApprovalReply(`NO ${code.toUpperCase()}`)).toEqual({ behavior: "deny", code });
    expect(parseImApprovalReply(`允许 ${code}`)).toEqual({ behavior: "allow", code });
    expect(parseImApprovalReply("yes please help me refactor")).toBeNull();
    expect(parseImApprovalReply("hello world")).toBeNull();

    const resolved: Array<{ callId: string; decision: "allow" | "deny" }> = [];
    let pendingCallId: string | null = "call_remote_1";
    const im = new ImBotManager({
      getStatusText: () => "ok",
      interruptCurrent: () => {},
      startNewSession: () => "s1",
      runPromptAndGetReply: async () => "ok",
      resolvePendingApproval: (callId, decision) => {
        if (pendingCallId !== callId) return false;
        pendingCallId = null;
        resolved.push({ callId, decision });
        return true;
      },
    });

    try {
      const relayCode = im.relayApprovalRequest({
        callId: "call_remote_1",
        toolName: "run_shell",
        summary: "Run command: npm test",
        riskLevel: "high",
      });
      // Casual chat does not match
      expect(im.tryHandleApprovalReply("hello", "telegram").matched).toBe(false);
      // Structured reply claims the pending approval
      const first = im.tryHandleApprovalReply(`yes ${relayCode}`, "telegram");
      expect(first.matched).toBe(true);
      if (first.matched) expect(first.reply).toContain("已允许");
      expect(resolved).toEqual([{ callId: "call_remote_1", decision: "allow" }]);
      // Duplicate reply after claim does not double-resolve
      const second = im.tryHandleApprovalReply(`no ${relayCode}`, "feishu");
      expect(second.matched).toBe(true);
      if (second.matched) expect(second.reply).toContain("不存在或已被其他终端处理");
      expect(resolved).toHaveLength(1);
    } finally {
      im.dispose();
    }
  });

  it("detects shadowed allow rules and appends DenialTracker guidance after 3 consecutive denials (Stage 10)", async () => {
    const shadowed = detectShadowedAllowRules(
      { allow: ["run_shell:git push", "edit_file:src/*"], deny: ["run_shell"] },
      ["run_shell:npm test"],
    );
    expect(shadowed).toHaveLength(2);
    expect(shadowed[0]!.allowRule).toBe("run_shell:git push");
    expect(shadowed[0]!.shadowedBy).toBe("run_shell");
    expect(shadowed[1]!.source).toBe("session");

    const bus = new AgentEventBus();
    const gate = new PermissionGate("dontAsk", bus);
    const shellTool: ToolDefinition<{ command: string }> = {
      name: "run_shell",
      description: "shell",
      readOnly: false,
      riskLevel: "high",
      schema: z.object({ command: z.string() }),
      jsonSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
      execute: async () => ({ output: "ok" }),
    };

    const d1 = await gate.authorize({ id: "c1", name: "run_shell", arguments: { command: "npm publish" } }, shellTool, { command: "npm publish" });
    const d2 = await gate.authorize({ id: "c2", name: "run_shell", arguments: { command: "npm publish" } }, shellTool, { command: "npm publish" });
    const d3 = await gate.authorize({ id: "c3", name: "run_shell", arguments: { command: "npm publish" } }, shellTool, { command: "npm publish" });
    expect(d1.reason).not.toContain("DenialTracker:");
    expect(d2.reason).not.toContain("DenialTracker:");
    expect(d3.reason).toContain("DenialTracker: 3 consecutive");
    expect(gate.getDenialStats().thresholdReached).toBe(true);
  });

  it("preserves invoked skills for post-compact anchors and auto-allows strictly read-only shell commands fail-closed (Stage 11 & 12)", async () => {
    // Stage 11: Post-compact skill restoration
    const ws = makeTempDir("dc-skill-restore-");
    const skillDir = path.join(ws, ".dancoder", "skills", "release-guard");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      "---\nname: release-guard\ndescription: Release checklist\npaths:\n  - release/**\n---\nAlways run full tests before tagging.",
      "utf8",
    );
    const loader = new SkillLoader(ws);
    expect(loader.buildPostCompactSkillsRestoration()).toBeNull();
    loader.matchConditionalSkillsForPath("release/v1.md");
    const restored = loader.buildPostCompactSkillsRestoration();
    expect(restored).toContain('<restored-skill name="release-guard">');
    expect(restored).toContain("Always run full tests before tagging.");
    loader.resetSessionActivations();
    expect(loader.buildPostCompactSkillsRestoration()).toBeNull();

    // Stage 12: Fail-closed read-only shell classification
    expect(isSafeReadOnlyShellCommand("git status")).toBe(true);
    expect(isSafeReadOnlyShellCommand("git diff --stat")).toBe(true);
    expect(isSafeReadOnlyShellCommand("git branch --show-current")).toBe(true);
    expect(isSafeReadOnlyShellCommand("Get-ChildItem src | Select-Object Name")).toBe(true);
    expect(isSafeReadOnlyShellCommand("node --version")).toBe(true);

    // Must reject write/injection/env-leak/mutation vectors
    expect(isSafeReadOnlyShellCommand("git status > out.txt")).toBe(false);
    expect(isSafeReadOnlyShellCommand("git diff --output=patch.diff")).toBe(false);
    expect(isSafeReadOnlyShellCommand("git -c core.pager=evil log")).toBe(false);
    expect(isSafeReadOnlyShellCommand("git branch -D main")).toBe(false);
    expect(isSafeReadOnlyShellCommand("echo $env:OPENAI_API_KEY")).toBe(false);
    expect(isSafeReadOnlyShellCommand("ls; rm -rf src")).toBe(false);
    expect(isSafeReadOnlyShellCommand("node -e \"console.log(1)\"")).toBe(false);

    // Verify PermissionGate auto-allows `git status` even in `default` mode without prompting
    const bus = new AgentEventBus();
    const askSpy = vi.fn();
    bus.subscribe((ev) => {
      if (ev.type === "ask_approval") askSpy();
    });
    const gate = new PermissionGate("default", bus);
    const shellTool: ToolDefinition<{ command: string }> = {
      name: "run_shell",
      description: "shell",
      readOnly: false,
      riskLevel: "high",
      schema: z.object({ command: z.string() }),
      jsonSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
      execute: async () => ({ output: "ok" }),
    };
    const res = await gate.authorize(
      { id: "ro_1", name: "run_shell", arguments: { command: "git status" } },
      shellTool,
      { command: "git status" },
    );
    expect(res.decision).toBe("allow");
    expect(res.decisionSource).toBe("read_only");
    expect(askSpy).not.toHaveBeenCalled();
  });
});
