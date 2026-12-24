import { useCallback, useEffect, useRef, useState } from "react";
import { useUnifiedRunStore } from "../../stores/unifiedRunStore";
import type {
  TeamMemberTranscriptResponse,
  TeamSummaryItem,
  TeamTaskStatus,
  TeamTimelineFrame,
  TeamWorkbenchSnapshot,
  TeamWorkbenchTimelineResponse,
} from "./types";

interface UseTeamWorkbenchOptions {
  /** Number of subagents currently reported by AppState — triggers immediate refresh when it changes. */
  subagentCount: number;
  /** Whether any subagent is currently running. */
  hasRunningSubagent: boolean;
  /** Whether the main chat turn is currently busy (polls early when task board is created before subagents spawn). */
  chatBusy?: boolean;
}

export function useTeamWorkbench({
  subagentCount,
  hasRunningSubagent,
  chatBusy = false,
}: UseTeamWorkbenchOptions) {
  const [liveSnapshot, setLiveSnapshot] = useState<TeamWorkbenchSnapshot | null>(
    () => useUnifiedRunStore.getState().activeTeamSnapshot,
  );
  const [teams, setTeams] = useState<TeamSummaryItem[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedTeamName, setSelectedTeamName] = useState<string | null>(null);
  const [activeSnapshot, setActiveSnapshot] = useState<TeamWorkbenchSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<TeamMemberTranscriptResponse | null>(null);
  const [transcriptLoading, setTranscriptLoading] = useState(false);
  const [timelineFrames, setTimelineFrames] = useState<TeamTimelineFrame[]>([]);
  const [actionBusy, setActionBusy] = useState(false);

  const currentSeqRef = useRef(0);
  const workbenchSeqRef = useRef(0);
  const transcriptSeqRef = useRef(0);

  const fetchCurrent = useCallback(async () => {
    const seq = ++currentSeqRef.current;
    try {
      const res = await fetch("/api/teams/current");
      if (!res.ok) return;
      const data = (await res.json()) as { snapshot: TeamWorkbenchSnapshot | null };
      if (seq !== currentSeqRef.current) return;
      setLiveSnapshot(data.snapshot);
      useUnifiedRunStore.getState().syncTeamSnapshot(data.snapshot);
      if (data.snapshot && (!selectedTeamName || selectedTeamName === data.snapshot.team.name)) {
        setActiveSnapshot((prev) =>
          !prev || prev.team.name === data.snapshot!.team.name ? data.snapshot : prev,
        );
      }
    } catch {
      /* ignore transient network errors */
    }
  }, [selectedTeamName]);

  const fetchTeamList = useCallback(async () => {
    try {
      const res = await fetch("/api/teams");
      if (!res.ok) return;
      const data = (await res.json()) as {
        teams: TeamSummaryItem[];
        currentTeamName: string | null;
      };
      setTeams(data.teams ?? []);
    } catch {
      /* ignore */
    }
  }, []);

  const fetchTimeline = useCallback(async (teamName: string) => {
    try {
      const res = await fetch(`/api/teams/${encodeURIComponent(teamName)}/timeline`);
      if (!res.ok) return;
      const data = (await res.json()) as TeamWorkbenchTimelineResponse;
      setTimelineFrames(data.frames ?? []);
    } catch {
      /* ignore */
    }
  }, []);

  const fetchWorkbench = useCallback(async (teamName: string) => {
    const seq = ++workbenchSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/teams/${encodeURIComponent(teamName)}/workbench`);
      if (seq !== workbenchSeqRef.current) return;
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (seq !== workbenchSeqRef.current) return;
        setError(body.error ?? `加载失败 (${res.status})`);
        return;
      }
      const data = (await res.json()) as { snapshot: TeamWorkbenchSnapshot };
      if (seq !== workbenchSeqRef.current) return;
      setActiveSnapshot(data.snapshot);
      setSelectedTeamName(data.snapshot.team.name);
      void fetchTimeline(data.snapshot.team.name);
    } catch (err) {
      if (seq !== workbenchSeqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === workbenchSeqRef.current) setLoading(false);
    }
  }, [fetchTimeline]);

  const fetchTranscript = useCallback(async (teamName: string, agentId: string) => {
    const seq = ++transcriptSeqRef.current;
    setTranscriptLoading(true);
    try {
      const res = await fetch(
        `/api/teams/${encodeURIComponent(teamName)}/members/${encodeURIComponent(agentId)}/transcript`,
      );
      if (seq !== transcriptSeqRef.current) return;
      if (!res.ok) {
        setTranscript(null);
        return;
      }
      const data = (await res.json()) as TeamMemberTranscriptResponse;
      if (seq !== transcriptSeqRef.current) return;
      setTranscript(data);
    } catch {
      if (seq === transcriptSeqRef.current) setTranscript(null);
    } finally {
      if (seq === transcriptSeqRef.current) setTranscriptLoading(false);
    }
  }, []);

  // Initial load + react immediately when subagent count or running state changes
  useEffect(() => {
    void fetchCurrent();
    void fetchTeamList();
  }, [subagentCount, hasRunningSubagent, fetchCurrent, fetchTeamList]);

  // Real-time SSE stream when team is active/open, with low-frequency 8s safety fallback
  useEffect(() => {
    const shouldStream =
      hasRunningSubagent ||
      chatBusy ||
      Boolean(liveSnapshot?.stats.isRunning) ||
      (modalOpen && activeSnapshot?.source === "live");
    if (!shouldStream) return;

    let es: EventSource | null = null;
    if (typeof EventSource !== "undefined") {
      try {
        es = new EventSource("/api/teams/events");
        es.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data) as {
              type?: string;
              snapshot?: TeamWorkbenchSnapshot | null;
            };
            if (msg.type === "team_snapshot") {
              const snap = msg.snapshot ?? null;
              setLiveSnapshot(snap);
              useUnifiedRunStore.getState().syncTeamSnapshot(snap);
              if (snap && (!selectedTeamName || selectedTeamName === snap.team.name)) {
                setActiveSnapshot((prev) => (!prev || prev.team.name === snap.team.name ? snap : prev));
              }
              if (modalOpen && selectedTeamName) {
                void fetchTimeline(selectedTeamName);
                if (selectedAgentId) void fetchTranscript(selectedTeamName, selectedAgentId);
              }
            }
          } catch {
            // ignore malformed SSE chunk
          }
        };
      } catch {
        es = null;
      }
    }

    const fallbackTimer = window.setInterval(() => {
      void fetchCurrent();
      if (modalOpen && selectedTeamName) {
        void fetchTimeline(selectedTeamName);
        if (selectedAgentId) {
          void fetchTranscript(selectedTeamName, selectedAgentId);
        }
      }
    }, es ? 8000 : 2000);
    return () => {
      es?.close();
      window.clearInterval(fallbackTimer);
    };
  }, [
    hasRunningSubagent,
    chatBusy,
    liveSnapshot?.stats.isRunning,
    modalOpen,
    activeSnapshot?.source,
    selectedTeamName,
    selectedAgentId,
    fetchCurrent,
    fetchTimeline,
    fetchTranscript,
  ]);

  const openWorkbench = useCallback(
    (teamName?: string) => {
      setModalOpen(true);
      void fetchTeamList();
      const target = teamName ?? liveSnapshot?.team.name ?? teams[0]?.name ?? "current";
      setSelectedTeamName(target);
      void fetchWorkbench(target);
    },
    [fetchTeamList, fetchWorkbench, liveSnapshot?.team.name, teams],
  );

  const selectTeam = useCallback(
    (teamName: string) => {
      setSelectedTeamName(teamName);
      setSelectedAgentId(null);
      setTranscript(null);
      void fetchWorkbench(teamName);
    },
    [fetchWorkbench],
  );

  const selectAgent = useCallback(
    (agentId: string) => {
      setSelectedAgentId(agentId);
      if (activeSnapshot) {
        void fetchTranscript(activeSnapshot.team.name, agentId);
      }
    },
    [activeSnapshot, fetchTranscript],
  );

  // Auto-select first member when activeSnapshot changes and current selection is invalid
  useEffect(() => {
    if (!modalOpen || !activeSnapshot) return;
    const members = activeSnapshot.team.members;
    if (members.length === 0) {
      setSelectedAgentId(null);
      setTranscript(null);
      return;
    }
    const stillExists = members.some((m) => m.agentId === selectedAgentId);
    if (!stillExists) {
      const firstId = members[0]!.agentId;
      setSelectedAgentId(firstId);
      void fetchTranscript(activeSnapshot.team.name, firstId);
    }
  }, [modalOpen, activeSnapshot, selectedAgentId, fetchTranscript]);

  const sendMemberMessage = useCallback(
    async (agentId: string, text: string): Promise<{ ok: boolean; message?: string }> => {
      if (!activeSnapshot || !text.trim()) return { ok: false };
      setActionBusy(true);
      try {
        const res = await fetch(
          `/api/teams/${encodeURIComponent(activeSnapshot.team.name)}/members/${encodeURIComponent(agentId)}/message`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: text.trim() }),
          },
        );
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          output?: string;
          error?: string;
          snapshot?: TeamWorkbenchSnapshot;
        };
        if (data.snapshot) {
          setActiveSnapshot(data.snapshot);
          setLiveSnapshot(data.snapshot);
        }
        await fetchTranscript(activeSnapshot.team.name, agentId);
        return { ok: res.ok && Boolean(data.ok), message: data.error ?? data.output };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        return { ok: false, message: msg };
      } finally {
        setActionBusy(false);
      }
    },
    [activeSnapshot, fetchTranscript],
  );

  const broadcastMessage = useCallback(
    async (text: string): Promise<boolean> => {
      if (!activeSnapshot || !text.trim()) return false;
      setActionBusy(true);
      try {
        const res = await fetch(
          `/api/teams/${encodeURIComponent(activeSnapshot.team.name)}/broadcast`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: text.trim() }),
          },
        );
        const data = (await res.json().catch(() => ({}))) as {
          snapshot?: TeamWorkbenchSnapshot;
        };
        if (data.snapshot) {
          setActiveSnapshot(data.snapshot);
          setLiveSnapshot(data.snapshot);
        }
        return res.ok;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        setActionBusy(false);
      }
    },
    [activeSnapshot],
  );

  const createTask = useCallback(
    async (subject: string, owner?: string): Promise<boolean> => {
      if (!activeSnapshot || !subject.trim()) return false;
      setActionBusy(true);
      try {
        const res = await fetch(
          `/api/teams/${encodeURIComponent(activeSnapshot.team.name)}/tasks`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ subject: subject.trim(), owner: owner?.trim() || undefined }),
          },
        );
        const data = (await res.json().catch(() => ({}))) as {
          snapshot?: TeamWorkbenchSnapshot;
        };
        if (data.snapshot) {
          setActiveSnapshot(data.snapshot);
          setLiveSnapshot(data.snapshot);
        }
        return res.ok;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        setActionBusy(false);
      }
    },
    [activeSnapshot],
  );

  const updateTaskStatus = useCallback(
    async (taskId: string, status: TeamTaskStatus): Promise<boolean> => {
      if (!activeSnapshot) return false;
      setActionBusy(true);
      try {
        const res = await fetch(
          `/api/teams/${encodeURIComponent(activeSnapshot.team.name)}/tasks/${encodeURIComponent(taskId)}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status }),
          },
        );
        const data = (await res.json().catch(() => ({}))) as {
          snapshot?: TeamWorkbenchSnapshot;
        };
        if (data.snapshot) {
          setActiveSnapshot(data.snapshot);
          setLiveSnapshot(data.snapshot);
        }
        return res.ok;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        setActionBusy(false);
      }
    },
    [activeSnapshot],
  );

  const assignTask = useCallback(
    async (taskId: string, agentId: string): Promise<boolean> => {
      if (!activeSnapshot || !agentId.trim()) return false;
      setActionBusy(true);
      try {
        const res = await fetch(
          `/api/teams/${encodeURIComponent(activeSnapshot.team.name)}/tasks/${encodeURIComponent(taskId)}/assign`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ agentId }),
          },
        );
        const data = (await res.json().catch(() => ({}))) as {
          snapshot?: TeamWorkbenchSnapshot;
        };
        if (data.snapshot) {
          setActiveSnapshot(data.snapshot);
          setLiveSnapshot(data.snapshot);
          void fetchTimeline(data.snapshot.team.name);
        }
        return res.ok;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        setActionBusy(false);
      }
    },
    [activeSnapshot, fetchTimeline],
  );

  const resumeTeam = useCallback(async (): Promise<boolean> => {
    const targetSnap = activeSnapshot ?? liveSnapshot;
    if (!targetSnap) return false;
    setActionBusy(true);
    try {
      const res = await fetch(
        `/api/teams/${encodeURIComponent(targetSnap.team.name)}/resume`,
        { method: "POST" },
      );
      const data = (await res.json().catch(() => ({}))) as {
        snapshot?: TeamWorkbenchSnapshot;
      };
      if (data.snapshot) {
        if (activeSnapshot) setActiveSnapshot(data.snapshot);
        setLiveSnapshot(data.snapshot);
        void fetchTimeline(data.snapshot.team.name);
      }
      return res.ok;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setActionBusy(false);
    }
  }, [activeSnapshot, liveSnapshot, fetchTimeline]);

  const updateMemberModel = useCallback(
    async (agentId: string, model: string): Promise<boolean> => {
      if (!activeSnapshot || !model.trim()) return false;
      setActionBusy(true);
      try {
        const res = await fetch(
          `/api/teams/${encodeURIComponent(activeSnapshot.team.name)}/members/${encodeURIComponent(agentId)}/model`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ model: model.trim() }),
          },
        );
        const data = (await res.json().catch(() => ({}))) as {
          snapshot?: TeamWorkbenchSnapshot;
        };
        if (data.snapshot) {
          setActiveSnapshot(data.snapshot);
          setLiveSnapshot(data.snapshot);
        }
        return res.ok;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        setActionBusy(false);
      }
    },
    [activeSnapshot],
  );

  const stopTeam = useCallback(async (): Promise<boolean> => {
    if (!activeSnapshot) return false;
    setActionBusy(true);
    try {
      const res = await fetch(
        `/api/teams/${encodeURIComponent(activeSnapshot.team.name)}/stop`,
        { method: "POST" },
      );
      const data = (await res.json().catch(() => ({}))) as {
        snapshot?: TeamWorkbenchSnapshot;
      };
      if (data.snapshot) {
        setActiveSnapshot(data.snapshot);
        setLiveSnapshot(data.snapshot);
      }
      return res.ok;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setActionBusy(false);
    }
  }, [activeSnapshot]);

  const refresh = useCallback(() => {
    void fetchCurrent();
    void fetchTeamList();
    if (selectedTeamName) {
      void fetchWorkbench(selectedTeamName);
      if (selectedAgentId) {
        void fetchTranscript(selectedTeamName, selectedAgentId);
      }
    }
  }, [fetchCurrent, fetchTeamList, fetchWorkbench, fetchTranscript, selectedTeamName, selectedAgentId]);

  const openWorkbenchAtAgent = useCallback(
    (teamName: string, agentId: string) => {
      setModalOpen(true);
      setSelectedTeamName(teamName);
      setSelectedAgentId(agentId);
      void fetchTeamList();
      void fetchWorkbench(teamName);
      void fetchTranscript(teamName, agentId);
    },
    [fetchTeamList, fetchWorkbench, fetchTranscript],
  );

  return {
    liveSnapshot,
    teams,
    modalOpen,
    setModalOpen,
    activeSnapshot,
    selectedTeamName,
    selectedAgentId,
    transcript,
    transcriptLoading,
    timelineFrames,
    loading,
    error,
    actionBusy,
    openWorkbench,
    openWorkbenchAtAgent,
    selectTeam,
    selectAgent,
    sendMemberMessage,
    broadcastMessage,
    createTask,
    updateTaskStatus,
    assignTask,
    stopTeam,
    resumeTeam,
    updateMemberModel,
    refresh,
  };
}
