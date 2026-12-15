import React, { useLayoutEffect, useState } from "react";
import type { AgentTeamColor, TeamWorkbenchSnapshot } from "./types";

const COLOR_HEX: Record<AgentTeamColor, string> = {
  blue: "#3B82F6",
  purple: "#8B5CF6",
  green: "#10B981",
  orange: "#F59E0B",
  pink: "#F43F5E",
  cyan: "#06B6D4",
  yellow: "#EAB308",
  red: "#EF4444",
};

interface MeasuredEdge {
  id: string;
  d: string;
  kind: "tree" | "tree-active" | "dep-unmet" | "dep-met" | "executing" | "peer-msg";
  strokeOverride?: string;
  animatedDot?: boolean;
  endPoint?: { x: number; y: number; unlocked?: boolean };
}

export interface TeamCanvasEdgesOverlayProps {
  containerRef: React.RefObject<HTMLDivElement | null>;
  snapshot: TeamWorkbenchSnapshot;
}

/**
 * Live SVG topology & animation overlay measuring actual DOM node bounds:
 * - Orthogonal dashed tree edges from Team Lead to each member (with flying message dot when active)
 * - Bezier dependency edges between tasks (`blocks`) styled as unmet (solid gray) vs satisfied (dashed + unlocked green dot)
 * - Flowing blue dashed edges from active members to their `in_progress` tasks
 */
