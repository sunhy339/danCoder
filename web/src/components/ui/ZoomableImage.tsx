import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Maximize2, Minus, Plus, ZoomIn } from "lucide-react";
import { cn } from "../../lib/cn";

export interface ZoomableImageProps {
  src: string;
  alt?: string;
  className?: string;
  wrapperClassName?: string;
  downloadName?: string;
  hideHoverBadge?: boolean;
}

/**
 * Click-to-zoom lightbox image component supporting wheel zoom (25%-400%),
 * drag-to-pan, double-click reset, bottom floating pill controls, and Escape / backdrop dismissal.
 */
export const ZoomableImage: React.FC<ZoomableImageProps> = ({
  src,
  alt = "",
  className,
  wrapperClassName,
  hideHoverBadge = false,
}) => {
  const [open, setOpen] = useState(false);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragStartRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
      else if (e.key === "+" || e.key === "=") setScale((s) => Math.min(4, +(s + 0.15).toFixed(2)));
      else if (e.key === "-") setScale((s) => Math.max(0.25, +(s - 0.15).toFixed(2)));
      else if (e.key === "0") {
        setScale(1);
        setOffset({ x: 0, y: 0 });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const openModal = () => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
    setOpen(true);
  };

  const resetView = () => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  };

  return (
    <>
      <span className={cn("group/zimg relative inline-block max-w-full align-middle", wrapperClassName)}>
        <img
          src={src}
          alt={alt}
          onClick={openModal}
          className={cn(
            "cursor-zoom-in transition-opacity hover:opacity-95",
            className,
          )}
        />
        {!hideHoverBadge && (
          <button
            type="button"
            onClick={openModal}
            aria-label="放大查看图片"
            className="pointer-events-none absolute right-1.5 bottom-1.5 inline-flex items-center gap-1 rounded-md bg-black/60 px-1.5 py-0.5 text-[10.5px] font-medium text-white opacity-0 transition-opacity group-hover/zimg:opacity-100"
          >
            <ZoomIn className="h-3 w-3" />
            <span>放大</span>
          </button>
        )}
      </span>

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={alt || "图片预览"}
            onClick={() => setOpen(false)}
            onWheel={(e) => {
              e.preventDefault();
              const delta = e.deltaY < 0 ? 0.12 : -0.12;
              setScale((s) => Math.max(0.25, Math.min(4, +(s + delta).toFixed(2))));
            }}
            onMouseMove={(e) => {
              if (!dragStartRef.current) return;
              const dx = e.clientX - dragStartRef.current.x;
              const dy = e.clientY - dragStartRef.current.y;
              setOffset({ x: dragStartRef.current.ox + dx, y: dragStartRef.current.oy + dy });
            }}
            onMouseUp={() => {
              dragStartRef.current = null;
              setDragging(false);
            }}
            onMouseLeave={() => {
              dragStartRef.current = null;
              setDragging(false);
            }}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 backdrop-blur-[2px] p-8 select-none"
          >
            <img
              src={src}
              alt={alt}
              draggable={false}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (scale === 1 && offset.x === 0 && offset.y === 0) {
                  setScale(1.6);
                } else {
                  resetView();
                }
              }}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                dragStartRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
                setDragging(true);
              }}
              style={{
                transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
                transformOrigin: "center center",
              }}
              className={cn(
                "max-h-[82vh] max-w-[88vw] rounded-xl bg-white/5 object-contain shadow-2xl",
                dragging ? "cursor-grabbing" : "cursor-grab transition-transform duration-100",
              )}
            />

            {/* Bottom floating white zoom pill */}
            <div
              onClick={(e) => e.stopPropagation()}
              className="fixed bottom-6 left-1/2 -translate-x-1/2 flex items-center gap-1.5 rounded-full border border-zinc-200/80 bg-white/95 px-3 py-1.5 text-[12.5px] text-zinc-700 shadow-[0_8px_30px_rgba(0,0,0,0.22)] backdrop-blur-sm"
            >
              <button
                type="button"
                onClick={() => setScale((s) => Math.max(0.25, +(s - 0.15).toFixed(2)))}
                className="flex h-7 w-7 items-center justify-center rounded-full text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 transition-colors cursor-pointer"
                title="缩小 (-)"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <span className="min-w-[46px] text-center font-mono text-[12.5px] font-medium text-zinc-800 tabular-nums">
                {Math.round(scale * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setScale((s) => Math.min(4, +(s + 0.15).toFixed(2)))}
                className="flex h-7 w-7 items-center justify-center rounded-full text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 transition-colors cursor-pointer"
                title="放大 (+)"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={resetView}
                className="flex h-7 w-7 items-center justify-center rounded-full text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 transition-colors cursor-pointer"
                title="适应窗口 (0)"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};
