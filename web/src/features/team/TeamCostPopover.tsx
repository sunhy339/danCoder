import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Coins, X } from "lucide-react";
import { usePortalPopover } from "../../hooks/usePortalPopover";
import type { TeamWorkbenchSnapshot } from "./types";

function fmtTokens(n?: number): string {
  if (!n) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function fmtUsd(usd?: number): string {
  if (!usd || usd <= 0) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(3)}`;
}

/**
 * Compact Token & Cost pill in TeamReplayHeader with click-to-open per-member cost breakdown.
 */
export const TeamCostPopover: React.FC<{ snapshot: TeamWorkbenchSnapshot | null }> = ({ snapshot }) => {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const portalPos = usePortalPopover({
    open,
    anchorRef: triggerRef,
    preferredDirection: "down",
    align: "right",
    width: 320,
    estimatedHeight: 280,
    offset: 6,
  });

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        (!popoverRef.current || !popoverRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!snapshot) return null;

  const totalTokens = snapshot.stats.totalTokens ?? 0;
  const totalCostUsd = snapshot.stats.totalCostUsd ?? 0;

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2 py-1 font-mono text-[11px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer tabular-nums"
        title="查看各成员 Token 与估算费用明细"
      >
        <Coins className="h-3 w-3 text-amber-500" />
        <span>{fmtTokens(totalTokens)}</span>
        <span className="text-[var(--dc-border-strong)]">·</span>
        <span>{fmtUsd(totalCostUsd)}</span>
      </button>

      {open &&
        portalPos &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            style={portalPos.style}
            className="overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-3 shadow-[var(--dc-shadow-popover)]"
          >
            <div className="flex items-center justify-between border-b border-[var(--dc-border)] pb-2">
              <span className="text-[12px] font-semibold text-[var(--dc-text)]">团队 Token 与费用明细</span>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded p-0.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="mt-2 max-h-60 space-y-1.5 overflow-y-auto text-[11.5px]">
              {snapshot.team.members.length === 0 ? (
                <div className="py-3 text-center text-[var(--dc-muted)]">暂无成员用量记录</div>
              ) : (
                snapshot.team.members.map((m) => (
                  <div
                    key={m.agentId}
                    className="flex items-center justify-between gap-2 rounded-lg bg-[var(--dc-surface-2)] px-2 py-1.5"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[var(--dc-text)]">{m.name}</div>
                      <div className="truncate font-mono text-[10px] text-[var(--dc-muted)]">
                        {m.model || "默认模型"}
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-mono tabular-nums">
                      <div className="text-[var(--dc-text-2)]">{fmtTokens(m.tokens)}</div>
                      <div className="text-[10px] text-[var(--dc-muted)]">{fmtUsd(m.costUsd)}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
            <div className="mt-2 flex items-center justify-between border-t border-[var(--dc-border)] pt-2 font-mono text-[11.5px] font-semibold text-[var(--dc-text)] tabular-nums">
              <span>合计</span>
              <span>
                {fmtTokens(totalTokens)} · {fmtUsd(totalCostUsd)}
              </span>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};
