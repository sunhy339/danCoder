import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ArrowUp, CornerDownRight, Loader2, Paperclip, Square, Wand2, X } from "lucide-react";
import type { AppState, ImageChip, TimelineItem, WorkspaceEntry } from "../types";
import { Dropdown, type DropdownOption } from "./Dropdown";
import { ContextRing, EFFORT_OPTIONS, PermissionModePopover } from "./chat/ComposerControls";
import { ComposerMediaStrip } from "./chat/MediaAttachmentPreview";
import { ComposerInput, type ComposerInputHandle } from "./chat/ComposerInput";
import { MessageStream } from "./chat/MessageStream";
import { WelcomeFooterPills } from "./chat/WelcomeEmptyState";
import { useWorkflowLiveStore } from "../stores/workflowLiveStore";
import { WorkspaceBranchBar } from "./chat/WorkspaceBranchBar";
import { chatStore, useChatStore } from "../stores/chatStore";
import { useUIStore } from "../stores/uiStore";
import {
  ComposerPlusPopover,
  ComposerStatusStrips,
  EngineSwitcherBar,
  LiveTraceView,
  MentionSlashPopover,
  MountedWorkflowStrip,
  useChatPlanFlow,
  useRuntimeModels,
  useSessionChatMeta,
  useSessionEngine,
  writeSessionEngine,
} from "../features/chat";
import { ChatConversationHeader } from "../features/chat/ChatConversationHeader";
import { useChatComposerState, type ChatWorkflowOption, type SlashEntry } from "../features/chat/useChatComposerState";

interface ChatAreaProps {
  state: AppState;
  models: string[];
  workspaces?: WorkspaceEntry[];
  timeline?: TimelineItem[];
  busy: boolean;
  turnStartedAt?: number;
  tokensPerSec?: number;
  agentStatus: { state: string; step: number };
  onSwitchWorkspace?: (path: string) => void;
  onAddWorkspace?: () => void;
  onCreateWorkspace?: (name: string) => void;
  queuedSteers?: Array<{ id: string; text: string; images?: ImageChip[] }>;
  onEditQueuedSteer?: (id: string, text: string, images?: ImageChip[]) => void;
  onRemoveQueuedSteer?: (id: string) => void;
  onSteerNow?: (id: string, text: string, images?: ImageChip[]) => void;
  input: string;
  setInput: React.Dispatch<React.SetStateAction<string>>;
  images: ImageChip[];
  setImages: React.Dispatch<React.SetStateAction<ImageChip[]>>;
  onSend: (text?: string, options?: { agentTeam?: boolean; acpEngine?: { agentId: string; model?: string; effort?: string } }) => void;
  onRetry: (mode?: "continue" | "regenerate", acpEngine?: { agentId: string; model?: string; effort?: string }) => void;
  onStop: () => void;
  onQuickCommand: (cmd: string) => void;
  onOpenSideChat?: () => void;
  onOpenWorkflowPane?: () => void;
  onOpenWorkflowStudio?: (workflowId?: string) => void;
  onOpenDiffTab?: (relPath: string) => void;
  onOpenFileTab?: (relPath: string) => void;
  onOpenSubagent?: (id: string) => void;
  onResumeSession?: (id: string) => void;
  onResolveApproval: (callId: string, decision: string, reason?: string) => void;
  onResolveQuestion: (
    id: string,
    selected: string[],
    customText?: string,
    cancelled?: boolean,
    answers?: Array<{ question: string; selected: string[]; customText?: string }>,
  ) => void;
  onResolvePlan: (id: string, decision: string) => void;
  onResolveContinue?: (id: string, continueRunning: boolean, extraSteps?: number) => void;
}

