import React, { useMemo, useState } from "react";
import {
  GitBranch,
  ListTodo,
  MessageSquare,
  RefreshCw,
  Square,
  Users,
  X,
} from "lucide-react";
import { Dropdown, type DropdownOption } from "../../components/Dropdown";
import { AgentTeamAvatar } from "./AgentTeamPill";
import { TeamMemberChatView } from "./TeamMemberChatView";
import { TeamMemberProfilePanel } from "./TeamMemberProfilePanel";
import { TeamMailboxTab, TeamTasksTab } from "./TeamTasksAndMailboxTabs";
import type {
  TeamMemberSnapshot,
  TeamMemberTranscriptResponse,
  TeamSummaryItem,
  TeamTaskStatus,
  TeamWorkbenchSnapshot,
} from "./types";

export interface AgentTeamWorkbenchModalProps {
  open: boolean;
  onClose: () => void;
  snapshot: TeamWorkbenchSnapshot | null;
  teams: TeamSummaryItem[];
  selectedTeamName: string | null;
  selectedAgentId: string | null;
  transcript: TeamMemberTranscriptResponse | null;
  transcriptLoading: boolean;
  loading: boolean;
  error: string | null;
  actionBusy: boolean;
  onSelectTeam: (teamName: string) => void;
  onSelectAgent: (agentId: string) => void;
  onSendMemberMessage: (agentId: string, text: string) => Promise<{ ok: boolean; message?: string }>;
  onBroadcastMessage: (text: string) => Promise<boolean>;
  onCreateTask: (subject: string, owner?: string) => Promise<boolean>;
  onUpdateTaskStatus: (taskId: string, status: TeamTaskStatus) => Promise<boolean>;
  onStopTeam: () => Promise<boolean>;
  onRefresh: () => void;
}

const SOURCE_BADGE: Record<string, { label: string; cls: string }> = {
  live: { label: "实时运行", cls: "bg-sky-100 text-sky-700 border-sky-200" },
  archive: { label: "历史归档", cls: "bg-zinc-100 text-zinc-600 border-zinc-200" },
  "external-claude": {
    label: "cc-haha / Claude 兼容",
    cls: "bg-violet-100 text-violet-700 border-violet-200",
  },
};

