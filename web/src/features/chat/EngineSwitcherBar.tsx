import React, { useEffect, useRef, useState } from "react";

interface RuntimeOption {
  id: string;
  name: string;
  installed: boolean;
  loggedIn: boolean;
}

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
  const [visible, setVisible] = useState(false);
  const [readyRuntimes, setReadyRuntimes] = useState<RuntimeOption[]>([]);
  const restoredRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/runtimes");
        const data = await res.json();
        if (cancelled || !data.ok) return;
        const show = Boolean(data.prefs?.showEngineSwitcherInChat);
        const list = Array.isArray(data.runtimes)
          ? (data.runtimes as RuntimeOption[]).filter((r) => r.installed && r.loggedIn)
          : [];
        setVisible(show && list.length > 0);
        setReadyRuntimes(list);
        if (!restoredRef.current && onSelectAcpAgent && !mountedAcpAgent && !locked) {
          restoredRef.current = true;
          const saved = String(data.prefs?.activeChatEngine || "");
          if (saved && saved !== "dancoder") {
            const hit = list.find((r) => r.id === saved);
            if (hit) onSelectAcpAgent({ id: hit.id, name: hit.name });
          }
        }
      } catch {
        // ignore
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!visible || !onSelectAcpAgent || readyRuntimes.length === 0) return null;

  const activeId = mountedAcpAgent?.id ?? "dancoder";

  if (locked) {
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

  const pick = (agent: { id: string; name: string } | null) => {
    onSelectAcpAgent(agent);
    void fetch("/api/runtimes/prefs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ activeChatEngine: agent ? agent.id : "dancoder" }),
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
