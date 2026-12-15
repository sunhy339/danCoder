import crypto from "node:crypto";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";

export interface TeamMessage {
  id: string;
  from: string;
  /** Target agent ID or "all" for team-wide broadcast */
  to: string;
  topic?: string;
  body: string;
  timestamp: number;
  readBy: Set<string>;
}

export type SharedTaskStatus = "pending" | "in_progress" | "done" | "blocked";

export interface SharedTaskItem {
  id: string;
  title: string;
  description?: string;
  status: SharedTaskStatus;
  owner?: string;
  dependsOn: string[];
  note?: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * In-memory Peer-to-Peer Mailbox + Shared Task Board for Coordinator and parallel Subagents.
 * Allows subagents to coordinate directly without routing every finding through the parent turn.
 */
export class TeamCollaborationHub {
  private readonly messages: TeamMessage[] = [];
  private readonly tasks = new Map<string, SharedTaskItem>();
  private taskSeq = 0;

  postMessage(input: { from: string; to: string; body: string; topic?: string }): TeamMessage {
    const msg: TeamMessage = {
      id: `msg-${crypto.randomBytes(4).toString("hex")}`,
      from: input.from.trim() || "unknown",
      to: input.to.trim() || "all",
      topic: input.topic?.trim() || undefined,
      body: input.body.trim(),
      timestamp: Date.now(),
      readBy: new Set([input.from.trim() || "unknown"]),
    };
    this.messages.push(msg);
    return msg;
  }

  readInbox(agentId: string, options?: { unreadOnly?: boolean; markAsRead?: boolean }): TeamMessage[] {
    const unreadOnly = options?.unreadOnly ?? false;
    const markAsRead = options?.markAsRead ?? true;
    const matched = this.messages.filter(
      (m) =>
        (m.to === agentId || m.to === "all") &&
        m.from !== agentId &&
        (!unreadOnly || !m.readBy.has(agentId)),
    );
    if (markAsRead) {
      for (const m of matched) {
        m.readBy.add(agentId);
      }
    }
    return matched;
  }

  createTask(input: {
    title: string;
    description?: string;
    owner?: string;
    dependsOn?: string[];
  }): SharedTaskItem {
    const id = `T${++this.taskSeq}`;
    const now = Date.now();
    const item: SharedTaskItem = {
      id,
      title: input.title.trim(),
      description: input.description?.trim() || undefined,
      status: "pending",
      owner: input.owner?.trim() || undefined,
      dependsOn: (input.dependsOn ?? []).map((d) => d.trim()).filter(Boolean),
      createdAt: now,
      updatedAt: now,
    };
    this.tasks.set(id, item);
    return item;
  }

  getUnresolvedDependencies(taskId: string): string[] {
    const task = this.tasks.get(taskId);
    if (!task) return [];
    return task.dependsOn.filter((depId) => {
      const dep = this.tasks.get(depId);
      return !dep || dep.status !== "done";
    });
  }

  claimTask(taskId: string, owner: string): { ok: true; task: SharedTaskItem } | { ok: false; error: string } {
    const task = this.tasks.get(taskId);
    if (!task) return { ok: false, error: `Task "${taskId}" not found.` };
    if (task.status === "done") return { ok: false, error: `Task "${taskId}" is already done.` };
    if (task.owner && task.owner !== owner && task.status === "in_progress") {
      return { ok: false, error: `Task "${taskId}" is already claimed by "${task.owner}".` };
    }
    const blockers = this.getUnresolvedDependencies(taskId);
    if (blockers.length > 0) {
      return {
        ok: false,
        error: `Task "${taskId}" is blocked by unfinished dependencies: ${blockers.join(", ")}.`,
      };
    }
    task.owner = owner;
    task.status = "in_progress";
    task.updatedAt = Date.now();
    return { ok: true, task };
  }

  updateTask(
    taskId: string,
    patch: { status?: SharedTaskStatus; owner?: string; note?: string },
  ): { ok: true; task: SharedTaskItem } | { ok: false; error: string } {
    const task = this.tasks.get(taskId);
    if (!task) return { ok: false, error: `Task "${taskId}" not found.` };
    if (patch.status) task.status = patch.status;
    if (patch.owner !== undefined) task.owner = patch.owner.trim() || undefined;
    if (patch.note !== undefined) task.note = patch.note.trim() || undefined;
    task.updatedAt = Date.now();
    return { ok: true, task };
  }

  listTasks(): Array<SharedTaskItem & { blockedBy: string[] }> {
    return [...this.tasks.values()].map((t) => ({
      ...t,
      blockedBy: this.getUnresolvedDependencies(t.id),
    }));
  }

  listAllMessages(): TeamMessage[] {
    return [...this.messages];
  }

