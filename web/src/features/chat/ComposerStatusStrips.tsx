import React, { useMemo, useState } from "react";
import { CornerDownRight, Image as ImageIcon, Inbox, Pause, Pencil, Repeat, Square, Target, Trash2 } from "lucide-react";
import type { AppState, ImageChip, TimelineItem } from "../../types";
import { ApprovalCard, QuestionCard } from "../../components/chat/ChatCards";
import { BackgroundTasksStrip } from "../../components/chat/BackgroundTasksStrip";
import { AgentTeamWorkbenchModal, ChatPlanConfirmCard, ChatRunProgressCard, type TeamPlanDraftView, useTeamWorkbench } from "../team";
import { aggregatePendingItems, PendingCenterDrawer } from "../pending";
import { useWorkflowLiveStore } from "../../stores/workflowLiveStore";

export interface ActiveGoalInfo {
  goal: string;
  status: string;
  iteration: number;
  maxIterations: number;
  costUsd: number;
  budgetUsd?: number;
}

export interface ComposerStatusStripsProps {
  activeGoal: ActiveGoalInfo | null;
  state: AppState;
  pendingApprovals: Array<Extract<TimelineItem, { kind: "approval" }>>;
  pendingQuestions: Array<Extract<TimelineItem, { kind: "question" }>>;
  pendingContinues: Array<Extract<TimelineItem, { kind: "continue" }>>;
  queuedSteers: Array<{ id: string; text: string; images?: ImageChip[] }>;
  onQuickCommand: (cmd: string) => void;
  onRefreshState: () => void;
  onResolveApproval: (callId: string, decision: string, reason?: string) => void;
  onResolveQuestion: (id: string, selected: string[], customText?: string, cancelled?: boolean) => void;
  onResolveContinue?: (id: string, continueRunning: boolean, extraSteps?: number) => void;
  onSteerNow?: (id: string, text: string, images?: ImageChip[]) => void;
  onEditQueuedSteer?: (id: string, text: string, images?: ImageChip[]) => void;
  onRemoveQueuedSteer?: (id: string) => void;
  draftPlan?: TeamPlanDraftView | null;
  planBusy?: boolean;
  planError?: string | null;
  onConfirmPlan?: (plan: TeamPlanDraftView, idempotencyKey: string) => void;
  onRevisePlan?: (planId: string, instruction: string) => Promise<boolean>;
  onCancelPlan?: (planId: string) => void;
  onSwitchPlanToSingle?: (goal: string) => void;
  onOpenWorkflowStudio?: () => void;
}

