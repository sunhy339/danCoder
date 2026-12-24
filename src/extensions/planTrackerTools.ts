import { z } from "zod";
import type {
  PermissionMode,
  PlanState,
  PlanStep,
  ToolDefinition,
} from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";

export interface PlanTrackerToolHost {
  getPlan(): PlanState | null;
  update(goal: string, steps: PlanStep[]): PlanState;
  addStep(input: {
    title: string;
    description?: string;
    blockedBy?: string[];
    goal?: string;
  }): { step: PlanStep; state: PlanState };
  updateStep(input: {
    taskId: string;
    title?: string;
    description?: string;
    status?: PlanStep["status"] | "deleted";
    addBlockedBy?: string[];
  }): {
    ok: boolean;
    error?: string;
    step?: PlanStep;
    deleted?: boolean;
    verificationNudge?: string;
    state?: PlanState;
  };
  formatSnapshot(): string;
  readonly eventBus: AgentEventBus;
  readonly getPermissionMode?: () => PermissionMode;
  readonly setPermissionMode?: (mode: PermissionMode) => void;
}

/**
 * Read-only meta-tool so it is always allowed even inside read-only /plan mode.
 */
export function buildUpdatePlanTool(host: PlanTrackerToolHost): ToolDefinition<{
  goal: string;
  steps: Array<{ id?: string; title: string; status: "pending" | "in_progress" | "done" | "failed" }>;
}> {
  return {
    name: "update_plan",
    description:
      "Create or dynamically revise a structured step-by-step plan (persisted to plan.md and shown live in UI). SKIP for simple 1–2 file fixes or direct questions. For greenfield apps or complex tasks, decompose into 5–12 concrete engineering milestones (never collapse an entire app into 2–3 vague items). The plan is a LIVING checklist: whenever you discover missing work, bugs, finer subtasks, or receive new user follow-up requirements, proactively add, split, reorder, or revise steps by sending the updated full ordered list. Batch update_plan in parallel with your next working tool call.",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({
      goal: z.string().min(1),
      steps: z
        .array(
          z.object({
            id: z.string().optional(),
            title: z.string().min(1),
            status: z.enum(["pending", "in_progress", "done", "failed"]),
          }),
        )
        .min(1)
        .max(20),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        goal: { type: "string", description: "Short summary of the overall task goal" },
        steps: {
          type: "array",
          description: "Full ordered list of steps (1-20 items; freely add, split, or revise as work evolves)",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Optional step ID" },
              title: { type: "string", description: "Short imperative step title" },
              status: {
                type: "string",
                enum: ["pending", "in_progress", "done", "failed"],
              },
            },
            required: ["title", "status"],
          },
        },
      },
      required: ["goal", "steps"],
    },
    execute: async (args) => {
      const existingById = new Map((host.getPlan()?.steps ?? []).map((s) => [s.id, s]));
      const normalized: PlanStep[] = args.steps.map((s, idx) => {
        const id = s.id || `s${idx + 1}`;
        const prev = existingById.get(id);
        return {
          id,
          title: s.title,
          status: s.status,
          description: prev?.description,
          blockedBy: prev?.blockedBy ? [...prev.blockedBy] : undefined,
        };
      });
      const saved = host.update(args.goal, normalized);
      const done = normalized.filter((s) => s.status === "done").length;
      return {
        output: `Plan updated (${done}/${normalized.length} done) and saved to ${saved.planFilePath}.`,
      };
    },
  };
}

/**
 * Symmetric EnterPlanMode tool: allows the agent to proactively enter read-only Plan mode
 * for complex architectural design or multi-file planning before requesting execution approval.
 */
export function buildEnterPlanTool(host: PlanTrackerToolHost): ToolDefinition<{ reason?: string }> {
  return {
    name: "enter_plan_mode",
    description:
      "Switch the session into read-only Plan mode to explore the codebase and design a structured plan with update_plan before making any file edits or running shell commands.",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({
      reason: z.string().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Optional brief reason for entering Plan mode" },
      },
    },
    execute: async (args) => {
      if (host.getPermissionMode && host.getPermissionMode() === "plan") {
        return { output: "Already in read-only Plan mode. Continue exploring and call update_plan + exit_plan_mode when ready." };
      }
      host.setPermissionMode?.("plan");
      const why = args.reason?.trim() ? ` (${args.reason.trim()})` : "";
      return {
        output: `Switched to read-only Plan mode${why}. Write/shell tools are now disabled until you call update_plan(goal, steps) and exit_plan_mode for user approval.`,
      };
    },
  };
}

/**
 * Claude Code-style ExitPlanMode tool: pauses to show an interactive approval card in TUI,
 * and seamlessly switches to auto-edit or default mode on approval to continue executing in-turn.
 */
