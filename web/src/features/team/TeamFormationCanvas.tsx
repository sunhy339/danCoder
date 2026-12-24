import React, { useMemo, useRef, useState } from "react";
import { Plus, UserPlus } from "lucide-react";
import { formatSubagentStep } from "../../lib/activityModel";
import { Dropdown, type DropdownOption } from "../../components/Dropdown";
import { AgentTeamAvatar } from "./AgentTeamPill";
import { TeamCanvasEdgesOverlay } from "./TeamCanvasEdgesOverlay";
import {
  computeMemberMessages,
  deriveTeamStage,
  getMemberStatusMeta,
  getTaskStatusMeta,
} from "./teamStateUtils";
import type {
  AgentTeamColor,
  TeamMemberSnapshot,
  TeamWorkbenchSnapshot,
  TeamWorkbenchTask,
} from "./types";

const MEMBER_BAR_COLORS: Record<AgentTeamColor, string> = {
  blue: "bg-blue-500",
  purple: "bg-violet-500",
  green: "bg-emerald-500",
  orange: "bg-amber-500",
  pink: "bg-rose-500",
  cyan: "bg-cyan-500",
  yellow: "bg-yellow-500",
  red: "bg-red-500",
};

const MEMBER_CHIP_COLORS: Record<AgentTeamColor, string> = {
  blue: "bg-blue-50 text-blue-700 border-blue-200",
  purple: "bg-violet-50 text-violet-700 border-violet-200",
  green: "bg-emerald-50 text-emerald-700 border-emerald-200",
  orange: "bg-amber-50 text-amber-700 border-amber-200",
  pink: "bg-rose-50 text-rose-700 border-rose-200",
  cyan: "bg-cyan-50 text-cyan-700 border-cyan-200",
  yellow: "bg-yellow-50 text-yellow-800 border-yellow-200",
  red: "bg-red-50 text-red-700 border-red-200",
};

/**
 * Group tasks into topological dependency columns (left -> right):
 * Layer 0: no dependencies (`无依赖 · 可立即领`)
 * Layer k: depends on tasks in earlier layers (`依赖第 k 层`)
 */
function layoutTasksByDependencyLayer(tasks: TeamWorkbenchTask[]): TeamWorkbenchTask[][] {
  if (tasks.length === 0) return [];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const depthMemo = new Map<string, number>();

  const getDepth = (id: string, visiting = new Set<string>()): number => {
    if (depthMemo.has(id)) return depthMemo.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const task = byId.get(id);
    if (!task) return 0;
    // Use both current unresolved blockedBy and reverse blocks to preserve topological layer even after completion
    const parents = new Set<string>(task.blockedBy);
    for (const candidate of tasks) {
      if (candidate.blocks.includes(id)) parents.add(candidate.id);
    }
    let maxParent = -1;
    for (const pid of parents) {
      if (byId.has(pid)) {
        maxParent = Math.max(maxParent, getDepth(pid, visiting));
      }
    }
    const depth = maxParent + 1;
    depthMemo.set(id, depth);
    return depth;
  };

  const layers: TeamWorkbenchTask[][] = [];
  for (const t of tasks) {
    const d = getDepth(t.id);
    while (layers.length <= d) layers.push([]);
    layers[d]!.push(t);
  }
  return layers;
}

export interface TeamFormationCanvasProps {
  snapshot: TeamWorkbenchSnapshot;
  selectedAgentId: string | null;
  isLive: boolean;
  actionBusy: boolean;
  onSelectMember: (agentId: string) => void;
  onCreateTask: (subject: string) => Promise<boolean>;
  onAssignTask: (taskId: string, agentId: string) => Promise<boolean>;
}

/**
 * Single-screen panoramic team overview (aligned 1:1 with cc-haha):
 * - Section 1: Formation tree (Team Lead centered on top, teammates below with color bars & task pills)
 * - Section 2: Shared Task Board layered left -> right by dependency, with 1-click task assignment
 * - Footer: Visual legend matching cc-haha semantics
 */
