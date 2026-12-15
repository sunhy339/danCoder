import React from "react";
import { ChevronRight, Users } from "lucide-react";
import { AgentRobotAvatar } from "./AgentRobotAvatar";
import { deriveTeamStage } from "./teamStateUtils";
import type { TeamMemberSnapshot, TeamWorkbenchSnapshot } from "./types";

export const AgentTeamAvatar: React.FC<{
  member: Pick<TeamMemberSnapshot, "name" | "role" | "color" | "avatarSeed" | "activity">;
  size?: "sm" | "md" | "lg";
  isLead?: boolean;
}> = ({ member, size = "sm", isLead = false }) => (
  <AgentRobotAvatar member={member} size={size} isLead={isLead} />
);

export interface AgentTeamPillProps {
  snapshot: TeamWorkbenchSnapshot;
  onOpenReport: () => void;
}

/**
 * Compact chat-inline Multi-Agent Team progress pill (aligned with cc-haha):
 * `[Users] 团队 [Stacked Avatars]  ● 并行执行 0/5 任务     打开运行报告 >`
 */
export const AgentTeamPill: React.FC<AgentTeamPillProps> = ({ snapshot, onOpenReport }) => {
  const { team } = snapshot;
  const stage = deriveTeamStage(snapshot);
  const visibleMembers = team.members.slice(0, 5);
  const extraCount = Math.max(0, team.members.length - visibleMembers.length);

  const isRunning = stage.key === "running";
  const hasFailed = stage.key === "error";
  const allDone = stage.key === "completed";

  const borderClass = isRunning
    ? "border-sky-300/90 bg-gradient-to-r from-sky-50/90 via-white to-white shadow-[0_1px_6px_rgba(14,165,233,0.12)] hover:border-sky-400"
    : hasFailed
      ? "border-rose-200/90 bg-rose-50/40 hover:border-rose-300"
      : allDone
        ? "border-emerald-200/90 bg-emerald-50/40 hover:border-emerald-300"
        : "border-zinc-200/90 bg-white hover:border-zinc-300";

  const dotClass = stage.dotClass;

  const statusLabel = isRunning
    ? `并行执行 ${stage.completedTasks}/${stage.totalTasks} 任务`
    : allDone
      ? `已完成 ${stage.completedTasks}/${stage.totalTasks} 任务`
      : hasFailed
        ? `${stage.label} ${stage.completedTasks}/${stage.totalTasks} 任务`
        : `团队待命 ${stage.completedTasks}/${stage.totalTasks} 任务`;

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
