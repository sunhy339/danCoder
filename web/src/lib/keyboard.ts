import { useEffect, useRef } from "react";
import type React from "react";

/**
 * Returns true if the keyboard event occurred during an active IME composition
 * (e.g. Chinese/Japanese/Korean pinyin candidate selection).
 */
export function isImeComposing(e: React.KeyboardEvent | KeyboardEvent): boolean {
  const native = "nativeEvent" in e ? e.nativeEvent : e;
  return Boolean(native.isComposing || (native as KeyboardEvent).keyCode === 229);
}

/**
 * Returns true ONLY for a plain unmodified Enter key press outside IME composition.
 * Use this for all single-line inputs & confirmation submit handlers.
 */
export function isPlainEnter(e: React.KeyboardEvent): boolean {
  return (
    e.key === "Enter" &&
    !e.shiftKey &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !isImeComposing(e)
  );
}

/**
 * Closes modals/drawers cleanly when the user presses Escape.
 */
export function useEscapeKey(active: boolean, onEscape: () => void): void {
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  useEffect(() => {
    if (!active) return;
    const handler = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !isImeComposing(ev)) {
        ev.preventDefault();
        onEscapeRef.current();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [active]);
}
