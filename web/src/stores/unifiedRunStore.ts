import { create } from "zustand";
import type { TeamWorkbenchSnapshot } from "../features/team/types";

export interface UnifiedFocusTarget {
  view: "team" | "spatial" | "workflow";
  teamName?: string;
  taskId?: string;
  agentId?: string;
  nodeId?: string;
  requestedAt: number;
}

interface UnifiedRunState {
  activeTeamSnapshot: TeamWorkbenchSnapshot | null;
  lastTeamSyncedAt: number;
  lastEventSeq: number;
  focusTarget: UnifiedFocusTarget | null;
  syncTeamSnapshot: (snapshot: TeamWorkbenchSnapshot | null, seq?: number) => void;
  requestFocus: (target: Omit<UnifiedFocusTarget, "requestedAt">) => void;
  clearFocus: () => void;
  reset: () => void;
}

export const useUnifiedRunStore = create<UnifiedRunState>((set, get) => ({
  activeTeamSnapshot: null,
  lastTeamSyncedAt: 0,
  lastEventSeq: 0,
  focusTarget: null,

  syncTeamSnapshot: (snapshot, seq) => {
    const prevSeq = get().lastEventSeq;
    // Ignore stale out-of-order snapshots when monotonic sequence is provided
    if (typeof seq === "number" && seq > 0 && seq <= prevSeq) {
      return;
    }
    set({
      activeTeamSnapshot: snapshot,
      lastTeamSyncedAt: Date.now(),
      lastEventSeq: typeof seq === "number" && seq > prevSeq ? seq : prevSeq,
    });
  },

  requestFocus: (target) => {
    set({
      focusTarget: {
        ...target,
        requestedAt: Date.now(),
      },
    });
  },

  clearFocus: () => set({ focusTarget: null }),

  reset: () =>
    set({
      activeTeamSnapshot: null,
      lastTeamSyncedAt: 0,
      lastEventSeq: 0,
      focusTarget: null,
    }),
}));
