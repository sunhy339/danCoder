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
  onDispatchToMain,
  petConfig,
  mood,
  setMood,
  onPickSkin,
  onSelectSkinPreset,
}) => {
  const sendToAgent = () => {
    void onDispatchToMain(wfGoal.trim() || "请处理当前任务", {
      agentId: "dancoder",
      openMain: true,
    });
  };

  return (
    <div className="space-y-2.5 overflow-y-auto p-3">
      {/* Direct Task Dispatch to Active Agent */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-1.5">
          <span className="text-[11px] font-semibold text-zinc-700">派发任务到 Agent</span>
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
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={wfGoal}
            onChange={(e) => setWfGoal(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                sendToAgent();
              }
            }}
            placeholder="输入任务要求，回车直接派发..."
            className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11.5px] outline-none focus:border-indigo-400"
          />
          <button
            type="button"
            onClick={sendToAgent}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-zinc-900 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
          >
            <Play className="h-2.5 w-2.5" />
            <span>派发</span>
          </button>
        </div>
      </div>

      {/* Skin Switcher */}
      <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[11px] font-semibold text-zinc-700">桌宠皮肤</span>
          <button
            type="button"
            onClick={() => void onPickSkin()}
            className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-0.5 text-[10.5px] font-medium text-zinc-700 hover:bg-zinc-100 cursor-pointer"
          >
            <Upload className="h-2.5 w-2.5" />
            <span>上传图片</span>
          </button>
        </div>
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={() => void onSelectSkinPreset("orange-cat")}
            className={`flex-1 rounded-lg border px-2 py-1 text-[11px] font-medium cursor-pointer ${
              petConfig.skinType === "orange-cat"
                ? "border-indigo-400 bg-indigo-50 text-indigo-700"
                : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
            }`}
          >
            🍊 橘猫
          </button>
          <button
            type="button"
            onClick={() => void onSelectSkinPreset("sprite")}
            className={`flex-1 rounded-lg border px-2 py-1 text-[11px] font-medium cursor-pointer ${
              petConfig.skinType === "sprite"
                ? "border-indigo-400 bg-indigo-50 text-indigo-700"
                : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
            }`}
          >
            ✨ 精灵
          </button>
        </div>
        {petConfig.skinType === "orange-cat" && (
          <div className="mt-2 flex flex-wrap gap-1">
            {CAT_MOOD_BUTTONS.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setMood(m.id)}
                className={`rounded-md border px-1.5 py-0.5 text-[10px] cursor-pointer ${
                  mood === m.id
                    ? "border-amber-400 bg-amber-50 font-medium text-amber-800"
                    : "border-zinc-200 bg-white text-zinc-500 hover:bg-zinc-50"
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
};
