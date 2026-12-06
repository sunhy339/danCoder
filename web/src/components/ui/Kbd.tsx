import React from "react";
import { cn } from "../../lib/cn";

export const Kbd: React.FC<React.HTMLAttributes<HTMLElement>> = ({ className, children, ...rest }) => (
  <kbd
    {...rest}
    className={cn(
      "inline-flex min-w-[18px] items-center justify-center rounded border border-[var(--dc-border-strong)] bg-[var(--dc-surface-2)] px-1 py-0.5 font-mono text-[10px] font-medium leading-none text-[var(--dc-muted)]",
      className,
    )}
  >
    {children}
  </kbd>
);
