import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Users } from "lucide-react";
import type { DropdownOption } from "../../components/Dropdown";
import { ApprovalCard } from "../../components/chat/ChatCards";
import type { TimelineItem } from "../../types";
import { TeamDeliveryDrawer } from "./TeamDeliveryDrawer";
import { TeamFormationCanvas } from "./TeamFormationCanvas";
import { TeamMemberChatView } from "./TeamMemberChatView";
import { TeamMemberProfilePanel } from "./TeamMemberProfilePanel";
import { TeamPlanLaunchModal } from "./TeamPlanLaunchModal";
import { TeamReplayHeader } from "./TeamReplayHeader";
import { TeamRightDrawer } from "./TeamRightDrawer";
import { deriveTeamStage } from "./teamStateUtils";
import type {
  TeamMemberSnapshot,
  TeamMemberTranscriptResponse,
  TeamSummaryItem,
  TeamTaskStatus,
  TeamTimelineFrame,
  TeamWorkbenchSnapshot,
} from "./types";

export interface AgentTeamWorkbenchModalProps {
  open: boolean;
  onClose: () => void;
  snapshot: TeamWorkbenchSnapshot | null;
  timelineFrames: TeamTimelineFrame[];
  teams: TeamSummaryItem[];
  selectedTeamName: string | null;
  selectedAgentId: string | null;
  transcript: TeamMemberTranscriptResponse | null;
  transcriptLoading: boolean;
  loading: boolean;
  error: string | null;
  actionBusy: boolean;
  pendingApprovals?: Array<Extract<TimelineItem, { kind: "approval" }>>;
  onResolveApproval?: (callId: string, decision: string, reason?: string) => void;
  onSelectTeam: (teamName: string) => void;
  onSelectAgent: (agentId: string) => void;
  onSendMemberMessage: (agentId: string, text: string) => Promise<{ ok: boolean; message?: string }>;
  onBroadcastMessage: (text: string) => Promise<boolean>;
  onCreateTask: (subject: string, owner?: string) => Promise<boolean>;
  onUpdateTaskStatus: (taskId: string, status: TeamTaskStatus) => Promise<boolean>;
  onAssignTask: (taskId: string, agentId: string) => Promise<boolean>;
  onStopTeam: () => Promise<boolean>;
  onResumeTeam: () => Promise<boolean>;
  onRefresh: () => void;
}

/**
 * Panoramic Multi-Agent Team Workbench Modal (aligned 1:1 with cc-haha):
 * - Overview mode: Top Replay Header (KPIs + Replay Scrubber) + Single-screen Formation Tree & Layered Task Board + Collapsible Right Communication/Member Drawer
 * - Focused Member mode: Full-width Subagent Chat View (`← 返回团队总览`) + toggleable Member Profile Panel
 */
