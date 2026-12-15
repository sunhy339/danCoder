import React, { useState } from "react";
import { Coins, X } from "lucide-react";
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
  if (!snapshot) return null;

  const totalTokens = snapshot.stats.totalTokens ?? 0;
  const totalCostUsd = snapshot.stats.totalCostUsd ?? 0;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 font-mono text-[11px] text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900 cursor-pointer tabular-nums"
        title="查看各成员 Token 与估算费用明细"
      >
        <Coins className="h-3 w-3 text-amber-500" />
        <span>{fmtTokens(totalTokens)}</span>
        <span className="text-zinc-300">·</span>
        <span>{fmtUsd(totalCostUsd)}</span>
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-1.5 w-80 rounded-xl border border-zinc-200 bg-white p-3 shadow-xl">
          <div className="flex items-center justify-between border-b border-zinc-100 pb-2">
            <span className="text-[12px] font-semibold text-zinc-800">团队 Token 与费用明细</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="mt-2 max-h-60 space-y-1.5 overflow-y-auto text-[11.5px]">
            {snapshot.team.members.length === 0 ? (
              <div className="py-3 text-center text-zinc-400">暂无成员用量记录</div>
            ) : (
              snapshot.team.members.map((m) => (
                <div
                  key={m.agentId}
                  className="flex items-center justify-between gap-2 rounded-lg bg-zinc-50/70 px-2 py-1.5"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium text-zinc-800">{m.name}</div>
                    <div className="truncate font-mono text-[10px] text-zinc-400">
                      {m.model || "默认模型"}
                    </div>
                  </div>
                  <div className="shrink-0 text-right font-mono tabular-nums">
                    <div className="text-zinc-700">{fmtTokens(m.tokens)}</div>
                    <div className="text-[10px] text-zinc-400">{fmtUsd(m.costUsd)}</div>
                  </div>
                </div>
              ))
            )}
          </div>
          <div className="mt-2 flex items-center justify-between border-t border-zinc-100 pt-2 font-mono text-[11.5px] font-semibold text-zinc-900 tabular-nums">
            <span>合计</span>
            <span>
              {fmtTokens(totalTokens)} · {fmtUsd(totalCostUsd)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
