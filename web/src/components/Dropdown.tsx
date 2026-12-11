import React, { useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { cn } from "../lib/cn";

export interface DropdownOption {
  value: string;
  label: string;
  description?: string;
  dotClass?: string;
}

interface DropdownProps {
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  direction?: "up" | "down";
  align?: "left" | "right";
  searchable?: boolean;
  pill?: boolean;
  ghost?: boolean;
  maxWidthClass?: string;
  triggerClassName?: string;
  menuClassName?: string;
  placeholder?: string;
  disabled?: boolean;
  triggerPrefix?: React.ReactNode;
}

/**
 * Radix-powered popover dropdown with automatic Portal, viewport collision flipping,
 * Escape/outside-click dismissal, and smooth macOS-grade entry/exit motion.
 */
export const Dropdown: React.FC<DropdownProps> = ({
  value,
  options,
  onChange,
  direction = "down",
  align = "left",
  searchable = false,
  pill = false,
  ghost = false,
  maxWidthClass = "max-w-[200px]",
  triggerClassName,
  menuClassName,
  placeholder,
  disabled = false,
  triggerPrefix,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const active = options.find((o) => o.value === value) ?? { value, label: value || placeholder || "" };
  const isPlaceholder = !options.some((o) => o.value === value) && !value && Boolean(placeholder);
  const filtered = options.filter(
    (o) =>
      !query.trim() ||
      o.label.toLowerCase().includes(query.toLowerCase()) ||
      o.value.toLowerCase().includes(query.toLowerCase()),
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className={cn(
            "inline-flex items-center gap-1.5 text-[12px] font-medium cursor-pointer outline-none disabled:opacity-50 disabled:cursor-not-allowed",
            ghost
              ? "rounded-full px-2 py-1 text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
              : pill
                ? "rounded-full border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2.5 py-1 text-[var(--dc-text)] hover:bg-[var(--dc-hover)]"
                : "w-full justify-between rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1.5 text-[var(--dc-text)] hover:bg-[var(--dc-hover)]",
            maxWidthClass,
            triggerClassName,
          )}
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            {active.dotClass && <span className={`h-2 w-2 shrink-0 rounded-full ${active.dotClass}`} />}
            {triggerPrefix}
            <span className={cn("truncate", isPlaceholder && "text-[var(--dc-muted)] font-normal")}>
              {active.label}
            </span>
          </span>
          <ChevronDown
            className={cn(
              "h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)] transition-transform duration-150",
              open && "rotate-180",
            )}
          />
        </button>
      </PopoverTrigger>

      <PopoverContent
        side={direction === "up" ? "top" : "bottom"}
        align={align === "right" ? "end" : "start"}
        className={cn("w-[228px] overflow-hidden p-0", menuClassName)}
      >
        {searchable && (
          <div className="flex items-center gap-1.5 border-b border-[var(--dc-border)] px-3 py-2">
            <Search className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选选项..."
              className="w-full bg-transparent text-[12px] text-[var(--dc-text)] placeholder-[var(--dc-muted)] outline-none"
            />
          </div>
        )}
        <div className="max-h-64 overflow-y-auto p-1.5 space-y-0.5">
          {filtered.length === 0 ? (
            <div className="px-2.5 py-3 text-center text-[12px] text-[var(--dc-muted)]">无匹配项</div>
          ) : (
            filtered.map((opt) => {
              const isSelected = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={cn(
                    "flex w-full items-start justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left cursor-pointer",
                    isSelected
                      ? "bg-[var(--dc-active)] text-[var(--dc-text)] font-medium"
                      : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]",
                  )}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      {opt.dotClass && <span className={`h-2 w-2 shrink-0 rounded-full ${opt.dotClass}`} />}
                      <span className="truncate text-[12.5px]">{opt.label}</span>
                    </div>
                    {opt.description && (
                      <div className="mt-0.5 text-[11px] text-[var(--dc-muted)]">{opt.description}</div>
                    )}
                  </div>
                  {isSelected && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600" />}
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
};