export const ComposerStatusStrips: React.FC<ComposerStatusStripsProps> = ({
  activeGoal,
  state,
  pendingApprovals,
  pendingQuestions,
  pendingContinues,
  queuedSteers,
  onQuickCommand,
  onRefreshState,
  onResolveApproval,
  onResolveQuestion,
  onResolveContinue,
  onSteerNow,
  onEditQueuedSteer,
  onRemoveQueuedSteer,
  draftPlan,
  planBusy,
  planError,
  onConfirmPlan,
  onRevisePlan,
  onCancelPlan,
  onSwitchPlanToSingle,
  onOpenWorkflowStudio,
}) => {
  const [pendingDrawerOpen, setPendingDrawerOpen] = useState(false);
  const workflowPendingApproval = useWorkflowLiveStore((s) => s.pendingApproval);
  const subagents = state.subagents ?? [];
  const hasRunningSubagent = subagents.some((s) => s.status === "running");
  const team = useTeamWorkbench({
    subagentCount: subagents.length,
    hasRunningSubagent,
    chatBusy: Boolean(
      (state as { runtime?: { coordinatorMode?: boolean } }).runtime?.coordinatorMode,
    ),
  });

  const unifiedPending = useMemo(
    () =>
      aggregatePendingItems({
        pendingApprovals,
        pendingQuestions,
        teamSnapshot: team.liveSnapshot,
        workflowApproval: workflowPendingApproval
          ? {
              runId: workflowPendingApproval.runId,
              nodeId: workflowPendingApproval.nodeId,
              nodeName: workflowPendingApproval.nodeId,
              prompt: workflowPendingApproval.prompt,
            }
          : null,
        workspaceRoot: state.workspaceRoot,
      }),
    [pendingApprovals, pendingQuestions, team.liveSnapshot, workflowPendingApproval, state.workspaceRoot],
  );

  return (
    <>
      {/* In-Chat Versioned Team Plan Confirmation Card (Tasks 03-04) */}
      {draftPlan && onConfirmPlan && onRevisePlan && onCancelPlan && onSwitchPlanToSingle && (
        <ChatPlanConfirmCard
          plan={draftPlan}
          busy={planBusy}
          error={planError}
          onConfirm={onConfirmPlan}
          onRevise={onRevisePlan}
          onCancel={onCancelPlan}
          onSwitchToSingle={onSwitchPlanToSingle}
          onOpenDetailedWorkbench={onOpenWorkflowStudio}
        />
      )}

      {/* Unified Pending Center trigger strip when actionable items exist (P0 Task 08) */}
      {unifiedPending.length > 0 && (
        <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-amber-200/90 bg-amber-50/70 px-3 py-1.5 text-[12px] text-amber-950">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Inbox className="h-3.5 w-3.5 text-amber-700" />
            <span>待处理中心：{unifiedPending.length} 项需要你确认或处理</span>
          </span>
          <button
            type="button"
            onClick={() => setPendingDrawerOpen(true)}
            className="rounded-lg bg-white px-2.5 py-0.5 text-[11.5px] font-semibold text-amber-800 shadow-2xs border border-amber-200 hover:bg-amber-50 cursor-pointer"
          >
            统一查看
          </button>
        </div>
      )}

      <PendingCenterDrawer
        open={pendingDrawerOpen}
        items={unifiedPending}
        onClose={() => setPendingDrawerOpen(false)}
        onApproveTool={(callId) => onResolveApproval(callId, "allow_once")}
        onRejectTool={(callId) => onResolveApproval(callId, "deny")}
        onJumpToAgent={(agentId) => {
          if (team.liveSnapshot) team.openWorkbenchAtAgent(team.liveSnapshot.team.name, agentId);
        }}
        onOpenWorkflow={onOpenWorkflowStudio}
      />

      {/* In-Chat Collapsible Team Progress Card (P0 Tasks 07, 10, 11) */}
      {team.liveSnapshot && (
        <ChatRunProgressCard
          snapshot={team.liveSnapshot}
          pendingApprovalCount={pendingApprovals.length}
          onOpenReport={() => team.openWorkbench(team.liveSnapshot!.team.name)}
          onJumpToAgent={(agentId) => team.openWorkbenchAtAgent(team.liveSnapshot!.team.name, agentId)}
          onOpenPendingCenter={() => setPendingDrawerOpen(true)}
        />
      )}

      <AgentTeamWorkbenchModal
        open={team.modalOpen}
        onClose={() => team.setModalOpen(false)}
        snapshot={team.activeSnapshot}
        timelineFrames={team.timelineFrames}
        teams={team.teams}
        selectedTeamName={team.selectedTeamName}
        selectedAgentId={team.selectedAgentId}
        transcript={team.transcript}
        transcriptLoading={team.transcriptLoading}
        loading={team.loading}
        error={team.error}
        actionBusy={team.actionBusy}
        pendingApprovals={pendingApprovals}
        onResolveApproval={onResolveApproval}
        onSelectTeam={team.selectTeam}
        onSelectAgent={team.selectAgent}
        onSendMemberMessage={team.sendMemberMessage}
        onBroadcastMessage={team.broadcastMessage}
        onCreateTask={team.createTask}
        onUpdateTaskStatus={team.updateTaskStatus}
        onAssignTask={team.assignTask}
        onStopTeam={team.stopTeam}
        onResumeTeam={team.resumeTeam}
        onRefresh={team.refresh}
      />

      {/* Docked Active Goal Loop Strip */}
    {activeGoal &&
      (activeGoal.status === "running" ||
        activeGoal.status === "verifying" ||
        activeGoal.status === "reviewing" ||
        activeGoal.status === "pausing") && (
        <div className="mb-2 flex items-center justify-between gap-2.5 rounded-xl border border-indigo-200/80 bg-indigo-50/70 px-3 py-2 text-[12px] text-indigo-950">
          <div className="flex min-w-0 items-center gap-2">
            <Target className="h-3.5 w-3.5 shrink-0 animate-pulse text-indigo-600" />
            <span className="truncate font-medium" title={activeGoal.goal}>
              {activeGoal.goal}
            </span>
            <span className="shrink-0 rounded-full bg-white/90 px-2 py-0.5 font-mono text-[11px] font-semibold text-indigo-700 tabular-nums">
              {activeGoal.status === "verifying"
                ? `命令验收中 · 第 ${activeGoal.iteration} 轮`
                : activeGoal.status === "reviewing"
                  ? `独立终审中 · 第 ${activeGoal.iteration} 轮`
                  : activeGoal.status === "pausing"
                    ? `本轮后暂停 · 第 ${activeGoal.iteration} 轮`
                    : `第 ${activeGoal.iteration} 轮 · 上限 ${activeGoal.maxIterations}`}
            </span>
            <span className="hidden shrink-0 font-mono text-[11px] text-indigo-600/80 tabular-nums sm:inline">
              ${activeGoal.costUsd.toFixed(4)}
              {activeGoal.budgetUsd ? ` / $${activeGoal.budgetUsd.toFixed(2)}` : ""}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={activeGoal.status === "pausing"}
              onClick={() => onQuickCommand("/goal pause")}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-white px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-50 disabled:opacity-50 cursor-pointer"
              title="当前轮次与验收结束后优雅暂停并保存进度"
            >
              <Pause className="h-3 w-3" />
              <span>{activeGoal.status === "pausing" ? "等待暂停" : "暂停"}</span>
            </button>
            <button
              type="button"
              onClick={() => onQuickCommand("/goal stop")}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2 py-0.5 text-[11px] font-medium text-rose-600 hover:bg-rose-50 cursor-pointer"
              title="立即中止长任务"
            >
              <Square className="h-3 w-3" />
              <span>停止</span>
            </button>
          </div>
        </div>
      )}

    {/* Docked Active /loop Recurring Timer Strip */}
    {state.activeLoops && state.activeLoops.length > 0 && (
      <div className="mb-2 flex items-center justify-between gap-2.5 rounded-xl border border-violet-200/80 bg-violet-50/60 px-3 py-1.5 text-[11.5px] text-violet-950">
        <div className="flex min-w-0 items-center gap-2">
          <Repeat className="h-3.5 w-3.5 shrink-0 text-violet-600" />
          <span className="shrink-0 font-medium">{state.activeLoops.length} 个定时轮询运行中</span>
          <span className="truncate text-violet-700/80">
            每 {state.activeLoops[0].intervalLabel} · {state.activeLoops[0].command}
          </span>
        </div>
        <button
          type="button"
          onClick={() => onQuickCommand("/loop stop all")}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-violet-200 bg-white px-2 py-0.5 text-[11px] font-medium text-violet-700 hover:bg-rose-50 hover:border-rose-200 hover:text-rose-600 cursor-pointer"
        >
          <Square className="h-2.5 w-2.5" />
          <span>全部停止</span>
        </button>
      </div>
    )}

    {/* Docked Active Background Tasks & Subagents Strip */}
    <BackgroundTasksStrip
      backgroundTasks={state.backgroundTasks}
      subagents={state.subagents}
      onRefreshState={onRefreshState}
    />

    {/* Docked Pending Approval, Question & Continue Cards */}
    {(pendingApprovals.length > 0 || pendingQuestions.length > 0 || pendingContinues.length > 0) && (
      <div className="mb-3 space-y-2.5">
        {pendingApprovals.map((item) => (
          <ApprovalCard key={item.id} item={item} onResolve={onResolveApproval} />
        ))}
        {pendingQuestions.map((item) => (
          <QuestionCard key={item.id} item={item} onResolve={onResolveQuestion} />
        ))}
        {pendingContinues.map((item) => (
          <div
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200/90 bg-amber-50/70 px-3.5 py-2.5 text-[12.5px] shadow-2xs"
          >
            <div className="min-w-0 flex-1">
              <div className="font-medium text-amber-950">已连续执行 {item.step} 步，是否继续？</div>
              <div className="mt-0.5 truncate text-[11.5px] text-amber-800/80" title={item.reason}>
                {item.reason}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => onResolveContinue?.(item.continueId, true, 20)}
                className="rounded-lg bg-zinc-900 px-2.5 py-1 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
              >
                继续 +20 步
              </button>
              <button
                type="button"
                onClick={() => onResolveContinue?.(item.continueId, true, 50)}
                className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
              >
                +50 步
              </button>
              <button
                type="button"
                onClick={() => onResolveContinue?.(item.continueId, false, 0)}
                className="rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-[12px] text-rose-700 hover:bg-rose-50 cursor-pointer"
              >
                停止
              </button>
            </div>
          </div>
        ))}
      </div>
    )}

    {/* Dashed Queued Steering Pills */}
    {queuedSteers.length > 0 && (
      <div className="mb-2 space-y-1.5">
        {queuedSteers.map((q) => (
          <div
            key={q.id}
            className="flex items-center justify-between gap-3 rounded-xl border border-dashed border-zinc-300 bg-[#FAFAFA] px-3.5 py-2 text-[13px]"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="shrink-0 text-[12px] text-zinc-400">已排队</span>
              {q.images && q.images.length > 0 && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-zinc-200/70 px-1.5 py-0.5 text-[11px] text-zinc-600">
                  <ImageIcon className="h-3 w-3" /> {q.images.length}
                </span>
              )}
              <span className="truncate text-zinc-700">
                {q.text || (q.images && q.images.length > 0 ? `[${q.images.length} 张图片]` : "")}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2 text-zinc-400">
              <button
                type="button"
                onClick={() => onSteerNow?.(q.id, q.text, q.images)}
                title="不中断当前步骤，在下一步无缝注入此引导"
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[12px] text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900 cursor-pointer"
              >
                <CornerDownRight className="h-3.5 w-3.5" /> 引导
              </button>
              <button
                onClick={() => onEditQueuedSteer?.(q.id, q.text, q.images)}
                title="重新编辑"
                className="rounded p-1 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => onRemoveQueuedSteer?.(q.id)}
                title="移除排队"
                className="rounded p-1 hover:bg-zinc-200/70 hover:text-rose-500 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        ))}
      </div>
    )}
  </>
  );
};
