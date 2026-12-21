import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import type { AcpPipelineRunReport, AcpWorkflowDefinition, AcpWorkflowNode } from "./types.js";

export interface WorkflowToolHost {
  runAgent(
    agentId: string,
    prompt: string,
    opts?: {
      reuseSession?: boolean;
      timeoutMs?: number;
      model?: string;
      effort?: string;
      provider?: string;
      cwd?: string;
      abortSignal?: AbortSignal;
    },
  ): Promise<{ text: string; stopReason: string; durationMs: number; toolEvents: unknown[]; model?: string }>;
  listAgents?: () => Array<{ id: string; name: string; available: boolean }>;
  listConfiguredAgents?: () => Array<{ id: string; name: string; disabled?: boolean }>;
  listWorkflows(): AcpWorkflowDefinition[];
  runPipeline(opts: {
    workflowId?: string;
    workflowName?: string;
    goal: string;
    inputs?: Record<string, string>;
    nodes: AcpWorkflowNode[];
    abortSignal?: AbortSignal;
  }): Promise<AcpPipelineRunReport>;
  formatPipelineReportMarkdown(report: AcpPipelineRunReport): string;
}

export function createAcpWorkflowTools(host: WorkflowToolHost): ToolDefinition<any>[] {
  // Prefer zero-I/O in-memory config list to avoid blocking startup with synchronous `where`/`which` probes
  const availableExternal = host.listConfiguredAgents
    ? host.listConfiguredAgents().filter((a) => !a.disabled && a.id !== "dancoder")
    : (host.listAgents?.() ?? []).filter((a) => a.available && a.id !== "dancoder");
  const availableHint =
    availableExternal.length > 0
      ? ` Configured external harnesses: ${availableExternal.map((a) => `'${a.id}' (${a.name})`).join(", ")}.`
      : " (No external ACP harnesses currently configured.)";

  const delegateTool: ToolDefinition<{
    agent: string;
    prompt: string;
    model?: string;
    effort?: string;
    provider?: string;
    cwd?: string;
    reuse_session?: boolean;
    timeout_ms?: number;
  }> = {
    name: "delegate_acp_agent",
    description:
      `Delegate a task (e.g., cross-family code/architecture audit, independent review, or specialized work) to an external ACP-compliant coding agent harness.${availableHint}`,
    readOnly: false,
    riskLevel: "moderate",
    deferred: availableExternal.length === 0,
    schema: z.object({
      agent: z.string().min(1),
      prompt: z.string().min(1),
      model: z.string().min(1).optional(),
      effort: z.string().min(1).optional(),
      provider: z.string().min(1).optional(),
      cwd: z.string().min(1).optional(),
      reuse_session: z.boolean().optional(),
      timeout_ms: z.number().int().min(5000).max(900_000).optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        agent: { type: "string", description: "Target ACP harness id (e.g. 'antigravity', 'claude-code', 'codex', 'gemini')" },
        prompt: { type: "string", description: "Self-contained task prompt to send to the target ACP harness" },
        model: { type: "string", description: "Optional model override for the target ACP harness" },
        effort: { type: "string", description: "Optional reasoning effort (e.g. 'medium', 'high')" },
        provider: { type: "string", description: "Optional BYOK provider profile name for external CLI harnesses" },
        cwd: { type: "string", description: "Optional working directory override" },
        reuse_session: { type: "boolean", description: "Reuse existing ACP session for this agent (default false)" },
        timeout_ms: { type: "integer", description: "Optional timeout in ms (5000-900000, default 300000)" },
      },
      required: ["agent", "prompt"],
    },
    execute: async (args, ctx) => {
      const res = await host.runAgent(args.agent, args.prompt, {
        model: args.model,
        effort: args.effort,
        provider: args.provider,
        cwd: args.cwd,
        reuseSession: args.reuse_session,
        timeoutMs: args.timeout_ms ?? 300_000,
        abortSignal: ctx.abortSignal,
      });
      const modelTag = res.model ? ` · model=${res.model}` : "";
      const toolSummary =
        res.toolEvents.length > 0 ? `\n[ACP 工具调用事件: ${res.toolEvents.length} 次]` : "";
      return {
        output: `[ACP:${args.agent}${modelTag} · ${res.stopReason} · ${res.durationMs}ms]${toolSummary}\n\n${res.text || "(无文本输出)"}`,
      };
    },
  };

  const savedListHint = host
    .listWorkflows()
    .map((w) => `"${w.id}" (${w.name})`)
    .join(", ");

  const pipelineTool: ToolDefinition<{
    workflow_id?: string;
    workflow_name?: string;
    goal: string;
    inputs?: Record<string, string>;
    nodes?: AcpWorkflowNode[];
  }> = {
    name: "run_acp_pipeline",
    description: `Execute a saved or ad-hoc multi-harness DAG workflow (Workflow-as-a-Tool). Prefer passing workflow_id to invoke a saved template directly (available: ${savedListHint || "none"}), or supply custom nodes.`,
    readOnly: false,
    riskLevel: "moderate",
    deferred: true,
    schema: z.object({
      workflow_id: z.string().optional(),
      workflow_name: z.string().optional(),
      goal: z.string().min(1),
      inputs: z.record(z.string(), z.string()).optional(),
      nodes: z
        .array(
          z.object({
            id: z.string().min(1),
            name: z.string().min(1),
            agent: z.string().min(1),
            promptTemplate: z.string().min(1),
            dependsOn: z.array(z.string()).optional(),
            continueOnError: z.boolean().optional(),
            timeoutMs: z.number().int().min(5000).max(900_000).optional(),
          }),
        )
        .min(1)
        .max(12)
        .optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        workflow_id: {
          type: "string",
          description: `Saved workflow template ID or name to execute directly (e.g. ${savedListHint || "self-healing-dev"})`,
        },
        workflow_name: { type: "string", description: "Optional workflow name when using ad-hoc nodes" },
        goal: { type: "string", description: "Overall workflow goal (injected as {{goal}})" },
        inputs: { type: "object", description: "Optional key-value inputs for Start node form fields" },
        nodes: {
          type: "array",
          description: "Optional custom DAG nodes if workflow_id is omitted",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              name: { type: "string" },
              agent: { type: "string" },
              promptTemplate: { type: "string" },
              dependsOn: { type: "array", items: { type: "string" } },
              continueOnError: { type: "boolean" },
            },
            required: ["id", "name", "agent", "promptTemplate"],
          },
        },
      },
      required: ["goal"],
    },
    execute: async (args, ctx) => {
      let resolvedNodes = args.nodes;
      let resolvedName = args.workflow_name;
      let resolvedId = args.workflow_id;
      if (args.workflow_id?.trim()) {
        const matched = host.listWorkflows().find(
          (w) => w.id === args.workflow_id!.trim() || w.name === args.workflow_id!.trim(),
        );
        if (!matched) {
          return {
            output: `找不到编排模板 "${args.workflow_id}"。可用模板：${host
              .listWorkflows()
              .map((w) => w.id)
              .join(", ")}`,
            isError: true,
          };
        }
        resolvedNodes = matched.nodes;
        resolvedName = matched.name;
        resolvedId = matched.id;
      }
      if (!resolvedNodes || resolvedNodes.length === 0) {
        return { output: "请提供 workflow_id 或至少 1 个 nodes 节点。", isError: true };
      }
      const report = await host.runPipeline({
        workflowId: resolvedId,
        workflowName: resolvedName,
        goal: args.goal,
        inputs: args.inputs,
        nodes: resolvedNodes,
        abortSignal: ctx.abortSignal,
      });
      return {
        output: host.formatPipelineReportMarkdown(report),
        isError: !report.ok,
      };
    },
  };

  return [delegateTool, pipelineTool];
}
