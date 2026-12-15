import React from "react";
import type { AgentTeamColor, TeamMemberSnapshot } from "./types";

interface RobotPalette {
  suit: string;
  accent: string;
  visor: string;
  badge: string;
}

const PALETTES: Record<AgentTeamColor, RobotPalette> = {
  orange: { suit: "#EA6A2B", accent: "#FDBA74", visor: "#1E293B", badge: "#F59E0B" },
  yellow: { suit: "#D99B26", accent: "#FDE68A", visor: "#1E293B", badge: "#F59E0B" },
  red: { suit: "#D9465A", accent: "#FDA4AF", visor: "#1E293B", badge: "#FB7185" },
  purple: { suit: "#6D3B8E", accent: "#D8B4FE", visor: "#1E1B4B", badge: "#A855F7" },
  blue: { suit: "#2563EB", accent: "#93C5FD", visor: "#0F172A", badge: "#38BDF8" },
  green: { suit: "#16A34A", accent: "#86EFAC", visor: "#0F172A", badge: "#34D399" },
  cyan: { suit: "#0891B2", accent: "#67E8F9", visor: "#0F172A", badge: "#22D3EE" },
  pink: { suit: "#DB2777", accent: "#F9A8D4", visor: "#1E1B4B", badge: "#F472B6" },
};

export interface AgentRobotAvatarProps {
  member: Pick<TeamMemberSnapshot, "name" | "role" | "color" | "avatarSeed" | "activity">;
  size?: "sm" | "md" | "lg";
  isLead?: boolean;
}

/**
 * Custom illustrated multi-role SVG robot character (inspired by cc-haha's distinct agent figurines):
 * - `sm`: compact head/bust badge for stacked chat pills
 * - `md`: medium figurine for member cards & profile header
 * - `lg`: full-body standing robot figurine for Formation Tree nodes
 */
