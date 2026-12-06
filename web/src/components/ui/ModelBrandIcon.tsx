import React from "react";
import { cn } from "../../lib/cn";

export interface ModelBrandIconProps {
  modelOrFamily?: string;
  className?: string;
}

function normalizeFamily(raw?: string): "claude" | "openai" | "gemini" | "deepseek" | "qwen" | "generic" {
  const s = (raw || "").toLowerCase();
  if (s.includes("claude") || s.includes("anthropic")) return "claude";
  if (s.includes("gpt") || s.includes("openai") || s.startsWith("o1") || s.startsWith("o3") || s.startsWith("o4")) {
    return "openai";
  }
  if (s.includes("gemini")) return "gemini";
  if (s.includes("deepseek")) return "deepseek";
  if (s.includes("qwen")) return "qwen";
  return "generic";
}

export const ModelBrandIcon: React.FC<ModelBrandIconProps> = ({ modelOrFamily, className }) => {
  const family = normalizeFamily(modelOrFamily);
  const base = cn("h-3.5 w-3.5 shrink-0", className);

  if (family === "claude") {
    return (
      <svg viewBox="0 0 16 16" fill="none" className={base} aria-hidden="true">
        <path
          d="M8 1.5v13M1.5 8h13M3.4 3.4l9.2 9.2M12.6 3.4l-9.2 9.2"
          stroke="#d97757"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (family === "gemini") {
    return (
      <svg viewBox="0 0 16 16" fill="none" className={base} aria-hidden="true">
        <path
          d="M8 1.5C8.5 5.4 10.6 7.5 14.5 8c-3.9.5-6 2.6-6.5 6.5-.5-3.9-2.6-6-6.5-6.5 3.9-.5 6-2.6 6.5-6.5Z"
          fill="#4285f4"
        />
      </svg>
    );
  }
  if (family === "openai") {
    return (
      <svg viewBox="0 0 16 16" fill="none" className={base} aria-hidden="true">
        <circle cx="8" cy="8" r="5.5" stroke="#10a37f" strokeWidth="1.6" />
        <circle cx="8" cy="8" r="2" fill="#10a37f" />
      </svg>
    );
  }
  if (family === "deepseek") {
    return (
      <svg viewBox="0 0 16 16" fill="none" className={base} aria-hidden="true">
        <path
          d="M2.5 9.5c1.2-3.3 4.4-5.5 8.5-5.5 1.1 0 2 .3 2.5.8-.6 3.6-3.3 6.7-7.4 7.2-1.8.2-3-.8-3.6-2.5Z"
          fill="#4d6bfe"
        />
      </svg>
    );
  }
  if (family === "qwen") {
    return (
      <svg viewBox="0 0 16 16" fill="none" className={base} aria-hidden="true">
        <polygon
          points="8,1.8 13.5,5 13.5,11 8,14.2 2.5,11 2.5,5"
          stroke="#6366f1"
          strokeWidth="1.5"
          fill="none"
        />
        <circle cx="8" cy="8" r="1.8" fill="#6366f1" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" fill="none" className={base} aria-hidden="true">
      <rect x="3" y="3" width="10" height="10" rx="2.5" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="8" cy="8" r="1.5" fill="currentColor" />
    </svg>
  );
};