export const AgentTeamWorkbenchModal: React.FC<AgentTeamWorkbenchModalProps> = ({
  open,
  onClose,
  snapshot,
  timelineFrames,
  teams,
  selectedTeamName,
  selectedAgentId,
  transcript,
  transcriptLoading,
  loading,
  error,
  actionBusy,
  pendingApprovals = [],
  onResolveApproval,
  onSelectTeam,
  onSelectAgent,
  onSendMemberMessage,
  onBroadcastMessage,
  onCreateTask,
  onAssignTask,
  onStopTeam,
  onResumeTeam,
  onRefresh,
}) => {
  const [focusedMemberView, setFocusedMemberView] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerMemberId, setDrawerMemberId] = useState<string | null>(null);
  const [showProfileInChat, setShowProfileInChat] = useState(true);
  const [planModalOpen, setPlanModalOpen] = useState(false);
  const [deliveryOpen, setDeliveryOpen] = useState(false);

  // Replay scrubber state
  const [replayIndex, setReplayIndex] = useState<number>(0);
  const [isReplaying, setIsReplaying] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState<number>(1);
  const [pinnedToLatest, setPinnedToLatest] = useState(true);

  const frames = useMemo<TeamTimelineFrame[]>(() => {
    if (timelineFrames.length > 0) return timelineFrames;
    if (!snapshot) return [];
    return [
      {
        index: 0,
        at: snapshot.generatedAt,
        elapsedSec: 0,
        snapshot,
      },
    ];
  }, [timelineFrames, snapshot]);

  // Keep scrubber pinned to latest frame when live updates arrive unless user scrubbed back
  useEffect(() => {
    if (pinnedToLatest && !isReplaying && frames.length > 0) {
      setReplayIndex(frames.length - 1);
    }
  }, [frames.length, pinnedToLatest, isReplaying]);

  // Replay playback timer
  useEffect(() => {
    if (!isReplaying || frames.length <= 1) return;
    const intervalMs = Math.max(250, Math.round(1200 / replaySpeed));
    const timer = window.setInterval(() => {
      setReplayIndex((prev) => {
        if (prev >= frames.length - 1) {
          setIsReplaying(false);
          setPinnedToLatest(true);
          return frames.length - 1;
        }
        return prev + 1;
      });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [isReplaying, replaySpeed, frames.length]);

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

  const isViewingLatest = frames.length === 0 || replayIndex >= frames.length - 1;
  const displayedSnapshot =
    !isViewingLatest && frames[replayIndex] ? frames[replayIndex]!.snapshot : snapshot;
  const isLiveInteractive = snapshot?.source === "live" && isViewingLatest && !isReplaying;

  const activeMemberId = drawerMemberId ?? selectedAgentId;
  const activeMember =
    displayedSnapshot?.team.members.find((m) => m.agentId === activeMemberId) ?? null;

  const displayedStage = displayedSnapshot ? deriveTeamStage(displayedSnapshot) : null;
  const leadMemberSnapshot: TeamMemberSnapshot | null =
    displayedSnapshot && displayedStage
      ? {
          agentId: "team-lead",
          name: "team-lead",
          role: "coordinator",
          color: "orange",
          avatarSeed: 0,
          status: displayedStage.leadStatus,
          activity: displayedStage.leadActivity,
          model: displayedSnapshot.team.leadModel || displayedSnapshot.team.members[0]?.model,
        }
      : null;

  const drawerSelectedMember =
    drawerMemberId === "team-lead"
      ? leadMemberSnapshot
      : drawerMemberId
        ? displayedSnapshot?.team.members.find((m) => m.agentId === drawerMemberId) ?? null
        : null;

  const handleToggleReplay = () => {
    if (frames.length <= 1) return;
    if (isReplaying) {
      setIsReplaying(false);
      return;
    }
    if (replayIndex >= frames.length - 1) {
      setReplayIndex(0);
    }
    setPinnedToLatest(false);
    setIsReplaying(true);
  };

  const handleScrubFrame = (idx: number) => {
    setIsReplaying(false);
    setReplayIndex(idx);
    setPinnedToLatest(idx >= frames.length - 1);
  };

  const handleSelectMemberFromCanvas = (agentId: string) => {
    if (agentId !== "team-lead") {
      onSelectAgent(agentId);
    }
    setDrawerMemberId(agentId);
    setDrawerOpen(true);
  };

  const modalContent = (
    <div className="fixed inset-0 z-[90] flex flex-col overflow-hidden bg-[var(--dc-bg)]">
      {focusedMemberView && displayedSnapshot && activeMember ? (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <TeamMemberChatView
            teamName={displayedSnapshot.team.name}
            member={activeMember}
            transcript={transcript}
            transcriptLoading={transcriptLoading}
            isLive={isLiveInteractive}
            actionBusy={actionBusy}
            showBackButton
            showDetailToggle
            onBack={() => setFocusedMemberView(false)}
            onToggleDetail={() => setShowProfileInChat((v) => !v)}
            onRefresh={onRefresh}
            onSendMemberMessage={onSendMemberMessage}
          />
          {showProfileInChat && (
            <TeamMemberProfilePanel
              member={activeMember}
              tasks={displayedSnapshot.tasks}
              messages={displayedSnapshot.messages}
              isLive={isLiveInteractive}
              onRefresh={onRefresh}
              showExecutionButton={false}
            />
          )}
        </div>
      ) : (
        <>
          <TeamReplayHeader
            snapshot={displayedSnapshot}
            frames={frames}
            replayIndex={replayIndex}
            isReplaying={isReplaying}
            replaySpeed={replaySpeed}
            teamOptions={teamOptions}
            selectedTeamName={selectedTeamName}
            loading={loading}
            actionBusy={actionBusy}
            onSelectTeam={(name) => {
              setFocusedMemberView(false);
              setDrawerMemberId(null);
              setIsReplaying(false);
              setPinnedToLatest(true);
              onSelectTeam(name);
            }}
            onToggleReplay={handleToggleReplay}
            onChangeSpeed={setReplaySpeed}
            onScrubFrame={handleScrubFrame}
            onStopTeam={onStopTeam}
            onResumeTeam={onResumeTeam}
            onOpenPlanModal={() => setPlanModalOpen(true)}
            onOpenDelivery={() => setDeliveryOpen(true)}
            isolatedBranchCount={(displayedSnapshot?.team.members ?? []).filter((m) => Boolean(m.branchName && m.worktreePath && !m.worktreeMerged)).length}
            onRefresh={onRefresh}
            onClose={onClose}
          />

          {/* Inline Subagent Approval Strip inside Fullscreen Team Workbench */}
          {pendingApprovals.length > 0 && onResolveApproval && (
            <div className="border-b border-[var(--dc-wn-border)] bg-[var(--dc-wn-soft)] px-5 py-2 space-y-2">
              {pendingApprovals.map((item) => (
                <ApprovalCard key={item.id} item={item} onResolve={onResolveApproval} />
              ))}
            </div>
          )}

          {error ? (
            <div className="flex flex-1 items-center justify-center p-8 text-[13px] text-[var(--dc-er)]">
              {error}
            </div>
          ) : !displayedSnapshot ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-[var(--dc-muted)]">
              <Users className="h-8 w-8 opacity-40" />
              <p className="text-[13px]">当前会话尚无多 Agent 团队运行记录</p>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              <TeamFormationCanvas
                snapshot={displayedSnapshot}
                selectedAgentId={drawerMemberId}
                isLive={isLiveInteractive}
                actionBusy={actionBusy}
                onSelectMember={handleSelectMemberFromCanvas}
                onCreateTask={(subject) => onCreateTask(subject)}
                onAssignTask={onAssignTask}
              />
              <TeamRightDrawer
                open={drawerOpen}
                onToggleOpen={() => setDrawerOpen((v) => !v)}
                members={displayedSnapshot.team.members}
                selectedMember={drawerSelectedMember}
                onClearMember={() => setDrawerMemberId(null)}
                tasks={displayedSnapshot.tasks}
                messages={displayedSnapshot.messages}
                isLive={isLiveInteractive}
                actionBusy={actionBusy}
                onOpenExecutionView={() => setFocusedMemberView(true)}
                onCloseWorkbench={onClose}
                onRefresh={onRefresh}
                onBroadcastMessage={onBroadcastMessage}
              />
            </div>
          )}
        </>
      )}

      <TeamPlanLaunchModal
        open={planModalOpen}
        defaultModel={snapshot?.team.members[0]?.model}
        onClose={() => setPlanModalOpen(false)}
        onLaunched={onRefresh}
      />
      <TeamDeliveryDrawer
        open={deliveryOpen}
        members={displayedSnapshot?.team.members ?? []}
        onClose={() => setDeliveryOpen(false)}
        onRefresh={onRefresh}
      />
    </div>
  );

  return typeof document !== "undefined" ? createPortal(modalContent, document.body) : modalContent;
};
