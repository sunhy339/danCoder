import type { SharedTaskItem, TeamCollaborationHub, TeamMessage } from "./teamCollaboration.js";
import { hasBlockingOrUnfinishedOutput } from "./subagentLifecycle.js";

export interface AutonomousTeammateRuntime {
  readonly teamHub: TeamCollaborationHub;
  isTeamModeEnabled(): boolean;
  listActiveSummaries(): Array<{ id: string; role: string; status: string }>;
  canWakeAgent(agentId: string): boolean;
  wakeAgent(agentId: string, prompt: string): Promise<{ ok: boolean; output?: string }>;
  spawnTeammate?: (opts: { name: string; role: string; task: string }) => Promise<void>;
}

export function buildTeammatePromptAddendum(
  agentId: string,
  siblings: Array<{ id: string; role: string; status: string }>,
): string {
  const peers = siblings.filter((s) => s.id !== agentId);
  const peerList =
    peers.length > 0
      ? peers.map((p) => `${p.id} (${p.role})`).join(", ")
      : "(call team_task_board action='list' anytime to discover newly joined teammates)";
  return [
    `\n# Agent Teammate Communication`,
    `Your teammate identity is "${agentId}". Active peers: ${peerList}.`,
    `- Use \`team_post_message(to="<teammate-name>", body="...")\` to collaborate directly peer-to-peer with specific teammates (e.g. handoff to verifier, ask backend/frontend, report fixes).`,
    `- Use \`team_post_message(to="coordinator", body="...")\` to report completion or blockers to the team lead.`,
    `- Use \`team_post_message(to="all", body="...")\` sparingly for team-wide broadcasts.`,
    `Plain text output alone is NOT visible to teammates — always use \`team_post_message\` when coordinating.`,
  ].join("\n");
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function formatMessagesAsXml(messages: TeamMessage[]): string {
  return messages
    .map(
      (m) =>
        `<teammate-message teammate_id="${escapeAttr(m.from)}" protocol="${escapeAttr(m.protocolType ?? "direct")}"${m.summary ? ` summary="${escapeAttr(m.summary)}"` : ""}>\n${m.body}\n</teammate-message>`,
    )
    .join("\n\n");
}

function inferRoleFromTeammateAndTask(owner: string, task: SharedTaskItem): string {
  const hint = `${owner} ${task.title}`.toLowerCase();
  if (/(?:verif|accept|qa|e2e|smoke|test-runner|验收|测试)/.test(hint)) return "Verification";
  if (/(?:review|audit|critic|审查|复核)/.test(hint)) return "Code-Reviewer";
  if (/(?:plan|architect|design|规划|架构)/.test(hint)) return "Plan";
  if (/(?:explore|research|scout|调研|探索)/.test(hint)) return "Explore";
  return "general-purpose";
}

function formatClaimedTaskPrompt(task: SharedTaskItem): string {
  return (
    `[Team Auto-Claimed Task] 你已自动认领刚解锁的共享任务 ${task.id}「${task.title}」。` +
    (task.description ? `\n任务说明：${task.description}` : "") +
    `\n请立即执行该任务；完成后必须调用 team_task_board(action="update", task_id="${task.id}", status="done")，` +
    `并通过 team_post_message(to="coordinator", ...) 汇报结果。`
  );
}

/**
 * Autonomous Teammate Loop Coordinator (modeled on cc-haha's `inProcessRunner.ts`):
 * - Priority 1: On turn completion, seamlessly wake teammate if unread inbox messages arrived (shutdown_request first).
 * - Priority 2: If inbox is empty and teammate is eligible, atomically claim the next unlocked ready task and continue.
 * - Priority 3: Otherwise emit a structured `idle_notification` to `coordinator` (edge-triggered, no duplicates).
 * - Reactive: New direct/task_assignment/shutdown_request messages wake idle teammates immediately;
 *   upstream task completions wake idle teammates to claim newly unlocked downstream tasks.
 */
export class TeamAutonomousCoordinator {
  private readonly exitedAgents = new Set<string>();
  private readonly wakingAgents = new Set<string>();
  private readonly spawningOwners = new Set<string>();
  private readonly idleNotifiedAgents = new Set<string>();
  private pendingTurnHooks = 0;
  private readonly unsubscribe: () => void;

  constructor(private readonly runtime: AutonomousTeammateRuntime) {
    this.runtime.teamHub.setRosterProvider(() => this.runtime.listActiveSummaries());
    this.unsubscribe = this.runtime.teamHub.subscribe((ev) => {
      if (!this.runtime.isTeamModeEnabled()) return;

      if (ev.type === "message_posted") {
        const msg = ev.message;
        if (msg.protocolType === "shutdown_approved") {
          this.exitedAgents.add(msg.from);
          return;
        }
        // Ignore idle notifications and messages addressed to coordinator
        if (
          msg.protocolType === "idle_notification" ||
          msg.to === "coordinator" ||
          msg.to === "team-lead"
        ) {
          return;
        }
        if (msg.to === "all" || msg.to === "*") {
          for (const s of this.runtime.listActiveSummaries()) {
            if (s.id.toLowerCase() !== msg.from.toLowerCase()) void this.tryWakeForInbox(s.id);
          }
        } else {
          const targetLower = msg.to.replace(/^@+/, "").toLowerCase();
          const matched = this.runtime
            .listActiveSummaries()
            .find((s) => s.id.toLowerCase() === targetLower);
          void this.tryWakeForInbox(matched?.id ?? msg.to);
        }
        return;
      }

      if (ev.type === "task_updated" && ev.newlyUnlocked.length > 0) {
        const activeSummaries = this.runtime.listActiveSummaries();
        const senderId = ev.task.owner?.trim() || "coordinator";
        const handoffDetail = ev.task.note?.trim() || `已完成 ${ev.task.id}「${ev.task.title}」`;
        // 0. Automatically emit structured peer-to-peer handoff messages along every unlocked DAG edge
        for (const unlocked of ev.newlyUnlocked) {
          const targetOwner = unlocked.owner?.trim() || "all";
          if (targetOwner.toLowerCase() === senderId.toLowerCase()) continue;
          this.runtime.teamHub.postMessage(
            {
              from: senderId,
              to: targetOwner,
              topic: "handoff",
              summary: `交接 ${ev.task.id} → ${unlocked.id}`,
              protocolType: targetOwner === "all" ? "broadcast" : "direct",
              body: `上游任务 ${ev.task.id}「${ev.task.title}」已完成，下游任务 ${unlocked.id}「${unlocked.title}」已解锁。\n交接说明：${handoffDetail}`,
            },
            { noAutoWake: true },
          );
        }
        // 1. Auto-spawn designated owners for newly unlocked downstream tasks if not yet spawned
        if (this.runtime.spawnTeammate) {
          for (const task of ev.newlyUnlocked) {
            const owner = task.owner?.trim();
            if (!owner) continue;
            const ownerLower = owner.toLowerCase();
            if (ownerLower === "coordinator" || ownerLower === "team-lead") continue;
            const exists = activeSummaries.some((s) => s.id.toLowerCase() === ownerLower);
            if (exists || this.spawningOwners.has(ownerLower)) continue;
            this.spawningOwners.add(ownerLower);
            const unreadPeerMsgs = this.runtime.teamHub.readInbox(owner, { unreadOnly: true, markAsRead: true });
            const peerContext = unreadPeerMsgs.length > 0 ? `\n\n上游队友发来的消息：\n${formatMessagesAsXml(unreadPeerMsgs)}` : "";
            const spawnPrompt = `${formatClaimedTaskPrompt(task)}${peerContext}`;
            const inferredRole = inferRoleFromTeammateAndTask(owner, task);
            void this.runtime.spawnTeammate({ name: owner, role: inferredRole, task: spawnPrompt })
              .finally(() => { this.spawningOwners.delete(ownerLower); });
          }
        }
        // 2. Wake already-existing idle teammates to claim any remaining unlocked tasks
        for (const s of activeSummaries) {
          if (s.status !== "running") {
            void this.tryAutoClaimAndWake(s.id);
          }
        }
      }
    });
  }

  isAgentExited(agentId: string): boolean {
    return this.exitedAgents.has(agentId);
  }

  hasPendingActivity(): boolean {
    return this.wakingAgents.size > 0 || this.spawningOwners.size > 0 || this.pendingTurnHooks > 0;
  }

  /**
   * Called whenever a background subagent finishes a turn (done / error / aborted).
   */
  async onTurnFinished(info: {
    agentId: string;
    role: string;
    status: "done" | "error" | "aborted";
    lastOutput?: string;
  }): Promise<void> {
    if (!this.runtime.isTeamModeEnabled()) return;
    const { agentId, status, lastOutput } = info;
    if (this.exitedAgents.has(agentId)) return;

    this.pendingTurnHooks += 1;
    try {
      // 0. Sync any owned `in_progress` board tasks with this turn's terminal status so the board
      //    never stays stuck in `in_progress` after a teammate finishes, errors, or is aborted.
      const agentIdLower = agentId.toLowerCase();
      const ownedInProgress = this.runtime.teamHub
        .listTasks()
        .filter((t) => t.owner?.trim().toLowerCase() === agentIdLower && t.status === "in_progress");
      const looksBlockedOrIncomplete = status === "done" && hasBlockingOrUnfinishedOutput(lastOutput);
      if (ownedInProgress.length > 0) {
        const brief = (lastOutput ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
        for (const t of ownedInProgress) {
          if (status === "done" && !looksBlockedOrIncomplete) {
            this.runtime.teamHub.updateTask(
              t.id,
              { status: "done", note: t.note || brief || "子代理执行完成（自动同步）" },
              agentId,
            );
          } else if (status === "error" || looksBlockedOrIncomplete) {
            this.runtime.teamHub.updateTask(
              t.id,
              {
                status: "blocked",
                note: looksBlockedOrIncomplete
                  ? `子代理输出含阻塞/未完成信号，已拒绝自动标为 done：${brief || "(empty)"}`
                  : brief || "子代理执行出错",
              },
              agentId,
            );
          } else {
            this.runtime.teamHub.updateTask(
              t.id,
              { status: "pending", note: "子代理已中止，等待恢复或改派" },
              agentId,
            );
          }
        }
      }

      // 1. If unread mailbox messages arrived during the turn, seamlessly run the next turn without going idle
      if (status === "done") {
        const wokeByMail = await this.tryWakeForInbox(agentId);
        if (wokeByMail) return;

        // 2. Otherwise check if any unlocked ready task can be auto-claimed (only if agent already participated on board)
        const wokeByTask = await this.tryAutoClaimAndWake(agentId);
        if (wokeByTask) return;
      }

      // 3. Transition to idle and send edge-triggered idle_notification to coordinator
      if (this.idleNotifiedAgents.has(agentId)) return;
      this.idleNotifiedAgents.add(agentId);

      const idleReason =
        status === "error" ? "failed" : status === "aborted" ? "interrupted" : "available";
      const snippet = (lastOutput ?? "").replace(/\s+/g, " ").trim().slice(0, 220);
      this.runtime.teamHub.postMessage({
        from: agentId,
        to: "coordinator",
        topic: "idle",
        summary: `${idleReason}${snippet ? `: ${snippet.slice(0, 60)}` : ""}`,
        protocolType: "idle_notification",
        body:
          idleReason === "available"
            ? `进入待命，等待新任务 · available${snippet ? `\n摘要：${snippet}` : ""}`
            : `回合结束 · ${idleReason}${snippet ? `\n详情：${snippet}` : ""}`,
      });
    } finally {
      this.pendingTurnHooks = Math.max(0, this.pendingTurnHooks - 1);
    }
  }

  private async tryWakeForInbox(agentId: string): Promise<boolean> {
    if (this.exitedAgents.has(agentId) || this.wakingAgents.has(agentId)) return false;
    if (!this.runtime.canWakeAgent(agentId)) return false;

    const unread = this.runtime.teamHub.readInbox(agentId, {
      unreadOnly: true,
      markAsRead: false,
    });
    if (unread.length === 0) return false;

    // Shutdown request gets highest priority & solo delivery (matches cc-haha `takeTeammateMailbox`)
    const shutdownMsg = unread.find((m) => m.protocolType === "shutdown_request");
    const batch = shutdownMsg ? [shutdownMsg] : unread;

    this.wakingAgents.add(agentId);
    this.idleNotifiedAgents.delete(agentId);
    try {
      for (const m of batch) m.readBy.add(agentId);
      const prompt = shutdownMsg
        ? `${formatMessagesAsXml(batch)}\n\n收到关闭请求，请评估当前工作是否已完成；若可结束，请调用 team_post_message(to="coordinator", protocol_type="shutdown_approved", body="同意结束工作") 后结束。`
        : formatMessagesAsXml(batch);
      const res = await this.runtime.wakeAgent(agentId, prompt);
      return res.ok;
    } finally {
      this.wakingAgents.delete(agentId);
    }
  }

  private async tryAutoClaimAndWake(agentId: string): Promise<boolean> {
    if (this.exitedAgents.has(agentId) || this.wakingAgents.has(agentId)) return false;
    if (!this.runtime.canWakeAgent(agentId)) return false;

    // Safety gate (matches cc-haha `claimNextInProcessTask`): only auto-claim once this agent has been assigned/owned a task
    const agentIdLower = agentId.toLowerCase();
    const hasBoardHistory = this.runtime.teamHub
      .listTasks()
      .some((t) => t.owner?.trim().toLowerCase() === agentIdLower);
    if (!hasBoardHistory) return false;

    const claimed = this.runtime.teamHub.claimNextAvailableTask(agentId);
    if (!claimed.ok) return false;

    this.wakingAgents.add(agentId);
    this.idleNotifiedAgents.delete(agentId);
    try {
      const prompt = formatClaimedTaskPrompt(claimed.task);
      const res = await this.runtime.wakeAgent(agentId, prompt);
      return res.ok;
    } finally {
      this.wakingAgents.delete(agentId);
    }
  }

  dispose(): void {
    this.unsubscribe();
  }
}
