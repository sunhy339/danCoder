import React, { useState } from "react";
import {
  FolderOpen,
  GitFork,
  LayoutGrid,
  Loader2,
  Play,
  Plus,
  Sparkles,
  Square,
  StickyNote,
  Terminal,
  Wand2,
  Workflow,
} from "lucide-react";
import { Dropdown } from "../../components/Dropdown";
import { SPATIAL_TEMPLATES } from "./spatialTemplates";

interface SpatialToolbarProps {
  workspaceRoot?: string;
  runningCount?: number;
  onPickWorkspace: () => void;
  onRunCanvas: () => void;
  onStopAll: () => void;
  onAddWindow: (kind: "agent" | "terminal" | "note") => void;
  onApplyTemplate: (templateId: string) => void;
  onLaunchPairRace: (prompt: string) => void;
  onLeadDecompose: (goal: string) => Promise<void>;
  onTidyLayout: () => void;
  onSwitchClassic: () => void;
}

export const SpatialToolbar: React.FC<SpatialToolbarProps> = ({
  workspaceRoot,
  runningCount = 0,
  onPickWorkspace,
  onRunCanvas,
  onStopAll,
  onAddWindow,
  onApplyTemplate,
  onLaunchPairRace,
  onLeadDecompose,
  onTidyLayout,
  onSwitchClassic,
}) => {
  const workspaceLabel = workspaceRoot
    ? workspaceRoot.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || workspaceRoot
    : "未绑定目录";
  const [popover, setPopover] = useState<"none" | "race" | "lead">("none");
  const [racePrompt, setRacePrompt] = useState("");
  const [leadGoal, setLeadGoal] = useState("");
  const [decomposing, setDecomposing] = useState(false);

  const submitLead = async () => {
    const goal = leadGoal.trim();
    if (!goal || decomposing) return;
    setDecomposing(true);
    try {
      await onLeadDecompose(goal);
      setLeadGoal("");
      setPopover("none");
    } finally {
      setDecomposing(false);
    }
  };

  return (
    <>
      <div className="pointer-events-none absolute left-4 right-4 top-3 z-20 flex flex-wrap items-center justify-between gap-2">
        <div
          className="pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-xl bg-[var(--dc-pane-surface)]/95 px-2.5 py-1.5 backdrop-blur-sm"
          style={{ boxShadow: "var(--dc-elev-floating)" }}
        >
          <span className="inline-flex items-center gap-1.5 px-1.5 text-[12.5px] font-semibold text-zinc-900">
            <Sparkles className="h-3.5 w-3.5 text-zinc-700" />
            空间指挥台
          </span>
          <button
            type="button"
            onClick={onPickWorkspace}
            title={workspaceRoot ? `当前运行目录：${workspaceRoot}\n点击选择并切换项目文件夹` : "点击选择项目文件夹"}
            className="inline-flex max-w-[175px] items-center gap-1 rounded-lg border border-zinc-200/90 bg-zinc-50 px-2 py-0.5 font-mono text-[11px] text-zinc-700 hover:border-amber-300 hover:bg-amber-50/70 hover:text-amber-950 cursor-pointer transition-colors"
          >
            <FolderOpen className="h-3 w-3 shrink-0 text-amber-600" />
            <span className="truncate">{workspaceLabel}</span>
            <span className="text-[9.5px] text-zinc-400">切换</span>
          </button>
          <span className="h-4 w-px bg-zinc-200" />

          {runningCount > 0 ? (
            <button
              type="button"
              onClick={onStopAll}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-rose-700 cursor-pointer"
              title="中止当前画布上所有正在运行的 Agent 窗口"
            >
              <Square className="h-3 w-3 fill-current" /> 停止全部 ({runningCount})
            </button>
          ) : (
            <button
              type="button"
              onClick={onRunCanvas}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-emerald-700 cursor-pointer"
              title="从入口便签/起点并行启动整张画布，下游依赖节点完成后自动接力"
            >
              <Play className="h-3 w-3 fill-current" /> 运行全图
            </button>
          )}

          <button
            type="button"
            onClick={() => setPopover(popover === "lead" ? "none" : "lead")}
            className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
          >
            <Wand2 className="h-3.5 w-3.5" /> Lead 拆解
          </button>

          <button
            type="button"
            onClick={() => onAddWindow("agent")}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" /> Agent
          </button>

          <button
            type="button"
            onClick={() => onAddWindow("note")}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11.5px] font-medium text-zinc-700 hover:bg-amber-50/70 hover:text-amber-900 cursor-pointer"
          >
            <StickyNote className="h-3.5 w-3.5 text-amber-600" /> 需求便签
          </button>

          <button
            type="button"
            onClick={() => onAddWindow("terminal")}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
          >
            <Terminal className="h-3.5 w-3.5" /> 终端
          </button>

          <button
            type="button"
            onClick={() => setPopover(popover === "race" ? "none" : "race")}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
          >
            <GitFork className="h-3.5 w-3.5" /> 并行赛马
          </button>

          <div className="w-[126px]">
            <Dropdown
              value=""
              placeholder="场景模板..."
              options={SPATIAL_TEMPLATES.map((t) => ({
                value: t.id,
                label: t.label,
                description: t.description,
              }))}
              onChange={(v) => {
                if (v) onApplyTemplate(v);
              }}
            />
          </div>

          <button
            type="button"
            onClick={onTidyLayout}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] text-zinc-600 hover:bg-zinc-100 cursor-pointer"
            title="自动整齐排列所有窗口"
          >
            <LayoutGrid className="h-3.5 w-3.5" /> 整理
          </button>
        </div>

        <button
          type="button"
          onClick={onSwitchClassic}
          className="pointer-events-auto inline-flex items-center gap-1.5 rounded-xl bg-[var(--dc-pane-surface)]/95 px-3 py-1.5 text-[11.5px] font-medium text-zinc-600 hover:text-zinc-900 cursor-pointer"
          style={{ boxShadow: "var(--dc-elev-card)" }}
        >
          <Workflow className="h-3.5 w-3.5" /> 经典 DAG 流水线
        </button>
      </div>

      {/* Lead Auto-Decompose Popover */}
      {popover === "lead" && (
        <div
          className="absolute left-4 top-16 z-30 w-[460px] max-w-[calc(100%-2rem)] rounded-2xl bg-[var(--dc-pane-surface)] p-3.5"
          style={{ boxShadow: "var(--dc-elev-floating)" }}
        >
          <div className="mb-1 text-[12.5px] font-semibold text-zinc-900">
            Lead 主控任务拆解（先预览再执行）
          </div>
          <p className="mb-2.5 text-[11.5px] text-zinc-500">
            输入总需求后，系统会调用当前主力模型生成 2–4 个子任务规划；确认预览前不会修改现有画布，也不会启动任何子任务。
          </p>
          <textarea
            rows={3}
            value={leadGoal}
            onChange={(e) => setLeadGoal(e.target.value)}
            placeholder="例如：给游戏项目新增一名新英雄与 3 张技能卡，补齐平衡性单元测试并审查代码..."
            className="w-full resize-none rounded-lg border border-zinc-200 bg-zinc-50/70 p-2 text-[12px] text-zinc-800 outline-none focus:border-zinc-400 focus:bg-white"
          />
          <div className="mt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPopover("none")}
              className="rounded-lg px-2.5 py-1 text-[11.5px] text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void submitLead()}
              disabled={!leadGoal.trim() || decomposing}
              className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1 text-[11.5px] font-medium text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
            >
              {decomposing && <Loader2 className="h-3 w-3 animate-spin" />}
              {decomposing ? "正在生成规划..." : "生成规划预览"}
            </button>
          </div>
        </div>
      )}

      {/* Parallel Racing Prompt Popover */}
      {popover === "race" && (
        <div
          className="absolute left-4 top-16 z-30 w-[440px] max-w-[calc(100%-2rem)] rounded-2xl bg-[var(--dc-pane-surface)] p-3.5"
          style={{ boxShadow: "var(--dc-elev-floating)" }}
        >
          <div className="mb-1 text-[12.5px] font-semibold text-zinc-900">
            多 Agent 并行赛马（自动独立 Git Worktree 隔离）
          </div>
          <p className="mb-2.5 text-[11.5px] text-zinc-500">
            同一份需求同时发给 2 个不同底座并行实现，跑完直接并排对比 Diff，一键合并胜出分支。
          </p>
          <textarea
            rows={3}
            value={racePrompt}
            onChange={(e) => setRacePrompt(e.target.value)}
            placeholder="例如：给登录接口增加速率限制并补齐单元测试..."
            className="w-full resize-none rounded-lg border border-zinc-200 bg-zinc-50/70 p-2 text-[12px] text-zinc-800 outline-none focus:border-zinc-400 focus:bg-white"
          />
          <div className="mt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPopover("none")}
              className="rounded-lg px-2.5 py-1 text-[11.5px] text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => {
                if (!racePrompt.trim()) return;
                onLaunchPairRace(racePrompt.trim());
                setRacePrompt("");
                setPopover("none");
              }}
              disabled={!racePrompt.trim()}
              className="rounded-lg bg-zinc-900 px-3 py-1 text-[11.5px] font-medium text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
            >
              同时开跑
            </button>
          </div>
        </div>
      )}
    </>
  );
};