export const ChatArea: React.FC<ChatAreaProps> = ({
  state,
  models,
  workspaces = [],
  timeline: timelineProp,
  busy,
  turnStartedAt = 0,
  tokensPerSec,
  agentStatus,
  onSwitchWorkspace,
  onAddWorkspace,
  onCreateWorkspace,
  queuedSteers = [],
  onEditQueuedSteer,
  onRemoveQueuedSteer,
  onSteerNow,
  input,
  setInput,
  images,
  setImages,
  onSend,
  onRetry,
  onStop,
  onQuickCommand,
  onOpenSideChat,
  onOpenWorkflowPane,
  onOpenWorkflowStudio,
  onOpenDiffTab,
  onOpenFileTab,
  onOpenSubagent,
  onResumeSession,
  onResolveApproval,
  onResolveQuestion,
  onResolvePlan,
  onResolveContinue,
}) => {
  const activeGoal = useChatStore((s) => s.activeGoal);
  const { hasMessages, pendingApprovals, pendingQuestions, pendingContinues } = useSessionChatMeta(
    state.sessionId,
    timelineProp,
  );
  const [viewMode, setViewMode] = useState<"chat" | "trace">("chat");
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [workflowOptions, setWorkflowOptions] = useState<ChatWorkflowOption[]>([]);
  const [mountedWorkflow, setMountedWorkflow] = useState<ChatWorkflowOption | null>(null);
  const [mountedWfInputs, setMountedWfInputs] = useState<Record<string, string>>({});
  const composerRef = useRef<ComposerInputHandle>(null);
  const composerCardRef = useRef<HTMLDivElement>(null);
  const errorTimerRef = useRef<number | null>(null);

  const reportError = (msg: string) => {
    setInlineError(msg);
    if (errorTimerRef.current !== null) window.clearTimeout(errorTimerRef.current);
    errorTimerRef.current = window.setTimeout(() => {
      setInlineError(null);
      errorTimerRef.current = null;
    }, 6000);
  };
  useEffect(() => () => { if (errorTimerRef.current !== null) window.clearTimeout(errorTimerRef.current); }, []);

  const currentSessionMeta = state.sessions.find((s) => s.sessionId === state.sessionId);
  const sessionHasHistory = hasMessages || Boolean(currentSessionMeta?.messageCount);
  const [mountedAcpAgent, setMountedAcpAgent] = useSessionEngine(state.sessionId, sessionHasHistory, currentSessionMeta?.engine);
  const runtimeModels = useRuntimeModels(mountedAcpAgent?.id);
  const experimentalWorkflows = useUIStore((s) => s.experimentalWorkflows);
  const wfLiveRunning = useWorkflowLiveStore((s) => s.running);
  const wfLiveName = useWorkflowLiveStore((s) => s.activeWorkflowName);
  const wfLiveStates = useWorkflowLiveStore((s) => s.liveStates);
  const wfLiveProgress = useWorkflowLiveStore((s) => s.liveProgress);
  const wfLiveLogs = useWorkflowLiveStore((s) => s.liveProgressLogs);

  const composer = useChatComposerState({ state, timelineProp, input, setInput, setImages, composerRef, onReportError: reportError });

  const loadChatWorkflows = async () => {
    try {
      const wfRes = await fetch("/api/acp/workflows");
      if (wfRes.ok) {
        const d = (await wfRes.json()) as { workflows?: ChatWorkflowOption[] };
        if (Array.isArray(d.workflows)) setWorkflowOptions(d.workflows);
      }
    } catch { /* ignore */ }
  };

  const selectMountedWorkflow = (wf: ChatWorkflowOption) => {
    setMountedAcpAgent(null);
    setMountedWorkflow(wf);
    const defaults: Record<string, string> = {};
    for (const n of wf.nodes) {
      if (n.kind === "start" && Array.isArray(n.inputSchema)) {
        for (const f of n.inputSchema) {
          if (f.key) defaults[f.key] = f.defaultValue ?? (f.type === "select" ? f.options?.[0] ?? "" : "");
        }
      }
    }
    setMountedWfInputs(defaults);
    setTimeout(() => composerRef.current?.focus(true), 0);
  };

  const mountedStartFields = useMemo(() => {
    if (!mountedWorkflow) return [];
    const out: NonNullable<ChatWorkflowOption["nodes"][number]["inputSchema"]> = [];
    for (const n of mountedWorkflow.nodes) if (n.kind === "start" && Array.isArray(n.inputSchema)) out.push(...n.inputSchema);
    return out;
  }, [mountedWorkflow]);

  const refreshAuthoritativeState = async () => {
    try {
      const res = await fetch("/api/state");
      if (res.ok) chatStore.applyAuthoritativeState((await res.json()) as AppState);
    } catch { /* ignore */ }
  };

  const planFlow = useChatPlanFlow({
    onSendSingle: (t) => onSend(t, { agentTeam: false }),
    onSelectWorkflowById: (wfId) => {
      const hit = workflowOptions.find((w) => w.id === wfId);
      if (hit) selectMountedWorkflow(hit);
    },
    onOpenWorkflowStudio: () => onOpenWorkflowStudio?.(),
    onReportError: reportError,
    onRefreshState: () => void refreshAuthoritativeState(),
  });

  const [agentTeamEnabled, setAgentTeamEnabled] = useState<boolean>(() => {
    try { return localStorage.getItem("dc_agent_team_enabled") === "1"; } catch { return false; }
  });
  const toggleAgentTeam = () => {
    setAgentTeamEnabled((prev) => {
      const next = !prev;
      planFlow.setExecutionMode(next ? "team" : "single");
      return next;
    });
  };

  const handleSelectSessionAcpAgent = (agent: { id: string; name: string } | null) => {
    setMountedAcpAgent(agent);
    writeSessionEngine(state.sessionId, agent);
  };

  const triggerRetry = (mode?: "continue" | "regenerate") => {
    if (mountedAcpAgent) {
      onRetry(mode, { agentId: mountedAcpAgent.id, ...runtimeModels.getSelection() });
      return;
    }
    onRetry(mode);
  };

  const triggerComposerSend = (explicitText?: string) => {
    const raw = (explicitText ?? input).trim();
    if (mountedAcpAgent && (raw || images.length > 0) && !raw.startsWith("/")) {
      const sel = runtimeModels.getSelection();
      writeSessionEngine(state.sessionId, mountedAcpAgent);
      composer.setTextBeforeCaret(null);
      onSend(explicitText, { agentTeam: false, acpEngine: { agentId: mountedAcpAgent.id, ...sel } });
      return;
    }
    if (raw && !raw.startsWith("/")) writeSessionEngine(state.sessionId, null);
    if (mountedWorkflow && raw && !raw.startsWith("/")) {
      const pairs = Object.entries(mountedWfInputs).filter(([, v]) => String(v ?? "").trim() !== "").map(([k, v]) => `${k}=${String(v).trim()}`);
      const varPrefix = pairs.length > 0 ? `[会话变量: ${pairs.join("; ")}] ` : "";
      setInput("");
      composer.setTextBeforeCaret(null);
      if (images.length > 0) setImages([]);
      onSend(`/wf ${mountedWorkflow.id} ${varPrefix}${raw}`, { agentTeam: false });
      return;
    }
    if (!agentTeamEnabled || images.length > 0 || !raw || raw.startsWith("/")) {
      onSend(explicitText, { agentTeam: agentTeamEnabled });
      return;
    }
    void planFlow.routeAndDispatch(raw, workflowOptions, () => {
      setInput("");
      composer.setTextBeforeCaret(null);
    });
  };

  const pendingApprovalCallIds = useMemo(() => new Set(pendingApprovals.map((a) => a.request.callId)), [pendingApprovals]);
  const wsName = state.workspaceRoot.split(/[\\/]/).filter(Boolean).pop() || state.workspaceRoot;
  const sessionTitle =
    currentSessionMeta?.preview?.replace(/<attached_(?:directory|file)\b[\s\S]*$/i, "").trim() || "新对话 · DanCoder 工作台";
  const ctxPct = Math.min(100, Math.round((state.contextTokens / Math.max(1, state.maxContextTokens)) * 100));
  const latestCp = state.checkpoints[state.checkpoints.length - 1];
  const modelOptions: DropdownOption[] = (models.includes(state.model) ? models : [state.model, ...models]).map((m) => ({ value: m, label: m }));

  return (
    <main
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes("Files")) {
          e.preventDefault();
          if (!dragOver) setDragOver(true);
        }
      }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(false); }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer?.files?.length) composer.handleImageFiles(e.dataTransfer.files);
      }}
      className="relative flex flex-1 flex-col overflow-hidden bg-[var(--dc-bg)]"
    >
      {dragOver && (
        <div className="pointer-events-none absolute inset-3 z-50 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-[var(--dc-brand)] bg-[var(--dc-brand-soft)] backdrop-blur-[2px]">
          <Paperclip className="mb-2 h-7 w-7 text-[var(--dc-brand)]" />
          <div className="text-[14px] font-medium text-[var(--dc-brand-ink)]">松开即可附加图片到当前对话</div>
        </div>
      )}

      <ChatConversationHeader
        hasMessages={hasMessages}
        sessionTitle={sessionTitle}
        wsName={wsName}
        busy={busy}
        state={state}
        viewMode={viewMode}
        onChangeViewMode={setViewMode}
        onExportMarkdown={() => void composer.handleExportMarkdown()}
        onOpenSideChat={onOpenSideChat}
      />

      {viewMode === "trace" && hasMessages ? (
        <LiveTraceView sessionId={state.sessionId} timelineProp={timelineProp} />
      ) : (
        <MessageStream
          sessionId={state.sessionId}
          wsName={wsName}
          engineName={mountedAcpAgent?.name}
          timeline={timelineProp}
          busy={busy}
          turnStartedAt={turnStartedAt}
          agentStatus={agentStatus}
          latestCheckpoint={latestCp}
          pendingApprovalCallIds={pendingApprovalCallIds}
          subagents={state.subagents}
          onSend={(text) => triggerComposerSend(text)}
          onRetry={triggerRetry}
          onEditUserMessage={(text) => {
            setInput(text);
            composer.setTextBeforeCaret(null);
            setTimeout(() => composerRef.current?.focus(true), 0);
          }}
          onQuickCommand={onQuickCommand}
          onOpenDiffTab={onOpenDiffTab}
          onOpenFileTab={onOpenFileTab}
          onOpenSubagent={onOpenSubagent}
          onOpenWorkflowPane={onOpenWorkflowPane}
          onOpenWorkflowStudio={onOpenWorkflowStudio}
          onResolveApproval={onResolveApproval}
          onResolveQuestion={onResolveQuestion}
          onResolvePlan={onResolvePlan}
        />
      )}

      <div className={!hasMessages ? "relative z-10 flex-1 overflow-y-auto px-8 pt-2 pb-10" : "relative z-10 px-8 pb-5 pt-2"}>
        <div className="relative mx-auto max-w-[780px]">
          {inlineError && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[var(--dc-er-border)] bg-[var(--dc-er-soft)] px-3 py-1.5 text-[12px] text-[var(--dc-er-ink)]">
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{inlineError}</span>
              </span>
              <button type="button" onClick={() => setInlineError(null)} className="rounded p-0.5 text-[var(--dc-er)] hover:bg-[var(--dc-er-soft)] cursor-pointer">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <ComposerStatusStrips
            activeGoal={activeGoal}
            state={state}
            pendingApprovals={pendingApprovals}
            pendingQuestions={pendingQuestions}
            pendingContinues={pendingContinues}
            queuedSteers={queuedSteers}
            onQuickCommand={onQuickCommand}
            onRefreshState={() => void refreshAuthoritativeState()}
            onResolveApproval={onResolveApproval}
            onResolveQuestion={onResolveQuestion}
            onResolveContinue={onResolveContinue}
            onSteerNow={onSteerNow}
            onEditQueuedSteer={onEditQueuedSteer}
            onRemoveQueuedSteer={onRemoveQueuedSteer}
            draftPlan={planFlow.draftPlan}
            planBusy={planFlow.planBusy}
            planError={planFlow.planError}
            onConfirmPlan={(p, key) => void planFlow.confirmPlan(p, key)}
            onRevisePlan={planFlow.revisePlan}
            onCancelPlan={(id) => void planFlow.cancelPlan(id)}
            onSwitchPlanToSingle={(goal) => void planFlow.switchDraftToSingle(goal)}
            onOpenWorkflowStudio={() => onOpenWorkflowStudio?.()}
          />

          <div
            ref={composerCardRef}
            className="relative rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-4 py-3 shadow-[var(--dc-shadow-composer)] focus-within:border-[var(--dc-border-strong)] transition-[border-color,box-shadow] duration-150"
          >
            {composer.activePopoverMode && (
              <MentionSlashPopover
                activePopoverMode={composer.activePopoverMode}
                direction={!hasMessages ? "down" : "up"}
                anchorRef={composerCardRef}
                popoverListRef={composer.popoverListRef}
                atEntries={composer.atEntries}
                slashMatches={composer.slashMatches}
                popoverIdx={composer.popoverIdx}
                setPopoverIdx={composer.setPopoverIdx}
                acceptPopoverItem={composer.acceptPopoverItem}
              />
            )}
            <ComposerMediaStrip items={images} onRemove={(idx) => setImages((prev) => prev.filter((_, i) => i !== idx))} />

            <MountedWorkflowStrip
              wfLiveRunning={wfLiveRunning}
              wfLiveName={wfLiveName}
              wfLiveStates={wfLiveStates}
              wfLiveLogs={wfLiveLogs}
              wfLiveProgress={wfLiveProgress}
              onOpenWorkflowPane={onOpenWorkflowPane}
              mountedAcpAgent={mountedAcpAgent}
              onSelectAcpAgent={handleSelectSessionAcpAgent}
              onClearAcpAgent={() => handleSelectSessionAcpAgent(null)}
              mountedWorkflow={mountedWorkflow}
              mountedStartFields={mountedStartFields}
              mountedWfInputs={mountedWfInputs}
              setMountedWfInputs={setMountedWfInputs}
              onOpenWorkflowStudio={onOpenWorkflowStudio}
              onClearWorkflow={() => { setMountedWorkflow(null); setMountedWfInputs({}); }}
              reportError={reportError}
            />

            <ComposerInput
              ref={composerRef}
              value={input}
              knownSkillNames={composer.knownSkillNames}
              knownMcpNames={composer.knownMcpNames}
              knownCommandNames={composer.knownCommandNames}
              onChange={(next, beforeCaret) => {
                composer.historyIdxRef.current = -1;
                setInput(next);
                composer.setTextBeforeCaret(beforeCaret ?? next);
              }}
              onCaretChange={(beforeCaret) => composer.setTextBeforeCaret(beforeCaret)}
              onClickFileChip={(relPath) => onOpenFileTab?.(relPath)}
              onPasteImages={(files) => {
                files.forEach((f) => {
                  const reader = new FileReader();
                  reader.onload = () => setImages((prev) => [...prev, { path: f.name || `clipboard-${Date.now()}.png`, mimeType: f.type, dataUrl: String(reader.result) }]);
                  reader.readAsDataURL(f);
                });
              }}
              onKeyDown={(e) =>
                composer.handleComposerKeyDown(e, {
                  busy,
                  promptSuggestion: state.promptSuggestion,
                  onTriggerSend: triggerComposerSend,
                })
              }
              placeholder={
                mountedAcpAgent
                  ? "随便问点什么..."
                  : mountedWorkflow
                    ? `输入任务目标，直接触发工作流「${mountedWorkflow.name}」（可 @文件）...`
                    : !busy && state.promptSuggestion
                      ? state.promptSuggestion
                      : "随便问点什么..."
              }
            />

            {!busy && !input.trim() && state.promptSuggestion && (
              <div className="mt-1 flex items-center justify-between gap-2 text-[12px] text-[var(--dc-muted)]">
                <button
                  type="button"
                  onClick={() => {
                    const sug = state.promptSuggestion?.trim();
                    if (!sug) return;
                    composer.recordInputHistory(sug);
                    triggerComposerSend(sug);
                  }}
                  title="点击直接发送此建议，或按 Tab 填入编辑"
                  className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
                >
                  <CornerDownRight className="h-3 w-3 shrink-0 text-[var(--dc-subtle)]" />
                  <span className="truncate">{state.promptSuggestion}</span>
                </button>
                <span className="shrink-0 select-none text-[11px] text-[var(--dc-subtle)]">Tab 填入</span>
              </div>
            )}

            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1">
                <ComposerPlusPopover
                  hasMessages={hasMessages}
                  mountedAcpAgent={mountedAcpAgent}
                  agentTeamEnabled={agentTeamEnabled}
                  experimentalWorkflows={experimentalWorkflows}
                  workflows={workflowOptions}
                  allSlashEntries={composer.allSlashEntries}
                  onToggleAgentTeam={toggleAgentTeam}
                  onMediaFilesSelected={composer.handleImageFiles}
                  onInsertFileMention={(relPath) => {
                    setInput((prev) => `${prev ? `${prev} ` : ""}@${relPath} `);
                    requestAnimationFrame(() => composerRef.current?.focus(true));
                  }}
                  onApplySlashCommand={(cmd, kind) => composer.applySlashCommand(cmd, kind as SlashEntry["kind"])}
                  onOpenSlashInput={() => {
                    composer.setSlashMenuPinned(true);
                    setInput((prev) => (!prev ? "/" : prev.startsWith("/") ? prev : `/ ${prev}`));
                    setTimeout(() => composerRef.current?.focusAfterLeadingSlash(), 0);
                  }}
                  onLoadWorkflows={() => void loadChatWorkflows()}
                  onSelectWorkflow={(wf) => selectMountedWorkflow(wf as ChatWorkflowOption)}
                  onOpenWorkflowStudio={onOpenWorkflowStudio ? () => onOpenWorkflowStudio() : undefined}
                  onReportError={reportError}
                />
                <PermissionModePopover
                  value={state.permissionMode}
                  direction={!hasMessages ? "down" : "up"}
                  workspaceRoot={state.workspaceRoot}
                  onChange={(v) => onQuickCommand(`/mode ${v}`)}
                />
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <Dropdown
                  ghost
                  direction={!hasMessages ? "down" : "up"}
                  align="right"
                  searchable
                  maxWidthClass="max-w-[180px]"
                  value={runtimeModels.active ? runtimeModels.selectedModel : state.model}
                  options={runtimeModels.active ? runtimeModels.modelOptions : modelOptions}
                  onChange={(v) => (runtimeModels.active ? runtimeModels.setSelectedModel(v) : onQuickCommand(`/model ${v}`))}
                />
                {(!runtimeModels.active || runtimeModels.effortOptions.length > 0) && (
                  <Dropdown
                    ghost
                    direction={!hasMessages ? "down" : "up"}
                    align="right"
                    value={runtimeModels.active ? runtimeModels.selectedEffort : state.reasoningEffort}
                    options={runtimeModels.active ? runtimeModels.effortOptions : EFFORT_OPTIONS}
                    onChange={(v) => (runtimeModels.active ? runtimeModels.setSelectedEffort(v) : onQuickCommand(`/effort ${v}`))}
                  />
                )}
                {!runtimeModels.active && (
                  <ContextRing state={state} pct={ctxPct} tokensPerSec={tokensPerSec} direction={!hasMessages ? "down" : "up"} onCompact={() => onQuickCommand("/compact")} />
                )}
                {(input.trim().length > 0 || composer.polishing) && !busy && (
                  <button
                    onClick={() => void composer.handlePolishPrompt()}
                    disabled={!input.trim() || composer.polishing}
                    title="AI 润色当前输入提示词"
                    className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] disabled:opacity-40 cursor-pointer"
                  >
                    {composer.polishing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
                  </button>
                )}
                {busy ? (
                  <button onClick={onStop} title="停止生成" className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--dc-text)] text-[var(--dc-bg)] hover:opacity-90 transition-opacity cursor-pointer">
                    <Square className="h-3 w-3 fill-current" />
                  </button>
                ) : (
                  <button
                    onClick={() => {
                      composer.recordInputHistory(input);
                      composer.setTextBeforeCaret(null);
                      triggerComposerSend();
                    }}
                    disabled={!input.trim() && images.length === 0}
                    title={composer.sendKey === "ctrl-enter" ? "发送 (Ctrl+Enter)" : "发送 (Enter)"}
                    className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--dc-text)] text-[var(--dc-bg)] hover:opacity-90 disabled:bg-[var(--dc-surface-2)] disabled:text-[var(--dc-subtle)] transition-colors cursor-pointer"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>

          <WorkspaceBranchBar
            wsName={wsName}
            workspaceRoot={state.workspaceRoot}
            gitBranch={state.gitBranch}
            isWorktree={state.isWorktree}
            workspaces={workspaces}
            isEmptyTimeline={!hasMessages}
            onSwitchWorkspace={onSwitchWorkspace}
            onAddWorkspace={onAddWorkspace}
            onCreateWorkspace={onCreateWorkspace}
            onQuickCommand={onQuickCommand}
            onError={reportError}
            rightSlot={<EngineSwitcherBar mountedAcpAgent={mountedAcpAgent} onSelectAcpAgent={handleSelectSessionAcpAgent} locked={sessionHasHistory} />}
          />

          {!hasMessages && !planFlow.draftPlan && (
            <WelcomeFooterPills
              wsName={wsName}
              gitBranch={state.gitBranch}
              sessions={state.sessions}
              onSend={(p) => triggerComposerSend(p)}
              onResumeSession={onResumeSession}
            />
          )}
        </div>
      </div>
    </main>
  );
};
