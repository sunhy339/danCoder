import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  Circle,
  Folder,
  Loader2,
  Mic,
  MicOff,
  Plus,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";
import type { AppState } from "../../types";
import { Dropdown, type DropdownOption } from "../Dropdown";
import { PermissionModePopover } from "../chat/ComposerControls";
import { MarkdownView } from "../MarkdownView";

const SIDE_EFFORT_OPTIONS: DropdownOption[] = [
  { value: "none", label: "无" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
];

function fmtK(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n || 0);
}

interface SideChatPaneProps {
  state: AppState;
  models: string[];
  onQuickCommand: (cmd: string) => void;
  onReportError: (msg: string) => void;
}

export const SideChatPane: React.FC<SideChatPaneProps> = ({
  state,
  models,
  onQuickCommand,
  onReportError,
}) => {
  const [sideMsgs, setSideMsgs] = useState<Array<{ role: "user" | "assistant"; content: string }>>([]);
  const [sideInput, setSideInput] = useState("");
  const [sideBusy, setSideBusy] = useState(false);
  const [sidePolishing, setSidePolishing] = useState(false);
  const [sideModel, setSideModel] = useState(state.model);
  const [sideEffort, setSideEffort] = useState<"none" | "low" | "medium" | "high">("medium");
  const [sideListening, setSideListening] = useState(false);
  const [showSidePlusMenu, setShowSidePlusMenu] = useState(false);

  const sideRecognitionRef = useRef<any>(null);
  const sidePlusRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!sideModel) setSideModel(state.model);
  }, [state.model, sideModel]);

  useEffect(() => {
    if (!showSidePlusMenu) return;
    const onDown = (e: MouseEvent) => {
      if (sidePlusRef.current && !sidePlusRef.current.contains(e.target as Node)) setShowSidePlusMenu(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [showSidePlusMenu]);

  useEffect(() => {
    return () => {
      try {
        sideRecognitionRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  const modelOptions: DropdownOption[] = useMemo(() => {
    const list = models.includes(state.model) ? models : [state.model, ...models];
    return list.map((m) => ({ value: m, label: m }));
  }, [models, state.model]);

  const sideEstimatedTokens = useMemo(() => {
    const chars = sideMsgs.reduce((acc, m) => acc + m.content.length, 0) + sideInput.length;
    return Math.ceil(chars / 3.2);
  }, [sideMsgs, sideInput]);

  const toggleSideVoice = () => {
    if (sideListening) {
      try {
        sideRecognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setSideListening(false);
      return;
    }
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: any; webkitSpeechRecognition?: any }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: any }).webkitSpeechRecognition;
    if (!SpeechRec) {
      onReportError("当前环境不支持 Web Speech 语音输入");
      return;
    }
    try {
      const rec = new SpeechRec();
      rec.lang = "zh-CN";
      rec.continuous = true;
      rec.interimResults = false;
      rec.onresult = (event: any) => {
        let transcript = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (event.results[i].isFinal) {
            transcript += event.results[i][0]?.transcript || "";
          }
        }
        if (transcript.trim()) {
          setSideInput((prev) => (prev ? `${prev} ${transcript.trim()}` : transcript.trim()));
        }
      };
      rec.onerror = () => setSideListening(false);
      rec.onend = () => setSideListening(false);
      sideRecognitionRef.current = rec;
      rec.start();
      setSideListening(true);
    } catch {
      setSideListening(false);
    }
  };

  const sendSideChat = async () => {
    const text = sideInput.trim();
    if (!text || sideBusy) return;
    const nextMsgs: Array<{ role: "user" | "assistant"; content: string }> = [
      ...sideMsgs,
      { role: "user", content: text },
    ];
    setSideMsgs(nextMsgs);
    setSideInput("");
    setSideBusy(true);
    try {
      const res = await fetch("/api/side-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: nextMsgs,
          model: sideModel || state.model,
          reasoningEffort: sideEffort,
        }),
      });
      const data = (await res.json()) as { reply?: string; error?: string };
      setSideMsgs((prev) => [
        ...prev,
        { role: "assistant", content: data.reply || data.error || "(无回复)" },
      ]);
    } catch (err) {
      setSideMsgs((prev) => [
        ...prev,
        { role: "assistant", content: `请求失败: ${(err as Error).message}` },
      ]);
    } finally {
      setSideBusy(false);
    }
  };

  const polishSidePrompt = async () => {
    const raw = sideInput.trim();
    if (!raw || sidePolishing || sideBusy) return;
    setSidePolishing(true);
    try {
      const res = await fetch("/api/side-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "polish",
          model: sideModel || state.model,
          messages: [{ role: "user", content: raw }],
        }),
      });
      const data = (await res.json()) as { reply?: string; error?: string };
      if (data.reply) {
        setSideInput(data.reply);
      }
    } finally {
      setSidePolishing(false);
    }
  };

  return (
    <div className="flex h-full flex-col bg-[var(--dc-surface)]">
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3.5">
        {sideMsgs.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center px-4">
            <div className="text-[15px] font-semibold text-[var(--dc-text)]">侧边聊天</div>
            <div className="mt-1.5 text-[12.5px] text-[var(--dc-muted)]">
              此临时对话将在关闭标签页或退出应用后清空。
            </div>
          </div>
        ) : (
          sideMsgs.map((m, idx) =>
            m.role === "user" ? (
              <div key={idx} className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl bg-[var(--dc-bubble)] px-3.5 py-2 text-[13px] text-[var(--dc-text)] whitespace-pre-wrap">
                  {m.content}
                </div>
              </div>
            ) : (
              <div key={idx} className="text-[13px]">
                <MarkdownView content={m.content} />
              </div>
            ),
          )
        )}
        {sideBusy && (
          <div className="flex items-center gap-2 text-[12px] text-[var(--dc-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>思考中...</span>
          </div>
        )}
      </div>

      <div className="shrink-0 px-3.5 pb-3.5 pt-2">
        <div className="rounded-[20px] border border-[var(--dc-border)] bg-[var(--dc-surface)] px-4 pt-3.5 pb-2.5 shadow-[var(--dc-shadow-composer)] focus-within:border-[var(--dc-border-strong)] transition-all">
          <textarea
            value={sideInput}
            onChange={(e) => setSideInput(e.target.value)}
            onKeyDown={(e) => {
              const isComposing =
                e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229;
              if (isComposing) return;
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void sendSideChat();
              }
            }}
            rows={2}
            placeholder="让 DanCoder 编辑、调试或解释代码..."
            className="min-h-[44px] max-h-36 w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-[var(--dc-text)] placeholder:text-[var(--dc-muted)] outline-none"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
            <div className="relative flex items-center gap-1" ref={sidePlusRef}>
              <button
                type="button"
                onClick={() => setShowSidePlusMenu((v) => !v)}
                title="更多操作"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
              >
                <Plus className="h-4 w-4" />
              </button>
              {showSidePlusMenu && (
                <div className="absolute bottom-9 left-0 z-30 w-44 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-1 shadow-[var(--dc-shadow-overlay)] text-[12px]">
                  <button
                    type="button"
                    onClick={() => {
                      setShowSidePlusMenu(false);
                      setSideInput((prev) =>
                        prev ? `${prev}\n工作区: ${state.workspaceRoot}` : `工作区: ${state.workspaceRoot}\n`,
                      );
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
                  >
                    <Folder className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                    <span>插入工作区路径</span>
                  </button>
                  <button
                    type="button"
                    disabled={sideMsgs.length === 0}
                    onClick={() => {
                      setShowSidePlusMenu(false);
                      setSideMsgs([]);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--dc-er-ink)] hover:bg-[var(--dc-er-soft)] disabled:opacity-40 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>清空临时对话</span>
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <PermissionModePopover
                value={state.permissionMode}
                direction="up"
                workspaceRoot={state.workspaceRoot}
                onChange={(v) => onQuickCommand(`/mode ${v}`)}
              />

              <span
                title={
                  sideEstimatedTokens > 0
                    ? `当前临时上下文约 ${fmtK(sideEstimatedTokens)} tokens`
                    : "当前临时上下文为空"
                }
                className="inline-flex h-7 items-center gap-1 rounded-lg px-1.5 font-mono text-[11px] text-[var(--dc-muted)]"
              >
                <Circle className="h-3.5 w-3.5 stroke-[2.2] text-[var(--dc-border-strong)]" />
                <span>{sideEstimatedTokens > 0 ? fmtK(sideEstimatedTokens) : "--"}</span>
              </span>

              <div className="inline-flex items-center">
                <Sparkles className="mr-0.5 h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)]" />
                <Dropdown
                  ghost
                  direction="up"
                  align="right"
                  searchable
                  maxWidthClass="max-w-[130px]"
                  value={sideModel || state.model}
                  options={modelOptions}
                  onChange={setSideModel}
                />
                <span className="mx-0.5 h-3.5 w-px bg-[var(--dc-border)]" />
                <Dropdown
                  ghost
                  direction="up"
                  align="right"
                  value={sideEffort}
                  options={SIDE_EFFORT_OPTIONS}
                  onChange={(v) => setSideEffort(v as "none" | "low" | "medium" | "high")}
                />
              </div>

              <button
                type="button"
                onClick={toggleSideVoice}
                disabled={sideBusy}
                title={sideListening ? "点击停止语音输入" : "语音输入"}
                className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors cursor-pointer disabled:opacity-35 ${
                  sideListening
                    ? "bg-[var(--dc-er-soft)] text-[var(--dc-er-ink)] ring-1 ring-[var(--dc-er-border)] animate-pulse"
                    : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
                }`}
              >
                {sideListening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
              </button>

              <button
                type="button"
                onClick={() => void polishSidePrompt()}
                disabled={!sideInput.trim() || sidePolishing || sideBusy}
                title="AI 润色提示词"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] disabled:opacity-35 cursor-pointer"
              >
                {sidePolishing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wand2 className="h-3.5 w-3.5" />
                )}
              </button>

              <button
                type="button"
                onClick={() => void sendSideChat()}
                disabled={!sideInput.trim() || sideBusy}
                title="发送 (Enter)"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--dc-accent)] text-[var(--dc-accent-fg)] hover:opacity-90 disabled:bg-[var(--dc-surface-2)] disabled:text-[var(--dc-muted)] transition-colors cursor-pointer"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
