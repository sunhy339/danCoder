import React from "react";
import { CalendarClock, PanelLeft, PanelRight, Settings, Smartphone, Store, Terminal, Workflow, X } from "lucide-react";
import type { AppState } from "../../types";
import type { CenterTabId, MainView } from "../../stores/uiStore";
import { ActivityPopoverButton, OpenInEditorButton } from "../../components/TopBarExtras";
import { StatusDot } from "../../components/ui/Badge";
import { Hint } from "../../components/ui/tooltip";

const CENTER_TAB_META: Array<{ id: CenterTabId; label: string; icon: React.ReactNode }> = [
  { id: "schedules", label: "定时任务", icon: <CalendarClock className="h-3.5 w-3.5 shrink-0" /> },
  { id: "mobile", label: "手机连接", icon: <Smartphone className="h-3.5 w-3.5 shrink-0" /> },
  { id: "connectors", label: "技能·连接器", icon: <Store className="h-3.5 w-3.5 shrink-0" /> },
  { id: "workflows", label: "节点编排", icon: <Workflow className="h-3.5 w-3.5 shrink-0" /> },
  { id: "settings", label: "设置", icon: <Settings className="h-3.5 w-3.5 shrink-0" /> },
];

export interface AppTopTabBarProps {
  state: AppState;
  isElectron: boolean;
  isMacElectron: boolean;
  busy: boolean;
  activeView: MainView;
  openSessionTabs: Array<{ sessionId: string; title: string }>;
  openCenterTabs: CenterTabId[];
  showLeft: boolean;
  showRight: boolean;
  showTerminal: boolean;
  onSetShowLeft: (v: boolean) => void;
  onToggleTerminal: () => void;
  onToggleRight: () => void;
  onSetActiveView: (v: MainView) => void;
  onCloseCenterTab: (v: CenterTabId) => void;
  onNewSession: () => void;
  onResumeSession: (sessionId: string) => void;
  onCloseSessionTab: (sessionId: string) => void;
  onRefreshState: () => void;
  onQuickCommand: (cmd: string) => void;
  onOpenSubagent: (id: string) => void;
}

export const AppTopTabBar: React.FC<AppTopTabBarProps> = ({
  state,
  isElectron,
  isMacElectron,
  busy,
  activeView,
  openSessionTabs,
  openCenterTabs,
  showLeft,
  showRight,
  showTerminal,
  onSetShowLeft,
  onToggleTerminal,
  onToggleRight,
  onSetActiveView,
  onCloseCenterTab,
  onNewSession,
  onResumeSession,
  onCloseSessionTab,
  onRefreshState,
  onQuickCommand,
  onOpenSubagent,
}) => {
  const currentSess = state.sessions.find((s) => s.sessionId === state.sessionId);
  const sessionTabs =
    openSessionTabs.length > 0
      ? openSessionTabs
      : [{ sessionId: state.sessionId, title: currentSess?.preview || "当前对话" }];

  return (
    <header
      className={`flex h-11 shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-[var(--dc-border)] bg-[var(--dc-sidebar)] ${
        !showLeft && isMacElectron ? "pl-[76px]" : "pl-3"
      } ${
        isElectron
          ? isMacElectron || (showRight && activeView === "chat")
            ? "electron-drag pr-3"
            : "electron-drag pr-[152px]"
          : "pr-3"
      }`}
    >
      <div className={`flex min-w-0 flex-1 items-center gap-1 ${isElectron ? "electron-no-drag" : ""}`}>
        <div className="no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto">
        {!showLeft && (
          <button
            onClick={() => onSetShowLeft(true)}
            className="mr-1 rounded-md p-1.5 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 cursor-pointer"
            title="展开侧边栏"
          >
            <PanelLeft className="h-4 w-4" />
          </button>
        )}

        {sessionTabs.map((tab) => {
          const isActiveTab = activeView === "chat" && state.sessionId === tab.sessionId;
          const tabNeedsAttention =
            (state.pendingApprovals ?? []).some((p) => p.sessionId === tab.sessionId) ||
            (state.pendingQuestions ?? []).some((q) => q.sessionId === tab.sessionId) ||
            (state.pendingPlanApprovals ?? []).some((p) => p.sessionId === tab.sessionId) ||
            (state.pendingContinues ?? []).some((c) => c.sessionId === tab.sessionId);
          const tabRunning = state.runningSessionId === tab.sessionId || (isActiveTab && busy);
          return (
            <div
              key={tab.sessionId}
              onClick={() => {
                onSetActiveView("chat");
                if (state.sessionId !== tab.sessionId) onResumeSession(tab.sessionId);
              }}
              className={`group inline-flex max-w-[200px] shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] transition-colors cursor-pointer ${
                isActiveTab
                  ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs ring-1 ring-[var(--dc-border)]"
                  : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
              }`}
            >
              {tabNeedsAttention ? (
                <StatusDot tone="warning" pulse title="等待审批或回复" />
              ) : tabRunning ? (
                <StatusDot tone="brand" pulse title="运行中" />
              ) : isActiveTab ? (
                <StatusDot tone="success" />
              ) : (
                <StatusDot tone="neutral" />
              )}
              <span className="truncate">{tab.title}</span>
              {(openSessionTabs.length > 1 || openCenterTabs.length > 0) && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseSessionTab(tab.sessionId);
                  }}
                  title="关闭对话标签"
                  className={`rounded p-0.5 text-[var(--dc-subtle)] hover:bg-[var(--dc-active)] hover:text-[var(--dc-text)] cursor-pointer ${
                    isActiveTab ? "opacity-75 hover:opacity-100" : "opacity-0 group-hover:opacity-100"
                  }`}
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          );
        })}

        {CENTER_TAB_META.filter((m) => openCenterTabs.includes(m.id)).map((meta) => (
          <div
            key={meta.id}
            onClick={() => onSetActiveView(meta.id)}
            className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] transition-colors cursor-pointer ${
              activeView === meta.id
                ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs ring-1 ring-[var(--dc-border)]"
                : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
            }`}
          >
            {meta.icon}
            <span>{meta.label}</span>
            <button
              onClick={(e) => {
                e.stopPropagation();
                onCloseCenterTab(meta.id);
              }}
              title="关闭标签页"
              className="rounded p-0.5 text-[var(--dc-subtle)] hover:bg-[var(--dc-active)] hover:text-[var(--dc-text)] cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ))}
        </div>

        <button
          onClick={onNewSession}
          title="新建对话标签"
          className="ml-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
        >
          <span className="text-[16px] leading-none font-normal">+</span>
        </button>
      </div>

      <div className={`flex shrink-0 items-center gap-1 ${isElectron ? "electron-no-drag" : ""}`}>
        <OpenInEditorButton />
        <ActivityPopoverButton
          state={state}
          onRefreshState={onRefreshState}
          onQuickCommand={onQuickCommand}
          onOpenSubagent={onOpenSubagent}
        />
        <Hint label="切换底部内置终端">
          <button
            onClick={onToggleTerminal}
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors cursor-pointer ${
              showTerminal ? "bg-[var(--dc-active)] text-[var(--dc-text)]" : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
            }`}
          >
            <Terminal className="h-4 w-4" />
          </button>
        </Hint>
        <Hint label="切换右侧工作区">
          <button
            onClick={onToggleRight}
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors cursor-pointer ${
              showRight ? "bg-[var(--dc-active)] text-[var(--dc-text)]" : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
            }`}
          >
            <PanelRight className="h-4 w-4" />
          </button>
        </Hint>
      </div>
    </header>
  );
};
