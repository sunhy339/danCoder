import { useEffect, useLayoutEffect, useState, type CSSProperties, type RefObject } from "react";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export interface UsePortalPopoverOptions {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  preferredDirection?: "up" | "down";
  align?: "left" | "right";
  width?: number;
  matchAnchorWidth?: boolean;
  estimatedHeight?: number;
  offset?: number;
}

export interface PortalPopoverPosition {
  style: CSSProperties;
  placement: "up" | "down";
  maxListHeight: number;
}

export function usePortalPopover({
  open,
  anchorRef,
  preferredDirection = "up",
  align = "left",
  width = 290,
  matchAnchorWidth = false,
  estimatedHeight = 360,
  offset = 8,
}: UsePortalPopoverOptions): PortalPopoverPosition | null {
  const [pos, setPos] = useState<PortalPopoverPosition | null>(null);

  useIsomorphicLayoutEffect(() => {
    if (!open || typeof window === "undefined") {
      setPos(null);
      return;
    }

    const compute = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const pad = 12;

      const resolvedWidth = matchAnchorWidth ? Math.min(rect.width, vw - pad * 2) : Math.min(width, vw - pad * 2);
      const rawLeft = align === "right" ? rect.right - resolvedWidth : rect.left;
      const left = Math.max(pad, Math.min(rawLeft, vw - resolvedWidth - pad));

      const spaceBelow = vh - rect.bottom - offset - pad;
      const spaceAbove = rect.top - offset - pad;

      let placement: "up" | "down" = preferredDirection;
      if (preferredDirection === "down") {
        if (spaceBelow < estimatedHeight && spaceAbove > spaceBelow) {
          placement = "up";
        }
      } else {
        if (spaceAbove < estimatedHeight && spaceBelow > spaceAbove) {
          placement = "down";
        }
      }

      const available = Math.max(140, Math.floor(placement === "up" ? spaceAbove : spaceBelow));
      const maxHeight = Math.min(520, available);
      const style: CSSProperties = {
        position: "fixed",
        left,
        width: resolvedWidth,
        maxHeight,
        zIndex: 95,
      };
      if (placement === "up") {
        style.bottom = Math.max(pad, vh - rect.top + offset);
      } else {
        style.top = Math.max(pad, rect.bottom + offset);
      }

      setPos({
        style,
        placement,
        maxListHeight: Math.max(100, maxHeight - 84),
      });
    };

    compute();
    window.addEventListener("resize", compute);
    window.addEventListener("scroll", compute, true);
    return () => {
      window.removeEventListener("resize", compute);
      window.removeEventListener("scroll", compute, true);
    };
  }, [open, anchorRef, preferredDirection, align, width, matchAnchorWidth, estimatedHeight, offset]);

  return pos;
}
