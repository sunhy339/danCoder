import React from "react";
import { GitBranch } from "lucide-react";
import { AgentTeamAvatar } from "./AgentTeamPill";
import type {
  TeamMemberSnapshot,
  TeamWorkbenchMessage,
  TeamWorkbenchTask,
} from "./types";

function activityMeta(member: TeamMemberSnapshot): { label: string; dot: string } {
  if (member.activity === "active" || member.status === "running") {
    return { label: "执行中", dot: "bg-blue-500 animate-pulse" };
  }
  if (member.status === "completed") {
    return { label: "已完成", dot: "bg-emerald-500" };
  }
  if (member.status === "error") {
    return { label: "已出错", dot: "bg-rose-500" };
  }
  if (member.activity === "exited") {
    return { label: "已退出", dot: "bg-zinc-400" };
  }
  if (member.activity === "stopped") {
    return { label: "已停止", dot: "bg-amber-500" };
  }
  return { label: "待命", dot: "bg-zinc-400" };
}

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
  const memberTasks = tasks.filter(
    (t) => t.owner === member.name || t.owner === member.agentId,
  );
  const doneTasks = memberTasks.filter((t) => t.status === "completed").length;

  const memberMsgs = messages.filter(
    (m) =>
      m.from === member.name ||
      m.from === member.agentId ||
      m.to === member.name ||
      m.to === member.agentId ||
      m.to === "*",
  );
  const orderedMsgs = [...memberMsgs].reverse();
  const meta = activityMeta(member);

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
              {doneTasks}/{memberTasks.length || 1}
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
          {typeof member.tokens === "number" && member.tokens > 0 && (
            <div>
              <div className="text-[11px] text-zinc-400">消耗 Token</div>
              <div className="mt-0.5 font-mono text-[12px] font-medium text-zinc-700 tabular-nums">
                {fmtTokens(member.tokens)}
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

        {/* Task history */}
        <div className="border-t border-zinc-100 pt-3">
          <div className="text-[11.5px] font-medium text-zinc-500">
            任务履历 · {memberTasks.length} 项
          </div>
          <div className="mt-2 space-y-2">
            {memberTasks.length === 0 ? (
              <div className="text-[12px] text-zinc-400">
                {member.currentTask || "暂无显式任务记录"}
              </div>
            ) : (
              memberTasks.map((t) => (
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
                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.5 text-[10.5px] font-medium ${
                      t.status === "completed"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                        : t.status === "in_progress"
                          ? "border-blue-200 bg-blue-50 text-blue-700"
                          : "border-zinc-200 bg-zinc-50 text-zinc-500"
                    }`}
                  >
                    {t.status === "completed"
                      ? "完成"
                      : t.status === "in_progress"
                        ? "进行中"
                        : "待处理"}
                  </span>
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
                const isOutbound =
                  msg.from === member.name || msg.from === member.agentId;
                const peer = isOutbound
                  ? msg.to === "*"
                    ? "全队"
                    : msg.to
                  : msg.from;
                return (
                  <div
                    key={msg.id}
                    className={`border-l-2 pl-2.5 text-[12px] ${
                      isOutbound ? "border-blue-500" : "border-emerald-600"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span
                        className={`font-medium ${
                          isOutbound ? "text-blue-600" : "text-emerald-700"
                        }`}
                      >
                        {isOutbound ? `发出 → ${peer}` : `收到 ← ${peer}`}
                      </span>
                      <span className="font-mono text-[10.5px] text-zinc-400 tabular-nums">
                        {new Date(msg.timestamp).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                    <p className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-zinc-700">
                      {msg.text.length > 360 ? `${msg.text.slice(0, 360)}...` : msg.text}
                    </p>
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
