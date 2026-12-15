import React from "react";
import { GitBranch } from "lucide-react";
import { MarkdownView } from "../../components/MarkdownView";
import { AgentTeamAvatar } from "./AgentTeamPill";
import {
  computeMemberMessages,
  getMemberStatusMeta,
  getTaskStatusMeta,
} from "./teamStateUtils";
import type {
  TeamMemberSnapshot,
  TeamWorkbenchMessage,
  TeamWorkbenchTask,
} from "./types";

function fmtTokens(n?: number): string {
  if (!n) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export interface TeamMemberProfilePanelProps {
  member: TeamMemberSnapshot;
  tasks: TeamWorkbenchTask[];
  messages: TeamWorkbenchMessage[];
  onOpenExecutionView?: () => void;
  showExecutionButton?: boolean;
}

/**
 * Right-hand Member Detail Sidebar (aligned 1:1 with cc-haha's member inspector):
 * - Header: Avatar + readable name + `role · 独立上下文`
 * - 3-column metrics: 当前 | 已完成 | 收发 + 模型/Token
 * - 任务履历 + 收发记录 (blue left bar = 发出, green left bar = 收到)
 * - Footer CTA: `查看 <name> 的执行过程`
 */
export const TeamMemberProfilePanel: React.FC<TeamMemberProfilePanelProps> = ({
  member,
  tasks,
  messages,
  onOpenExecutionView,
  showExecutionButton = true,
}) => {
  const isTeamLead = member.agentId === "team-lead" || member.name === "team-lead";
  const memberTasks = isTeamLead
    ? tasks
    : tasks.filter((t) => t.owner === member.name || t.owner === member.agentId);
  const doneTasks = memberTasks.filter((t) => t.status === "completed").length;

  const { related: memberMsgs, isOutbound } = computeMemberMessages(member, messages);
  const orderedMsgs = [...memberMsgs].reverse();
  const meta = getMemberStatusMeta(member);

  return (
    <div className="flex w-80 shrink-0 flex-col overflow-hidden border-l border-zinc-200/80 bg-white">
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* Identity */}
        <div className="flex items-center gap-3">
          <AgentTeamAvatar member={member} size="md" />
          <div className="min-w-0">
            <div className="truncate text-[15px] font-semibold text-zinc-900">{member.name}</div>
            <div className="truncate text-[11.5px] text-zinc-500">
              {member.role} · 独立上下文
            </div>
          </div>
        </div>

        {/* 3-column metrics */}
        <div className="grid grid-cols-3 gap-2 border-y border-zinc-100 py-3">
          <div>
            <div className="text-[11px] text-zinc-400">当前</div>
            <div className="mt-1 flex items-center gap-1.5 text-[12.5px] font-semibold text-zinc-800">
              <span className={`h-2 w-2 shrink-0 rounded-full ${meta.dot}`} />
              <span>{meta.label}</span>
            </div>
          </div>
          <div>
            <div className="text-[11px] text-zinc-400">已完成</div>
            <div className="mt-1 text-[13px] font-semibold text-zinc-900 tabular-nums">
              {doneTasks}/{memberTasks.length}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-zinc-400">收发</div>
            <div className="mt-1 text-[13px] font-semibold text-zinc-900 tabular-nums">
              {memberMsgs.length}
            </div>
          </div>
        </div>

        {/* Model / Tokens / Branch */}
        <div className="space-y-2 text-[12px]">
          {member.model && (
            <div>
              <div className="text-[11px] text-zinc-400">模型</div>
              <div className="mt-0.5 font-semibold text-zinc-800">{member.model}</div>
            </div>
          )}
          {member.provider && (
            <div>
              <div className="text-[11px] text-zinc-400">服务商</div>
              <div className="mt-0.5 font-medium text-zinc-700">{member.provider}</div>
            </div>
          )}
          {typeof member.tokens === "number" && member.tokens > 0 && (
            <div>
              <div className="text-[11px] text-zinc-400">消耗 Token · 估算费用</div>
              <div className="mt-0.5 font-mono text-[12px] font-medium text-zinc-700 tabular-nums">
                {fmtTokens(member.tokens)}
                {typeof member.costUsd === "number" && member.costUsd > 0
                  ? ` · $${member.costUsd < 0.01 ? member.costUsd.toFixed(4) : member.costUsd.toFixed(3)}`
                  : ""}
              </div>
            </div>
          )}
          {member.branchName && (
            <div>
              <div className="text-[11px] text-zinc-400">Worktree 分支</div>
              <div className="mt-0.5 inline-flex items-center gap-1 font-mono text-[11.5px] text-emerald-700">
                <GitBranch className="h-3 w-3" />
                <span className="truncate">{member.branchName}</span>
              </div>
            </div>
          )}
        </div>

        {/* Task history (grouped by running / upcoming / completed like cc-haha) */}
        <div className="border-t border-zinc-100 pt-3">
          <div className="text-[11.5px] font-medium text-zinc-500">
            任务履历 · 一个成员串行执行多个任务
          </div>
          <div className="mt-2 space-y-2.5">
            {memberTasks.length === 0 ? (
              <div className="text-[12px] text-zinc-400">
                {member.currentTask || "暂无显式任务记录"}
              </div>
            ) : (
              (
                [
                  ["进行中", memberTasks.filter((t) => t.status === "in_progress")],
                  ["待处理", memberTasks.filter((t) => t.status !== "in_progress" && t.status !== "completed")],
                  ["已完成", memberTasks.filter((t) => t.status === "completed")],
                ] as const
              )
                .filter(([, list]) => list.length > 0)
                .map(([groupLabel, list]) => (
                  <div key={groupLabel} className="space-y-1.5">
                    <div className="text-[10.5px] font-medium text-zinc-400">
                      {groupLabel} · {list.length}
                    </div>
                    {list.map((t) => {
                      const badge = getTaskStatusMeta(t);
                      const timeStr = t.updatedAt
                        ? new Date(t.updatedAt).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })
                        : "";
                      return (
                        <div
                          key={t.id}
                          className="flex items-start justify-between gap-2 text-[12px] leading-snug"
                        >
                          <div className="min-w-0" title={t.description || t.subject}>
                            <span className="mr-1.5 font-mono text-[11px] text-zinc-400">#{t.id}</span>
                            <span className="line-clamp-2 text-zinc-800">
                              {t.subject.length > 32 ? `${t.subject.slice(0, 31)}…` : t.subject}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10.5px] font-medium ${badge.cls}`}
                            >
                              {badge.text}
                            </span>
                            {timeStr && (
                              <span className="font-mono text-[10px] text-zinc-400 tabular-nums">
                                {timeStr}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))
            )}
          </div>
        </div>

        {/* Send/Receive Mailbox log */}
        <div className="border-t border-zinc-100 pt-3">
          <div className="text-[11.5px] font-medium text-zinc-500">收发</div>
          <div className="mt-2.5 space-y-3">
            {orderedMsgs.length === 0 ? (
              <div className="text-[12px] text-zinc-400">暂无收发消息</div>
            ) : (
              orderedMsgs.map((msg) => {
                const outbound = isOutbound(msg);
                const peer = outbound
                  ? msg.to === "*"
                    ? "全队"
                    : msg.to
                  : msg.from;
                return (
                  <div
                    key={msg.id}
                    className={`border-l-2 pl-2.5 text-[12px] ${
                      outbound ? "border-blue-500" : "border-emerald-600"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span
                        className={`font-medium ${
                          outbound ? "text-blue-600" : "text-emerald-700"
                        }`}
                      >
                        {outbound ? `发出 → ${peer}` : `收到 ← ${peer}`}
                      </span>
                      <span className="font-mono text-[10.5px] text-zinc-400 tabular-nums">
                        {new Date(msg.timestamp).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                    <div className="mt-1 text-[12px] leading-relaxed text-zinc-700 [&_p]:my-1 [&_ul]:my-1 [&_ol]:my-1 [&_pre]:my-1">
                      <MarkdownView
                        content={msg.text.length > 800 ? `${msg.text.slice(0, 800)}…` : msg.text}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {showExecutionButton && onOpenExecutionView && (
        <div className="border-t border-zinc-200/80 p-3">
          <button
            type="button"
            onClick={onOpenExecutionView}
            className="w-full rounded-xl bg-zinc-900 px-3 py-2 text-[12.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
          >
            查看 {member.name} 的执行过程
          </button>
        </div>
      )}
    </div>
  );
};
