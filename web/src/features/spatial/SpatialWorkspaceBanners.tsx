import React from "react";
import { AlertTriangle, X } from "lucide-react";
import type { CanvasApplyMode } from "./spatialSceneOps";

export interface SpatialWorkspaceBannersProps {
  bannerWarning: string | null;
  onDismissWarning: () => void;
  legacyImportPrompt: boolean;
  onImportLegacy: () => void;
  onDismissLegacy: () => void;
  pendingTemplate: { id: string; label: string } | null;
  windowCount: number;
  runningNow: boolean;
  onApplyTemplate: (templateId: string, mode: CanvasApplyMode) => void;
  onCancelTemplate: () => void;
}

export const SpatialWorkspaceBanners: React.FC<SpatialWorkspaceBannersProps> = ({
  bannerWarning,
  onDismissWarning,
  legacyImportPrompt,
  onImportLegacy,
  onDismissLegacy,
  pendingTemplate,
  windowCount,
  runningNow,
  onApplyTemplate,
  onCancelTemplate,
}) => {
  if (!bannerWarning && !legacyImportPrompt && !pendingTemplate) return null;

  return (
    <div className="pointer-events-none absolute left-4 right-4 top-16 z-20 flex flex-col gap-2">
      {bannerWarning && (
        <div className="pointer-events-auto flex items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50/95 px-3.5 py-2 text-[12px] text-amber-950 shadow-xs">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
            {bannerWarning}
          </span>
          <button type="button" onClick={onDismissWarning} className="cursor-pointer opacity-60 hover:opacity-100">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {legacyImportPrompt && (
        <div className="pointer-events-auto flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-300 bg-white/95 px-3.5 py-2 text-[12px] text-zinc-800 shadow-xs">
          <span>检测到旧版全局空间画布缓存（无项目归属），是否手动导入到当前项目？</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onImportLegacy}
              className="rounded-lg bg-zinc-900 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
            >
              导入到当前项目
            </button>
            <button
              type="button"
              onClick={onDismissLegacy}
              className="rounded-lg px-2 py-1 text-[11.5px] text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            >
              忽略
            </button>
          </div>
        </div>
      )}

      {pendingTemplate && (
        <div className="pointer-events-auto flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-300 bg-white/95 px-3.5 py-2.5 text-[12px] text-zinc-800 shadow-md">
          <div>
            应用模板 <strong>「{pendingTemplate.label}」</strong>：当前画布已有 {windowCount} 个窗口
            {runningNow ? "（含运行中窗口，已禁止直接替换）" : ""}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onApplyTemplate(pendingTemplate.id, "append")}
              className="rounded-lg bg-zinc-900 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
            >
              追加到画布（推荐）
            </button>
            <button
              type="button"
              disabled={runningNow}
              onClick={() => onApplyTemplate(pendingTemplate.id, "replace")}
              className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11.5px] font-medium text-rose-700 hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
            >
              替换当前画布
            </button>
            <button
              type="button"
              onClick={onCancelTemplate}
              className="rounded-lg px-2 py-1 text-[11.5px] text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            >
              取消
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
