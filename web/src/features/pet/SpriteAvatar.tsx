import React from "react";
import type { PetMood } from "./types";

export const SpriteAvatar: React.FC<{ mood: PetMood; blinking: boolean; dragOver: boolean }> = ({
  mood,
  blinking,
  dragOver,
}) => {
  const glowColor = dragOver
    ? "#10b981"
    : mood === "thinking"
      ? "#6366f1"
      : mood === "busy"
        ? "#0ea5e9"
        : mood === "alert"
          ? "#f59e0b"
          : mood === "happy"
            ? "#22c55e"
            : "#3b82f6";

  return (
    <svg
      viewBox="0 0 100 100"
      className={`h-[82px] w-[82px] select-none drop-shadow-[0_8px_16px_rgba(15,23,42,0.22)] transition-transform duration-200 ${
        mood === "alert" ? "animate-bounce" : mood === "thinking" ? "scale-105" : "hover:scale-105"
      }`}
    >
      <defs>
        <linearGradient id="petBodyGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="65%" stopColor="#f1f5f9" />
          <stop offset="100%" stopColor="#e2e8f0" />
        </linearGradient>
        <linearGradient id="petVisorGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#1e293b" />
          <stop offset="100%" stopColor="#0f172a" />
        </linearGradient>
      </defs>

      <circle cx="50" cy="54" r="38" fill={glowColor} opacity={dragOver ? 0.28 : 0.14} />

      <line x1="50" y1="18" x2="50" y2="10" stroke="#94a3b8" strokeWidth="3" strokeLinecap="round" />
      <circle cx="50" cy="8" r="4.5" fill={glowColor} />

      <rect x="13" y="42" width="8" height="18" rx="4" fill="#cbd5e1" />
      <rect x="79" y="42" width="8" height="18" rx="4" fill="#cbd5e1" />

      <rect
        x="18"
        y="18"
        width="64"
        height="64"
        rx="26"
        fill="url(#petBodyGrad)"
        stroke={dragOver ? "#10b981" : "#cbd5e1"}
        strokeWidth={dragOver ? "3" : "1.8"}
      />

      <rect x="26" y="32" width="48" height="32" rx="14" fill="url(#petVisorGrad)" />

      {mood === "happy" ? (
        <>
          <path d="M35 48 Q40 42 45 48" stroke="#34d399" strokeWidth="3.2" fill="none" strokeLinecap="round" />
          <path d="M55 48 Q60 42 65 48" stroke="#34d399" strokeWidth="3.2" fill="none" strokeLinecap="round" />
        </>
      ) : mood === "thinking" ? (
        <>
          <circle cx="40" cy="47" r="4.2" fill="#818cf8" />
          <circle cx="60" cy="47" r="4.2" fill="#38bdf8" />
          <circle cx="41.5" cy="45.5" r="1.4" fill="#ffffff" />
          <circle cx="61.5" cy="45.5" r="1.4" fill="#ffffff" />
        </>
      ) : blinking ? (
        <>
          <line x1="35" y1="47" x2="45" y2="47" stroke="#60a5fa" strokeWidth="3" strokeLinecap="round" />
          <line x1="55" y1="47" x2="65" y2="47" stroke="#60a5fa" strokeWidth="3" strokeLinecap="round" />
        </>
      ) : (
        <>
          <ellipse cx="40" cy="47" rx="4.2" ry="5.2" fill="#60a5fa" />
          <ellipse cx="60" cy="47" rx="4.2" ry="5.2" fill="#60a5fa" />
          <circle cx="41.5" cy="45" r="1.5" fill="#ffffff" />
          <circle cx="61.5" cy="45" r="1.5" fill="#ffffff" />
        </>
      )}

      <circle cx="32" cy="54" r="2.3" fill="#f472b6" opacity="0.45" />
      <circle cx="68" cy="54" r="2.3" fill="#f472b6" opacity="0.45" />

      {mood === "alert" ? (
        <circle cx="50" cy="56" r="2.8" fill="#fbbf24" />
      ) : (
        <path d="M45 55 Q50 59 55 55" stroke="#93c5fd" strokeWidth="2.2" fill="none" strokeLinecap="round" />
      )}

      <ellipse cx="38" cy="86" rx="7" ry="3.5" fill="#cbd5e1" />
      <ellipse cx="62" cy="86" rx="7" ry="3.5" fill="#cbd5e1" />
    </svg>
  );
};
