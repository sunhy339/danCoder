import React, { useState } from "react";
import { Check, FileDiff, GitBranch, GitMerge, Pencil } from "lucide-react";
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
  isLive?: boolean;
  onRefresh?: () => void;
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
  isLive = false,
  onRefresh,
  onOpenExecutionView,
  showExecutionButton = true,
}) => {
  const isTeamLead = member.agentId === "team-lead" || member.name === "team-lead";
  const [editingModel, setEditingModel] = useState(false);
  const [modelDraft, setModelDraft] = useState(member.model ?? "");
  const [savingModel, setSavingModel] = useState(false);
  const [diffText, setDiffText] = useState<string | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [merging, setMerging] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const handleSaveModel = async () => {
    const clean = modelDraft.trim();
    if (!clean || savingModel) return;
    setSavingModel(true);
    setActionMsg(null);
    try {
      const res = await fetch(`/api/teams/current/members/${encodeURIComponent(member.agentId)}/model`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: clean }),
      });
      if (res.ok) {
        setEditingModel(false);
        onRefresh?.();
      } else {
        setActionMsg("切换模型失败");
      }
    } finally {
      setSavingModel(false);
    }
  };

  const handleToggleDiff = async () => {
    if (diffOpen) {
      setDiffOpen(false);
      return;
    }
    setDiffOpen(true);
    setDiffLoading(true);
    try {
      const res = await fetch(`/api/teams/current/members/${encodeURIComponent(member.agentId)}/diff`);
      const data = (await res.json().catch(() => ({}))) as { diff?: { available?: boolean; diff?: string; stat?: string; error?: string } };
      setDiffText(data.diff?.diff || data.diff?.stat || data.diff?.error || "(暂无文件改动)");
    } catch {
      setDiffText("读取 Diff 失败");
    } finally {
      setDiffLoading(false);
    }
  };

  const handleMergeBranch = async () => {
    if (merging) return;
    setMerging(true);
    setActionMsg(null);
    try {
      const res = await fetch(`/api/teams/current/members/${encodeURIComponent(member.agentId)}/merge`, {
        method: "POST",
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
      setActionMsg(data.ok ? (data.message || "分支已合并至主工作区") : (data.error || "合并失败"));
      if (data.ok) onRefresh?.();
    } finally {
      setMerging(false);
    }
  };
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
          {(member.model || (isLive && !isTeamLead)) && (
            <div>
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-zinc-400">模型</span>
                {isLive && !isTeamLead && !editingModel && (
                  <button
                    type="button"
                    onClick={() => {
                      setModelDraft(member.model ?? "");
                      setEditingModel(true);
                    }}
                    className="inline-flex items-center gap-0.5 text-[10.5px] font-medium text-sky-600 hover:text-sky-800 cursor-pointer"
                  >
                    <Pencil className="h-2.5 w-2.5" />
                    <span>切换</span>
                  </button>
                )}
              </div>
              {editingModel ? (
                <div className="mt-1 flex items-center gap-1">
                  <input
                    type="text"
                    value={modelDraft}
                    onChange={(e) => setModelDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                        void handleSaveModel();
                      }
                    }}
                    placeholder="输入模型 ID..."
                    className="min-w-0 flex-1 rounded border border-zinc-200 bg-white px-2 py-0.5 font-mono text-[11px] outline-none focus:border-sky-400"
                  />
                  <button
                    type="button"
                    disabled={savingModel || !modelDraft.trim()}
                    onClick={() => void handleSaveModel()}
                    className="rounded bg-zinc-900 px-2 py-0.5 text-[10.5px] font-medium text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
                  >
                    保存
                  </button>
                </div>
              ) : (
                <div className="mt-0.5 font-semibold text-zinc-800">{member.model || "默认模型"}</div>
              )}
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
            <div className="space-y-1.5">
              <div className="text-[11px] text-zinc-400">Worktree 隔离分支</div>
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex min-w-0 items-center gap-1 font-mono text-[11.5px] text-emerald-700">
                  <GitBranch className="h-3 w-3 shrink-0" />
                  <span className="truncate">{member.branchName}</span>
                </div>
                {member.worktreeMerged && (
                  <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                    <Check className="h-2.5 w-2.5" /> 已合并
                  </span>
                )}
              </div>
              {isLive && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleToggleDiff()}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                  >
                    <FileDiff className="h-3 w-3" />
                    <span>{diffOpen ? "收起 Diff" : "查看 Diff"}</span>
                  </button>
                  {!member.worktreeMerged && (
                    <button
                      type="button"
                      disabled={merging}
                      onClick={() => void handleMergeBranch()}
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50/70 px-2 py-0.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-40 cursor-pointer"
                    >
                      <GitMerge className="h-3 w-3" />
                      <span>{merging ? "合并中..." : "合并分支"}</span>
                    </button>
                  )}
                </div>
              )}
              {diffOpen && (
                <pre className="max-h-40 overflow-auto rounded-lg border border-zinc-200 bg-zinc-950 p-2 font-mono text-[10px] leading-relaxed text-zinc-200">
                  {diffLoading ? "加载 Diff 中..." : diffText}
                </pre>
              )}
            </div>
          )}
          {actionMsg && (
            <div className="rounded-lg bg-zinc-100 px-2 py-1 text-[11px] text-zinc-700">
              {actionMsg}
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