function statusBadge(member: TeamMemberSnapshot): { label: string; cls: string } {
  if (member.activity === "active" || member.status === "running") {
    return { label: "执行中", cls: "bg-blue-50 text-blue-700 border-blue-200" };
  }
  if (member.status === "completed") {
    return { label: "已完成", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" };
  }
  if (member.status === "error") {
    return { label: "出错", cls: "bg-rose-50 text-rose-700 border-rose-200" };
  }
  if (member.activity === "stopped") {
    return { label: "已停止", cls: "bg-amber-50 text-amber-700 border-amber-200" };
  }
  return { label: "待命", cls: "bg-zinc-100 text-zinc-600 border-zinc-200" };
}

function fmtTokens(n: number): string {
  if (!n) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export const AgentTeamWorkbenchModal: React.FC<AgentTeamWorkbenchModalProps> = ({
  open,
  onClose,
  snapshot,
  teams,
  selectedTeamName,
  selectedAgentId,
  transcript,
  transcriptLoading,
  loading,
  error,
  actionBusy,
  onSelectTeam,
  onSelectAgent,
  onSendMemberMessage,
  onBroadcastMessage,
  onCreateTask,
  onUpdateTaskStatus,
  onStopTeam,
  onRefresh,
}) => {
  const [activeTab, setActiveTab] = useState<"members" | "tasks" | "mailbox">("members");
  const [focusedMemberView, setFocusedMemberView] = useState(false);
  const [showProfileDrawer, setShowProfileDrawer] = useState(true);

  const teamOptions: DropdownOption[] = useMemo(
    () =>
      teams.map((t) => ({
        value: t.name,
        label: t.title,
        description: `${t.completedTasks}/${t.totalTasks} 任务 · ${t.memberCount} 成员`,
        badge: t.isRunning ? "运行中" : t.source === "external-claude" ? "cc-haha" : "归档",
      })),
    [teams],
  );

  if (!open) return null;

  const isLive = snapshot?.source === "live";
  const selectedMember =
    snapshot?.team.members.find((m) => m.agentId === selectedAgentId) ?? null;
  const srcMeta = snapshot ? SOURCE_BADGE[snapshot.source] ?? SOURCE_BADGE.archive : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="flex h-[86vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Focused Subagent Chat Mode (full-width chat + toggleable member profile panel) */}
        {focusedMemberView && snapshot && selectedMember ? (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <TeamMemberChatView
              teamName={snapshot.team.name}
              member={selectedMember}
              transcript={transcript}
              transcriptLoading={transcriptLoading}
              isLive={Boolean(isLive)}
              actionBusy={actionBusy}
              showBackButton
              showDetailToggle
              onBack={() => setFocusedMemberView(false)}
              onToggleDetail={() => setShowProfileDrawer((v) => !v)}
              onRefresh={onRefresh}
              onSendMemberMessage={onSendMemberMessage}
            />
            {showProfileDrawer && (
              <TeamMemberProfilePanel
                member={selectedMember}
                tasks={snapshot.tasks}
                messages={snapshot.messages}
                showExecutionButton={false}
              />
            )}
          </div>
        ) : (
          <>
            {/* Overview Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200/80 bg-zinc-50/70 px-5 py-3.5">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
                  <Users className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="truncate text-[14.5px] font-semibold text-zinc-900">
                      {snapshot?.team.title ?? "多 Agent 团队运行报告"}
                    </h2>
                    {srcMeta && (
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${srcMeta.cls}`}
                      >
                        {srcMeta.label}
                      </span>
                    )}
                  </div>
                  {snapshot && (
                    <div className="mt-0.5 flex flex-wrap items-center gap-3 text-[11.5px] text-zinc-500 tabular-nums">
                      <span>
                        进度 {snapshot.stats.completedTasks}/{snapshot.stats.totalTasks} 任务
                      </span>
                      <span>
                        活跃 {snapshot.stats.activeMembers}/{snapshot.stats.totalMembers} 成员
                      </span>
                      {snapshot.stats.totalTokens > 0 && (
                        <span>累计 {fmtTokens(snapshot.stats.totalTokens)} tokens</span>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2">
                {teamOptions.length > 1 && (
                  <div className="w-56">
                    <Dropdown
                      value={selectedTeamName ?? snapshot?.team.name ?? ""}
                      options={teamOptions}
                      onChange={(name) => {
                        setFocusedMemberView(false);
                        onSelectTeam(name);
                      }}
                      placeholder="切换团队报告..."
                    />
                  </div>
                )}

                {isLive && snapshot?.stats.isRunning && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void onStopTeam()}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50 cursor-pointer"
                  >
                    <Square className="h-3 w-3" />
                    <span>停止全部</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={onRefresh}
                  className="rounded-lg border border-zinc-200 bg-white p-1.5 text-zinc-600 hover:bg-zinc-100 cursor-pointer"
                  title="刷新运行报告"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                </button>

                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 cursor-pointer"
                  title="关闭"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Sub-tabs */}
            <div className="flex items-center gap-1 border-b border-zinc-200/80 px-5 pt-2">
              {[
                {
                  id: "members" as const,
                  label: `成员与对话 (${snapshot?.team.members.length ?? 0})`,
                  icon: Users,
                },
                {
                  id: "tasks" as const,
                  label: `共享任务板 (${snapshot?.tasks.length ?? 0})`,
                  icon: ListTodo,
                },
                {
                  id: "mailbox" as const,
                  label: `通信时间线 (${snapshot?.messages.length ?? 0})`,
                  icon: MessageSquare,
                },
              ].map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-[12.5px] font-medium transition-colors cursor-pointer ${
                      active
                        ? "border-sky-600 text-sky-700"
                        : "border-transparent text-zinc-500 hover:text-zinc-800"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Body */}
            {error ? (
              <div className="flex flex-1 items-center justify-center p-8 text-[13px] text-rose-600">
                {error}
              </div>
            ) : !snapshot ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-zinc-400">
                <Users className="h-8 w-8 opacity-40" />
                <p className="text-[13px]">当前会话尚无多 Agent 团队运行记录</p>
              </div>
            ) : activeTab === "members" ? (
              <div className="flex min-h-0 flex-1 overflow-hidden">
                {/* Left member roster */}
                <div className="w-60 shrink-0 overflow-y-auto border-r border-zinc-200/80 bg-zinc-50/40 p-3 space-y-2">
                  {snapshot.team.members.map((m) => {
                    const badge = statusBadge(m);
                    const selected = m.agentId === selectedAgentId;
                    return (
                      <button
                        key={m.agentId}
                        type="button"
                        onClick={() => onSelectAgent(m.agentId)}
                        className={`w-full rounded-xl border p-2.5 text-left transition-all cursor-pointer ${
                          selected
                            ? "border-sky-300 bg-white shadow-xs ring-1 ring-sky-100"
                            : "border-zinc-200/70 bg-white/70 hover:border-zinc-300 hover:bg-white"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-1.5">
                          <div className="flex min-w-0 items-center gap-2">
                            <AgentTeamAvatar member={m} size="sm" />
                            <div className="min-w-0">
                              <div className="truncate text-[12.5px] font-semibold text-zinc-900">
                                {m.name}
                              </div>
                              <div className="truncate text-[10.5px] text-zinc-500">{m.role}</div>
                            </div>
                          </div>
                          <span
                            className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                        </div>
                        {m.currentTask && (
                          <p className="mt-1.5 line-clamp-2 text-[11px] text-zinc-500">
                            {m.currentTask}
                          </p>
                        )}
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10.5px] text-zinc-400">
                          {m.branchName && (
                            <span className="inline-flex items-center gap-0.5 font-mono text-emerald-700">
                              <GitBranch className="h-3 w-3" />
                              <span className="max-w-[100px] truncate">{m.branchName}</span>
                            </span>
                          )}
                          {typeof m.tokens === "number" && m.tokens > 0 && (
                            <span className="tabular-nums">{fmtTokens(m.tokens)} tok</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Middle: Rich Subagent chat view */}
                {selectedMember ? (
                  <>
                    <TeamMemberChatView
                      teamName={snapshot.team.name}
                      member={selectedMember}
                      transcript={transcript}
                      transcriptLoading={transcriptLoading}
                      isLive={Boolean(isLive)}
                      actionBusy={actionBusy}
                      showDetailToggle
                      onToggleDetail={() => setShowProfileDrawer((v) => !v)}
                      onRefresh={onRefresh}
                      onSendMemberMessage={onSendMemberMessage}
                    />
                    {/* Right: Member detail + send/receive panel */}
                    {showProfileDrawer && (
                      <TeamMemberProfilePanel
                        member={selectedMember}
                        tasks={snapshot.tasks}
                        messages={snapshot.messages}
                        onOpenExecutionView={() => setFocusedMemberView(true)}
                      />
                    )}
                  </>
                ) : (
                  <div className="flex flex-1 items-center justify-center text-[12.5px] text-zinc-400">
                    选择左侧成员查看对话与执行过程
                  </div>
                )}
              </div>
            ) : activeTab === "tasks" ? (
              <TeamTasksTab
                tasks={snapshot.tasks}
                isLive={Boolean(isLive)}
                actionBusy={actionBusy}
                onCreateTask={onCreateTask}
                onUpdateTaskStatus={onUpdateTaskStatus}
              />
            ) : (
              <TeamMailboxTab
                messages={snapshot.messages}
                isLive={Boolean(isLive)}
                actionBusy={actionBusy}
                onBroadcastMessage={onBroadcastMessage}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
};
