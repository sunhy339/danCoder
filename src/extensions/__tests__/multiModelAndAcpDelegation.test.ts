import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DanCoderConfig, LLMProvider, StreamChunk } from "../../contracts/types.js";
import { resolveSubagentModelSpec, createSubagentWorktreeTool } from "../subagentLifecycle.js";
import { TeamCollaborationHub } from "../teamCollaboration.js";
import { createAcpWorkflowTools, type WorkflowToolHost } from "../../workflow/toolFactory.js";
import { normalizeToolArguments } from "../../tools/toolCallAdapter.js";
import { COORDINATOR_MODE_ALLOWED_TOOLS } from "../../tools/toolPipeline.js";
import { BUILTIN_AGENT_ROLES } from "../agentRoleStore.js";
import { HeadlessBrowserSession, HEADLESS_BROWSER_TOOL_NAMES } from "../headlessBrowserSession.js";
import { createSubagentSkillTool } from "../subagentLifecycle.js";
import type { SkillLoader } from "../skillLoader.js";
import { createWebSmokeTool } from "../webSmokeVerifier.js";
import { createBuiltinTools } from "../../tools/builtinTools.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { ContextManager } from "../../core/contextManager.js";
import { ReActLoop } from "../../core/reactLoop.js";
import { SessionStore } from "../../core/sessionStore.js";

function makeConfig(overrides: Partial<DanCoderConfig> = {}): DanCoderConfig {
  return {
    apiKey: "test-key",
    baseUrl: "https://example.invalid/v1",
    model: "gpt-6.2-sol",
    fastModel: "gpt-6-luna",
    maxTokens: 4096,
    maxContextTokens: 128000,
    maxStepsPerTurn: 15,
    permissionMode: "bypass",
    reasoningEffort: "high",
    workspaceRoot: process.cwd(),
    sessionsDir: process.cwd(),
    providers: [
      {
        name: "alt-gateway",
        baseUrl: "https://alt.invalid/v1",
        apiKey: "alt-key",
        protocol: "openai-responses",
        defaultModel: "gpt-6.3-astra",
      },
    ],
    ...overrides,
  } as DanCoderConfig;
}