export const AgentRobotAvatar: React.FC<AgentRobotAvatarProps> = ({
  member,
  size = "sm",
  isLead = false,
}) => {
  const palette = isLead
    ? PALETTES.orange
    : (PALETTES[member.color] ?? PALETTES.blue);
  const variant = (member.avatarSeed ?? 0) % 4;
  const isActive = member.activity === "active";

  if (size === "lg") {
    return (
      <div
        title={`${member.name} (${member.role})`}
        className="relative inline-flex h-16 w-14 shrink-0 items-center justify-center select-none"
      >
        <svg viewBox="0 0 64 76" className="h-full w-full drop-shadow-xs">
          {/* Ground shadow */}
          <ellipse cx="32" cy="72" rx="16" ry="3.2" fill="#0F172A" opacity="0.12" />

          {/* Legs */}
          <rect x="22" y="54" width="7" height="15" rx="3.5" fill="#CBD5E1" stroke="#475569" strokeWidth="1.4" />
          <rect x="35" y="54" width="7" height="15" rx="3.5" fill="#CBD5E1" stroke="#475569" strokeWidth="1.4" />
          <rect x="20" y="65" width="10" height="5" rx="2.5" fill="#334155" />
          <rect x="34" y="65" width="10" height="5" rx="2.5" fill="#334155" />

          {/* Torso */}
          <rect x="18" y="32" width="28" height="24" rx="7" fill={palette.suit} stroke="#1E293B" strokeWidth="1.5" />
          <rect x="23" y="37" width="18" height="11" rx="3" fill="#FFFFFF" opacity="0.92" />
          <circle cx="28" cy="42.5" r="2.2" fill={palette.badge} />
          <rect x="32.5" y="40.5" width="6" height="4" rx="1.2" fill="#94A3B8" />

          {/* Arms */}
          <rect x="10" y="34" width="7" height="16" rx="3.5" fill="#E2E8F0" stroke="#475569" strokeWidth="1.3" />
          <rect x="47" y="34" width="7" height="16" rx="3.5" fill="#E2E8F0" stroke="#475569" strokeWidth="1.3" />

          {/* Accessory per role/variant */}
          {isLead ? (
            /* Lead tablet/radio in right hand */
            <rect x="48" y="25" width="9" height="13" rx="2" fill="#1E293B" stroke="#FDBA74" strokeWidth="1.2" />
          ) : variant === 0 ? (
            /* Magnifier / scout prop */
            <g>
              <circle cx="52" cy="30" r="4.5" fill="#E0F2FE" stroke="#0284C7" strokeWidth="1.6" />
              <line x1="49" y1="33.5" x2="46" y2="38" stroke="#0284C7" strokeWidth="1.8" strokeLinecap="round" />
            </g>
          ) : variant === 1 ? (
            /* Shield prop */
            <path d="M48 33 L57 33 L57 42 Q52.5 47 48 42 Z" fill={palette.accent} stroke="#1E293B" strokeWidth="1.2" />
          ) : (
            /* Clipboard / briefcase */
            <rect x="48" y="37" width="10" height="11" rx="2" fill="#FEF3C7" stroke="#92400E" strokeWidth="1.2" />
          )}

          {/* Antenna / Cap */}
          {isLead ? (
            <path d="M19 14 Q32 4 45 14 Z" fill={palette.suit} stroke="#1E293B" strokeWidth="1.4" />
          ) : (
            <g>
              <line x1="32" y1="12" x2="32" y2="5" stroke="#475569" strokeWidth="1.8" strokeLinecap="round" />
              <circle cx="32" cy="4.5" r="2.6" fill={palette.badge} stroke="#1E293B" strokeWidth="1" />
            </g>
          )}

          {/* Head */}
          <rect x="17" y="11" width="30" height="20" rx="7" fill="#F8FAFC" stroke="#1E293B" strokeWidth="1.5" />
          {/* Visor */}
          <rect x="21" y="15" width="22" height="11" rx="4" fill={palette.visor} />
          {/* Eyes */}
          <circle cx="27.5" cy="20.5" r="2.3" fill={palette.accent} />
          <circle cx="36.5" cy="20.5" r="2.3" fill={palette.accent} />
          <circle cx="28.2" cy="19.8" r="0.8" fill="#FFFFFF" />
          <circle cx="37.2" cy="19.8" r="0.8" fill="#FFFFFF" />
        </svg>

        {isActive && (
          <span className="absolute right-0.5 bottom-1 h-2.5 w-2.5 rounded-full bg-emerald-400 ring-2 ring-white animate-pulse" />
        )}
      </div>
    );
  }

  const dims = size === "sm" ? "h-6 w-6" : "h-9 w-9";
  return (
    <span
      title={`${member.name} (${member.role})`}
      className={`relative inline-flex shrink-0 items-center justify-center rounded-full bg-zinc-50 ring-2 ring-white shadow-xs select-none ${dims}`}
    >
      <svg viewBox="0 0 36 36" className="h-full w-full">
        <circle cx="18" cy="18" r="17" fill={palette.accent} opacity="0.28" />
        {/* Shoulders */}
        <path d="M8 33 Q18 25 28 33 Z" fill={palette.suit} />
        {/* Antenna */}
        <line x1="18" y1="9" x2="18" y2="4.5" stroke="#475569" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="18" cy="4" r="2" fill={palette.suit} />
        {/* Head */}
        <rect x="8.5" y="9" width="19" height="15" rx="5.5" fill="#FFFFFF" stroke="#1E293B" strokeWidth="1.4" />
        {/* Visor */}
        <rect x="11" y="12.5" width="14" height="7.8" rx="3" fill={palette.visor} />
        {/* Glowing eyes */}
        <circle cx="15" cy="16.4" r="1.7" fill={palette.accent} />
        <circle cx="21" cy="16.4" r="1.7" fill={palette.accent} />
      </svg>
      {isActive && (
        <span className="absolute -right-0.5 -bottom-0.5 h-2 w-2 rounded-full bg-emerald-400 ring-2 ring-white animate-pulse" />
      )}
    </span>
  );
};
