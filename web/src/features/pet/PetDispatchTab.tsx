import React from "react";
import { ExternalLink, Play, Power, Upload, X } from "lucide-react";
import type { PetConfig, PetMood, WorkflowSummary } from "./types";

export interface PetDispatchTabProps {
  attachedFileRel: string;
  clearAttachedFile: () => void;
  wfGoal: string;
  setWfGoal: (v: string) => void;
  workflows: WorkflowSummary[];
  onDispatchToMain: (
    text: string,
    opts?: { workflowId?: string; agentId?: string; openMain?: boolean },
  ) => Promise<void>;
  petConfig: PetConfig;
  mood: PetMood;
  setMood: (m: PetMood) => void;
  onPickSkin: () => Promise<void>;
  onSelectSkinPreset: (skinType: "orange-cat" | "sprite") => Promise<void>;
}

const SINGLE_AGENTS = [
  { id: "dancoder", label: "DanCoder" },
  { id: "claude-code", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "gemini", label: "Gemini" },
  { id: "antigravity", label: "Antigravity" },
] as const;

const CAT_MOOD_BUTTONS = [
  { id: "idle", label: "揣手" },
  { id: "thinking", label: "思考" },
  { id: "busy", label: "敲代码" },
  { id: "happy", label: "开心" },
  { id: "alert", label: "摇铃" },
] as const;

export const PetDispatchTab: React.FC<PetDispatchTabProps> = ({
  attachedFileRel,
  clearAttachedFile,
  wfGoal,
  setWfGoal,
  workflows,
  onDispatchToMain,
  petConfig,
  mood,
  setMood,
  onPickSkin,
  onSelectSkinPreset,
}) => (
  <div className="space-y-2.5 overflow-y-auto p-3">
    {/* Target Input & Removable Attached File */}
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-1.5">
        <span className="text-[11px] font-semibold text-zinc-700">直接派发给单个 Agent 或工作流</span>
        {attachedFileRel && (
          <span className="inline-flex max-w-[165px] items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] text-emerald-700">
            <span className="truncate" title={attachedFileRel}>
              📎 {attachedFileRel.split("/").pop()}
            </span>
            <button
              type="button"
              title="移除已添加的文件"
              onClick={clearAttachedFile}
              className="shrink-0 rounded hover:bg-emerald-200/70 cursor-pointer"
            >
              <X className="h-2.5 w-2.5" />
            </button>
          </span>
        )}
      </div>
      <input
        type="text"
        value={wfGoal}
        onChange={(e) => setWfGoal(e.target.value)}
        placeholder="输入任务要求，点下方任意 Agent 或工作流开跑..."
        className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11.5px] outline-none focus:border-indigo-400"
      />
      {/* Single Agent 1-click pills */}
      <div className="flex flex-wrap items-center gap-1">
        {SINGLE_AGENTS.map((ag) => (
          <button
            key={ag.id}
            type="button"
            onClick={() =>
              void onDispatchToMain(wfGoal.trim() || "请处理当前任务", {
                agentId: ag.id,
                openMain: true,
              })
            }
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[10.5px] font-medium text-zinc-700 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
          >
            <Play className="h-2.5 w-2.5 text-indigo-500" />
            <span>{ag.label}</span>
          </button>
        ))}
      </div>
      {/* Optional Workflows */}
      <div className="max-h-[82px] space-y-1 overflow-y-auto pt-0.5">
        {workflows.slice(0, 8).map((wf) => (
          <button
            key={wf.id}
            type="button"
            onClick={() =>
              void onDispatchToMain(wfGoal.trim() || "请执行此工作流", {
                workflowId: wf.id,
                openMain: true,
              })
            }
            className="flex w-full items-center justify-between rounded-lg border border-zinc-200/80 bg-zinc-50/70 px-2.5 py-1 text-left hover:border-indigo-300 hover:bg-indigo-50/60 cursor-pointer"
          >
            <span className="truncate text-[11px] font-medium text-zinc-700">工作流：{wf.name}</span>
            <Play className="h-2.5 w-2.5 shrink-0 text-indigo-600" />
          </button>
        ))}
      </div>
    </div>

    {/* Skin Switcher */}
    <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold text-zinc-700">桌宠外观与多状态皮肤</span>
        <button
          type="button"
          onClick={() => void onPickSkin()}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-0.5 text-[10.5px] font-medium text-zinc-700 hover:bg-zinc-100 cursor-pointer"
        >
          <Upload className="h-2.5 w-2.5" />
          <span>自定义图片</span>
        </button>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => void onSelectSkinPreset("orange-cat")}
          className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium cursor-pointer ${
            petConfig.skinType === "orange-cat"
              ? "border-amber-400 bg-amber-50 text-amber-900"
              : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100"
          }`}
        >
          🐱 橘猫动态 (5态)
        </button>
        <button
          type="button"
          onClick={() => void onSelectSkinPreset("sprite")}
          className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium cursor-pointer ${
            petConfig.skinType === "sprite"
              ? "border-indigo-400 bg-indigo-50 text-indigo-900"
              : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100"
          }`}
        >
          🤖 极简小精灵
        </button>
      </div>
      {petConfig.skinType === "orange-cat" && (
        <div className="mt-2 flex items-center justify-between gap-1">
          {CAT_MOOD_BUTTONS.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setMood(m.id)}
              className={`flex-1 rounded-md border px-1 py-0.5 text-[10px] cursor-pointer ${
                mood === m.id
                  ? "border-amber-400 bg-amber-100/80 font-semibold text-amber-900"
                  : "border-zinc-200 bg-white text-zinc-500 hover:bg-zinc-100"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      )}
    </div>

    {/* App Controls */}
    <div className="flex items-center justify-between border-t border-zinc-100 pt-2">
      <button
        type="button"
        onClick={() => void window.dancoderDesktop?.showMainWindow?.()}
        className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
      >
        <ExternalLink className="h-3 w-3" />
        <span>打开主窗口</span>
      </button>
      <button
        type="button"
        onClick={() => void window.dancoderDesktop?.quitApp?.()}
        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
      >
        <Power className="h-3 w-3" />
        <span>彻底退出</span>
      </button>
    </div>
  </div>
);
