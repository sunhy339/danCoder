import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Clock } from "lucide-react";
import { usePortalPopover } from "../../hooks/usePortalPopover";

interface TimePickerProps {
  value: string; // "HH:MM"
  onChange: (next: string) => void;
}

const QUICK_TIMES = ["08:00", "09:00", "12:00", "18:00", "21:00"];
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, "0"));

function parseTime(raw: string): { hh: string; mm: string } {
  const m = /^(\d{1,2}):(\d{1,2})$/.exec((raw || "").trim());
  const h = m ? Math.min(23, Math.max(0, Number(m[1]))) : 9;
  const min = m ? Math.min(59, Math.max(0, Number(m[2]))) : 0;
  return { hh: String(h).padStart(2, "0"), mm: String(min).padStart(2, "0") };
}

/**
 * Calm custom 24-hour TimePicker popover (replaces broken Windows Chromium native <input type="time">).
 */
export const TimePicker: React.FC<TimePickerProps> = ({ value, onChange }) => {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value || "09:00");
  const rootRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const portalPos = usePortalPopover({
    open,
    anchorRef: rootRef,
    preferredDirection: "up",
    align: "left",
    width: 264,
    estimatedHeight: 260,
    offset: 6,
  });
  const { hh, mm } = useMemo(() => parseTime(value), [value]);

  useEffect(() => {
    setDraft(`${hh}:${mm}`);
  }, [hh, mm]);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        rootRef.current &&
        !rootRef.current.contains(target) &&
        (!popoverRef.current || !popoverRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const commitDraft = () => {
    const parsed = parseTime(draft);
    const formatted = `${parsed.hh}:${parsed.mm}`;
    setDraft(formatted);
    onChange(formatted);
  };

  const selectHour = (nextH: string) => onChange(`${nextH}:${mm}`);
  const selectMin = (nextM: string) => onChange(`${hh}:${nextM}`);

  return (
    <div ref={rootRef} className="relative">
      <div className="flex items-center justify-between rounded-xl border border-[var(--dc-border-strong)] bg-[var(--dc-surface)] px-3.5 py-2 focus-within:border-[var(--dc-text-2)]">
        <input
          type="text"
          inputMode="numeric"
          value={draft}
          onFocus={() => setOpen(true)}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitDraft}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              commitDraft();
              setOpen(false);
            }
          }}
          placeholder="09:00"
          className="w-full bg-transparent font-mono text-[13px] tabular-nums text-[var(--dc-text)] outline-none"
        />
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          title="选择时间"
          className="ml-2 rounded-md p-0.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
        >
          <Clock className="h-4 w-4" />
        </button>
      </div>

      {open &&
        portalPos &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            style={portalPos.style}
            className="dc-pop overflow-hidden rounded-xl border border-[var(--dc-border-strong)] bg-[var(--dc-surface)] shadow-[var(--dc-shadow-lg)]"
          >
          {/* Quick Presets */}
          <div className="flex items-center justify-between gap-1 border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2.5 py-2">
            {QUICK_TIMES.map((qt) => {
              const active = `${hh}:${mm}` === qt;
              return (
                <button
                  key={qt}
                  type="button"
                  onClick={() => {
                    onChange(qt);
                    setOpen(false);
                  }}
                  className={`rounded-md px-2 py-0.5 font-mono text-[11px] tabular-nums transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--dc-accent)] font-medium text-[var(--dc-accent-fg)]"
                      : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
                  }`}
                >
                  {qt}
                </button>
              );
            })}
          </div>

          {/* Hour & Minute Columns */}
          <div className="grid grid-cols-2 divide-x divide-[var(--dc-border)]">
            <div className="flex flex-col">
              <div className="border-b border-[var(--dc-border)] px-3 py-1 text-center text-[11px] font-medium text-[var(--dc-muted)]">
                时
              </div>
              <div className="max-h-44 overflow-y-auto p-1.5 space-y-0.5">
                {HOURS.map((h) => (
                  <button
                    key={h}
                    type="button"
                    onClick={() => selectHour(h)}
                    className={`w-full rounded-lg py-1 font-mono text-[12px] tabular-nums transition-colors cursor-pointer ${
                      hh === h
                        ? "bg-[var(--dc-accent)] font-medium text-[var(--dc-accent-fg)]"
                        : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
                    }`}
                  >
                    {h}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-col">
              <div className="border-b border-[var(--dc-border)] px-3 py-1 text-center text-[11px] font-medium text-[var(--dc-muted)]">
                分
              </div>
              <div className="max-h-44 overflow-y-auto p-1.5 space-y-0.5">
                {MINUTES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      selectMin(m);
                      setOpen(false);
                    }}
                    className={`w-full rounded-lg py-1 font-mono text-[12px] tabular-nums transition-colors cursor-pointer ${
                      mm === m
                        ? "bg-[var(--dc-accent)] font-medium text-[var(--dc-accent-fg)]"
                        : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
          </div>
          </div>,
          document.body,
        )}
    </div>
  );
};
