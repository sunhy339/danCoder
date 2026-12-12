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
    async (forceHydrate = false) => {
      const res = await fetch("/api/state");
      const data = (await res.json()) as AppState;
      chatStore.applyAuthoritativeState(data, { forceHydrate });
      void fetch("/api/models")
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { models?: string[] } | null) => {
          if (Array.isArray(d?.models)) setModels(d.models);
        })
        .catch(() => {});
      return data;
    },
    [setModels],
  );

  useEffect(() => {
    void refreshState(true);
    void fetch("/api/models")
      .then((r) => r.json())
      .then((d: { models?: string[] }) => {
        if (d.models) setModels(d.models);
      })
      .catch(() => {});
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

    const refresh = stateRefresh(() => void refreshState(false));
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
    streamClient.start();
    return () => {
      streamClient.stop();
      batch.flush();
      refresh.cancel();
    };
  }, [notifyUserIfEnabled, refreshState, setModels, setWorkspaces]);

  return { refreshState };
}
