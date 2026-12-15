import React from "react";
import { ArrowLeft, Pause, Play, RefreshCw, RotateCcw, Square } from "lucide-react";
import { Dropdown, type DropdownOption } from "../../components/Dropdown";
import type { TeamTimelineFrame, TeamWorkbenchSnapshot } from "./types";

const SPEEDS = [0.5, 1, 2, 4] as const;

function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export interface TeamReplayHeaderProps {
  snapshot: TeamWorkbenchSnapshot | null;
  frames: TeamTimelineFrame[];
  replayIndex: number;
  isReplaying: boolean;
  replaySpeed: number;
  teamOptions: DropdownOption[];
  selectedTeamName: string | null;
  loading: boolean;
  actionBusy: boolean;
  onSelectTeam: (name: string) => void;
  onToggleReplay: () => void;
  onChangeSpeed: (speed: number) => void;
  onScrubFrame: (index: number) => void;
  onStopTeam: () => Promise<boolean>;
  onResumeTeam: () => Promise<boolean>;
  onRefresh: () => void;
  onClose: () => void;
}

/**
 * Top overview header bar with 5 live KPIs + Replay Scrubber (aligned 1:1 with cc-haha):
 * `智能体团队·共享任务列表 | 阶段 | 完成 | 进行中 | 待领 | 阻塞 | ▷ 重播 | 0.5x 1x 2x 4x | 回放时间轴`
 */
