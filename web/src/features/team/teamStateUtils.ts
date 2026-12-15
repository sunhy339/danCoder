import type {
  TeamMemberSnapshot,
  TeamWorkbenchMessage,
  TeamWorkbenchSnapshot,
  TeamWorkbenchTask,
} from "./types";

export interface TeamStageInfo {
  key: "running" | "completed" | "error" | "archived" | "idle";
  label: string;
  leadSubtitle: string;
  leadStatus: TeamMemberSnapshot["status"];
  leadActivity: TeamMemberSnapshot["activity"];
  dotClass: string;
  completedTasks: number;
  inProgressTasks: number;
  pendingReadyTasks: number;
  blockedTasks: number;
  totalTasks: number;
}

/**
 * Single source of truth for team-level stage & task counters across:
 * - AgentTeamPill (chat-inline pill)
 * - TeamReplayHeader (top 5 KPIs)
 * - TeamFormationCanvas (team-lead node)
 * - AgentTeamWorkbenchModal (team-lead inspector snapshot)
 */
export function deriveTeamStage(snapshot: TeamWorkbenchSnapshot | null): TeamStageInfo {
  const tasks = snapshot?.tasks ?? [];
  const members = snapshot?.team.members ?? [];
  const totalTasks = tasks.length;
  const completedTasks = tasks.filter((t) => t.status === "completed").length;
  const inProgressTasks = tasks.filter((t) => t.status === "in_progress").length;
  const blockedTasks = tasks.filter(
    (t) => t.status === "blocked" || (t.status === "pending" && t.blockedBy.length > 0),
  ).length;
  const pendingReadyTasks = tasks.filter(
    (t) => t.status === "pending" && t.blockedBy.length === 0,
  ).length;

  const activeMembers = members.filter(
    (m) => m.activity === "active" || m.status === "running",
  ).length;
  const failedMembers = members.filter((m) => m.status === "error").length;
  const isRunning = activeMembers > 0 || Boolean(snapshot?.stats.isRunning);
  const allDone = !isRunning && totalTasks > 0 && completedTasks >= totalTasks;
  const isArchived = snapshot?.source === "archive" || snapshot?.source === "external-claude";

  if (isRunning) {
    return {
      key: "running",
      label: "执行中",
      leadSubtitle: "协调运行中",
      leadStatus: "running",
      leadActivity: "active",
      dotClass: "bg-blue-500 animate-pulse",
      completedTasks,
      inProgressTasks,
      pendingReadyTasks,
      blockedTasks,
      totalTasks,
    };
  }
  if (allDone) {
    return {
      key: "completed",
      label: "已完成",
      leadSubtitle: isArchived ? "已归档 · 全部完成" : "全部任务已完成",
      leadStatus: "completed",
      leadActivity: "idle",
      dotClass: "bg-emerald-500",
      completedTasks,
      inProgressTasks,
      pendingReadyTasks,
      blockedTasks,
      totalTasks,
    };
  }
  if (failedMembers > 0 || (blockedTasks > 0 && pendingReadyTasks === 0 && inProgressTasks === 0)) {
    return {
      key: "error",
      label: failedMembers > 0 ? "异常" : "阻塞",
      leadSubtitle: failedMembers > 0 ? "存在异常中断" : "任务受阻待处理",
      leadStatus: "error",
      leadActivity: "stopped",
      dotClass: failedMembers > 0 ? "bg-rose-500" : "bg-amber-500",
      completedTasks,
      inProgressTasks,
      pendingReadyTasks,
      blockedTasks,
      totalTasks,
    };
  }
  if (isArchived) {
    return {
      key: "archived",
      label: "已归档",
      leadSubtitle: "运行已归档",
      leadStatus: "idle",
      leadActivity: "idle",
      dotClass: "bg-zinc-400",
      completedTasks,
      inProgressTasks,
      pendingReadyTasks,
      blockedTasks,
      totalTasks,
    };
  }
  return {
    key: "idle",
    label: "待命",
    leadSubtitle: "待命中",
    leadStatus: "idle",
    leadActivity: "idle",
    dotClass: "bg-zinc-400",
    completedTasks,
    inProgressTasks,
    pendingReadyTasks,
    blockedTasks,
    totalTasks,
  };
}

/**
 * Single source of truth for teammate lifecycle status label & dot color.
 * Checks `exited` BEFORE `completed` so graceful shutdown is never masked.
 */
export function getMemberStatusMeta(member: TeamMemberSnapshot): { label: string; dot: string } {
  if (member.activity === "active" || member.status === "running") {
    return { label: "执行中", dot: "bg-blue-500 animate-pulse" };
  }
  if (member.activity === "exited") {
    return { label: "已退出", dot: "bg-zinc-400" };
  }
  if (member.status === "error") {
    return { label: "出错", dot: "bg-rose-500" };
  }
  if (member.activity === "stopped") {
    return { label: "已停止", dot: "bg-amber-500" };
  }
  if (member.status === "completed") {
    return { label: "已完成", dot: "bg-emerald-500" };
  }
  return { label: "待命", dot: "bg-zinc-400" };
}

/**
 * Single source of truth for shared task status badge across Canvas and Profile Panel.
 */
export function getTaskStatusMeta(task: TeamWorkbenchTask): { text: string; cls: string } {
  if (task.status === "completed") {
    return { text: "完成", cls: "border-emerald-200 bg-emerald-50 text-emerald-700" };
  }
  if (task.status === "in_progress") {
    return { text: "进行中", cls: "border-blue-200 bg-blue-50 text-blue-700" };
  }
  if (task.status === "blocked" || task.blockedBy.length > 0) {
    return { text: "阻塞", cls: "border-amber-200 bg-amber-50 text-amber-700" };
  }
  return { text: "待领", cls: "border-zinc-200 bg-zinc-50 text-zinc-600" };
}

function matchesIdentity(value: string, aliases: Set<string>): boolean {
  return aliases.has(value) || aliases.has(value.toLowerCase());
}

/**
 * Compute consistent send/receive messages & counts for either `team-lead` or a teammate.
 * Broadcasts (`to === "*"`) are NOT double-counted as received by their own sender.
 */
export function computeMemberMessages(
  member: Pick<TeamMemberSnapshot, "agentId" | "name">,
  messages: TeamWorkbenchMessage[],
): {
  related: TeamWorkbenchMessage[];
  sent: number;
  received: number;
  isOutbound: (msg: TeamWorkbenchMessage) => boolean;
} {
  const isLead = member.agentId === "team-lead" || member.name === "team-lead";
  const aliases = new Set<string>(
    isLead
      ? ["team-lead", "coordinator"]
      : [member.agentId, member.name, member.agentId.toLowerCase(), member.name.toLowerCase()],
  );

  const isOutbound = (msg: TeamWorkbenchMessage) => matchesIdentity(msg.from, aliases);
  const isInbound = (msg: TeamWorkbenchMessage) =>
    !isOutbound(msg) && (matchesIdentity(msg.to, aliases) || msg.to === "*");

  const related: TeamWorkbenchMessage[] = [];
  let sent = 0;
  let received = 0;
  for (const msg of messages) {
    const out = isOutbound(msg);
    const inc = isInbound(msg);
    if (out) sent += 1;
    if (inc) received += 1;
    if (out || inc) related.push(msg);
  }
  return { related, sent, received, isOutbound };
}
