import React, { useEffect, useState } from "react";

export interface TurnElapsedTimerProps {
  startedAt: number;
  active: boolean;
}

export const TurnElapsedTimer: React.FC<TurnElapsedTimerProps> = ({ startedAt, active }) => {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!active) {
      setElapsedSec(0);
      return;
    }
    const start = startedAt > 0 ? startedAt : Date.now();
    setElapsedSec(Math.max(0, (Date.now() - start) / 1000));
    const timer = window.setInterval(() => {
      setElapsedSec(Math.max(0, (Date.now() - start) / 1000));
    }, 100);
    return () => window.clearInterval(timer);
  }, [active, startedAt]);

  return (
    <span className="shrink-0 font-mono text-[11px] text-[var(--dc-muted)] tabular-nums">
      {elapsedSec.toFixed(1)}s
    </span>
  );
};
