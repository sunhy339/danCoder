import React, { useMemo, useState } from "react";
import {
  Clock,
  GitBranch,
  ListTodo,
  Loader2,
  MessageSquare,
  RefreshCw,
  Send,
  Square,
  Users,
  X,
} from "lucide-react";
import { Dropdown, type DropdownOption } from "../../components/Dropdown";
import { AgentTeamAvatar } from "./AgentTeamPill";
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
  const [steerInput, setSteerInput] = useState("");
  const [steerFeedback, setSteerFeedback] = useState<string | null>(null);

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

  const handleSendSteer = async () => {
    if (!selectedMember || !steerInput.trim() || actionBusy) return;
    setSteerFeedback(null);
    const res = await onSendMemberMessage(selectedMember.agentId, steerInput);
    if (res.ok) {
      setSteerInput("");
      setSteerFeedback("已送达并触发成员继续执行");
    } else {
      setSteerFeedback(res.message || "已写入邮箱（成员当前忙或不可直接追问）");
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="flex h-[82vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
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
                  onChange={onSelectTeam}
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
              label: `成员与实况 (${snapshot?.team.members.length ?? 0})`,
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
            {/* Member list */}
            <div className="w-72 shrink-0 overflow-y-auto border-r border-zinc-200/80 bg-zinc-50/40 p-3 space-y-2">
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
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <AgentTeamAvatar member={m} size="md" />
                        <div className="min-w-0">
                          <div className="truncate text-[12.5px] font-semibold text-zinc-900">
                            {m.name}
                          </div>
                          <div className="truncate text-[11px] text-zinc-500">{m.role}</div>
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                    {m.currentTask && (
                      <p className="mt-2 line-clamp-2 text-[11.5px] text-zinc-600">
                        {m.currentTask}
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[10.5px] text-zinc-400">
                      {m.branchName && (
                        <span className="inline-flex items-center gap-0.5 font-mono text-emerald-700">
                          <GitBranch className="h-3 w-3" />
                          <span className="max-w-[120px] truncate">{m.branchName}</span>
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

            {/* Selected member transcript + steer box */}
            <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
              {selectedMember ? (
                <>
                  <div className="flex items-center justify-between border-b border-zinc-200/70 px-4 py-2.5 text-[12px]">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="font-semibold text-zinc-900">{selectedMember.name}</span>
                      <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-600">
                        {selectedMember.agentId}
                      </span>
                      {selectedMember.model && (
                        <span className="truncate text-zinc-400">{selectedMember.model}</span>
                      )}
                    </div>
                    {selectedMember.startedAt && (
                      <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-zinc-400">
                        <Clock className="h-3 w-3" />
                        {new Date(selectedMember.startedAt).toLocaleTimeString()}
                      </span>
                    )}
                  </div>

                  <div className="flex-1 overflow-y-auto p-4 space-y-3">
                    {transcriptLoading && !transcript ? (
                      <div className="flex items-center gap-2 text-[12.5px] text-zinc-400">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>加载成员执行轨迹...</span>
                      </div>
                    ) : transcript && transcript.messages.length > 0 ? (
                      transcript.messages.map((msg, idx) => (
                        <div
                          key={idx}
                          className={`rounded-xl border px-3.5 py-2.5 text-[12.5px] leading-relaxed ${
                            msg.role === "user"
                              ? "border-sky-200/80 bg-sky-50/60 text-zinc-900"
                              : msg.role === "tool"
                                ? "border-zinc-200/70 bg-zinc-50 font-mono text-[11.5px] text-zinc-600"
                                : "border-zinc-200/80 bg-white text-zinc-800"
                          }`}
                        >
                          <div className="mb-1 flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wide text-zinc-400">
                            <span>
                              {msg.role === "user"
                                ? "指令 / Coordinator"
                                : msg.role === "tool"
                                  ? `工具 · ${msg.toolName || "tool"}`
                                  : selectedMember.name}
                            </span>
                            {msg.timestamp && (
                              <span>{new Date(msg.timestamp).toLocaleTimeString()}</span>
                            )}
                          </div>
                          <div className="whitespace-pre-wrap break-words">
                            {msg.content.length > 1600
                              ? `${msg.content.slice(0, 1600)}\n...(已截断，共 ${msg.content.length} 字)`
                              : msg.content}
                          </div>
                        </div>
                      ))
                    ) : (
                      <div className="rounded-xl border border-dashed border-zinc-200 p-6 text-center text-[12.5px] text-zinc-400">
                        {selectedMember.lastStep
                          ? `最近步骤：${selectedMember.lastStep}`
                          : "暂无对话轨迹记录"}
                      </div>
                    )}
                  </div>

                  {isLive && (
                    <div className="border-t border-zinc-200/80 bg-zinc-50/70 px-4 py-3">
                      {steerFeedback && (
                        <div className="mb-1.5 text-[11.5px] text-sky-700">{steerFeedback}</div>
                      )}
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={steerInput}
                          onChange={(e) => setSteerInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (
                              e.key === "Enter" &&
                              !e.shiftKey &&
                              !e.nativeEvent.isComposing &&
                              e.keyCode !== 229
                            ) {
                              e.preventDefault();
                              void handleSendSteer();
                            }
                          }}
                          placeholder={`单独给 ${selectedMember.name} 发纠偏指令（Enter 发送）...`}
                          className="flex-1 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[12.5px] text-zinc-800 outline-none focus:border-sky-400"
                        />
                        <button
                          type="button"
                          disabled={actionBusy || !steerInput.trim()}
                          onClick={() => void handleSendSteer()}
                          className="inline-flex items-center gap-1 rounded-xl bg-zinc-900 px-3.5 py-2 text-[12px] font-medium text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
                        >
                          <Send className="h-3.5 w-3.5" />
                          <span>发送</span>
                        </button>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="flex flex-1 items-center justify-center text-[12.5px] text-zinc-400">
                  选择左侧成员查看独立执行轨迹
                </div>
              )}
            </div>
          </div>
        ) : activeTab === "tasks" ? (
          <TeamTasksTab
            tasks={snapshot.tasks}
            isLive={isLive}
            actionBusy={actionBusy}
            onCreateTask={onCreateTask}
            onUpdateTaskStatus={onUpdateTaskStatus}
          />
        ) : (
          <TeamMailboxTab
            messages={snapshot.messages}
            isLive={isLive}
            actionBusy={actionBusy}
            onBroadcastMessage={onBroadcastMessage}
          />
        )}
      </div>
    </div>
  );
};
