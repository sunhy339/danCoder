import React, { useEffect, useRef, useState } from "react";
import { Cpu } from "lucide-react";

interface RuntimeOption {
  id: string;
  name: string;
  installed: boolean;
  loggedIn: boolean;
}

interface EngineSwitcherBarProps {
  mountedAcpAgent: { id: string; name: string } | null;
  onSelectAcpAgent?: (agent: { id: string; name: string } | null) => void;
}

export const EngineSwitcherBar: React.FC<EngineSwitcherBarProps> = ({
  mountedAcpAgent,
  onSelectAcpAgent,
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
        if (!restoredRef.current && onSelectAcpAgent && !mountedAcpAgent) {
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

  const pick = (agent: { id: string; name: string } | null) => {
    onSelectAcpAgent(agent);
    void fetch("/api/runtimes/prefs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ activeChatEngine: agent ? agent.id : "dancoder" }),
    }).catch(() => {});
  };

  return (
    <div className="mb-1.5 flex flex-wrap items-center gap-1.5 px-0.5 text-[11px]">
      <span className="inline-flex items-center gap-1 text-zinc-400">
        <Cpu className="h-3 w-3" /> 引擎:
      </span>
      <button
        type="button"
        onClick={() => pick(null)}
        className={`rounded-full px-2 py-0.5 font-medium transition-colors cursor-pointer ${
          activeId === "dancoder"
            ? "bg-zinc-900 text-white"
            : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200"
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
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium transition-colors cursor-pointer ${
              active
                ? "bg-blue-600 text-white"
                : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200"
            }`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${active ? "bg-emerald-300" : "bg-emerald-500"}`} />
            {rt.name}
          </button>
        );
      })}
    </div>
  );
};
