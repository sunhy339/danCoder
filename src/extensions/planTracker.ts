import crypto from "node:crypto";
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
    for (const p of [this.getJsonPath(), this.getMarkdownPath()]) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // best-effort cleanup
      }
    }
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

  private atomicWriteFile(targetPath: string, content: string): void {
    const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmpPath, content, "utf8");
    fs.renameSync(tmpPath, targetPath);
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

    this.atomicWriteFile(this.getJsonPath(), JSON.stringify(state, null, 2));
    this.atomicWriteFile(mdPath, this.renderMarkdown(state));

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
      ...state.steps.map((s, i) => {
        const deps = s.blockedBy && s.blockedBy.length > 0 ? ` (blockedBy: ${s.blockedBy.join(", ")})` : "";
        const desc = s.description ? ` — ${s.description}` : "";
        return `- ${statusMark(s.status)} ${i + 1}. ${s.title}${deps}${desc}`;
      }),
      "",
    ];
    return lines.join("\n");
  }

  private nextStepId(steps: PlanStep[]): string {
    let maxNum = 0;
    for (const s of steps) {
      const m = /^s(\d+)$/i.exec(s.id.trim());
      if (m) {
        const n = Number(m[1]);
        if (n > maxNum) maxNum = n;
      }
    }
    return `s${Math.max(maxNum, steps.length) + 1}`;
  }

  /**
   * Appends a single new step incrementally without requiring the caller to rewrite the entire list.
   */
  addStep(input: {
    title: string;
    description?: string;
    blockedBy?: string[];
    goal?: string;
  }): { step: PlanStep; state: PlanState } {
    const existingSteps = this.current ? [...this.current.steps] : [];
    const goal = input.goal?.trim() || this.current?.goal || input.title.trim();
    const id = this.nextStepId(existingSteps);
    const cleanedDeps = (input.blockedBy ?? [])
      .map((d) => d.trim())
      .filter((d) => d && d !== id);
    const step: PlanStep = {
      id,
      title: input.title.trim(),
      description: input.description?.trim() || undefined,
      status: "pending",
      blockedBy: cleanedDeps.length > 0 ? [...new Set(cleanedDeps)] : undefined,
    };
    const state = this.update(goal, [...existingSteps, step]);
    return { step, state };
  }

  /**
   * Updates (or deletes) a single step by ID with dependency blocking checks and close-out verification nudges.
   */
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
  } {
    if (!this.current || this.current.steps.length === 0) {
      return { ok: false, error: `No active plan exists; cannot update task "${input.taskId}". Create tasks with task_create or update_plan first.` };
    }
    const targetId = input.taskId.trim();
    const idx = this.current.steps.findIndex((s) => s.id === targetId);
    if (idx < 0) {
      return {
        ok: false,
        error: `Task "${targetId}" not found. Existing task IDs: ${this.current.steps.map((s) => s.id).join(", ")}`,
      };
    }

    const steps = this.current.steps.map((s) => ({
      ...s,
      blockedBy: s.blockedBy ? [...s.blockedBy] : undefined,
    }));
    const target = steps[idx];

    if (input.status === "deleted") {
      steps.splice(idx, 1);
      for (const s of steps) {
        if (s.blockedBy && s.blockedBy.length > 0) {
          const filtered = s.blockedBy.filter((d) => d !== targetId);
          s.blockedBy = filtered.length > 0 ? filtered : undefined;
        }
      }
      const state = this.update(this.current.goal, steps);
      return { ok: true, deleted: true, state };
    }

    // Dependency guard: block transitioning to in_progress or done while prerequisites remain unfinished
    if (
      (input.status === "in_progress" || input.status === "done") &&
      input.status !== target.status &&
      target.blockedBy &&
      target.blockedBy.length > 0
    ) {
      const doneIds = new Set(steps.filter((s) => s.status === "done").map((s) => s.id));
      const waitingOn = target.blockedBy.filter((depId) =>
        steps.some((s) => s.id === depId) && !doneIds.has(depId),
      );
      if (waitingOn.length > 0) {
        return {
          ok: false,
          error: `Task [${targetId}] is blocked by unfinished prerequisite(s): ${waitingOn.join(", ")}. Complete those first or remove the dependency before marking [${targetId}] as ${input.status}.`,
        };
      }
    }

    if (input.title?.trim()) target.title = input.title.trim();
    if (input.description !== undefined) {
      target.description = input.description.trim() || undefined;
    }
    if (input.status) target.status = input.status;
    if (input.addBlockedBy && input.addBlockedBy.length > 0) {
      const cleanedNewDeps = input.addBlockedBy
        .map((d) => d.trim())
        .filter((d) => d && d !== targetId);
      const merged = new Set([...(target.blockedBy ?? []), ...cleanedNewDeps]);
      // Detect transitive circular dependencies (e.g. target -> dep -> ... -> target)
      const stepMap = new Map(steps.map((s) => [s.id, s]));
      const reachesTarget = (startId: string): boolean => {
        const visited = new Set<string>();
        const stack = [startId];
        while (stack.length > 0) {
          const cur = stack.pop()!;
          if (cur === targetId) return true;
          if (visited.has(cur)) continue;
          visited.add(cur);
          const node = stepMap.get(cur);
          if (node?.blockedBy) {
            for (const dep of node.blockedBy) stack.push(dep);
          }
        }
        return false;
      };
      const cyclic = cleanedNewDeps.filter((dep) => reachesTarget(dep));
      if (cyclic.length > 0) {
        return {
          ok: false,
          error: `Cannot add dependency [${cyclic.join(", ")}] to task [${targetId}]: would create a circular dependency cycle.`,
        };
      }
      target.blockedBy = merged.size > 0 ? [...merged] : undefined;
    }

    const state = this.update(this.current.goal, steps);

    // Structural verification nudge: when closing out a 3+ step plan with zero verification/test steps
    let verificationNudge: string | undefined;
    if (
      input.status === "done" &&
      steps.length >= 3 &&
      steps.every((s) => s.status === "done") &&
      !steps.some((s) => /verif|test|spec|check|smoke|e2e|lint|typecheck|qa|audit|验收|测试|验证|联调/i.test(`${s.title} ${s.description ?? ""}`))
    ) {
      verificationNudge =
        "NOTE: You just completed a 3+ step plan with no dedicated verification step. Before giving your final summary, add a verification task via task_create and run real build/test/runtime endpoint checks to verify end-to-end behavior.";
    }

    return { ok: true, step: target, verificationNudge, state };
  }

  getIncompleteSteps(): PlanStep[] {
    if (!this.current) return [];
    return this.current.steps.filter((s) => s.status === "pending" || s.status === "in_progress");
  }

  formatSnapshot(): string {
    if (!this.current || this.current.steps.length === 0) {
      return "No tasks in the current plan.";
    }
    const doneIds = new Set(this.current.steps.filter((s) => s.status === "done").map((s) => s.id));
    const doneCount = doneIds.size;
    const lines = [
      `Plan Goal: ${this.current.goal} (${doneCount}/${this.current.steps.length} done)`,
      ...this.current.steps.map((s) => {
        const waiting = (s.blockedBy ?? []).filter(
          (id) => this.current!.steps.some((x) => x.id === id) && !doneIds.has(id),
        );
        const readyTag =
          s.status === "pending" && waiting.length === 0
            ? " [ready]"
            : waiting.length > 0
              ? ` [blocked by: ${waiting.join(", ")}]`
              : "";
        return `  ${statusMark(s.status)} ${s.id}: ${s.title}${readyTag}${s.description ? ` — ${s.description}` : ""}`;
      }),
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
        const existingById = new Map((this.current?.steps ?? []).map((s) => [s.id, s]));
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
        const saved = this.update(args.goal, normalized);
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
  createEnterPlanTool(): ToolDefinition<{ reason?: string }> {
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
        if (this.getPermissionMode && this.getPermissionMode() === "plan") {
          return { output: "Already in read-only Plan mode. Continue exploring and call update_plan + exit_plan_mode when ready." };
        }
        this.setPermissionMode?.("plan");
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

  /**
   * Incremental Living-Task CRUD tools (task_create, task_update, task_list).
   * Unlike bulk update_plan, these let the agent add, split, refine, block, or delete individual steps
   * with minimal token overhead as discoveries happen mid-flight.
   */
  createTaskTools(): ToolDefinition<any>[] {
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
        const { step, state } = this.addStep({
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
        const res = this.updateStep({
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
      execute: async () => ({ output: this.formatSnapshot() }),
    };

    return [createTool, updateTool, listTool];
  }
}
