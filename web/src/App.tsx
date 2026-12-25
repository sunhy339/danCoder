import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { Toaster } from "sonner";
import { InlineFeedbackBanner } from "./components/ui/ConfirmModal";
import type { AppNotification, ImageChip, WorkspaceEntry } from "./types";
import { chatStore, useChatStore } from "./stores/chatStore";
import { useUIStore } from "./stores/uiStore";
import { useWorkbenchStore } from "./stores/workbenchStore";
import {
  AppTopTabBar,
  useAppSse,
  useChatDispatch,
  useDecisionActions,
  useWorkbenchActions,
  useWorkspaceAndSessionActions,
} from "./features/app";
import { Sidebar } from "./components/Sidebar";
import { ChatArea } from "./components/ChatArea";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { applyGeneralPrefsToDom, playSoftNotificationTone, type GeneralPrefsConfig } from "./features/settings/generalPrefsDom";
import { SubagentDetailView } from "./components/TopBarExtras";
import { TooltipProvider } from "./components/ui/tooltip";
import { FolderPickerModal } from "./components/FolderPickerModal";

const CommandPalette = lazy(() => import("./components/CommandPalette").then((m) => ({ default: m.CommandPalette })));
const ConnectorsView = lazy(() => import("./components/StudioViews").then((m) => ({ default: m.ConnectorsView })));
const SettingsView = lazy(() => import("./components/StudioViews").then((m) => ({ default: m.SettingsView })));
const SchedulesView = lazy(() => import("./components/SchedulesView").then((m) => ({ default: m.SchedulesView })));
const MobileConnectView = lazy(() => import("./components/MobileConnectView").then((m) => ({ default: m.MobileConnectView })));
const AcpWorkflowStudio = lazy(() => import("./features/spatial/WorkflowHubView").then((m) => ({ default: m.WorkflowHubView })));
const TerminalDrawer = lazy(() => import("./components/TerminalDrawer").then((m) => ({ default: m.TerminalDrawer })));
const Inspector = lazy(() => import("./components/Inspector").then((m) => ({ default: m.Inspector })));

