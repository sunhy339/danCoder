import React from "react";
import { ChevronRight, Users } from "lucide-react";
import type { AgentTeamColor, TeamMemberSnapshot, TeamWorkbenchSnapshot } from "./types";

const COLOR_STYLES: Record<AgentTeamColor, { bg: string; ring: string; text: string }> = {
  blue: { bg: "bg-blue-500", ring: "ring-white", text: "text-white" },
  purple: { bg: "bg-violet-500", ring: "ring-white", text: "text-white" },
  green: { bg: "bg-emerald-500", ring: "ring-white", text: "text-white" },
  orange: { bg: "bg-amber-500", ring: "ring-white", text: "text-white" },
  pink: { bg: "bg-rose-500", ring: "ring-white", text: "text-white" },
  cyan: { bg: "bg-cyan-500", ring: "ring-white", text: "text-white" },
  yellow: { bg: "bg-yellow-500", ring: "ring-white", text: "text-zinc-900" },
  red: { bg: "bg-red-500", ring: "ring-white", text: "text-white" },
};

const AVATAR_GLYPHS = ["🤖", "🧠", "⚡", "🛠️", "🔍", "🎨", "🛡️", "📦"];

export const AgentTeamAvatar: React.FC<{
  member: Pick<TeamMemberSnapshot, "name" | "role" | "color" | "avatarSeed" | "activity">;
  size?: "sm" | "md";
}> = ({ member, size = "sm" }) => {
  const style = COLOR_STYLES[member.color] ?? COLOR_STYLES.blue;
  const glyph = AVATAR_GLYPHS[(member.avatarSeed ?? 0) % AVATAR_GLYPHS.length];
  const dims = size === "sm" ? "h-6 w-6 text-[12px]" : "h-8 w-8 text-[15px]";
  return (
    <span
      title={`${member.name} (${member.role})`}
      className={`relative inline-flex shrink-0 items-center justify-center rounded-full ${dims} ${style.bg} ${style.text} ring-2 ${style.ring} shadow-xs select-none`}
    >
      <span aria-hidden="true">{glyph}</span>
      {member.activity === "active" && (
        <span className="absolute -right-0.5 -bottom-0.5 h-2 w-2 rounded-full bg-emerald-400 ring-2 ring-white animate-pulse" />
      )}
    </span>
  );
};

export interface AgentTeamPillProps {
  snapshot: TeamWorkbenchSnapshot;
  onOpenReport: () => void;
}

/**
 * Compact chat-inline Multi-Agent Team progress pill (aligned with cc-haha):
 * `[Users] 团队 [Stacked Avatars]  ● 并行执行 0/5 任务     打开运行报告 >`
 */
export const AgentTeamPill: React.FC<AgentTeamPillProps> = ({ snapshot, onOpenReport }) => {
  const { stats, team } = snapshot;
  const visibleMembers = team.members.slice(0, 5);
  const extraCount = Math.max(0, team.members.length - visibleMembers.length);

  const isRunning = stats.isRunning;
  const hasFailed = stats.failedMembers > 0;
  const allDone = !isRunning && stats.totalTasks > 0 && stats.completedTasks >= stats.totalTasks;

  const borderClass = isRunning
    ? "border-sky-300/90 bg-gradient-to-r from-sky-50/90 via-white to-white shadow-[0_1px_6px_rgba(14,165,233,0.12)] hover:border-sky-400"
    : hasFailed
      ? "border-rose-200/90 bg-rose-50/40 hover:border-rose-300"
      : allDone
        ? "border-emerald-200/90 bg-emerald-50/40 hover:border-emerald-300"
        : "border-zinc-200/90 bg-white hover:border-zinc-300";

  const dotClass = isRunning
    ? "bg-blue-500 animate-pulse"
    : hasFailed
      ? "bg-rose-500"
      : allDone
        ? "bg-emerald-500"
        : "bg-zinc-400";

  const statusLabel = isRunning
    ? `并行执行 ${stats.completedTasks}/${stats.totalTasks} 任务`
    : allDone
      ? `已完成 ${stats.completedTasks}/${stats.totalTasks} 任务`
      : hasFailed
        ? `异常中断 ${stats.completedTasks}/${stats.totalTasks} 任务`
        : `团队待命 ${stats.completedTasks}/${stats.totalTasks} 任务`;

  return (
    <button
      type="button"
      onClick={onOpenReport}
      className={`mb-2 flex w-full items-center justify-between gap-3 rounded-full border px-3.5 py-1.5 text-left transition-all cursor-pointer ${borderClass}`}
      title="点击打开多 Agent 团队运行报告与实时控制面板"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="inline-flex shrink-0 items-center gap-1.5 text-[12.5px] font-medium text-zinc-700">
          <Users className="h-3.5 w-3.5 text-zinc-500" />
          <span>团队</span>
        </span>

        {visibleMembers.length > 0 && (
          <div className="flex shrink-0 items-center -space-x-1.5">
            {visibleMembers.map((m) => (
              <AgentTeamAvatar key={m.agentId} member={m} size="sm" />
            ))}
            {extraCount > 0 && (
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-zinc-200 text-[10px] font-semibold text-zinc-700 ring-2 ring-white">
                +{extraCount}
              </span>
            )}
          </div>
        )}

        <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-zinc-700 tabular-nums">
          <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} />
          <span className="truncate font-medium">{statusLabel}</span>
        </span>
      </div>

      <span className="inline-flex shrink-0 items-center gap-0.5 text-[12px] font-medium text-zinc-600 hover:text-zinc-900">
        <span>打开运行报告</span>
        <ChevronRight className="h-3.5 w-3.5" />
      </span>
    </button>
  );
};
