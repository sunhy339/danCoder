import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  ExternalLink,
  ListChecks,
  Play,
  ShieldAlert,
  Users,
} from "lucide-react";
import type { TeamWorkbenchSnapshot } from "./types";
import { AgentTeamAvatar } from "./AgentTeamPill";
import { formatSubagentRoleLabel, formatSubagentStep } from "../../lib/activityModel";
import {
  deriveTaskBlockerInfo,
  deriveTeamStage,
  getMemberStatusMeta,
  getTaskStatusMeta,
  type TaskBlockerInfo,
} from "./teamStateUtils";

export interface ChatRunProgressCardProps {
  snapshot: TeamWorkbenchSnapshot;
  pendingApprovalCount?: number;
  actionBusy?: boolean;
  onOpenReport: () => void;
  onResumeTeam?: () => void;
  onJumpToAgent?: (agentId: string) => void;
  onOpenPendingCenter?: () => void;
}

type InlineTab = "team" | "tasks" | "timeline";

export const ChatRunProgressCard: React.FC<ChatRunProgressCardProps> = ({
  snapshot,
  pendingApprovalCount = 0,
  actionBusy = false,
  onOpenReport,
  onResumeTeam,
  onJumpToAgent,
  onOpenPendingCenter,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [tab, setTab] = useState<InlineTab>("team");

  const { team, tasks, messages } = snapshot;
  const stage = deriveTeamStage(snapshot);

  const counts = useMemo(() => {
    let completed = 0;
    let running = 0;
    let waiting = 0;
    let blocked = 0;
    for (const t of tasks) {
      if (t.status === "completed") completed += 1;
      else if (t.status === "in_progress") running += 1;
      else if (t.status === "blocked" || t.blockedBy.length > 0) blocked += 1;
      else waiting += 1;
    }
    return { total: tasks.length, completed, running, waiting, blocked };
  }, [tasks]);

  const blockers = useMemo<TaskBlockerInfo[]>(() => {
    const out: TaskBlockerInfo[] = [];
    for (const t of tasks) {
      const info = deriveTaskBlockerInfo(t, tasks, team.members);
      if (info && info.category !== "upstream_unfinished") {
        out.push(info);
      }
    }
    return out;
  }, [tasks, team.members]);

  const activeMember = useMemo(
    () => team.members.find((m) => m.status === "running" || m.activity === "active"),
    [team.members],
  );

  const firstBlocker = blockers[0] ?? null;
  const hasStoppedMembers =
    team.members.length > 0 &&
    !activeMember &&
    team.members.some((m) => m.activity === "stopped" || m.status === "error");
  const allMembersStopped =
    team.members.length > 0 &&
    !activeMember &&
    team.members.every((m) => m.activity === "stopped" || m.activity === "exited" || m.status === "error");

  const progressHeadline =
    counts.total > 0
      ? counts.completed === counts.total
        ? `已完成 ${counts.completed}/${counts.total} 项`
        : (allMembersStopped || hasStoppedMembers) && counts.running === 0
          ? `已暂停 · 已完成 ${counts.completed}/${counts.total} 项` +
            (counts.blocked > 0 ? `，${counts.blocked} 项受阻` : "")
          : `已完成 ${counts.completed}/${counts.total} 项` +
            (counts.running > 0 ? `，${counts.running} 项进行中` : "") +
            (counts.waiting > 0 ? `，${counts.waiting} 项待执行` : "") +
            (counts.blocked > 0 ? `，${counts.blocked} 项受阻` : "")
      : `${team.members.length} 位成员 · ${stage.label}`;

  const activeStepText = activeMember ? formatSubagentStep(activeMember.lastStep) : "";
  const currentActionText = activeMember
    ? `当前执行：${activeMember.name}${activeStepText ? ` · ${activeStepText}` : " 正在执行中"}`
    : stage.key === "completed" || stage.key === "archived"
      ? "全部协作步骤已完成，可打开工作台查看详情"
      : firstBlocker
        ? firstBlocker.reason
        : allMembersStopped || hasStoppedMembers
          ? "团队已暂停，可点击右侧「继续恢复」续跑未完成任务"
          : "等待成员认领下一项任务";

  const recentMessages = useMemo(() => messages.slice(-6).reverse(), [messages]);

  return (
    <div
      data-testid="chat-run-progress-card"
      className="mb-2.5 overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-xs"
    >
      {/* Collapsed 2-line summary header */}
      <div className="px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
          >
            <span className="flex shrink-0 -space-x-1.5">
              {team.members.slice(0, 3).map((m) => (
                <AgentTeamAvatar key={m.agentId} member={m} size="sm" />
              ))}
            </span>
            <span className={`h-2 w-2 shrink-0 rounded-full ${stage.dotClass}`} />
            <span className="truncate text-[12.5px] font-semibold text-zinc-900">{progressHeadline}</span>
            {pendingApprovalCount > 0 && (
              <span className="shrink-0 rounded-full bg-rose-50 px-2 py-0.5 text-[10.5px] font-semibold text-rose-700 border border-rose-200">
                {pendingApprovalCount} 项待审批
              </span>
            )}
            {blockers.length > 0 && (
              <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-semibold text-amber-700 border border-amber-200">
                {blockers.length} 项阻塞
              </span>
            )}
            {expanded ? (
              <ChevronUp className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            )}
          </button>

          <div className="flex shrink-0 items-center gap-1.5">
            {hasStoppedMembers && counts.completed < counts.total && onResumeTeam && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={onResumeTeam}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 cursor-pointer"
              >
                <Play className="h-3 w-3" />
                <span>{actionBusy ? "恢复中..." : "继续恢复"}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenReport}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:border-indigo-300 hover:bg-indigo-50/60 hover:text-indigo-700 cursor-pointer"
            >
              <span>打开工作台</span>
              <ExternalLink className="h-3 w-3" />
            </button>
          </div>
        </div>

        {/* Second line: current action + highest-priority user action */}
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-zinc-500">
          <span className="truncate">{currentActionText}</span>
          {pendingApprovalCount > 0 && onOpenPendingCenter ? (
            <button
              type="button"
              onClick={onOpenPendingCenter}
              className="inline-flex shrink-0 items-center gap-1 font-medium text-rose-600 hover:underline cursor-pointer"
            >
              <ShieldAlert className="h-3 w-3" />
              <span>立即处理待审批事项</span>
              <ChevronRight className="h-3 w-3" />
            </button>
          ) : firstBlocker ? (
            <button
              type="button"
              data-testid="progress-card-blocker-jump"
              onClick={() => {
                if (firstBlocker.rootOwner && onJumpToAgent) {
                  onJumpToAgent(firstBlocker.rootOwner);
                } else {
                  onOpenReport();
                }
              }}
              className="inline-flex shrink-0 items-center gap-1 font-medium text-amber-700 hover:underline cursor-pointer"
            >
              <AlertTriangle className="h-3 w-3" />
              <span className="max-w-[260px] truncate">{firstBlocker.reason}</span>
              <ChevronRight className="h-3 w-3" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Expanded lightweight tabs */}
      {expanded && (
        <div className="border-t border-zinc-100 bg-zinc-50/60 px-3.5 py-2.5">
          <div className="mb-2 flex items-center gap-1">
            {(
              [
                { id: "team", label: `团队 (${team.members.length})`, icon: Users },
                { id: "tasks", label: `任务 (${tasks.length})`, icon: ListChecks },
                { id: "timeline", label: `动态 (${messages.length})`, icon: Clock },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                    tab === item.id
                      ? "bg-white text-indigo-700 shadow-2xs border border-indigo-200/70"
                      : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  <Icon className="h-3 w-3" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          {tab === "team" && (
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {team.members.map((m) => {
                const st = getMemberStatusMeta(m);
                return (
                  <button
                    key={m.agentId}
                    type="button"
                    onClick={() => (onJumpToAgent ? onJumpToAgent(m.agentId) : onOpenReport())}
                    className="flex items-center justify-between gap-2 rounded-xl border border-zinc-200/80 bg-white px-2.5 py-1.5 text-left hover:border-indigo-300 cursor-pointer"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <AgentTeamAvatar member={m} size="sm" />
                      <div className="min-w-0">
                        <div className="truncate text-[12px] font-semibold text-zinc-900">{m.name}</div>
                        <div className="truncate text-[10.5px] text-zinc-500">
                          {formatSubagentStep(m.lastStep) || formatSubagentRoleLabel(m.role) || "待命中"}
                        </div>
                      </div>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] text-zinc-600">
                      <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
                      {st.label}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {tab === "tasks" && (
            <div className="max-h-44 space-y-1.5 overflow-y-auto">
              {tasks.length === 0 ? (
                <div className="py-3 text-center text-[11.5px] text-zinc-400">暂无共享任务</div>
              ) : (
                tasks.map((t) => {
                  const st = getTaskStatusMeta(t);
                  const blocker = deriveTaskBlockerInfo(t, tasks, team.members);
                  return (
                    <div
                      key={t.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-zinc-200/80 bg-white px-2.5 py-1.5 text-[11.5px]"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[10.5px] text-zinc-400">#{t.id}</span>
                          <span className="truncate font-medium text-zinc-800">{t.subject}</span>
                        </div>
                        {blocker && (
                          <button
                            type="button"
                            onClick={() => {
                              if (blocker.rootOwner && onJumpToAgent) onJumpToAgent(blocker.rootOwner);
                              else onOpenReport();
                            }}
                            className="mt-0.5 text-left text-[10.5px] text-amber-700 hover:underline cursor-pointer"
                          >
                            {blocker.reason} → {blocker.nextAction}
                          </button>
                        )}
                      </div>
                      <span className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${st.cls}`}>
                        {st.text}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {tab === "timeline" && (
            <div className="max-h-44 space-y-1 overflow-y-auto">
              {recentMessages.length === 0 ? (
                <div className="py-3 text-center text-[11.5px] text-zinc-400">暂无通讯动态</div>
              ) : (
                recentMessages.map((msg) => (
                  <div
                    key={msg.id}
                    className="rounded-lg border border-zinc-200/70 bg-white px-2.5 py-1.5 text-[11px] text-zinc-700"
                  >
                    <span className="font-semibold text-zinc-900">{msg.from}</span>
                    <span className="mx-1 text-zinc-400">→</span>
                    <span className="font-medium text-zinc-700">{msg.to === "*" ? "全体" : msg.to}</span>
                    <span className="ml-2 text-zinc-500">{msg.text.slice(0, 90)}</span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
