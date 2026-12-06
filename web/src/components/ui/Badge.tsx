import React from "react";
import { cn } from "../../lib/cn";

export type SemanticTone = "neutral" | "brand" | "success" | "warning" | "danger" | "info";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: SemanticTone;
  variant?: "soft" | "outline";
  size?: "xs" | "sm" | "md";
  bordered?: boolean;
  pill?: boolean;
  mono?: boolean;
  tabularNums?: boolean;
  icon?: React.ReactNode;
}

const SOFT_TONE_CLASSES: Record<SemanticTone, string> = {
  neutral: "bg-[var(--dc-surface-2)] text-[var(--dc-text-2)]",
  brand: "bg-[var(--dc-brand-soft)] text-[var(--dc-brand-ink)]",
  success: "bg-[var(--dc-ok-soft)] text-[var(--dc-ok-ink)]",
  warning: "bg-[var(--dc-wn-soft)] text-[var(--dc-wn-ink)]",
  danger: "bg-[var(--dc-er-soft)] text-[var(--dc-er-ink)]",
  info: "bg-[var(--dc-info-soft)] text-[var(--dc-info-ink)]",
};

const SOFT_BORDER_CLASSES: Record<SemanticTone, string> = {
  neutral: "border border-[var(--dc-border)]",
  brand: "border border-[var(--dc-brand-border)]",
  success: "border border-[var(--dc-ok-border)]",
  warning: "border border-[var(--dc-wn-border)]",
  danger: "border border-[var(--dc-er-border)]",
  info: "border border-[var(--dc-info-border)]",
};

const OUTLINE_TONE_CLASSES: Record<SemanticTone, string> = {
  neutral: "border border-[var(--dc-border-strong)] text-[var(--dc-text-2)]",
  brand: "border border-[var(--dc-brand-border)] text-[var(--dc-brand-ink)]",
  success: "border border-[var(--dc-ok-border)] text-[var(--dc-ok-ink)]",
  warning: "border border-[var(--dc-wn-border)] text-[var(--dc-wn-ink)]",
  danger: "border border-[var(--dc-er-border)] text-[var(--dc-er-ink)]",
  info: "border border-[var(--dc-info-border)] text-[var(--dc-info-ink)]",
};

const SIZE_CLASSES = {
  xs: "px-1.5 py-0.5 text-[10.5px] gap-1",
  sm: "px-2 py-0.5 text-[11.5px] gap-1",
  md: "px-2.5 py-1 text-[12px] gap-1.5",
} as const;

export const Badge: React.FC<BadgeProps> = ({
  tone = "neutral",
  variant = "soft",
  size = "xs",
  bordered = true,
  pill = false,
  mono = false,
  tabularNums = false,
  icon,
  className,
  children,
  ...rest
}) => {
  const isNumeric = tabularNums || typeof children === "number";
  return (
    <span
      {...rest}
      className={cn(
        "inline-flex shrink-0 items-center font-medium leading-none whitespace-nowrap",
        pill ? "rounded-full" : "rounded-md",
        SIZE_CLASSES[size],
        variant === "outline" ? OUTLINE_TONE_CLASSES[tone] : SOFT_TONE_CLASSES[tone],
        variant === "soft" && bordered && SOFT_BORDER_CLASSES[tone],
        mono && "font-mono",
        isNumeric && "tabular-nums",
        className,
      )}
    >
      {icon && <span className="inline-flex shrink-0 items-center">{icon}</span>}
      <span>{children}</span>
    </span>
  );
};

const DOT_TONE_CLASSES: Record<SemanticTone, string> = {
  neutral: "bg-[var(--dc-subtle)]",
  brand: "bg-[var(--dc-brand)]",
  success: "bg-[var(--dc-ok)]",
  warning: "bg-[var(--dc-wn)]",
  danger: "bg-[var(--dc-er)]",
  info: "bg-[var(--dc-info)]",
};

export interface StatusDotProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: SemanticTone;
  pulse?: boolean;
  size?: "sm" | "md";
}

export const StatusDot: React.FC<StatusDotProps> = ({
  tone = "neutral",
  pulse = false,
  size = "sm",
  className,
  ...rest
}) => (
  <span
    aria-hidden="true"
    {...rest}
    className={cn(
      "inline-block shrink-0 rounded-full",
      size === "sm" ? "h-1.5 w-1.5" : "h-2 w-2",
      DOT_TONE_CLASSES[tone],
      pulse && "dc-pulse-dot",
      className,
    )}
  />
);
