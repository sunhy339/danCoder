import crypto from "node:crypto";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import { appendMailboxRecord } from "./teamSessionHydrator.js";

export type TeamProtocolType =
  | "direct"
  | "broadcast"
  | "task_assignment"
  | "idle_notification"
  | "shutdown_request"
  | "shutdown_approved"
  | "shutdown_rejected";

export interface TeamMessage {
  id: string;
  from: string;
  /** Target agent ID, "coordinator", or "all" for team-wide broadcast */
  to: string;
  topic?: string;
  summary?: string;
  protocolType?: TeamProtocolType;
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

export type TeamHubEvent =
  | { type: "message_posted"; message: TeamMessage }
  | { type: "task_created"; task: SharedTaskItem }
  | {
      type: "task_updated";
      task: SharedTaskItem;
      previousStatus: SharedTaskStatus;
      previousOwner?: string;
      newlyUnlocked: SharedTaskItem[];
    };

export type TeamHubListener = (event: TeamHubEvent) => void;

/**
 * Peer-to-Peer Mailbox + Shared Task Board for Coordinator and parallel Subagents.
 * Aligned with cc-haha's Agent Teams protocol:
 * - Structured mailbox messages (direct, broadcast, task_assignment, idle_notification, shutdown_*)
 * - Dynamic dependency resolution (preserves DAG edges on completion; computes newly unlocked tasks)
 * - Busy-checked atomic task claiming + reactive event subscription for autonomous teammate wakeups
 */
export class TeamCollaborationHub {
  private readonly messages: TeamMessage[] = [];
  private readonly tasks = new Map<string, SharedTaskItem>();
  private readonly listeners = new Set<TeamHubListener>();
  private readonly memberModels = new Map<string, string>();
  private readonly teamIsolatedCopy = new Map<string, boolean>();
  private rosterProvider: (() => Array<{ id: string; role: string; status: string }>) | null = null;
  private sessionDirProvider: (() => string) | null = null;
  private taskSeq = 0;

  setSessionDirProvider(provider: () => string): void {
    this.sessionDirProvider = provider;
  }

  private normalizeTeamKey(teamName: string): string {
    return teamName.trim().replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64).toLowerCase() || "default";
  }

  setTeamIsolatedCopy(teamName: string, isolatedCopy: boolean): void {
    this.teamIsolatedCopy.set(this.normalizeTeamKey(teamName), Boolean(isolatedCopy));
  }

  isTeamIsolatedCopy(teamName: string): boolean {
    return this.teamIsolatedCopy.get(this.normalizeTeamKey(teamName)) === true;
  }

  setMemberModel(agentId: string, model: string): void {
    const key = agentId.trim().replace(/^@+/, "").toLowerCase();
    if (!key) return;
    const clean = model.trim();
    if (clean) this.memberModels.set(key, clean);
    else this.memberModels.delete(key);
  }

  getMemberModel(agentId: string): string | undefined {
    const key = agentId.trim().replace(/^@+/, "").toLowerCase();
    return key ? this.memberModels.get(key) : undefined;
  }

  setRosterProvider(provider: () => Array<{ id: string; role: string; status: string }>): void {
    this.rosterProvider = provider;
  }

