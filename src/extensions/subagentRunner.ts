import path from "node:path";
import { z } from "zod";
import type {
  DanCoderConfig,
  LLMProvider,
  SandboxBackend,
  ToolDefinition,
} from "../contracts/types.js";
import { AgentEventBus } from "../core/eventBus.js";
import { ContextManager } from "../core/contextManager.js";
import { ReActLoop } from "../core/reactLoop.js";
import { SessionStore } from "../core/sessionStore.js";
import { createBuiltinTools } from "../tools/builtinTools.js";
import type { HookEngine } from "../tools/hookEngine.js";
import { PermissionGate } from "../tools/permissionGate.js";
import { ToolPipeline } from "../tools/toolPipeline.js";

export interface SubagentDependencies {
  config: DanCoderConfig;
  getProvider: () => LLMProvider;
  getSandbox: () => SandboxBackend;
  hookEngine: HookEngine;
  parentPermissionGate: PermissionGate;
  parentEventBus: AgentEventBus;
  getParentSessionDir: () => string;
}

/**
 * Node: subagent_runner
 * Spawns an isolated child ReActLoop + SessionStore so noisy codebase research or focused subtasks
 * never bloat the parent agent's context window. Prevents recursive delegation.
 */
export class SubagentRunner {
  constructor(private readonly deps: SubagentDependencies) {}

  createTool(): ToolDefinition<{
    role: string;
    task: string;
    read_only?: boolean;
    max_steps?: number;
  }> {
    return {
      name: "delegate_subagent",
      description:
        "Delegate a self-contained research or coding subtask to an isolated subagent with its own fresh context window. Returns only the concise final report to keep the main context clean.",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        role: z.string().min(1).max(60),
        task: z.string().min(1),
        read_only: z.boolean().optional(),
        max_steps: z.number().int().positive().max(20).optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          role: {
            type: "string",
            description: "Short role title for the subagent (e.g. 'Codebase Researcher', 'Test Reviewer')",
          },
          task: {
            type: "string",
            description: "Clear self-contained task description and what the subagent should return",
          },
          read_only: {
            type: "boolean",
            description: "Defaults to true (read_file/glob/grep only). Set false to allow edits/shell under parent permissions.",
          },
          max_steps: {
            type: "integer",
            description: "Maximum ReAct steps for this subagent (default 10, max 20)",
          },
        },
        required: ["role", "task"],
      },
      execute: async (args, ctx) => {
        const readOnly = args.read_only ?? true;
        const maxSteps = Math.min(args.max_steps ?? 10, 20);

        this.deps.parentEventBus.emit({
          type: "system_notice",
          level: "info",
          message: `[subagent:${args.role}] started (${readOnly ? "read-only" : "read-write"}, max ${maxSteps} steps)...`,
        });

        const childConfig: DanCoderConfig = {
          ...this.deps.config,
          maxStepsPerTurn: maxSteps,
          permissionMode: readOnly ? "plan" : this.deps.parentPermissionGate.getMode(),
        };

        const childBus = new AgentEventBus();
        // Forward any permission approval requests from a read-write subagent to the parent UI
        childBus.subscribe((ev) => {
          if (ev.type === "ask_approval") {
            void this.deps.parentEventBus
              .requestApproval(
                {
                  ...ev.request,
                  summary: `[subagent:${args.role}] ${ev.request.summary}`,
                },
                ctx.abortSignal,
              )
              .then(ev.resolve);
          } else if (ev.type === "ask_continue") {
            // Subagents stop cleanly at their step budget instead of prompting
            ev.resolve({ continueRunning: false });
          }
        });

        const subSessionsRoot = path.join(this.deps.getParentSessionDir(), "subagents");
        const childSession = new SessionStore(
          subSessionsRoot,
          childConfig.workspaceRoot,
          childConfig.model,
        );

        const allBuiltin = createBuiltinTools();
        const childTools = readOnly ? allBuiltin.filter((t) => t.readOnly) : allBuiltin;

        const childGate = readOnly
          ? new PermissionGate("plan", childBus, childConfig.permissions)
          : new PermissionGate(childConfig.permissionMode, childBus, childConfig.permissions);

        const childPipeline = new ToolPipeline(
          childConfig,
          childTools,
          this.deps.hookEngine,
          childGate,
          this.deps.getSandbox(),
          childBus,
          () => childSession.outputsDir,
          () => childSession.sessionId,
        );

        const childContext = new ContextManager(childConfig, [
          `Subagent Role: ${args.role}\nYou are running in an isolated subagent context (${readOnly ? "READ-ONLY" : "READ-WRITE"}). Focus strictly on the delegated task and return a concise, high-density structured summary (STRICTLY under 100 lines / 1500 words; use compact bullet points and exact file paths, avoid verbose essays so your report fits cleanly without truncation).`,
        ]);

        const childLoop = new ReActLoop(
          childConfig,
          childContext,
          this.deps.getProvider(),
          childPipeline,
          childBus,
          () => [],
          () => 0,
        );

        const ac = new AbortController();
        const onParentAbort = () => ac.abort();
        ctx.abortSignal?.addEventListener("abort", onParentAbort, { once: true });

        try {
          const result = await childLoop.runTurn(childSession, args.task, ac.signal);
          this.deps.parentEventBus.emit({
            type: "system_notice",
            level: "info",
            message: `[subagent:${args.role}] finished (${result.usage.totalTokens} tokens${result.aborted ? ", aborted" : ""}).`,
          });

          const header = `[Subagent Report · ${args.role} | tokens: ${result.usage.totalTokens} | session: ${childSession.sessionId}]`;
          return {
            output: `${header}\n\n${result.finalText || "(Subagent returned empty output)"}`,
            isError: result.aborted && !result.finalText,
          };
        } finally {
          ctx.abortSignal?.removeEventListener("abort", onParentAbort);
        }
      },
    };
  }
}