export const TeamCanvasEdgesOverlay: React.FC<TeamCanvasEdgesOverlayProps> = ({
  containerRef,
  snapshot,
}) => {
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [edges, setEdges] = useState<MeasuredEdge[]>([]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const compute = () => {
      const cRect = container.getBoundingClientRect();
      const scrollLeft = container.scrollLeft;
      const scrollTop = container.scrollTop;
      const w = Math.max(container.scrollWidth, Math.ceil(cRect.width));
      const h = Math.max(container.scrollHeight, Math.ceil(cRect.height));
      setSize({ w, h });

      const rectOf = (selector: string) => {
        const el = container.querySelector<HTMLElement>(selector);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          left: r.left - cRect.left + scrollLeft,
          right: r.right - cRect.left + scrollLeft,
          top: r.top - cRect.top + scrollTop,
          bottom: r.bottom - cRect.top + scrollTop,
          cx: r.left - cRect.left + scrollLeft + r.width / 2,
          cy: r.top - cRect.top + scrollTop + r.height / 2,
        };
      };

      const next: MeasuredEdge[] = [];

      // 1. Lead -> Members orthogonal tree edges
      const leadBox = rectOf('[data-team-node="lead"]');
      if (leadBox) {
        const recentActivePeers = new Set(
          snapshot.messages.slice(-4).flatMap((m) => [m.from, m.to]),
        );
        for (const m of snapshot.team.members) {
          const mBox = rectOf(`[data-team-member="${CSS.escape(m.agentId)}"]`);
          if (!mBox) continue;
          const midY = leadBox.bottom + Math.max(14, (mBox.top - leadBox.bottom) * 0.5);
          const d = `M ${leadBox.cx} ${leadBox.bottom} L ${leadBox.cx} ${midY} L ${mBox.cx} ${midY} L ${mBox.cx} ${mBox.top}`;
          const isFlying =
            m.activity === "active" ||
            m.status === "running" ||
            (snapshot.stats.isRunning &&
              (recentActivePeers.has(m.name) || recentActivePeers.has(m.agentId)));
          next.push({
            id: `tree-${m.agentId}`,
            d,
            kind: isFlying ? "tree-active" : "tree",
            animatedDot: isFlying,
          });
        }
      }

      // 2. Task -> Downstream Task dependency Bezier curves (colored by upstream owner when satisfied)
      const taskById = new Map(snapshot.tasks.map((t) => [t.id, t]));
      const memberByKey = new Map(
        snapshot.team.members.flatMap((m) => [
          [m.agentId, m] as const,
          [m.name, m] as const,
        ]),
      );
      for (const src of snapshot.tasks) {
        if (!src.blocks || src.blocks.length === 0) continue;
        const sBox = rectOf(`[data-team-task="${CSS.escape(src.id)}"]`);
        if (!sBox) continue;
        const srcOwner = src.owner ? memberByKey.get(src.owner) : undefined;
        for (const targetId of src.blocks) {
          const dst = taskById.get(targetId);
          const dBox = rectOf(`[data-team-task="${CSS.escape(targetId)}"]`);
          if (!dst || !dBox) continue;
          const dx = Math.max(28, Math.abs(dBox.left - sBox.right) * 0.5);
          const d = `M ${sBox.right} ${sBox.cy} C ${sBox.right + dx} ${sBox.cy}, ${dBox.left - dx} ${dBox.cy}, ${dBox.left} ${dBox.cy}`;
          const met = src.status === "completed";
          const unlocked = met && dst.status === "pending" && dst.blockedBy.length === 0;
          next.push({
            id: `dep-${src.id}-${targetId}`,
            d,
            kind: met ? "dep-met" : "dep-unmet",
            strokeOverride: met && srcOwner ? COLOR_HEX[srcOwner.color] : undefined,
            endPoint: { x: dBox.left, y: dBox.cy, unlocked },
          });
        }
      }

      // 3. Peer-to-Peer Teammate Message Arcs (Agent A -> Agent B direct collaboration)
      const peerPairsSeen = new Set<string>();
      const recentMessages = snapshot.messages.slice(-12);
      for (let i = recentMessages.length - 1; i >= 0; i -= 1) {
        const msg = recentMessages[i]!;
        if (msg.to === "*" || msg.from === "team-lead" || msg.from === "coordinator") continue;
        if (msg.to === "team-lead" || msg.to === "coordinator") continue;
        const fromM = memberByKey.get(msg.from);
        const toM = memberByKey.get(msg.to);
        if (!fromM || !toM || fromM.agentId === toM.agentId) continue;
        const pairKey = `${fromM.agentId}->${toM.agentId}`;
        if (peerPairsSeen.has(pairKey)) continue;
        peerPairsSeen.add(pairKey);
        const aBox = rectOf(`[data-team-member="${CSS.escape(fromM.agentId)}"]`);
        const bBox = rectOf(`[data-team-member="${CSS.escape(toM.agentId)}"]`);
        if (!aBox || !bBox) continue;
        const midX = (aBox.cx + bBox.cx) / 2;
        const archY = Math.min(aBox.top, bBox.top) - 24;
        const d = `M ${aBox.cx} ${aBox.top + 6} Q ${midX} ${archY}, ${bBox.cx} ${bBox.top + 6}`;
        next.push({
          id: `peer-${pairKey}`,
          d,
          kind: "peer-msg",
          strokeOverride: COLOR_HEX[fromM.color] ?? "#8B5CF6",
          animatedDot: snapshot.stats.isRunning && i >= recentMessages.length - 3,
        });
      }

      // 3. Active Member -> In-progress Task flowing blue dashed link (only when member is actually running)
      for (const t of snapshot.tasks) {
        if (t.status !== "in_progress" || !t.owner) continue;
        const owner = snapshot.team.members.find(
          (m) => m.name === t.owner || m.agentId === t.owner,
        );
        if (!owner || (owner.activity !== "active" && owner.status !== "running")) continue;
        const mBox = rectOf(`[data-team-member="${CSS.escape(owner.agentId)}"]`);
        const tBox = rectOf(`[data-team-task="${CSS.escape(t.id)}"]`);
        if (!mBox || !tBox) continue;
        const cy1 = mBox.bottom + Math.min(48, Math.max(20, (tBox.top - mBox.bottom) * 0.45));
        const d = `M ${mBox.cx} ${mBox.bottom} C ${mBox.cx} ${cy1}, ${tBox.cx} ${cy1}, ${tBox.cx} ${tBox.top}`;
        next.push({
          id: `exec-${owner.agentId}-${t.id}`,
          d,
          kind: "executing",
          animatedDot: true,
        });
      }

      setEdges(next);
    };

    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(container);
    const raf = window.requestAnimationFrame(compute);
    return () => {
      ro.disconnect();
      window.cancelAnimationFrame(raf);
    };
  }, [containerRef, snapshot]);

  if (size.w === 0 || size.h === 0) return null;

  return (
    <svg
      width={size.w}
      height={size.h}
      className="pointer-events-none absolute top-0 left-0 z-0 overflow-visible"
      aria-hidden="true"
    >
      {edges.map((e) => {
        const stroke =
          e.strokeOverride ??
          (e.kind === "executing" || e.kind === "tree-active"
            ? "#3B82F6"
            : e.kind === "peer-msg"
              ? "#8B5CF6"
              : e.kind === "dep-met"
                ? "#64748B"
                : "#CBD5E1");
        const dash =
          e.kind === "dep-unmet"
            ? undefined
            : e.kind === "executing"
              ? "6 4"
              : e.kind === "peer-msg"
                ? "3 3"
                : "4 4";
        return (
          <g key={e.id}>
            <path
              d={e.d}
              fill="none"
              stroke={stroke}
              strokeWidth={e.kind === "executing" ? 1.8 : 1.4}
              strokeDasharray={dash}
              opacity={e.kind === "tree" ? 0.75 : 0.9}
            />
            {e.animatedDot && (
              <circle r="3.2" fill="#FFFFFF" stroke="#2563EB" strokeWidth="1.8">
                <animateMotion dur="2.2s" repeatCount="indefinite" path={e.d} />
              </circle>
            )}
            {e.endPoint?.unlocked && (
              <circle cx={e.endPoint.x} cy={e.endPoint.y} r="4" fill="#10B981" stroke="#FFFFFF" strokeWidth="1.5" />
            )}
          </g>
        );
      })}
    </svg>
  );
};
