import React from "react";
import { cn } from "../../lib/cn";

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  "aria-label"?: string;
  className?: string;
}

export const Switch: React.FC<SwitchProps> = ({
  checked,
  onChange,
  disabled = false,
  id,
  "aria-label": ariaLabel,
  className,
}) => (
  <button
    id={id}
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={cn(
      "relative inline-flex h-[22px] w-10 shrink-0 items-center rounded-full border border-transparent transition-colors cursor-pointer outline-none",
      "focus-visible:ring-2 focus-visible:ring-[var(--dc-brand-border)] focus-visible:ring-offset-1",
      checked ? "bg-[var(--dc-accent)]" : "bg-[var(--dc-border-strong)]",
      disabled && "opacity-50 cursor-not-allowed",
      className,
    )}
  >
    <span
      aria-hidden="true"
      className={cn(
        "inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform duration-150",
        checked ? "translate-x-[19px]" : "translate-x-[2px]",
      )}
    />
  </button>
);
