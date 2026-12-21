import { describe, expect, it, vi } from "vitest";
import type { DanCoderConfig } from "../../contracts/types.js";
import { resolveSubagentModelSpec, createSubagentWorktreeTool } from "../subagentLifecycle.js";
import { TeamCollaborationHub } from "../teamCollaboration.js";
import { createAcpWorkflowTools, type WorkflowToolHost } from "../../workflow/toolFactory.js";
import { normalizeToolArguments } from "../../tools/toolCallAdapter.js";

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
});