  formatBoardSummary(): string {
    const items = this.listTasks();
    if (items.length === 0) return "(shared task board is empty)";
    return items
      .map((t) => {
        const owner = t.owner ? ` @${t.owner}` : "";
        const blocked = t.blockedBy.length > 0 ? ` [blocked by: ${t.blockedBy.join(", ")}]` : "";
        const note = t.note ? ` — ${t.note}` : "";
        return `[${t.id}] (${t.status})${owner}${blocked} ${t.title}${note}`;
      })
      .join("\n");
  }

  clear(): void {
    this.messages.length = 0;
    this.tasks.clear();
    this.taskSeq = 0;
  }

  /**
   * Build read-only safe coordination tools bound to a specific agent identity ("coordinator" or subagent ID).
   */
  createTools(agentId: string): ToolDefinition<any>[] {
    const postTool: ToolDefinition<{ to: string; body: string; topic?: string }> = {
      name: "team_post_message",
      description:
        "Send a peer-to-peer message to another agent (by agent ID or 'coordinator') or broadcast to 'all' active teammates.",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        to: z.string().min(1),
        body: z.string().min(1),
        topic: z.string().optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          to: { type: "string", description: "Target agent ID, 'coordinator', or 'all' to broadcast" },
          body: { type: "string", description: "Message content" },
          topic: { type: "string", description: "Optional short topic tag" },
        },
        required: ["to", "body"],
      },
      execute: async (args) => {
        const msg = this.postMessage({ from: agentId, to: args.to, body: args.body, topic: args.topic });
        return {
          output: `Delivered message ${msg.id} from "${msg.from}" to "${msg.to}"${msg.topic ? ` [${msg.topic}]` : ""}.`,
        };
      },
    };

    const readTool: ToolDefinition<{ unread_only?: boolean }> = {
      name: "team_read_messages",
      description: "Read messages addressed to you or broadcast to 'all' from teammates and the coordinator.",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        unread_only: z.boolean().optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          unread_only: { type: "boolean", description: "If true, return only unread messages" },
        },
      },
      execute: async (args) => {
        const msgs = this.readInbox(agentId, { unreadOnly: args.unread_only ?? true, markAsRead: true });
        if (msgs.length === 0) {
          return { output: "(no matching team messages)" };
        }
        return {
          output: msgs
            .map(
              (m) =>
                `[${m.id}] from=${m.from} to=${m.to}${m.topic ? ` topic=${m.topic}` : ""}\n${m.body}`,
            )
            .join("\n---\n"),
        };
      },
    };

    const boardTool: ToolDefinition<{
      action: "list" | "create" | "claim" | "update";
      task_id?: string;
      title?: string;
      description?: string;
      depends_on?: string[];
      status?: SharedTaskStatus;
      note?: string;
    }> = {
      name: "team_task_board",
      description:
        "Inspect or coordinate on the shared multi-agent task board: list tasks, create new tasks with dependencies, claim an unblocked task, or update status/notes.",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        action: z.enum(["list", "create", "claim", "update"]),
        task_id: z.string().optional(),
        title: z.string().optional(),
        description: z.string().optional(),
        depends_on: z.array(z.string()).optional(),
        status: z.enum(["pending", "in_progress", "done", "blocked"]).optional(),
        note: z.string().optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "create", "claim", "update"] },
          task_id: { type: "string", description: "Task ID (e.g. T1) for claim/update" },
          title: { type: "string", description: "Task title for create" },
          description: { type: "string", description: "Optional task details" },
          depends_on: { type: "array", items: { type: "string" }, description: "Blocking task IDs" },
          status: { type: "string", enum: ["pending", "in_progress", "done", "blocked"] },
          note: { type: "string", description: "Progress or completion note" },
        },
        required: ["action"],
      },
      execute: async (args) => {
        if (args.action === "list") {
          return { output: this.formatBoardSummary() };
        }
        if (args.action === "create") {
          if (!args.title?.trim()) return { output: "title is required for create.", isError: true };
          const t = this.createTask({
            title: args.title,
            description: args.description,
            dependsOn: args.depends_on,
          });
          return { output: `Created task ${t.id}: ${t.title}\n\n${this.formatBoardSummary()}` };
        }
        if (args.action === "claim") {
          if (!args.task_id) return { output: "task_id is required for claim.", isError: true };
          const res = this.claimTask(args.task_id, agentId);
          if (!res.ok) return { output: res.error, isError: true };
          return { output: `Claimed ${res.task.id} (${res.task.title}) as "${agentId}".` };
        }
        if (!args.task_id) return { output: "task_id is required for update.", isError: true };
        const res = this.updateTask(args.task_id, {
          status: args.status,
          note: args.note,
        });
        if (!res.ok) return { output: res.error, isError: true };
        return { output: `Updated ${res.task.id} -> ${res.task.status}\n\n${this.formatBoardSummary()}` };
      },
    };

    return [postTool, readTool, boardTool];
  }
}