describe("Single-session multi-model subagents & worktree/ACP delegation", () => {
  it("resolves explicit model, reasoning_effort, and profile:model cross-provider spec", () => {
    const hub = new TeamCollaborationHub();
    const config = makeConfig();

    const direct = resolveSubagentModelSpec({
      requestedModel: "gpt-6.3-astra",
      requestedEffort: "xhigh",
      agentId: "arch",
      config,
      teamHub: hub,
      readOnly: true,
    });
    expect(direct.model).toBe("gpt-6.3-astra");
    expect(direct.reasoningEffort).toBe("xhigh");
    expect(direct.profile).toBeUndefined();

    const cross = resolveSubagentModelSpec({
      requestedModel: "alt-gateway:gpt-6.3-astra",
      agentId: "reviewer",
      config,
      teamHub: hub,
      readOnly: true,
    });
    expect(cross.model).toBe("gpt-6.3-astra");
    expect(cross.profile?.name).toBe("alt-gateway");
  });

  it("falls back to role model, then fastModel (readOnly), then main model", () => {
    const hub = new TeamCollaborationHub();
    const config = makeConfig();

    const byRole = resolveSubagentModelSpec({
      agentId: "plan-1",
      matchedRole: {
        id: "plan",
        name: "Plan",
        description: "",
        systemPrompt: "",
        readOnly: true,
        builtIn: true,
        source: "built-in",
        model: "gpt-6.3-astra",
        reasoningEffort: "high",
        tools: ["read_file"],
        color: "purple",
        enabled: true,
      },
      config,
      teamHub: hub,
      readOnly: true,
    });
    expect(byRole.model).toBe("gpt-6.3-astra");
    expect(byRole.reasoningEffort).toBe("high");

    const byFast = resolveSubagentModelSpec({
      agentId: "exp-1",
      config,
      teamHub: hub,
      readOnly: true,
    });
    expect(byFast.model).toBe("gpt-6-luna");
    expect(byFast.reasoningEffort).toBe("low");

    const byMain = resolveSubagentModelSpec({
      agentId: "impl-1",
      config,
      teamHub: hub,
      readOnly: false,
    });
    expect(byMain.model).toBe("gpt-6.2-sol");
    expect(byMain.reasoningEffort).toBe("high");
  });

  it("exposes manage_subagent_worktree tool for diff, merge, and discard", async () => {
    const host = {
      getWorktreeDiff: vi.fn(() => ({
        available: true,
        branchName: "dancoder-sub-core",
        changedFiles: [{ path: "src/a.ts", status: "M" }],
        diff: "+console.log('ok');",
        hasChanges: true,
      })),
      mergeWorktree: vi.fn(() => ({ ok: true, message: "Merged cleanly" })),
      discardWorktree: vi.fn(() => ({ ok: true, message: "Discarded cleanly" })),
    };
    const tool = createSubagentWorktreeTool(host);
    const ctx = { workspaceRoot: process.cwd(), sessionId: "s1", abortSignal: new AbortController().signal, sandbox: undefined as never };

    const diffRes = await tool.execute({ agent_id: "core", action: "diff" }, ctx);
    expect(diffRes.isError).toBeFalsy();
    expect(diffRes.output).toContain("src/a.ts");

    const mergeRes = await tool.execute({ agent_id: "core", action: "merge" }, ctx);
    expect(mergeRes.isError).toBeFalsy();
    expect(host.mergeWorktree).toHaveBeenCalledWith("core", { cleanup: true });

    const discardRes = await tool.execute({ agent_id: "core", action: "discard" }, ctx);
    expect(discardRes.isError).toBeFalsy();
    expect(host.discardWorktree).toHaveBeenCalledWith("core");
  });

  it("surfaces delegate_acp_agent eagerly when external ACP harnesses are available and forwards model/effort/cwd", async () => {
    const runAgent = vi.fn(async () => ({
      text: "Audit passed",
      stopReason: "end_turn",
      durationMs: 1200,
      toolEvents: [],
      model: "gemini-3",
    }));
    const host: WorkflowToolHost = {
      runAgent,
      listAgents: () => [
        { id: "dancoder", name: "DanCoder", available: true },
        { id: "antigravity", name: "Antigravity", available: true },
      ],
      listWorkflows: () => [],
      runPipeline: vi.fn() as never,
      formatPipelineReportMarkdown: vi.fn() as never,
    };

    const [delegateTool] = createAcpWorkflowTools(host);
    expect(delegateTool.deferred).toBe(false);
    expect(delegateTool.description).toContain("'antigravity'");

    const ctx = { workspaceRoot: process.cwd(), sessionId: "s1", abortSignal: new AbortController().signal, sandbox: undefined as never };
    const out = await delegateTool.execute(
      { agent: "antigravity", prompt: "Audit src/", effort: "high", cwd: "D:\\proj" },
      ctx,
    );
    expect(runAgent).toHaveBeenCalledWith(
      "antigravity",
      "Audit src/",
      expect.objectContaining({ effort: "high", cwd: "D:\\proj", timeoutMs: 300_000 }),
    );
    expect(out.output).toContain("[ACP:antigravity · model=gemini-3");

    const [deferredTool] = createAcpWorkflowTools({
      ...host,
      listAgents: () => [{ id: "dancoder", name: "DanCoder", available: true }],
    });
    expect(deferredTool.deferred).toBe(true);
  });

  it("normalizes read_file 0/negative line bounds and delegate_subagent model/effort aliases", () => {
    expect(normalizeToolArguments("read_file", { path: "a.ts", start_line: 0, end_line: 0 })).toEqual({ path: "a.ts" });
    expect(normalizeToolArguments("read_file", { path: "a.ts", start_line: 0, end_line: 50 })).toEqual({
      path: "a.ts",
      start_line: 1,
      end_line: 50,
    });
    expect(
      normalizeToolArguments("delegate_subagent", {
        role: "Plan",
        task: "Design",
        modelName: "gpt-6.3-astra",
        effort: "high",
      }),
    ).toEqual({
      role: "Plan",
      task: "Design",
      model: "gpt-6.3-astra",
      reasoning_effort: "high",
    });
  });

  it("allows worktree merge and ACP delegation in Coordinator Mode and permits 10-min run_shell timeouts", () => {
    expect(COORDINATOR_MODE_ALLOWED_TOOLS.has("manage_subagent_worktree")).toBe(true);
    expect(COORDINATOR_MODE_ALLOWED_TOOLS.has("delegate_acp_agent")).toBe(true);
    expect(COORDINATOR_MODE_ALLOWED_TOOLS.has("run_acp_pipeline")).toBe(true);
    expect(COORDINATOR_MODE_ALLOWED_TOOLS.has("adversarial_review")).toBe(true);
    expect(COORDINATOR_MODE_ALLOWED_TOOLS.has("web_smoke_check")).toBe(true);

    const verificationRole = BUILTIN_AGENT_ROLES.find((r) => r.id === "verification");
    expect(verificationRole?.tools).toContain("web_smoke_check");
    const smokeTool = createWebSmokeTool({ deferred: false });
    expect(smokeTool.deferred).toBe(false);
    expect(
      smokeTool.schema.safeParse({
        url: "http://127.0.0.1:3000/",
        fill: [{ selector: "#input", value: "demo" }],
        click_selectors: ["#submit"],
        assert_selectors: [".result"],
        assert_text: ["OK"],
      }).success,
    ).toBe(true);

    const runShell = createBuiltinTools().find((t) => t.name === "run_shell");
    expect(runShell?.schema.safeParse({ command: "npm test", timeout_ms: 600_000 }).success).toBe(true);
  });

  it("synthesizes a 1-shot tool-free wrap-up report when ReActLoop stops at stepLimit without final text", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dc-wrapup-"));
    try {
      const config = makeConfig({ workspaceRoot: tmp, sessionsDir: tmp, maxStepsPerTurn: 1 });
      const bus = new AgentEventBus();
      bus.subscribe((ev) => {
        if (ev.type === "ask_continue") ev.resolve({ continueRunning: false });
      });
      const session = new SessionStore(tmp, tmp, config.model);
      const ctxMgr = new ContextManager(config, []);
      let calls = 0;
      const seenToolsPerCall: number[] = [];
      const provider: LLMProvider = {
        name: "mock",
        async *stream(req): AsyncIterable<StreamChunk> {
          calls += 1;
          seenToolsPerCall.push(req.tools?.length ?? 0);
          if (calls === 1) {
            yield { type: "tool_call_delta", index: 0, id: "c1", name: "noop", argumentsDelta: "{}" };
            yield { type: "tool_call_done", index: 0 };
            yield { type: "done", finishReason: "tool_calls" };
          } else {
            yield { type: "text_delta", delta: "Wrap-up summary: checked files and verified state." };
            yield { type: "done", finishReason: "stop" };
          }
        },
      };
      const pipeline = {
        getToolSchemas: () => [{ name: "noop", description: "noop", parameters: { type: "object", properties: {} } }],
        executeBatch: async (batch: { turnId: string; step: number }) => ({
          turnId: batch.turnId,
          step: batch.step,
          results: [{ callId: "c1", toolName: "noop", content: "ok", isError: false, durationMs: 1 }],
        }),
      };
      const loop = new ReActLoop(config, ctxMgr, provider, pipeline, bus, () => [], () => 0);
      const res = await loop.runTurn(session, "Inspect repo", new AbortController().signal);
      expect(calls).toBe(2);
      expect(seenToolsPerCall).toEqual([1, 0]);
      expect(res.finalText).toContain("Wrap-up summary");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("wires SkillLoader into subagents and exposes interactive headless browser tools to Verification & Coordinator", async () => {
    for (const id of ["explore", "plan", "verification", "code-reviewer"]) {
      const role = BUILTIN_AGENT_ROLES.find((r) => r.id === id);
      expect(role?.tools).toContain("load_skill");
    }
    const verificationRole = BUILTIN_AGENT_ROLES.find((r) => r.id === "verification");
    for (const toolName of HEADLESS_BROWSER_TOOL_NAMES) {
      expect(verificationRole?.tools).toContain(toolName);
      expect(COORDINATOR_MODE_ALLOWED_TOOLS.has(toolName)).toBe(true);
    }

    const fakeLoader = {
      getSkill: (name: string) =>
        name === "ui-ux-pro-max"
          ? { name: "ui-ux-pro-max", description: "UI design", filePath: "/skills/ui-ux-pro-max/SKILL.md", scope: "user" as const, source: "~/.agents/skills" }
          : undefined,
      listSkills: () => [{ name: "ui-ux-pro-max" }],
      readSkillBody: (name: string) => (name === "ui-ux-pro-max" ? "# UI/UX Guide" : null),
    } as unknown as SkillLoader;

    const skillTool = createSubagentSkillTool(fakeLoader);
    const ctx = { workspaceRoot: process.cwd(), sessionId: "s1", abortSignal: new AbortController().signal, sandbox: undefined as never };
    const firstLoad = await skillTool.execute({ name: "ui-ux-pro-max" }, ctx);
    expect(firstLoad.isError).toBeFalsy();
    expect(firstLoad.output).toContain("# UI/UX Guide");
    const secondLoad = await skillTool.execute({ name: "ui-ux-pro-max" }, ctx);
    expect(secondLoad.output).toContain("already loaded");

    const session = new HeadlessBrowserSession();
    const tools = session.createTools({ deferred: false });
    expect(tools.map((t) => t.name)).toEqual([...HEADLESS_BROWSER_TOOL_NAMES]);
    const openTool = tools[0]!;
    await expect(openTool.execute({ url: "https://example.com" }, ctx)).rejects.toThrow(/non-loopback/i);
    await session.dispose();
  });
});
