import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type {
  PermissionMode,
  PlanState,
  PlanStep,
  ToolDefinition,
} from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";

function statusMark(status: PlanStep["status"]): string {
  switch (status) {
    case "done":
      return "[x]";
    case "in_progress":
      return "[>]";
    case "failed":
      return "[!]";
    default:
      return "[ ]";
  }
}

/**
 * Node: plan_tracker
 * Explicit Working Memory for /plan decomposition and step-by-step execution.
 * Persists plan.md + plan.json inside the active session directory and emits plan_update events.
 */
export class PlanTracker {
  private current: PlanState | null = null;
  private sessionDir: string;

  constructor(
    sessionDir: string,
    private readonly eventBus: AgentEventBus,
    private readonly getPermissionMode?: () => PermissionMode,
    private readonly setPermissionMode?: (mode: PermissionMode) => void,
  ) {
    this.sessionDir = sessionDir;
    this.loadFromSessionDir();
  }

  switchSessionDir(sessionDir: string): void {
    this.sessionDir = sessionDir;
    this.loadFromSessionDir();
    this.eventBus.emit({ type: "plan_update", plan: this.current });
  }

  getPlan(): PlanState | null {
    return this.current;
  }

  clear(): void {
    this.current = null;
    this.eventBus.emit({ type: "plan_update", plan: null });
  }

  private getJsonPath(): string {
    return path.join(this.sessionDir, "plan.json");
  }

  private getMarkdownPath(): string {
    return path.join(this.sessionDir, "plan.md");
  }

  private loadFromSessionDir(): void {
    const jsonPath = this.getJsonPath();
    if (!fs.existsSync(jsonPath)) {
      this.current = null;
      return;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as PlanState;
      if (parsed && Array.isArray(parsed.steps)) {
        this.current = { ...parsed, planFilePath: this.getMarkdownPath() };
      } else {
        this.current = null;
      }
    } catch {
      this.current = null;
    }
  }

  update(goal: string, steps: PlanStep[]): PlanState {
    fs.mkdirSync(this.sessionDir, { recursive: true });
    const mdPath = this.getMarkdownPath();
    const state: PlanState = {
      goal: goal.trim(),
      steps,
      planFilePath: mdPath,
      updatedAt: Date.now(),
    };
    this.current = state;

    fs.writeFileSync(this.getJsonPath(), JSON.stringify(state, null, 2), "utf8");
    fs.writeFileSync(mdPath, this.renderMarkdown(state), "utf8");

    this.eventBus.emit({ type: "plan_update", plan: state });
    return state;
  }

  renderMarkdown(state: PlanState): string {
    const doneCount = state.steps.filter((s) => s.status === "done").length;
    const lines = [
      `# Plan: ${state.goal}`,
      "",
      `Progress: ${doneCount}/${state.steps.length}`,
      "",
      ...state.steps.map((s, i) => `- ${statusMark(s.status)} ${i + 1}. ${s.title}`),
      "",
    ];
    return lines.join("\n");
  }

  /**
   * Builds trailing <system-reminder> ONLY in read-only plan mode.
   * During execution, update_plan tool calls/results already live stably in message history,
   * so avoiding a mutating ephemeral tail message preserves 100% KV-cache prefix stability.
   */
  buildDynamicReminder(permissionMode: PermissionMode): string | null {
    if (permissionMode !== "plan") {
      return null;
    }

    const parts: string[] = [
      "PLAN MODE ACTIVE (read-only): Do NOT edit files, write files, or run shell commands. First inspect only relevant files, call update_plan(goal, steps) in parallel with your final inspection or once ready, and then call exit_plan_mode so the user can approve the plan and start execution.",
    ];

    if (this.current && this.current.steps.length > 0) {
      const done = this.current.steps.filter((s) => s.status === "done").length;
      const summaryLines = this.current.steps.map(
        (s, i) => `  ${statusMark(s.status)} ${i + 1}. ${s.title}`,
      );
      parts.push(
        `Current Plan (${done}/${this.current.steps.length} done) — Goal: ${this.current.goal}\n${summaryLines.join("\n")}`,
      );
    }

    return parts.join("\n\n");
  }

  /**
   * Read-only meta-tool so it is always allowed even inside read-only /plan mode.
   */
  createTool(): ToolDefinition<{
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
        const normalized: PlanStep[] = args.steps.map((s, idx) => ({
          id: s.id || `s${idx + 1}`,
          title: s.title,
          status: s.status,
        }));
        const saved = this.update(args.goal, normalized);
        const done = normalized.filter((s) => s.status === "done").length;
        return {
          output: `Plan updated (${done}/${normalized.length} done) and saved to ${saved.planFilePath}.`,
        };
      },
    };
  }

  /**
   * Claude Code-style ExitPlanMode tool: pauses to show an interactive approval card in TUI,
   * and seamlessly switches to auto-edit or default mode on approval to continue executing in-turn.
   */
  createExitPlanTool(): ToolDefinition<{ summary?: string }> {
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
        if (this.getPermissionMode && this.getPermissionMode() !== "plan") {
          return { output: "Already in execution mode; proceed with implementation." };
        }
        if (!this.current || this.current.steps.length === 0) {
          return {
            output: "No plan has been created yet. Call update_plan(goal, steps) first before calling exit_plan_mode.",
            isError: true,
          };
        }

        const decision = await this.eventBus.requestPlanApproval(this.current, ctx.abortSignal);
        if (decision.decision === "approve_auto_edit") {
          this.setPermissionMode?.("auto-edit");
          return {
            output:
              "User approved the plan and switched to auto-edit mode. Start executing step 1 immediately, updating step statuses via update_plan as you go.",
          };
        }
        if (decision.decision === "approve_default") {
          this.setPermissionMode?.("default");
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
}
