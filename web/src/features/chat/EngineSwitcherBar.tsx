import React, { useEffect, useRef, useState } from "react";
import {
  fetchRuntimesShared,
  readCachedRuntimesSnapshot,
  resolvePreferredNewChatAgent,
  updateCachedActiveChatEngine,
  type RuntimeEntry,
} from "./useRuntimeModels";

interface EngineSwitcherBarProps {
  mountedAcpAgent: { id: string; name: string } | null;
  onSelectAcpAgent?: (agent: { id: string; name: string } | null) => void;
  locked?: boolean;
}

export const EngineSwitcherBar: React.FC<EngineSwitcherBarProps> = ({
  mountedAcpAgent,
  onSelectAcpAgent,
  locked = false,
}) => {
  const initialSnap = readCachedRuntimesSnapshot();
  const initialReady = (initialSnap?.runtimes ?? []).filter((r) => r.installed && r.loggedIn);
  const [visible, setVisible] = useState<boolean>(
    Boolean(initialSnap?.prefs?.showEngineSwitcherInChat) && initialReady.length > 0,
  );
  const [readyRuntimes, setReadyRuntimes] = useState<RuntimeEntry[]>(initialReady);
  const restoredRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void fetchRuntimesShared().then((snap) => {
      if (cancelled || !snap) return;
      const list = snap.runtimes.filter((r) => r.installed && r.loggedIn);
      setVisible(Boolean(snap.prefs?.showEngineSwitcherInChat) && list.length > 0);
      setReadyRuntimes(list);
      if (!restoredRef.current && onSelectAcpAgent && !mountedAcpAgent && !locked) {
        restoredRef.current = true;
        const preferred = resolvePreferredNewChatAgent(snap);
        if (preferred) onSelectAcpAgent(preferred);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (locked) {
    if (!mountedAcpAgent && (!visible || readyRuntimes.length === 0)) return null;
    const activeId = mountedAcpAgent?.id ?? "dancoder";
    return (
      <span
        title="当前会话已绑定该引擎，新开对话可切换引擎"
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--dc-text-2)]"
      >
        <span className={`h-1.5 w-1.5 rounded-full ${activeId === "dancoder" ? "bg-[var(--dc-text-2)]" : "bg-emerald-500"}`} />
        {mountedAcpAgent ? mountedAcpAgent.name : "DanCoder"}
      </span>
    );
  }

  if (!visible || !onSelectAcpAgent || readyRuntimes.length === 0) return null;

  const activeId = mountedAcpAgent?.id ?? "dancoder";

  const pick = (agent: { id: string; name: string } | null) => {
    const nextId = agent ? agent.id : "dancoder";
    onSelectAcpAgent(agent);
    updateCachedActiveChatEngine(nextId);
    void fetch("/api/runtimes/prefs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ activeChatEngine: nextId }),
    }).catch(() => {});
  };

  return (
    <div className="inline-flex shrink-0 items-center rounded-full border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-0.5 text-[11.5px]">
      <button
        type="button"
        onClick={() => pick(null)}
        className={`rounded-full px-2.5 py-0.5 font-medium transition-all cursor-pointer ${
          activeId === "dancoder"
            ? "bg-[var(--dc-surface)] text-[var(--dc-text)] shadow-2xs"
            : "text-[var(--dc-muted)] hover:text-[var(--dc-text)]"
        }`}
      >
        DanCoder
      </button>
      {readyRuntimes.map((rt) => {
        const active = activeId === rt.id;
        return (
          <button
            key={rt.id}
            type="button"
            onClick={() => pick({ id: rt.id, name: rt.name })}
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium transition-all cursor-pointer ${
              active
                ? "bg-[var(--dc-surface)] text-[var(--dc-text)] shadow-2xs"
                : "text-[var(--dc-muted)] hover:text-[var(--dc-text)]"
            }`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${active ? "bg-emerald-500" : "bg-emerald-500/70"}`} />
            {rt.name}
          </button>
        );
      })}
    </div>
  );
};
