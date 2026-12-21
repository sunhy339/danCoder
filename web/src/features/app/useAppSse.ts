import { useCallback, useEffect } from "react";
import type { AppNotification, AppState, WorkspaceEntry } from "../../types";
import { stateRefresh } from "./stateRefresh";
import { textBatch } from "../../api/textBatch";
import { EventStreamClient } from "../../api/eventStream";
import { chatStore } from "../../stores/chatStore";
import { useUIStore } from "../../stores/uiStore";
import { useWorkbenchStore } from "../../stores/workbenchStore";
import { useWorkflowLiveStore } from "../../stores/workflowLiveStore";

export interface UseAppSseParams {
  setModels: (models: string[]) => void;
  setWorkspaces: (workspaces: WorkspaceEntry[]) => void;
  notifyUserIfEnabled: (title: string, body: string, onlyWhenHidden?: boolean) => void;
}

export function useAppSse({ setModels, setWorkspaces, notifyUserIfEnabled }: UseAppSseParams) {
  const refreshState = useCallback(
    async (forceHydrate = false, scope: 'state' | 'all' = 'all', signal?: AbortSignal) => {
      const stateUrl = scope === 'state' && !forceHydrate ? "/api/state?light=1" : "/api/state";
      const stateRequest = fetch(stateUrl, { signal });
      if (scope === 'all') void fetch("/api/models", { signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { models?: string[] } | null) => {
          if (Array.isArray(d?.models)) setModels(d.models);
        })
        .catch(() => {});
      const res = await stateRequest;
      const data = (await res.json()) as AppState;
      if (!signal?.aborted) chatStore.applyAuthoritativeState(data, { forceHydrate });
      return data;
    },
    [setModels],
  );

  useEffect(() => {
    void refreshState(true);
    void fetch("/api/schedules")
      .then((r) => r.json())
      .then((d: { notifications?: AppNotification[] }) => {
        if (Array.isArray(d.notifications)) chatStore.setNotifications(d.notifications);
      })
      .catch(() => {});
    void fetch("/api/workspaces")
      .then((r) => r.json())
      .then((d: { workspaces?: WorkspaceEntry[] }) => {
        if (Array.isArray(d.workspaces)) setWorkspaces(d.workspaces);
      })
      .catch(() => {});

    const refresh = stateRefresh((scope, signal) => refreshState(false, scope, signal), 250);
    const batch = textBatch((ev) => chatStore.applyServerEvent(ev, {
      onRefreshState: ev.type === "tool_end" ? refresh.afterTool : refresh.now,
      onNotify: notifyUserIfEnabled,
    }));
    const streamClient = new EventStreamClient({
      url: "/api/events",
      onStatusChange: (st) => {
        batch.flush();
        chatStore.setConnectionStatus(st);
      },
      onReconnect: refresh.now,
      onEvent: (ev) => {
        if (ev.type === "workflow_progress" && ev.event && typeof ev.event === "object") {
          const wfEv = ev.event as Record<string, unknown>;
          useWorkflowLiveStore.getState().applyProgressEvent(wfEv);
          if (wfEv.type === "pipeline_start" && useUIStore.getState().activeView === "chat") {
            useUIStore.getState().setShowRight(true);
            useWorkbenchStore.getState().openSingletonTab("workflow", "节点编排");
          }
          return;
        }
        batch.push(ev);
      },
    });
    let previous: ReturnType<typeof chatStore.getSnapshot> | undefined;
    const updateSubscription = () => {
      const next = chatStore.getSnapshot();
      if (previous?.openSessionTabs === next.openSessionTabs &&
          previous.appState?.sessionId === next.appState?.sessionId &&
          previous.appState?.runningSessionId === next.appState?.runningSessionId) return;
      previous = next;
      streamClient.setSessionIds([
        next.appState?.sessionId ?? "",
        next.appState?.runningSessionId ?? "",
        ...next.openSessionTabs.map(tab => tab.sessionId),
      ]);
    };
    updateSubscription();
    const unsubscribe = chatStore.subscribe(updateSubscription);
    streamClient.start();
    return () => {
      unsubscribe();
      streamClient.stop();
      batch.flush();
      refresh.cancel();
    };
  }, [notifyUserIfEnabled, refreshState, setWorkspaces]);

  return { refreshState };
}