export const TeamFormationCanvas: React.FC<TeamFormationCanvasProps> = ({
  snapshot,
  selectedAgentId,
  isLive,
  actionBusy,
  onSelectMember,
  onCreateTask,
  onAssignTask,
}) => {
  const [newTaskSubject, setNewTaskSubject] = useState("");
  const [assigningTaskId, setAssigningTaskId] = useState<string | null>(null);
  const [inspectedTaskId, setInspectedTaskId] = useState<string | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  const inspectedTask = useMemo(
    () => (inspectedTaskId ? snapshot.tasks.find((t) => t.id === inspectedTaskId) ?? null : null),
    [inspectedTaskId, snapshot.tasks],
  );

  const layers = useMemo(() => layoutTasksByDependencyLayer(snapshot.tasks), [snapshot.tasks]);
  const memberByKey = useMemo(() => {
    const map = new Map<string, TeamMemberSnapshot>();
    for (const m of snapshot.team.members) {
      map.set(m.agentId, m);
      map.set(m.name, m);
    }
    return map;
  }, [snapshot.team.members]);

  const memberOptions: DropdownOption[] = useMemo(
    () => [
      {
        value: "__new__",
        label: "+ 新建成员并立即执行",
        description: "自动拉起独立子代理认领该任务",
        badge: "新成员",
      },
      ...snapshot.team.members.map((m) => ({
        value: m.agentId,
        label: m.name,
        description: m.role,
        badge: m.activity === "active" ? "忙碌" : "空闲",
      })),
    ],
    [snapshot.team.members],
  );

  const leadModel = snapshot.team.leadModel || snapshot.team.members[0]?.model;
  const stage = useMemo(() => deriveTeamStage(snapshot), [snapshot]);
  const leadMsgStats = useMemo(
    () => computeMemberMessages({ agentId: "team-lead", name: "team-lead" }, snapshot.messages),
    [snapshot.messages],
  );

  const handleAddTask = async () => {
    if (!newTaskSubject.trim() || actionBusy) return;
    const ok = await onCreateTask(newTaskSubject);
    if (ok) setNewTaskSubject("");
  };

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--dc-surface)]">
      <div ref={canvasRef} className="relative flex-1 overflow-auto px-8 py-5 space-y-8">
        <TeamCanvasEdgesOverlay containerRef={canvasRef} snapshot={snapshot} />

        {/* Section 1: Formation Tree */}
        <section className="relative z-10">
          <div className="mb-3 text-[11.5px] font-medium text-[var(--dc-subtle)]">
            1 · 编队 — 队长居中，成员在下
          </div>

          <div className="flex flex-col items-center">
            {/* Team Lead node */}
            <button
              type="button"
              data-team-node="lead"
              onClick={() => onSelectMember("team-lead")}
              className={`group flex flex-col items-center rounded-2xl border px-4 py-2 transition-all cursor-pointer ${
                selectedAgentId === "team-lead"
                  ? "border-sky-300 bg-sky-50/30 shadow-xs ring-2 ring-sky-100"
                  : "border-transparent bg-transparent hover:border-[var(--dc-border)] hover:bg-[var(--dc-hover)]"
              }`}
            >
              <AgentTeamAvatar
                member={{
                  name: "team-lead",
                  role: "coordinator",
                  color: "orange",
                  avatarSeed: 0,
                  activity: snapshot.stats.isRunning ? "active" : "idle",
                }}
                size="lg"
                isLead
              />
              <div className="mt-1 flex items-center gap-1.5 rounded-full border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-0.5 shadow-2xs">
                <span className="text-[12px] font-semibold text-[var(--dc-text)]">team-lead</span>
                {leadModel && (
                  <span className="max-w-[90px] truncate rounded bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--dc-muted)]">
                    {leadModel}
                  </span>
                )}
                <span className="rounded bg-amber-100 px-1 py-0.5 text-[10px] font-semibold text-amber-800">
                  长
                </span>
              </div>
              <div className="mt-1 text-[11px] text-[var(--dc-subtle)] tabular-nums">
                {stage.leadSubtitle} · 收{leadMsgStats.received}/发{leadMsgStats.sent}
              </div>
            </button>

            {/* Teammate row (connected by SVG orthogonal tree edges) */}
            {snapshot.team.members.length > 0 && (
              <div className="mt-10 flex w-full max-w-5xl flex-wrap items-start justify-center gap-8">
                {snapshot.team.members.map((m) => {
                  const st = getMemberStatusMeta(m);
                  const selected = m.agentId === selectedAgentId;
                  const ownedTasks = snapshot.tasks.filter(
                    (t) => t.owner === m.name || t.owner === m.agentId,
                  );
                  const msgStats = computeMemberMessages(m, snapshot.messages);
                  const sentCount = msgStats.sent;
                  const recvCount = msgStats.received;
                  const barColor = MEMBER_BAR_COLORS[m.color] ?? MEMBER_BAR_COLORS.blue;
                  const chipColor = MEMBER_CHIP_COLORS[m.color] ?? MEMBER_CHIP_COLORS.blue;

                  return (
                    <button
                      key={m.agentId}
                      data-team-member={m.agentId}
                      type="button"
                      onClick={() => onSelectMember(m.agentId)}
                      className={`group flex w-48 flex-col items-center rounded-2xl border px-3 py-2.5 transition-all cursor-pointer ${
                        selected
                          ? "border-sky-300 bg-sky-50/30 shadow-xs ring-2 ring-sky-100"
                          : "border-transparent bg-transparent hover:border-[var(--dc-border)] hover:bg-[var(--dc-hover)]"
                      }`}
                    >
                      <AgentTeamAvatar member={m} size="lg" />
                      <div className="mt-1.5 flex max-w-full items-center gap-1 rounded-full border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-0.5 shadow-2xs">
                        <span className="truncate text-[12px] font-semibold text-[var(--dc-text)]">
                          {m.name}
                        </span>
                        {m.model && (
                          <span
                            title={m.model}
                            className="max-w-[104px] truncate rounded bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--dc-muted)]"
                          >
                            {m.model}
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[var(--dc-muted)]">
                        <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
                        <span>{st.label}</span>
                        {(sentCount > 0 || recvCount > 0) && (
                          <span className="font-mono text-[10px] text-[var(--dc-subtle)] tabular-nums">
                            · 收{recvCount}/发{sentCount}
                          </span>
                        )}
                      </div>
                      {m.activity === "active" && m.lastStep && (
                        <div
                          className="mt-1 max-w-full truncate rounded bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-700"
                          title={m.lastStep}
                        >
                          {formatSubagentStep(m.lastStep)}
                        </div>
                      )}
                      <div className={`mt-2 h-1 w-full rounded-full ${barColor} opacity-90`} />
                      {ownedTasks.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap justify-center gap-1">
                          {ownedTasks.slice(0, 3).map((t) => (
                            <span
                              key={t.id}
                              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium ${chipColor}`}
                            >
                              #{t.id}
                            </span>
                          ))}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Section 2: Shared Task Board layered left -> right by dependency */}
        <section className="relative z-10">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11.5px] font-medium text-[var(--dc-subtle)]">
              2 · 共享任务列表 — 按依赖分层，左 → 右
            </div>
            {isLive && (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={newTaskSubject}
                  onChange={(e) => setNewTaskSubject(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                      e.preventDefault();
                      void handleAddTask();
                    }
                  }}
                  placeholder="快速追加共享任务..."
                  className="w-56 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[12px] outline-none focus:border-sky-400"
                />
                <button
                  type="button"
                  disabled={actionBusy || !newTaskSubject.trim()}
                  onClick={() => void handleAddTask()}
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--dc-accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-40 cursor-pointer"
                >
                  <Plus className="h-3 w-3" />
                  <span>添加</span>
                </button>
              </div>
            )}
          </div>

          {layers.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[var(--dc-border)] bg-[var(--dc-surface)] py-10 text-center text-[12.5px] text-[var(--dc-subtle)]">
              暂无共享任务
            </div>
          ) : (
            <div className="flex items-start justify-center gap-12 overflow-x-auto pb-2">
              {layers.map((colTasks, colIdx) => {
                const doneInCol = colTasks.filter((t) => t.status === "completed").length;
                const colTitle =
                  colIdx === 0
                    ? "无依赖 · 可立即领"
                    : colIdx === layers.length - 1
                      ? "收尾"
                      : `第 ${colIdx + 1} 层 · 依赖上游`;
                return (
                  <div
                    key={colIdx}
                    className="w-72 shrink-0 rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-3 shadow-2xs"
                  >
                    <div className="mb-2.5 flex items-center justify-between text-[11.5px]">
                      <span className="font-medium text-[var(--dc-text-2)]">{colTitle}</span>
                      <span className="font-mono text-[var(--dc-subtle)] tabular-nums">
                        {doneInCol}/{colTasks.length}
                      </span>
                    </div>
                    <div className="space-y-2.5">
                      {colTasks.map((t) => {
                        const badge = getTaskStatusMeta(t);
                        const ownerMember = t.owner ? memberByKey.get(t.owner) : undefined;
                        const canAssign =
                          isLive && !t.id.startsWith("M") && t.status !== "completed";
                        const barCls =
                          t.status === "completed"
                            ? "bg-emerald-500"
                            : t.status === "in_progress"
                              ? "bg-blue-500"
                              : "bg-zinc-200";

                        return (
                          <div
                            key={t.id}
                            data-team-task={t.id}
                            onClick={() => setInspectedTaskId(t.id)}
                            className={`rounded-xl border bg-[var(--dc-surface)] p-3 transition-colors hover:border-sky-300 cursor-pointer ${
                              inspectedTaskId === t.id ? "border-sky-400 ring-2 ring-sky-100" : "border-[var(--dc-border)]"
                            }`}
                          >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono text-[11px] font-semibold text-[var(--dc-subtle)]">
                                    #{t.id}
                                  </span>
                                  {t.status === "pending" && t.blockedBy.length === 0 && !t.owner && (
                                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                      已解锁
                                    </span>
                                  )}
                                </div>
                                <span
                                  className={`rounded border px-1.5 py-0.5 text-[10.5px] font-medium ${badge.cls}`}
                                >
                                  {badge.text}
                                </span>
                              </div>
                              <div
                                title={t.description || t.subject}
                                className="mt-1.5 line-clamp-2 text-[12.5px] font-medium leading-snug text-[var(--dc-text)]"
                              >
                                {t.subject.length > 36 ? `${t.subject.slice(0, 35)}…` : t.subject}
                              </div>
                              {t.blockedBy.length > 0 && (
                                <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10.5px] text-amber-700">
                                  <span>等待:</span>
                                  {t.blockedBy.map((dep) => (
                                    <span
                                      key={dep}
                                      className="rounded bg-amber-50 px-1 py-0.5 font-mono"
                                    >
                                      #{dep}
                                    </span>
                                  ))}
                                </div>
                              )}
                              <div className="mt-2.5 flex items-center justify-between gap-2 text-[11.5px] text-[var(--dc-muted)]">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  {ownerMember ? (
                                    <>
                                      <AgentTeamAvatar member={ownerMember} size="sm" />
                                      <span className="truncate font-medium text-[var(--dc-text-2)]">
                                        {ownerMember.name}
                                      </span>
                                    </>
                                  ) : (
                                    <span className="truncate text-[var(--dc-subtle)]">
                                      {t.owner || "未指派负责人"}
                                    </span>
                                  )}
                                </div>
                                <span className="shrink-0 truncate max-w-[110px] font-mono text-[10.5px] text-[var(--dc-subtle)]">
                                  {colIdx === 0
                                    ? "起点"
                                    : t.blockedBy.length > 0
                                      ? `← ${t.blockedBy.map((d) => `#${d}`).join(" ")}`
                                      : t.blocks.length === 0
                                        ? "收尾"
                                        : "中继"}
                                </span>
                              </div>

                              <div className={`mt-2 h-1 w-full rounded-full ${barCls}`} />

                              {/* 1-click Task Assign for pending/in-progress tasks */}
                              {canAssign && (
                                <div
                                  className="mt-2 pt-1.5 border-t border-[var(--dc-border)]"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {assigningTaskId === t.id ? (
                                    <Dropdown
                                      value={ownerMember?.agentId ?? ""}
                                      options={memberOptions}
                                      placeholder="选择分派或新建成员..."
                                      onChange={(agentId) => {
                                        setAssigningTaskId(null);
                                        void onAssignTask(t.id, agentId);
                                      }}
                                    />
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setAssigningTaskId(t.id)}
                                      className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-600 hover:text-sky-800 cursor-pointer"
                                    >
                                      <UserPlus className="h-3 w-3" />
                                      <span>{ownerMember ? "改派成员" : "分派 / 新建成员"}</span>
                                    </button>
                                  )}
                                </div>
                              )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Floating Task Detail Card (aligned with cc-haha bottom-right task inspector) */}
        {inspectedTask && (
          <div className="sticky bottom-3 left-full z-20 ml-auto w-80 rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-4 shadow-lg backdrop-blur-xs">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-mono text-[11px] font-semibold text-[var(--dc-subtle)]">
                  #{inspectedTask.id}
                </div>
                <div className="mt-0.5 text-[13px] font-semibold text-[var(--dc-text)]">
                  {inspectedTask.subject}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInspectedTaskId(null)}
                className="rounded-md px-1.5 py-0.5 text-[12px] text-[var(--dc-subtle)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
                title="关闭任务详情"
              >
                ×
              </button>
            </div>
            {inspectedTask.description && (
              <p className="mt-2 max-h-36 overflow-y-auto whitespace-pre-wrap break-words text-[11.5px] leading-relaxed text-[var(--dc-text-2)]">
                {inspectedTask.description}
              </p>
            )}
            {inspectedTask.note && (
              <div className="mt-2 rounded-lg bg-[var(--dc-surface-2)] px-2.5 py-1.5 text-[11px] text-[var(--dc-text-2)]">
                备注：{inspectedTask.note}
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--dc-border)] pt-2 text-[11px] text-[var(--dc-muted)]">
              <span>负责人: {inspectedTask.owner || "未指派"}</span>
              <span className="inline-flex flex-wrap items-center gap-1">
                <span>依赖:</span>
                {inspectedTask.blockedBy.length > 0
                  ? inspectedTask.blockedBy.map((depId) => (
                      <button
                        key={depId}
                        type="button"
                        onClick={() => {
                          setInspectedTaskId(depId);
                          const depTask = snapshot.tasks.find((t) => t.id === depId);
                          const m = depTask?.owner ? memberByKey.get(depTask.owner) : undefined;
                          if (m) onSelectMember(m.agentId);
                        }}
                        className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-[10.5px] text-amber-700 hover:bg-amber-100 cursor-pointer"
                        title={`定位到上游任务 #${depId}`}
                      >
                        #{depId}
                      </button>
                    ))
                  : "—"}
              </span>
              <span>
                解锁: {inspectedTask.blocks.length > 0 ? inspectedTask.blocks.map((b) => `#${b}`).join(", ") : "—"}
              </span>
            </div>
            {inspectedTask.owner && memberByKey.get(inspectedTask.owner) && (
              <button
                type="button"
                onClick={() => {
                  const m = memberByKey.get(inspectedTask.owner!);
                  if (m) onSelectMember(m.agentId);
                }}
                className="mt-2.5 w-full rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] py-1 text-[11.5px] font-medium text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
              >
                查看负责人 {inspectedTask.owner} 详情 →
              </button>
            )}
          </div>
        )}
      </div>

      {/* Bottom Legend Bar (aligned with cc-haha) */}
      <div className="flex flex-wrap items-center gap-4 border-t border-[var(--dc-border)] bg-[var(--dc-surface)] px-5 py-2 text-[11px] text-[var(--dc-muted)]">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-4 border-t border-[var(--dc-border-strong)]" />
          依赖未满足
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-4 border-t border-dashed border-zinc-500" />
          依赖已满足（流向下游）
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-4 border-t-2 border-dashed border-blue-500" />
          成员正在执行该任务
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-emerald-500" />
          刚解锁 / 已完成
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full border-2 border-blue-500" />
          飞行中的消息 / 认领
        </span>
      </div>
    </div>
  );
};
