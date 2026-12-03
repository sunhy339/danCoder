import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";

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
  triggerPrefix?: React.ReactNode;
}

/**
 * Custom CC-Haha / Linear-style rounded popover dropdown (replaces ugly native OS <select>).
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
  triggerPrefix,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const active = options.find((o) => o.value === value) ?? { value, label: value };
  const filtered = options.filter(
    (o) =>
      !query.trim() ||
      o.label.toLowerCase().includes(query.toLowerCase()) ||
      o.value.toLowerCase().includes(query.toLowerCase()),
  );

  return (
    <div ref={wrapRef} className="relative inline-block">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          setQuery("");
        }}
        className={`inline-flex items-center gap-1.5 text-[12px] font-medium transition-colors cursor-pointer ${
          ghost
            ? "rounded-full px-2 py-1 text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
            : pill
              ? "rounded-full border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2.5 py-1 text-[var(--dc-text)] hover:bg-[var(--dc-hover)]"
              : "rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1.5 text-[var(--dc-text)] hover:bg-[var(--dc-hover)] w-full justify-between"
        } ${maxWidthClass}`}
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {active.dotClass && <span className={`h-2 w-2 shrink-0 rounded-full ${active.dotClass}`} />}
          {triggerPrefix}
          <span className="truncate">{active.label}</span>
        </span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)] transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div
          className={`absolute z-50 min-w-[210px] overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-xl ${
            direction === "up" ? "bottom-full mb-1.5" : "top-full mt-1.5"
          } ${align === "right" ? "right-0" : "left-0"}`}
        >
          {searchable && (
            <div className="flex items-center gap-1.5 border-b border-[var(--dc-border)] px-2.5 py-2">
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
          <div className="max-h-64 overflow-y-auto p-1">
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
                    className={`flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? "bg-[var(--dc-active)] text-[var(--dc-text)] font-medium"
                        : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[12.5px]">
                        {opt.dotClass && <span className={`h-2 w-2 shrink-0 rounded-full ${opt.dotClass}`} />}
                        <span className="truncate">{opt.label}</span>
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
        </div>
      )}
    </div>
  );
};
