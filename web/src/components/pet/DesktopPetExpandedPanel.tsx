import React from "react";
import { AlertCircle, ExternalLink, Sparkles, Timer, Workflow, X, Zap } from "lucide-react";
import { Dropdown } from "../Dropdown";
import {
  PetDispatchTab,
  PetQuickTab,
  PetToolsTab,
  type ClipPreviewState,
  type PetConfig,
  type PetMood,
  type PetTab,
  type QuickImage,
  type QuickMode,
  type WorkflowSummary,
} from "../../features/pet";

export interface DesktopPetExpandedPanelProps {
  expanded: boolean;
  tab: PetTab;
  setTab: (t: PetTab) => void;
  mood: PetMood;
  setMood: React.Dispatch<React.SetStateAction<PetMood>>;
  petConfig: PetConfig;
  fastModelLabel: string;
  setFastModelLabel: (m: string) => void;
  availableModels: string[];
  panelAlert: { kind: "info" | "warn" | "error" | "success"; text: string } | null;
  setPanelAlert: (v: { kind: "info" | "warn" | "error" | "success"; text: string } | null) => void;
  clipPreview: ClipPreviewState;
  prompt: string;
  setPrompt: (v: string) => void;
  attachedImage: QuickImage | null;
  setAttachedImage: (v: QuickImage | null) => void;
  attachedFileRel: string;
  answer: string;
  answerMeta: string;
  streaming: boolean;
  streamElapsedSec: number;
  copied: boolean;
  setCopied: (v: boolean) => void;
  quickAbortRef: React.MutableRefObject<AbortController | null>;
  inputRef: React.MutableRefObject<HTMLInputElement | null>;
  timerSec: number;
  setTimerSec: React.Dispatch<React.SetStateAction<number>>;
  timerRunning: boolean;
  setTimerRunning: React.Dispatch<React.SetStateAction<boolean>>;
  setTimerLabel: (v: string) => void;
  customMinutes: string;
  setCustomMinutes: (v: string) => void;
  memoText: string;
  setMemoText: (v: string) => void;
  memoSavedMsg: string;
  workflows: WorkflowSummary[];
  wfGoal: string;
  setWfGoal: (v: string) => void;
  toggleExpanded: (next?: boolean, nextTab?: PetTab) => Promise<void>;
  flashNotice: (text: string, kind?: "info" | "warn" | "error" | "success", ms?: number) => void;
  scheduleTimeout: (fn: () => void, ms: number) => number;
  refreshClipboardPreview: () => Promise<void>;
  runClipboardAction: (mode: QuickMode) => Promise<void>;
  runQuick: (overridePrompt?: string, mode?: QuickMode, overrideImage?: QuickImage | null) => Promise<void>;
  attachClipboardImage: () => Promise<void>;
  handleSaveMemo: () => Promise<void>;
  handleDispatchToMain: (text: string, opts?: { workflowId?: string; agentId?: string; openMain?: boolean }) => Promise<void>;
  clearAttachedFile: () => void;
  handlePickSkin: () => Promise<void>;
  handleSelectSkinPreset: (skinType: "orange-cat" | "sprite") => Promise<void>;
}

