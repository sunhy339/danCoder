import * as React from "react";
import { cn } from "../../lib/cn";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "xs" | "sm" | "md" | "icon";
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "secondary", size = "sm", type = "button", ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={cn(
        "inline-flex items-center justify-center gap-1.5 font-medium cursor-pointer select-none disabled:pointer-events-none disabled:opacity-45",
        variant === "primary" && "bg-zinc-900 text-white hover:bg-zinc-800 shadow-[var(--dc-shadow-sm)]",
        variant === "secondary" &&
          "border border-[var(--dc-border)] bg-white text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900",
        variant === "ghost" && "text-zinc-500 hover:bg-[var(--dc-hover)] hover:text-zinc-900",
        variant === "danger" &&
          "border border-rose-200/80 bg-rose-50/70 text-rose-700 hover:bg-rose-50",
        size === "xs" && "h-7 rounded-lg px-2.5 text-[11.5px]",
        size === "sm" && "h-8 rounded-xl px-3 text-[12.5px]",
        size === "md" && "h-9 rounded-xl px-4 text-[13px]",
        size === "icon" && "h-7 w-7 rounded-lg p-0",
        className,
      )}
      {...props}
    />
  ),
);
Button.displayName = "Button";