export function buildExitPlanTool(host: PlanTrackerToolHost): ToolDefinition<{ summary?: string }> {
  return {
    name: "exit_plan_mode",
    description:
      "Call this in Plan mode once you have created the plan with update_plan and are ready to ask the user to approve and start executing it.",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({
      summary: z.string().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        summary: { type: "string", description: "Optional brief summary of the plan" },
      },
    },
    execute: async (_args, ctx) => {
      if (host.getPermissionMode && host.getPermissionMode() !== "plan") {
        return { output: "Already in execution mode; proceed with implementation." };
      }
      const current = host.getPlan();
      if (!current || current.steps.length === 0) {
        return {
          output: "No plan has been created yet. Call update_plan(goal, steps) first before calling exit_plan_mode.",
          isError: true,
        };
      }

      const decision = await host.eventBus.requestPlanApproval(current, ctx.abortSignal);
      if (decision.decision === "approve_auto_edit") {
        host.setPermissionMode?.("auto-edit");
        return {
          output:
            "User approved the plan and switched to auto-edit mode. Start executing step 1 immediately, updating step statuses via update_plan as you go.",
        };
      }
      if (decision.decision === "approve_default") {
        host.setPermissionMode?.("default");
        return {
          output:
            "User approved the plan and switched to default mode (edits/shell will prompt for confirmation). Start executing step 1 immediately, updating step statuses via update_plan as you go.",
        };
      }
      return {
        output: `User chose to stay in Plan mode.${decision.feedback ? ` Feedback: ${decision.feedback}` : " Ask what they would like to adjust in the plan."}`,
        isError: true,
      };
    },
  };
}

/**
 * Incremental Living-Task CRUD tools (task_create, task_update, task_list).
 */
export function buildTaskTools(host: PlanTrackerToolHost): ToolDefinition<any>[] {
  const createTool: ToolDefinition<{
    title: string;
    description?: string;
    blocked_by?: string[];
    goal?: string;
  }> = {
    name: "task_create",
    description:
      "Incrementally add a single concrete task to the active session plan (without rewriting the whole list). Use this whenever you start a multi-step build or discover new subtasks, bugs, edge cases, or follow-up requirements mid-execution. Supports dependency edges via blocked_by.",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({
      title: z.string().min(1).max(160),
      description: z.string().max(600).optional(),
      blocked_by: z.array(z.string().min(1)).optional(),
      goal: z.string().min(1).max(200).optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short imperative title for this task" },
        description: { type: "string", description: "Optional acceptance criteria or module details" },
        blocked_by: {
          type: "array",
          items: { type: "string" },
          description: "Optional prerequisite task IDs (e.g. ['s1']) that must finish first",
        },
        goal: { type: "string", description: "Optional overall goal (sets plan goal if none exists yet)" },
      },
      required: ["title"],
    },
    execute: async (args) => {
      const { step, state } = host.addStep({
        title: args.title,
        description: args.description,
        blockedBy: args.blocked_by,
        goal: args.goal,
      });
      const done = state.steps.filter((s) => s.status === "done").length;
      return {
        output: `Created task ${step.id}: "${step.title}" (${done}/${state.steps.length} done).`,
      };
    },
  };

  const updateTool: ToolDefinition<{
    task_id: string;
    status?: "pending" | "in_progress" | "done" | "failed" | "deleted";
    title?: string;
    description?: string;
    add_blocked_by?: string[];
  }> = {
    name: "task_update",
    description:
      "Incrementally update a single task by task_id (change status to in_progress/done/failed/deleted, refine title/description, or add dependencies). Prefer this over rewriting the entire list when tracking progress.",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({
      task_id: z.string().min(1),
      status: z.enum(["pending", "in_progress", "done", "failed", "deleted"]).optional(),
      title: z.string().min(1).max(160).optional(),
      description: z.string().max(600).optional(),
      add_blocked_by: z.array(z.string().min(1)).optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        task_id: { type: "string", description: "Task ID to update (e.g. 's1')" },
        status: {
          type: "string",
          enum: ["pending", "in_progress", "done", "failed", "deleted"],
          description: "New status (use 'deleted' to remove an obsolete task)",
        },
        title: { type: "string", description: "Optional revised title" },
        description: { type: "string", description: "Optional revised details or outcome notes" },
        add_blocked_by: {
          type: "array",
          items: { type: "string" },
          description: "Additional prerequisite task IDs",
        },
      },
      required: ["task_id"],
    },
    execute: async (args) => {
      const res = host.updateStep({
        taskId: args.task_id,
        status: args.status,
        title: args.title,
        description: args.description,
        addBlockedBy: args.add_blocked_by,
      });
      if (!res.ok) {
        return { output: res.error || `Failed to update task "${args.task_id}".`, isError: true };
      }
      if (res.deleted) {
        return { output: `Deleted task ${args.task_id}. Remaining tasks: ${res.state?.steps.length ?? 0}.` };
      }
      const done = res.state?.steps.filter((s) => s.status === "done").length ?? 0;
      const total = res.state?.steps.length ?? 0;
      let out = `Updated task ${res.step!.id} [${res.step!.status}]: "${res.step!.title}" (${done}/${total} done).`;
      if (res.verificationNudge) {
        out += `\n\n${res.verificationNudge}`;
      }
      return { output: out };
    },
  };

  const listTool: ToolDefinition<Record<string, never>> = {
    name: "task_list",
    description:
      "Inspect all tasks in the active plan with their IDs, statuses, readiness, and dependency edges.",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({}),
    jsonSchema: { type: "object", properties: {} },
    execute: async () => ({ output: host.formatSnapshot() }),
  };

  return [createTool, updateTool, listTool];
}
