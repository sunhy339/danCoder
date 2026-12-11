import React from "react";
import { Bell, BookmarkPlus, Pause, Play, RotateCcw } from "lucide-react";
import { isPlainEnter } from "../../lib/keyboard";
import { formatTimer } from "./types";

export interface PetToolsTabProps {
  timerSec: number;
  timerRunning: boolean;
  customMinutes: string;
  setCustomMinutes: (v: string) => void;
  onStartTimer: (label: string, sec: number) => void;
  onToggleTimerRunning: () => void;
  onResetTimer: () => void;
  memoText: string;
  setMemoText: (v: string) => void;
  memoSavedMsg: string;
  onSaveMemo: () => Promise<void>;
}

export const PetToolsTab: React.FC<PetToolsTabProps> = ({
  timerSec,
  timerRunning,
  customMinutes,
  setCustomMinutes,
  onStartTimer,
  onToggleTimerRunning,
  onResetTimer,
  memoText,
  setMemoText,
  memoSavedMsg,
  onSaveMemo,
}) => (
  <div className="space-y-3 overflow-y-auto p-3">
    {/* Pomodoro card */}
    <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-zinc-800">
          <Bell className="h-3.5 w-3.5 text-amber-500" />
          <span>番茄钟 / 倒计时提醒</span>
        </div>
        <span className="font-mono text-[15px] font-bold text-zinc-900">{formatTimer(timerSec)}</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => onStartTimer("专注番茄钟", 25 * 60)}
          className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 cursor-pointer"
        >
          25m 专注
        </button>
        <button
          type="button"
          onClick={() => onStartTimer("短暂休息", 5 * 60)}
          className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 cursor-pointer"
        >
          5m 休息
        </button>
        <div className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-1.5 py-0.5">
          <input
            type="number"
            min={1}
            max={180}
            value={customMinutes}
            onChange={(e) => setCustomMinutes(e.target.value)}
            className="w-9 bg-transparent text-center font-mono text-[11px] outline-none"
          />
          <span className="text-[10.5px] text-zinc-400">分</span>
          <button
            type="button"
            onClick={() => {
              const mins = Math.min(180, Math.max(1, Number(customMinutes) || 15));
              onStartTimer(`${mins}分钟提醒`, mins * 60);
            }}
            className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-white hover:bg-zinc-700 cursor-pointer"
          >
            开始
          </button>
        </div>
        {timerSec > 0 && (
          <button
            type="button"
            onClick={onToggleTimerRunning}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] text-zinc-700 hover:bg-zinc-100 cursor-pointer"
          >
            {timerRunning ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            <span>{timerRunning ? "暂停" : "继续"}</span>
          </button>
        )}
        {timerSec > 0 && (
          <button
            type="button"
            onClick={onResetTimer}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
            title="重置"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
        )}
      </div>
    </div>

    {/* Instant Memo -> Global Memory */}
    <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5">
      <div className="mb-1.5 flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-zinc-800">
          <BookmarkPlus className="h-3.5 w-3.5 text-emerald-600" />
          <span>快捷记备忘（直写 DanCoder 记忆库）</span>
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          value={memoText}
          onChange={(e) => setMemoText(e.target.value)}
          onKeyDown={(e) => {
            if (isPlainEnter(e)) {
              e.preventDefault();
              void onSaveMemo();
            }
          }}
          placeholder="记一条灵感、待办或决策，回车秒存..."
          className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11.5px] outline-none focus:border-emerald-400"
        />
        <button
          type="button"
          disabled={!memoText.trim()}
          onClick={() => void onSaveMemo()}
          className="rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-emerald-700 disabled:opacity-40 cursor-pointer"
        >
          存入
        </button>
      </div>
      {memoSavedMsg && <p className="mt-1.5 text-[10.5px] text-emerald-700">{memoSavedMsg}</p>}
    </div>
  </div>
);