export const App: React.FC = () => {
  const isElectron = Boolean(window.dancoderDesktop?.isElectron);
  const isMacElectron = isElectron && window.dancoderDesktop?.platform === "darwin";
  const [targetWorkflowId, setTargetWorkflowId] = useState<string | undefined>(undefined);
  const state = useChatStore((s) => s.appState);
  const agentStatus = useChatStore((s) => s.agentStatus);
  const turnStartedAt = useChatStore((s) => s.turnStartedAt);
  const queuedSteers = useChatStore((s) => s.queuedSteers);
  const openSessionTabs = useChatStore((s) => s.openSessionTabs);
  const notifications = useChatStore((s) => s.notifications);
  const [workspaces, setWorkspaces] = useState<WorkspaceEntry[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [shellError, setShellError] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [images, setImages] = useState<ImageChip[]>([]);
  const [activeSubagentId, setActiveSubagentId] = useState<string | null>(null);

  const draftsBySessionRef = useRef<Record<string, { text: string; images: ImageChip[] }>>({});
  const lastDraftSessionIdRef = useRef<string | null>(null);

  const activeView = useUIStore((s) => s.activeView);
  const setActiveView = useUIStore((s) => s.setActiveView);
  const openView = useUIStore((s) => s.openView);
  const openCenterTabs = useUIStore((s) => s.openCenterTabs);
  const closeCenterTab = useUIStore((s) => s.closeCenterTab);
  const showLeft = useUIStore((s) => s.showLeft);
  const setShowLeft = useUIStore((s) => s.setShowLeft);
  const showRight = useUIStore((s) => s.showRight);
  const setShowRight = useUIStore((s) => s.setShowRight);
  const showTerminal = useUIStore((s) => s.showTerminal);
  const setShowTerminal = useUIStore((s) => s.setShowTerminal);
  const showPalette = useUIStore((s) => s.showPalette);
  const setShowPalette = useUIStore((s) => s.setShowPalette);
  const rightTab = useWorkbenchStore((s) => s.activeTab);
  const setRightTab = useWorkbenchStore((s) => s.setActiveTab);
  const openTabs = useWorkbenchStore((s) => s.openTabs);
  const setOpenTabs = useWorkbenchStore((s) => s.setOpenTabs);
  const openSingletonTabStore = useWorkbenchStore((s) => s.openSingletonTab);
  const closeWorkbenchTabStore = useWorkbenchStore((s) => s.closeTab);

  const attentionSessionIds = useMemo(
    () =>
      new Set([
        ...(state?.pendingApprovals ?? []).map((p) => p.sessionId),
        ...(state?.pendingQuestions ?? []).map((q) => q.sessionId),
        ...(state?.pendingPlanApprovals ?? []).map((p) => p.sessionId),
        ...(state?.pendingContinues ?? []).map((c) => c.sessionId),
      ]),
    [state?.pendingApprovals, state?.pendingQuestions, state?.pendingPlanApprovals, state?.pendingContinues],
  );
  const sessionQueuedSteers = useMemo(
    () => queuedSteers.filter((q) => !q.sessionId || q.sessionId === state?.sessionId),
    [queuedSteers, state?.sessionId],
  );

  const notifyUserIfEnabled = useCallback((title: string, body: string, onlyWhenHidden = false) => {
    try {
      const soundOn = localStorage.getItem("dc_sound_notify") === "1";
      const desktopOn = localStorage.getItem("dc_desktop_notify") !== "0";
      if (soundOn) playSoftNotificationTone();
      if (desktopOn && (!onlyWhenHidden || document.hidden) && typeof Notification !== "undefined" && Notification.permission === "granted") {
        new Notification(title, { body });
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    fetch("/api/general/config")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: GeneralPrefsConfig | null) => { if (d) applyGeneralPrefsToDom(d); })
      .catch(() => {});
  }, []);

  useEffect(() => {
    document.documentElement.classList.remove("dark");
    void window.dancoderDesktop?.setTitleBarTheme?.(false);
  }, []);

  useEffect(() => {
    const sid = state?.sessionId ?? null;
    if (!sid) return;
    if (lastDraftSessionIdRef.current === sid) {
      draftsBySessionRef.current[sid] = { text: input, images };
      return;
    }
    const nextDraft = draftsBySessionRef.current[sid];
    lastDraftSessionIdRef.current = sid;
    setInput(nextDraft?.text ?? "");
    setImages(nextDraft?.images ?? []);
  }, [state?.sessionId]);

  useEffect(() => {
    const sid = state?.sessionId;
    if (!sid || lastDraftSessionIdRef.current !== sid) return;
    draftsBySessionRef.current[sid] = { text: input, images };
  }, [input, images, state?.sessionId]);

  const setNotifications = (updater: AppNotification[] | ((prev: AppNotification[]) => AppNotification[])) =>
    chatStore.setNotifications(updater);

  const { refreshState } = useAppSse({ setModels, setWorkspaces, notifyUserIfEnabled });

  const {
    folderModalOpen,
    setFolderModalOpen,
    folderModalPath,
    setFolderModalPath,
    folderModalParent,
    folderModalDirs,
    folderModalLoading,
    refreshWorkspaces,
    loadFolderModalDirs,
    addAndSwitchWorkspace,
    handleAddWorkspace,
    handleSwitchWorkspace,
    handlePinWorkspace,
    handleCreateWorkspace,
    handleRemoveWorkspace,
    handleNewSession,
    handleResumeSession,
    handleRenameSession,
    handleDeleteSession,
    handleCloseSessionTab,
  } = useWorkspaceAndSessionActions({
    state,
    activeView,
    openSessionTabs,
    openCenterTabs,
    setActiveView,
    setActiveSubagentId,
    setWorkspaces,
    setShellError,
  });

  const {
    handleResolveApproval,
    handleResolveQuestion,
    handleResolvePlan,
    handleResolveContinue,
    handleMarkAllRead,
  } = useDecisionActions(refreshState);

  const { openWorkbenchSingleton, handleOpenFileTab, handleOpenDiffTab, handleCloseTab } = useWorkbenchActions({
    workspaceRoot: state?.workspaceRoot,
    setActiveView,
    setShowRight,
    setShowPalette,
    setShowTerminal,
    setRightTab,
    setOpenTabs,
    openSingletonTabStore,
    closeWorkbenchTabStore,
    setShellError,
  });

  const { handleQuickCommand, handleSend, handleRetry, handleSteerNow } = useChatDispatch({
    state,
    agentStatus,
    queuedSteers,
    activeView,
    input,
    images,
    setInput,
    setImages,
    draftsBySessionRef,
    setActiveView,
    setShellError,
    refreshWorkspaces,
  });

  if (!state) {
    return (
      <div className="flex h-screen items-center justify-center bg-white text-sm text-zinc-400">
        正在连接 DanCoder Harness...
      </div>
    );
  }

  const busy = agentStatus.state !== "idle" && (!agentStatus.sessionId || agentStatus.sessionId === state.sessionId);

  return (
    <TooltipProvider delayDuration={350}>
      <div className="h-screen w-screen overflow-hidden bg-[var(--dc-bg)] text-[var(--dc-text)]">
        <PanelGroup direction="horizontal" autoSaveId="dancoder-layout-h-v3">
          {showLeft && (
            <>
              <Panel defaultSize={16} minSize={13} maxSize={25}>
                <Sidebar
                  workspaceRoot={state.workspaceRoot}
                  workspaces={workspaces}
                  activeSessionId={state.sessionId}
                  runningSessionId={state.runningSessionId}
                  attentionSessionIds={attentionSessionIds}
                  sessions={state.sessions}
                  notifications={notifications}
                  activeView={activeView}
                  onSelectView={(v) => openView(v)}
                  onNewSession={(wsPath) => void handleNewSession(wsPath)}
                  onResumeSession={(id, wsPath) => void handleResumeSession(id, wsPath)}
                  onRenameSession={(id, title) => void handleRenameSession(id, title)}
                  onDeleteSession={(id) => void handleDeleteSession(id)}
                  onAddWorkspace={() => void handleAddWorkspace()}
                  onSwitchWorkspace={(p) => void handleSwitchWorkspace(p)}
                  onPinWorkspace={(p) => void handlePinWorkspace(p)}
                  onRemoveWorkspace={(p) => void handleRemoveWorkspace(p)}
                  onOpenCommandPalette={() => setShowPalette(true)}
                  onMarkAllRead={() => void handleMarkAllRead()}
                  onCollapse={() => setShowLeft(false)}
                  onOpenFilesTab={() => openWorkbenchSingleton("files", "文件")}
                />
              </Panel>
              <PanelResizeHandle className="w-[1px] bg-[var(--dc-border)]" />
            </>
          )}

          <Panel defaultSize={showLeft && showRight ? 58 : 75} minSize={35}>
            <div className="flex h-full flex-col overflow-hidden">
              <AppTopTabBar
                state={state}
                isElectron={isElectron}
                isMacElectron={isMacElectron}
                busy={busy}
                activeView={activeView}
                openSessionTabs={openSessionTabs}
                openCenterTabs={openCenterTabs}
                showLeft={showLeft}
                showRight={showRight}
                showTerminal={showTerminal}
                onSetShowLeft={setShowLeft}
                onToggleTerminal={() => setShowTerminal((v) => !v)}
                onToggleRight={() => setShowRight((v) => !v)}
                onSetActiveView={setActiveView}
                onCloseCenterTab={closeCenterTab}
                onNewSession={() => void handleNewSession()}
                onResumeSession={(id) => void handleResumeSession(id)}
                onCloseSessionTab={(id) => void handleCloseSessionTab(id)}
                onRefreshState={() => void refreshState()}
                onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
                onOpenSubagent={(id) => {
                  setActiveView("chat");
                  setActiveSubagentId(id);
                }}
              />

              {shellError && (
                <div className="border-b border-[var(--dc-border)] bg-[var(--dc-surface)] px-4 py-2">
                  <InlineFeedbackBanner message={shellError} onDismiss={() => setShellError(null)} />
                </div>
              )}

              <div className="flex-1 overflow-hidden">
                <PanelGroup direction="vertical" autoSaveId="dancoder-layout-v">
                  <Panel defaultSize={showTerminal ? 70 : 100} minSize={35}>
                    <div className="flex h-full flex-col overflow-hidden">
                      {activeView === "chat" && activeSubagentId ? (
                        <SubagentDetailView
                          subagentId={activeSubagentId}
                          parentSessionId={state.sessionId}
                          onBack={() => setActiveSubagentId(null)}
                        />
                      ) : activeView === "chat" ? (
                        <ChatArea
                          state={state}
                          models={models}
                          workspaces={workspaces}
                          busy={busy}
                          turnStartedAt={turnStartedAt}
                          agentStatus={agentStatus}
                          onSwitchWorkspace={(p) => void handleSwitchWorkspace(p)}
                          onAddWorkspace={() => void handleAddWorkspace()}
                          onCreateWorkspace={(name) => void handleCreateWorkspace(name)}
                          queuedSteers={sessionQueuedSteers}
                          onEditQueuedSteer={(id, text, imgs) => {
                            chatStore.setQueuedSteers((prev) => prev.filter((q) => q.id !== id));
                            setInput(text);
                            if (imgs && imgs.length > 0) setImages(imgs);
                          }}
                          onRemoveQueuedSteer={(id) => chatStore.setQueuedSteers((prev) => prev.filter((q) => q.id !== id))}
                          onSteerNow={handleSteerNow}
                          input={input}
                          setInput={setInput}
                          images={images}
                          setImages={setImages}
                          onSend={(t, opts) => void handleSend(t, opts)}
                          onRetry={(mode, acpEngine) => void handleRetry(mode, acpEngine)}
                          onStop={() => {
                            chatStore.markImmediateStop();
                            void fetch("/api/interrupt", { method: "POST" });
                          }}
                          onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
                          onOpenSideChat={() => openWorkbenchSingleton("side_chat", "侧边聊天")}
                          onOpenWorkflowPane={() => openWorkbenchSingleton("workflow", "节点编排")}
                          onOpenWorkflowStudio={(wfId) => {
                            setTargetWorkflowId(typeof wfId === "string" && wfId.trim() ? wfId.trim() : undefined);
                            openView("workflows");
                          }}
                          onOpenDiffTab={(p) => void handleOpenDiffTab(p)}
                          onOpenFileTab={(p) => void handleOpenFileTab(p)}
                          onOpenSubagent={(id) => {
                            setActiveView("chat");
                            setActiveSubagentId(id);
                          }}
                          onResumeSession={(id) => void handleResumeSession(id)}
                          onResolveApproval={(c, d, r) => void handleResolveApproval(c, d, r)}
                          onResolveQuestion={(id, s, c, x) => void handleResolveQuestion(id, s, c, x)}
                          onResolvePlan={(id, d) => void handleResolvePlan(id, d)}
                          onResolveContinue={(id, cont, extra) => void handleResolveContinue(id, cont, extra)}
                        />
                      ) : (
                        <Suspense fallback={<div className="flex h-full items-center justify-center text-[13px] text-zinc-400">加载视图中...</div>}>
                          {activeView === "schedules" ? (
                            <SchedulesView workspaceRoot={state.workspaceRoot} defaultModel={state.model} models={models} onNotificationsSync={setNotifications} />
                          ) : activeView === "mobile" ? (
                            <MobileConnectView />
                          ) : activeView === "connectors" ? (
                            <ConnectorsView
                              state={state}
                              onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
                              onPrefillInput={(text) => { setActiveView("chat"); setInput(text); }}
                            />
                          ) : activeView === "workflows" ? (
                            <AcpWorkflowStudio
                              workspaceRoot={state.workspaceRoot}
                              initialWorkflowId={targetWorkflowId}
                              onConsumedInitialWorkflow={() => setTargetWorkflowId(undefined)}
                              onSendToChat={(text) => { setActiveView("chat"); setInput(text); }}
                            />
                          ) : (
                            <SettingsView
                              state={state}
                              models={models}
                              onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
                              onRefreshState={() => void refreshState()}
                            />
                          )}
                        </Suspense>
                      )}
                    </div>
                  </Panel>
                  {showTerminal && (
                    <>
                      <PanelResizeHandle className="h-[1px] bg-[#EAEAEA]" />
                      <Panel defaultSize={30} minSize={15} maxSize={65}>
                        <Suspense fallback={<div className="flex h-full items-center justify-center text-[12px] text-zinc-400">加载终端中...</div>}>
                          <TerminalDrawer workspaceRoot={state.workspaceRoot} onClose={() => setShowTerminal(false)} />
                        </Suspense>
                      </Panel>
                    </>
                  )}
                </PanelGroup>
              </div>
            </div>
          </Panel>

          {showRight && activeView === "chat" && (
            <>
              <PanelResizeHandle className="w-[1px] bg-[#EAEAEA]" />
              <Panel defaultSize={26} minSize={16} maxSize={45}>
                <ErrorBoundary
                  scope="工作台"
                  onReset={() => {
                    setOpenTabs((prev) => prev.filter((t) => t.kind !== "file" && t.kind !== "diff"));
                    setRightTab("files");
                  }}
                >
                  <Suspense fallback={<div className="flex h-full items-center justify-center text-xs text-[var(--dc-muted)]">正在加载工作台...</div>}>
                    <Inspector
                      state={state}
                      models={models}
                      activeTab={rightTab}
                      setActiveTab={setRightTab}
                      openTabs={openTabs}
                      setOpenTabs={setOpenTabs}
                      onOpenFileTab={(p) => void handleOpenFileTab(p)}
                      onOpenDiffTab={(p) => void handleOpenDiffTab(p)}
                      onCloseTab={handleCloseTab}
                      onAttachFile={(p) => {
                        setActiveView("chat");
                        setInput((prev) => `${prev}${prev && !prev.endsWith(" ") ? " " : ""}@${p} `);
                      }}
                      onRefresh={() => void refreshState()}
                      onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
                      onToggleTerminal={() => setShowTerminal((v) => !v)}
                      sessionGoalHint={
                        openSessionTabs.find((t) => t.sessionId === state.sessionId)?.title !== "新对话"
                          ? openSessionTabs.find((t) => t.sessionId === state.sessionId)?.title
                          : undefined
                      }
                      onSendWorkflowToChat={(text) => { setActiveView("chat"); void handleSend(text); }}
                      onOpenWorkflowStudio={() => openView("workflows")}
                    />
                  </Suspense>
                </ErrorBoundary>
              </Panel>
            </>
          )}
        </PanelGroup>

        {showPalette && (
          <Suspense fallback={null}>
            <CommandPalette
              sessions={state.sessions}
              onClose={() => setShowPalette(false)}
              onResumeSession={(id) => void handleResumeSession(id)}
              onOpenFile={(relPath) => void handleOpenFileTab(relPath)}
              onQuickCommand={(cmd) => void handleQuickCommand(cmd)}
              onNavigate={(v) => openView(v)}
            />
          </Suspense>
        )}

        <FolderPickerModal
          open={folderModalOpen}
          path={folderModalPath}
          parent={folderModalParent}
          dirs={folderModalDirs}
          loading={folderModalLoading}
          onPathChange={setFolderModalPath}
          onLoadDirs={(target) => void loadFolderModalDirs(target)}
          onConfirm={(dirPath) => void addAndSwitchWorkspace(dirPath)}
          onClose={() => setFolderModalOpen(false)}
        />
        <Toaster
          position="top-center"
          duration={2200}
          visibleToasts={2}
          toastOptions={{
            className: "!rounded-xl !border !border-zinc-200/90 !bg-white/95 !backdrop-blur-md !text-[12.5px] !text-zinc-800 !shadow-md !py-2.5 !px-3.5",
          }}
        />
      </div>
    </TooltipProvider>
  );
};
