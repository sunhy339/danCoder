import React, { useState } from "react";
import { KeyRound, ShieldCheck } from "lucide-react";
import type { AppState } from "../../types";
import { ModelSettingsSection } from "../../components/ModelSettingsSection";
import { SettingsPageHeader } from "../../components/settings/SettingsPrimitives";
import { OfficialAuthSection } from "./OfficialAuthSection";
import { LocalRuntimesSection } from "./LocalRuntimesSection";

interface ModelAndAuthSettingsTabProps {
  state: AppState;
  models: string[];
  onQuickCommand: (cmd: string) => void;
  onRefreshState: () => void;
}

export const ModelAndAuthSettingsTab: React.FC<ModelAndAuthSettingsTabProps> = ({
  state,
  models,
  onQuickCommand,
  onRefreshState,
}) => {
  const [subTab, setSubTab] = useState<"official" | "custom">("official");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-zinc-200 bg-zinc-100/80 p-1">
          <button
            type="button"
            onClick={() => setSubTab("official")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12.5px] font-medium transition-all cursor-pointer ${
              subTab === "official"
                ? "bg-white text-zinc-900 shadow-2xs ring-1 ring-zinc-200/80"
                : "text-zinc-600 hover:text-zinc-900"
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            官方登录与本地运行时
          </button>
          <button
            type="button"
            onClick={() => setSubTab("custom")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12.5px] font-medium transition-all cursor-pointer ${
              subTab === "custom"
                ? "bg-white text-zinc-900 shadow-2xs ring-1 ring-zinc-200/80"
                : "text-zinc-600 hover:text-zinc-900"
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" />
            自定义 API Key 与中转
          </button>
        </div>
      </div>

      {subTab === "official" ? (
        <div className="space-y-7">
          <SettingsPageHeader
            title="官方账号与本地 Agent 运行时"
            description="免手动配置 API Key：通过官方 OAuth 登录直连 DanCoder 底座，或通过 ACP 复用本机 CLI 登录态"
          />
          <OfficialAuthSection onRefreshState={onRefreshState} />
          <div className="border-t border-zinc-200/80 pt-6">
            <LocalRuntimesSection />
          </div>
        </div>
      ) : (
        <ModelSettingsSection
          state={state}
          models={models}
          onQuickCommand={onQuickCommand}
          onRefreshState={onRefreshState}
        />
      )}
    </div>
  );
};
