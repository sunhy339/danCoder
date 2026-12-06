import React from "react";
import { cn } from "../../lib/cn";

export interface CardProps extends React.HTMLAttributes<HTMLElement> {
  as?: "div" | "section" | "article";
  surface?: "base" | "subtle" | "none";
  border?: "solid" | "dashed" | "none";
  padding?: "none" | "sm" | "md" | "lg";
  shadow?: "none" | "card" | "composer";
  interactive?: boolean;
}

const SURFACE_CLASSES = {
  base: "bg-[var(--dc-surface)]",
  subtle: "bg-[var(--dc-surface-2)]",
  none: "",
} as const;

const BORDER_CLASSES = {
  solid: "border border-[var(--dc-border)]",
  dashed: "border border-dashed border-[var(--dc-border-strong)]",
  none: "",
} as const;

const PADDING_CLASSES = {
  none: "",
  sm: "p-3",
  md: "p-4",
  lg: "p-5",
} as const;

const SHADOW_CLASSES = {
  none: "",
  card: "shadow-[var(--dc-shadow-card)]",
  composer: "shadow-[var(--dc-shadow-composer)]",
} as const;

export const Card: React.FC<CardProps> = ({
  as: Tag = "div",
  surface = "base",
  border = "solid",
  padding = "md",
  shadow = "card",
  interactive = false,
  className,
  children,
  ...rest
}) => (
  <Tag
    {...rest}
    className={cn(
      "rounded-xl",
      SURFACE_CLASSES[surface],
      BORDER_CLASSES[border],
      PADDING_CLASSES[padding],
      SHADOW_CLASSES[shadow],
      interactive &&
        "cursor-pointer transition-[background-color,border-color,box-shadow] duration-150 hover:border-[var(--dc-border-strong)] hover:bg-[var(--dc-hover)]",
      className,
    )}
  >
    {children}
  </Tag>
);