export const TeamReplayHeader: React.FC<TeamReplayHeaderProps> = ({
  snapshot,
  frames,
  replayIndex,
  isReplaying,
  replaySpeed,
  teamOptions,
  selectedTeamName,
  loading,
  actionBusy,
  onSelectTeam,
  onToggleReplay,
  onChangeSpeed,
  onScrubFrame,
  onStopTeam,
  onResumeTeam,
  onRefresh,
  onClose,
}) => {
  const tasks = snapshot?.tasks ?? [];
  const completedCount = tasks.filter((t) => t.status === "completed").length;
  const inProgressCount = tasks.filter((t) => t.status === "in_progress").length;
  const blockedCount = tasks.filter(
    (t) => t.status === "blocked" || (t.status === "pending" && t.blockedBy.length > 0),
  ).length;
  const pendingReadyCount = tasks.filter(
    (t) => t.status === "pending" && t.blockedBy.length === 0,
  ).length;

  const isLive = snapshot?.source === "live";
  const stageLabel = snapshot?.stats.isRunning
    ? "执行中"
    : snapshot && completedCount >= Math.max(1, tasks.length)
      ? "已完成"
      : snapshot?.stats.failedMembers
        ? "异常"
        : "待命";

  const maxIdx = Math.max(0, frames.length - 1);
  const clampedIdx = Math.min(Math.max(0, replayIndex), maxIdx);
  const currentFrame = frames[clampedIdx];
  const lastFrame = frames[maxIdx];
  const currentSec = currentFrame?.elapsedSec ?? 0;
  const totalSec = lastFrame?.elapsedSec ?? 0;
  const clockStr = currentFrame?.at
    ? new Date(currentFrame.at).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : "--:--:--";

  const hasUnfinished = tasks.some((t) => t.status !== "completed");

  return (
    <div className="border-b border-zinc-200/80 bg-white">
      {/* Top back bar matching cc-haha's full-screen workbench */}
      <div className="flex items-center justify-between border-b border-zinc-100 px-5 py-1.5">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1.5 rounded-lg px-2 py-0.5 text-[12px] font-medium text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>返回会话</span>
        </button>

        <div className="flex items-center gap-2">
          {teamOptions.length > 1 && (
            <div className="w-52">
              <Dropdown
                value={selectedTeamName ?? snapshot?.team.name ?? ""}
                options={teamOptions}
                onChange={onSelectTeam}
                placeholder="切换团队..."
              />
            </div>
          )}
          {isLive && snapshot?.stats.isRunning && (
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void onStopTeam()}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50 cursor-pointer"
            >
              <Square className="h-3 w-3" />
              <span>暂停团队</span>
            </button>
          )}
          {isLive && !snapshot?.stats.isRunning && hasUnfinished && (
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void onResumeTeam()}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1 text-[11.5px] font-medium text-emerald-700 hover:bg-emerald-100/70 disabled:opacity-50 cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              <span>恢复未完成</span>
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            className="rounded-lg border border-zinc-200 bg-white p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 cursor-pointer"
            title="刷新"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Main KPI + Replay Scrubber row */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-2.5">
      {/* Left: Title + 5 KPIs */}
      <div className="flex min-w-0 flex-wrap items-center gap-5">
        <div className="min-w-0">
          <div className="text-[11px] text-zinc-400">智能体团队 · 共享任务列表</div>
          <div className="mt-0.5 flex items-center gap-2">
            <span className="max-w-[260px] truncate text-[14px] font-semibold text-zinc-900">
              {snapshot?.team.title || snapshot?.team.name || "当前会话团队"}
            </span>
            <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] font-medium text-zinc-500">
              {snapshot?.source === "external-claude"
                ? "cc-haha"
                : snapshot?.source === "archive"
                  ? "已归档"
                  : "实时"}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-4 text-[12px] tabular-nums">
          <div>
            <div className="text-[10.5px] text-zinc-400">阶段</div>
            <div className="font-semibold text-zinc-900">{stageLabel}</div>
          </div>
          <div>
            <div className="text-[10.5px] text-zinc-400">完成</div>
            <div className="font-semibold text-zinc-900">
              {completedCount}/{tasks.length}
            </div>
          </div>
          <div>
            <div className="text-[10.5px] text-zinc-400">进行中</div>
            <div className="font-semibold text-blue-600">{inProgressCount}</div>
          </div>
          <div>
            <div className="text-[10.5px] text-zinc-400">待领</div>
            <div className="font-semibold text-zinc-700">{pendingReadyCount}</div>
          </div>
          <div>
            <div className="text-[10.5px] text-zinc-400">阻塞</div>
            <div className="font-semibold text-amber-600">{blockedCount}</div>
          </div>
        </div>
      </div>

      {/* Center: Replay controls + Timeline scrubber */}
      <div className="flex min-w-[320px] flex-1 items-center gap-2.5">
        <button
          type="button"
          disabled={frames.length <= 1}
          onClick={onToggleReplay}
          className="inline-flex shrink-0 items-center gap-1 rounded-full bg-zinc-900 px-3 py-1 text-[11.5px] font-medium text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
          title={frames.length <= 1 ? "多步状态变化后可重播回放" : "重播团队协作过程"}
        >
          {isReplaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
          <span>{isReplaying ? "暂停" : "重播"}</span>
        </button>

        <div className="flex shrink-0 items-center rounded-full border border-zinc-200 bg-zinc-50 p-0.5 text-[11px]">
          {SPEEDS.map((sp) => (
            <button
              key={sp}
              type="button"
              onClick={() => onChangeSpeed(sp)}
              className={`rounded-full px-1.5 py-0.5 font-mono transition-colors cursor-pointer ${
                replaySpeed === sp
                  ? "bg-white font-semibold text-zinc-900 shadow-2xs"
                  : "text-zinc-500 hover:text-zinc-800"
              }`}
            >
              {sp}x
            </button>
          ))}
        </div>

        <div className="flex min-w-[140px] flex-1 flex-col gap-0.5">
          <div className="flex items-center justify-between text-[10.5px] text-zinc-400 tabular-nums">
            <span>回放时间轴 · 点击跳转</span>
            <span>
              {fmtDuration(currentSec)} / {fmtDuration(totalSec)}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={maxIdx}
            value={clampedIdx}
            disabled={maxIdx === 0}
            onChange={(e) => onScrubFrame(Number(e.target.value))}
            className="h-1.5 w-full cursor-pointer accent-blue-600 disabled:cursor-default"
            aria-label="团队运行回放时间轴"
          />
        </div>

        <div className="hidden shrink-0 text-right sm:block">
          <div className="text-[10px] text-zinc-400">会话时钟</div>
          <div className="font-mono text-[11.5px] font-medium text-zinc-700 tabular-nums">
            {clockStr}
          </div>
        </div>
      </div>
      </div>
    </div>
  );
};