  subscribe(listener: TeamHubListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: TeamHubEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        /* listener errors must never break hub mutations */
      }
    }
  }

  postMessage(
    input: {
      from: string;
      to: string;
      body: string;
      topic?: string;
      summary?: string;
      protocolType?: TeamProtocolType;
      noAutoWake?: boolean;
    },
    options?: { noAutoWake?: boolean; sessionDir?: string },
  ): TeamMessage {
    const from = input.from.trim().replace(/^@+/, "") || "unknown";
    const rawTo = input.to.trim().replace(/^@+/, "") || "all";
    const to = rawTo === "*" ? "all" : rawTo;
    const protocolType: TeamProtocolType =
      input.protocolType ?? (to === "all" ? "broadcast" : "direct");
    const msg: TeamMessage = {
      id: `msg-${crypto.randomBytes(4).toString("hex")}`,
      from,
      to,
      topic: input.topic?.trim() || undefined,
      summary: input.summary?.trim() || undefined,
      protocolType,
      body: input.body.trim(),
      timestamp: Date.now(),
      readBy: new Set([from]),
    };
    this.messages.push(msg);
    const targetDir = options?.sessionDir || this.sessionDirProvider?.();
    if (targetDir) {
      appendMailboxRecord(targetDir, { id: msg.id, from: msg.from, to: msg.to, body: msg.body, topic: msg.topic, summary: msg.summary, protocolType: msg.protocolType, timestamp: msg.timestamp });
    }
    if (!(options?.noAutoWake ?? input.noAutoWake)) {
      this.emit({ type: "message_posted", message: msg });
    }
    return msg;
  }

  readInbox(agentId: string, options?: { unreadOnly?: boolean; markAsRead?: boolean }): TeamMessage[] {
    const unreadOnly = options?.unreadOnly ?? false;
    const markAsRead = options?.markAsRead ?? true;
    const lowerId = agentId.trim().replace(/^@+/, "").toLowerCase();
    const matched = this.messages.filter(
      (m) =>
        (m.to.toLowerCase() === lowerId || m.to === "all" || m.to === "*") &&
        m.from.toLowerCase() !== lowerId &&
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
    this.emit({ type: "task_created", task: item });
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

  isAgentBusy(agentId: string, excludeTaskId?: string): boolean {
    for (const t of this.tasks.values()) {
      if (t.id === excludeTaskId) continue;
      if (t.owner === agentId && t.status === "in_progress") return true;
    }
    return false;
  }

  /**
   * Return all tasks that are pending and have zero unresolved dependencies.
   * When `unownedOnly` is true, returns only tasks free for any idle teammate to claim.
   */
  listUnlockedReadyTasks(options?: { unownedOnly?: boolean; forAgentId?: string }): SharedTaskItem[] {
    const out: SharedTaskItem[] = [];
    for (const task of this.tasks.values()) {
      if (task.status !== "pending") continue;
      if (this.getUnresolvedDependencies(task.id).length > 0) continue;
      if (options?.unownedOnly && task.owner) continue;
      if (options?.forAgentId && task.owner && task.owner !== options.forAgentId) continue;
      out.push(task);
    }
    return out;
  }

  /**
   * Atomically claim the next available unlocked task for an idle teammate (cc-haha `claimTaskWithBusyCheck`).
   */
  claimNextAvailableTask(
    agentId: string,
  ): { ok: true; task: SharedTaskItem } | { ok: false; reason: "agent_busy" | "none_available" } {
    if (this.isAgentBusy(agentId)) {
      return { ok: false, reason: "agent_busy" };
    }
    const candidates = this.listUnlockedReadyTasks({ forAgentId: agentId });
    const next = candidates[0];
    if (!next) {
      return { ok: false, reason: "none_available" };
    }
    const previousStatus = next.status;
    const previousOwner = next.owner;
    next.owner = agentId;
    next.status = "in_progress";
    next.updatedAt = Date.now();
    this.emit({
      type: "task_updated",
      task: next,
      previousStatus,
      previousOwner,
      newlyUnlocked: [],
    });
    return { ok: true, task: next };
  }

  /**
   * When Leader dispatches a teammate with an explicit name (e.g. `agent_core`), automatically
   * bind & transition any matching unblocked pending task on the shared board to `in_progress`
   * so the board never shows "unassigned / pending" while the teammate is already working.
   */
  bindDispatchedTask(agentId: string, taskPrompt: string): SharedTaskItem | null {
    const ready = this.listUnlockedReadyTasks();
    if (ready.length === 0) return null;
    const lowerId = agentId.toLowerCase();
    // 1. Exact owner match (e.g. Leader created T1 with owner="agent_core" then spawned name="agent_core")
    let matched = ready.find((t) => t.owner?.toLowerCase() === lowerId);
    // 2. Explicit task ID mention in prompt (e.g. "负责任务 T1" / "#T1") — bind even if Leader
    //    pre-filled a placeholder owner (e.g. "agent_core") since task is still pending & unblocked.
    if (!matched) {
      const idMatches = taskPrompt.match(/(?:^|[\s#(\[「【])(T\d+)\b/gi) ?? [];
      for (const raw of idMatches) {
        const cleanId = raw.replace(/^[^T]+/i, "").toLowerCase();
        const found = ready.find((t) => t.id.toLowerCase() === cleanId);
        if (found) {
          matched = found;
          break;
        }
      }
    }
    // 3. First task whose title appears in the dispatch prompt
    if (!matched) {
      matched = ready.find((t) => t.title.length >= 4 && taskPrompt.includes(t.title));
    }
    if (!matched) return null;
    const prevStatus = matched.status;
    const prevOwner = matched.owner;
    matched.owner = agentId;
    matched.status = "in_progress";
    matched.updatedAt = Date.now();
    this.emit({
      type: "task_updated",
      task: matched,
      previousStatus: prevStatus,
      previousOwner: prevOwner,
      newlyUnlocked: [],
    });
    return matched;
  }

  claimTask(
    taskId: string,
    owner: string,
  ): { ok: true; task: SharedTaskItem } | { ok: false; error: string } {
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
    const previousStatus = task.status;
    const previousOwner = task.owner;
    task.owner = owner;
    task.status = "in_progress";
    task.updatedAt = Date.now();
    this.emit({
      type: "task_updated",
      task,
      previousStatus,
      previousOwner,
      newlyUnlocked: [],
    });
    return { ok: true, task };
  }

  updateTask(
    taskId: string,
    patch: { status?: SharedTaskStatus; owner?: string; note?: string },
    actor = "coordinator",
  ): { ok: true; task: SharedTaskItem; newlyUnlocked: SharedTaskItem[] } | { ok: false; error: string } {
    const task = this.tasks.get(taskId);
    if (!task) return { ok: false, error: `Task "${taskId}" not found.` };

    const previousStatus = task.status;
    const previousOwner = task.owner;

    // Snapshot tasks that were blocked before this update
    const blockedBefore = new Set<string>();
    if (patch.status === "done" && previousStatus !== "done") {
      for (const candidate of this.tasks.values()) {
        if (candidate.status === "pending" && this.getUnresolvedDependencies(candidate.id).length > 0) {
          blockedBefore.add(candidate.id);
        }
      }
    }

    if (patch.status) task.status = patch.status;
    if (patch.owner !== undefined) task.owner = patch.owner.trim() || undefined;
    if (patch.note !== undefined) task.note = patch.note.trim() || undefined;
    task.updatedAt = Date.now();

    const newlyUnlocked: SharedTaskItem[] = [];
    if (task.status === "done" && previousStatus !== "done") {
      for (const id of blockedBefore) {
        if (this.getUnresolvedDependencies(id).length === 0) {
          const unlocked = this.tasks.get(id);
          if (unlocked) newlyUnlocked.push(unlocked);
        }
      }
    }

    // Automatically deliver task_assignment mailbox message when owner changes on an unfinished task
    if (
      task.owner &&
      task.owner !== previousOwner &&
      task.owner !== actor &&
      task.status !== "done"
    ) {
      this.postMessage({
        from: actor,
        to: task.owner,
        topic: `assign-${task.id}`,
        summary: `Assigned ${task.id}: ${task.title}`,
        protocolType: "task_assignment",
        body: `Task ${task.id} (${task.title}) has been assigned to you.${task.description ? `\n${task.description}` : ""}`,
      });
    }

    this.emit({
      type: "task_updated",
      task,
      previousStatus,
      previousOwner,
      newlyUnlocked,
    });
    return { ok: true, task, newlyUnlocked };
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
    const boardText =
      items.length === 0
        ? "(shared task board is empty)"
        : items
            .map((t) => {
              const owner = t.owner ? ` @${t.owner}` : "";
              const blocked = t.blockedBy.length > 0 ? ` [blocked by: ${t.blockedBy.join(", ")}]` : "";
              const readyTag =
                t.status === "pending" && t.blockedBy.length === 0 && !t.owner ? " [UNLOCKED/READY]" : "";
              const note = t.note ? ` — ${t.note}` : "";
              return `[${t.id}] (${t.status})${owner}${blocked}${readyTag} ${t.title}${note}`;
            })
            .join("\n");
    const roster = this.rosterProvider?.() ?? [];
    if (roster.length === 0) return boardText;
    const rosterLine = roster.map((r) => `${r.id} (${r.role}, ${r.status})`).join(", ");
    return `${boardText}\n\nActive teammates: coordinator, ${rosterLine}`;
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
    const postTool: ToolDefinition<{
      to: string;
      body: string;
      topic?: string;
      summary?: string;
      protocol_type?: TeamProtocolType;
    }> = {
      name: "team_post_message",
      description:
        "Send a peer-to-peer message to another agent (by agent ID or 'coordinator') or broadcast to 'all' active teammates. Plain text replies are invisible to teammates — always use this tool to report findings or coordinate.",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        to: z.string().min(1),
        body: z.string().min(1),
        topic: z.string().optional(),
        summary: z.string().optional(),
        protocol_type: z.enum(["direct", "broadcast", "task_assignment", "idle_notification", "shutdown_request", "shutdown_approved", "shutdown_rejected"]).optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          to: { type: "string", description: "Target agent ID, 'coordinator', or 'all' to broadcast" },
          body: { type: "string", description: "Message content" },
          topic: { type: "string", description: "Optional short topic tag" },
          summary: { type: "string", description: "Optional 5-10 word UI preview summary" },
          protocol_type: {
            type: "string",
            enum: ["direct", "broadcast", "task_assignment", "idle_notification", "shutdown_request", "shutdown_approved", "shutdown_rejected"],
            description: "Optional structured protocol type (defaults to direct/broadcast)",
          },
        },
        required: ["to", "body"],
      },
      execute: async (args) => {
        const msg = this.postMessage({
          from: agentId,
          to: args.to,
          body: args.body,
          topic: args.topic,
          summary: args.summary,
          protocolType: args.protocol_type,
        });
        return {
          output: `Delivered message ${msg.id} (${msg.protocolType}) from "${msg.from}" to "${msg.to}"${msg.topic ? ` [${msg.topic}]` : ""}.`,
        };
      },
    };

    let emptyReads = 0;
    const readTool: ToolDefinition<{ unread_only?: boolean }> = {
      name: "team_read_messages",
      description: "Read messages addressed to you or broadcast to 'all'. Do NOT poll repeatedly when empty—new peer messages are delivered automatically between steps.",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({ unread_only: z.boolean().optional() }),
      jsonSchema: { type: "object", properties: { unread_only: { type: "boolean", description: "If true, return only unread messages" } } },
      execute: async (args) => {
        const msgs = this.readInbox(agentId, { unreadOnly: args.unread_only ?? true, markAsRead: true });
        if (msgs.length === 0) {
          emptyReads += 1;
          return emptyReads >= 2
            ? { output: "(no matching team messages) — STOP polling team_read_messages. New peer messages are delivered automatically between steps; proceed immediately with your assigned task.", isError: emptyReads >= 3 }
            : { output: "(no matching team messages)" };
        }
        emptyReads = 0;
        return {
          output: msgs.map((m) => `<teammate-message teammate_id="${m.from}" from=${m.from} protocol="${m.protocolType ?? "direct"}"${m.topic ? ` topic="${m.topic}"` : ""}>\n${m.body}\n</teammate-message>`).join("\n\n"),
        };
      },
    };

    const boardTool: ToolDefinition<{
      action: "list" | "create" | "claim" | "update";
      task_id?: string;
      title?: string;
      description?: string;
      owner?: string;
      depends_on?: string[];
      status?: SharedTaskStatus;
      note?: string;
    }> = {
      name: "team_task_board",
      description:
        "Inspect or coordinate on the shared multi-agent task board: list tasks, create new tasks with dependencies, claim an unblocked task, or update status/owner/notes.",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        action: z.enum(["list", "create", "claim", "update"]),
        task_id: z.string().optional(),
        title: z.string().optional(),
        description: z.string().optional(),
        owner: z.string().optional(),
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
          owner: { type: "string", description: "Optional owner agent ID for create/update" },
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
            owner: args.owner,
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
        const res = this.updateTask(args.task_id, { status: args.status, owner: args.owner, note: args.note }, agentId);
        if (!res.ok) return { output: res.error, isError: true };
        const unlockHint = res.newlyUnlocked.length > 0 ? `\nNewly unlocked downstream tasks: ${res.newlyUnlocked.map((u) => `${u.id} (${u.title})`).join(", ")}.` : "";
        const nextHint = res.task.status === "done" && agentId !== "coordinator" ? "\nTask completed. Call team_task_board(action='list') to check if any unlocked tasks are ready to claim." : "";
        return { output: `Updated ${res.task.id} -> ${res.task.status}${unlockHint}${nextHint}\n\n${this.formatBoardSummary()}` };
      },
    };

    return [postTool, readTool, boardTool];
  }
}