export const DesktopPetExpandedPanel: React.FC<DesktopPetExpandedPanelProps> = ({
  expanded, tab, setTab, mood, setMood, petConfig, fastModelLabel, setFastModelLabel,
  availableModels, panelAlert, setPanelAlert, clipPreview, prompt, setPrompt,
  attachedImage, setAttachedImage, attachedFileRel, answer, answerMeta, streaming,
  streamElapsedSec, copied, setCopied, quickAbortRef, inputRef,
  timerSec, setTimerSec, timerRunning, setTimerRunning, setTimerLabel,
  customMinutes, setCustomMinutes, memoText, setMemoText, memoSavedMsg,
  workflows, wfGoal, setWfGoal, toggleExpanded, flashNotice, scheduleTimeout,
  refreshClipboardPreview, runClipboardAction, runQuick, attachClipboardImage,
  handleSaveMemo, handleDispatchToMain, clearAttachedFile, handlePickSkin, handleSelectSkinPreset,
}) => (
  <>
      {expanded && (
        <div className="mb-2 flex w-[376px] max-h-[364px] flex-col overflow-hidden rounded-2xl border border-zinc-200/90 bg-white/95 text-zinc-800 shadow-[0_16px_44px_rgba(15,23,42,0.22)] backdrop-blur-xl">
          {/* Header */}
          <div className="flex items-center justify-between gap-1.5 border-b border-zinc-100 px-3 py-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                <Sparkles className="h-3 w-3" />
              </span>
              <span className="shrink-0 text-[12px] font-semibold text-zinc-900">桌面助手</span>
              {availableModels.length > 0 && (
                <Dropdown
                  value={fastModelLabel}
                  onChange={async (nextModel) => {
                    setFastModelLabel(nextModel);
                    await fetch("/api/pet/config", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ model: nextModel }),
                    }).catch(() => {});
                    flashNotice(`已切换桌宠模型：${nextModel}`, "success", 2000);
                  }}
                  maxWidthClass="max-w-[140px]"
                  triggerClassName="rounded-full border-zinc-200/80 bg-zinc-50 px-2 py-0.5 font-mono text-[10px] text-zinc-600 hover:bg-zinc-100"
                  menuClassName="w-[220px]"
                  options={availableModels.map((m) => ({ value: m, label: m }))}
                />
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                title="打开 DanCoder 主窗口"
                onClick={() => void window.dancoderDesktop?.showMainWindow?.()}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                title="收起 (Esc)"
                onClick={() => void toggleExpanded(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Inline Visible Status / Error Banner */}
          {panelAlert && (
            <div
              className={`flex items-center justify-between gap-2 border-b px-3 py-1.5 text-[11px] ${
                panelAlert.kind === "error"
                  ? "border-rose-200 bg-rose-50 text-rose-700"
                  : panelAlert.kind === "warn"
                    ? "border-amber-200 bg-amber-50 text-amber-800"
                    : panelAlert.kind === "success"
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                      : "border-indigo-200 bg-indigo-50 text-indigo-700"
              }`}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{panelAlert.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setPanelAlert(null)}
                className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {/* Tab Strip */}
          <div className="flex items-center gap-1 border-b border-zinc-100 bg-zinc-50/70 px-2.5 py-1.5">
            {(
              [
                { id: "quick", label: "极速问答", icon: Zap },
                { id: "tools", label: "番茄钟 / 备忘", icon: Timer },
                { id: "workflows", label: "派发 / 换肤", icon: Workflow },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                    active
                      ? "bg-white text-zinc-900 shadow-2xs ring-1 ring-zinc-200/80"
                      : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  <Icon className="h-3 w-3" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          {/* Tab 1: L1 Ultra-fast Quick Chat & Clipboard */}
          {tab === "quick" && (
            <PetQuickTab
              clipPreview={clipPreview}
              refreshClipboardPreview={refreshClipboardPreview}
              streaming={streaming}
              runClipboardAction={runClipboardAction}
              attachClipboardImage={attachClipboardImage}
              attachedFileRel={attachedFileRel}
              clearAttachedFile={clearAttachedFile}
              attachedImage={attachedImage}
              setAttachedImage={setAttachedImage}
              prompt={prompt}
              setPrompt={setPrompt}
              inputRef={inputRef}
              runQuick={runQuick}
              abortQuick={() => quickAbortRef.current?.abort()}
              answer={answer}
              answerMeta={answerMeta}
              fastModelLabel={fastModelLabel}
              streamElapsedSec={streamElapsedSec}
              copied={copied}
              onCopyAnswer={async () => {
                if (window.dancoderDesktop?.writeClipboardText) {
                  await window.dancoderDesktop.writeClipboardText(answer);
                } else {
                  await navigator.clipboard.writeText(answer);
                }
                setCopied(true);
                scheduleTimeout(() => setCopied(false), 1500);
              }}
              onDispatchToMain={handleDispatchToMain}
              flashNotice={flashNotice}
            />
          )}

          {/* Tab 2: L0 Pomodoro & Instant Memo */}
          {tab === "tools" && (
            <PetToolsTab
              timerSec={timerSec}
              timerRunning={timerRunning}
              customMinutes={customMinutes}
              setCustomMinutes={setCustomMinutes}
              onStartTimer={(label, sec) => {
                setTimerLabel(label);
                setTimerSec(sec);
                setTimerRunning(true);
              }}
              onToggleTimerRunning={() => setTimerRunning((v) => !v)}
              onResetTimer={() => {
                setTimerRunning(false);
                setTimerSec(0);
              }}
              memoText={memoText}
              setMemoText={setMemoText}
              memoSavedMsg={memoSavedMsg}
              onSaveMemo={handleSaveMemo}
            />
          )}

          {/* Tab 3: L2 Single Agent / Workflow Dispatch & Custom Skin */}
          {tab === "workflows" && (
            <PetDispatchTab
              attachedFileRel={attachedFileRel}
              clearAttachedFile={clearAttachedFile}
              wfGoal={wfGoal}
              setWfGoal={setWfGoal}
              workflows={workflows}
              onDispatchToMain={handleDispatchToMain}
              petConfig={petConfig}
              mood={mood}
              setMood={setMood}
              onPickSkin={handlePickSkin}
              onSelectSkinPreset={handleSelectSkinPreset}
            />
          )}
        </div>
      )}

  </>
);
