import { create } from "zustand";

export type WorkflowLiveNodeState = "idle" | "running" | "waiting_approval" | "done" | "error" | "skipped";

export interface WorkflowLiveNodeResult {
  nodeId: string;
  name: string;
  agent: string;
  status: "done" | "error" | "skipped";
  output: string;
  progressLogs?: string[];
  error?: string;
  durationMs: number;
  branchResult?: "true" | "false";
  iterations?: number;
}

export interface WorkflowPendingApproval {
  runId: string;
  nodeId: string;
  name: string;
  prompt: string;
  upstreamPreview: string;
}

interface WorkflowLiveStoreState {
  running: boolean;
  activeWorkflowId: string | null;
  activeWorkflowName: string | null;
  liveStates: Record<string, WorkflowLiveNodeState>;
  liveProgress: Record<string, string>;
  liveProgressLogs: Record<string, string[]>;
  liveResults: Record<string, WorkflowLiveNodeResult>;
  pendingApproval: WorkflowPendingApproval | null;

  /** Dify Chatflow mode: sessionId -> bound workflow template id */
  boundWorkflowBySession: Record<string, string>;
  /** Session-scoped shared conversation variables: sessionId -> { key: value } */
  sessionVarsBySession: Record<string, Record<string, string>>;

  applyProgressEvent: (ev: Record<string, unknown>) => void;
  clearPendingApproval: () => void;
  resetLive: () => void;
  setBoundWorkflow: (sessionId: string, workflowId: string | null) => void;
  setSessionVar: (sessionId: string, key: string, value: string) => void;
  deleteSessionVar: (sessionId: string, key: string) => void;
}

export const useWorkflowLiveStore = create<WorkflowLiveStoreState>((set) => ({
  running: false,
  activeWorkflowId: null,
  activeWorkflowName: null,
  liveStates: {},
  liveProgress: {},
  liveProgressLogs: {},
  liveResults: {},
  pendingApproval: null,
  boundWorkflowBySession: {},
  sessionVarsBySession: {},

  applyProgressEvent: (ev) => {
    const type = String(ev.type ?? "");
    if (type === "pipeline_start") {
      set({
        running: true,
        activeWorkflowId: typeof ev.workflowId === "string" ? ev.workflowId : null,
        activeWorkflowName: typeof ev.workflowName === "string" ? ev.workflowName : null,
        liveStates: {},
        liveProgress: {},
        liveProgressLogs: {},
        liveResults: {},
        pendingApproval: null,
      });
      return;
    }
    if (type === "node_start" && typeof ev.nodeId === "string") {
      set((s) => ({
        running: true,
        liveStates: { ...s.liveStates, [ev.nodeId as string]: "running" },
      }));
      return;
    }
    if (type === "node_progress" && typeof ev.nodeId === "string" && typeof ev.message === "string") {
      const nid = ev.nodeId as string;
      const msg = ev.message as string;
      set((s) => {
        const prev = s.liveProgressLogs[nid] ?? [];
        const next = prev.length >= 40 ? [...prev.slice(-39), msg] : [...prev, msg];
        return {
          liveProgress: { ...s.liveProgress, [nid]: msg },
          liveProgressLogs: { ...s.liveProgressLogs, [nid]: next },
        };
      });
      return;
    }
    if (
      type === "node_waiting_approval" &&
      typeof ev.runId === "string" &&
      typeof ev.nodeId === "string"
    ) {
      set((s) => ({
        liveStates: { ...s.liveStates, [ev.nodeId as string]: "waiting_approval" },
        pendingApproval: {
          runId: ev.runId as string,
          nodeId: ev.nodeId as string,
          name: typeof ev.name === "string" ? ev.name : (ev.nodeId as string),
          prompt: typeof ev.prompt === "string" ? ev.prompt : "",
          upstreamPreview: typeof ev.upstreamPreview === "string" ? ev.upstreamPreview : "",
        },
      }));
      return;
    }
    if (
      (type === "node_done" || type === "node_error" || type === "node_skipped") &&
      ev.result &&
      typeof ev.result === "object"
    ) {
      const r = ev.result as WorkflowLiveNodeResult;
      set((s) => {
        const nextProgress = { ...s.liveProgress };
        delete nextProgress[r.nodeId];
        return {
          liveStates: { ...s.liveStates, [r.nodeId]: r.status },
          liveResults: { ...s.liveResults, [r.nodeId]: r },
          liveProgress: nextProgress,
        };
      });
      return;
    }
    if (type === "pipeline_done" || type === "pipeline_error") {
      set({ running: false, pendingApproval: null });
    }
  },

  clearPendingApproval: () => set({ pendingApproval: null }),

  resetLive: () =>
    set({
      running: false,
      liveStates: {},
      liveProgress: {},
      liveProgressLogs: {},
      liveResults: {},
      pendingApproval: null,
    }),

  setBoundWorkflow: (sessionId, workflowId) =>
    set((s) => {
      const next = { ...s.boundWorkflowBySession };
      if (!workflowId) delete next[sessionId];
      else next[sessionId] = workflowId;
      return { boundWorkflowBySession: next };
    }),

  setSessionVar: (sessionId, key, value) =>
    set((s) => {
      const cur = s.sessionVarsBySession[sessionId] ?? {};
      return {
        sessionVarsBySession: {
          ...s.sessionVarsBySession,
          [sessionId]: { ...cur, [key]: value },
        },
      };
    }),

  deleteSessionVar: (sessionId, key) =>
    set((s) => {
      const cur = { ...(s.sessionVarsBySession[sessionId] ?? {}) };
      delete cur[key];
      return {
        sessionVarsBySession: {
          ...s.sessionVarsBySession,
          [sessionId]: cur,
        },
      };
    }),
}));
