import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Download, RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";
import { cn } from "../../lib/cn";

export interface ZoomableImageProps {
  src: string;
  alt?: string;
  className?: string;
  downloadName?: string;
}

/**
 * Click-to-zoom lightbox image component supporting wheel zoom (50%-400%),
 * 1-click reset, download, and Escape / backdrop dismissal.
 */
export const ZoomableImage: React.FC<ZoomableImageProps> = ({
  src,
  alt = "",
  className,
  downloadName,
}) => {
  const [open, setOpen] = useState(false);
  const [scale, setScale] = useState(1);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
      else if (e.key === "+" || e.key === "=") setScale((s) => Math.min(4, +(s + 0.25).toFixed(2)));
      else if (e.key === "-") setScale((s) => Math.max(0.5, +(s - 0.25).toFixed(2)));
      else if (e.key === "0") setScale(1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const openModal = () => {
    setScale(1);
    setOpen(true);
  };

  return (
    <>
      <span className="group/zimg relative inline-block max-w-full align-middle">
        <img
          src={src}
          alt={alt}
          onClick={openModal}
          className={cn(
            "cursor-zoom-in transition-opacity hover:opacity-95",
            className,
          )}
        />
        <button
          type="button"
          onClick={openModal}
          aria-label="放大查看图片"
          className="pointer-events-none absolute right-1.5 bottom-1.5 inline-flex items-center gap-1 rounded-md bg-black/60 px-1.5 py-0.5 text-[10.5px] font-medium text-white opacity-0 transition-opacity group-hover/zimg:opacity-100"
        >
          <ZoomIn className="h-3 w-3" />
          <span>放大</span>
        </button>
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
              const delta = e.deltaY < 0 ? 0.15 : -0.15;
              setScale((s) => Math.max(0.5, Math.min(4, +(s + delta).toFixed(2))));
            }}
            className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-black/80 backdrop-blur-xs p-6"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="fixed top-4 right-5 flex items-center gap-1.5 rounded-xl border border-white/15 bg-zinc-900/90 px-2.5 py-1.5 text-[12px] text-zinc-200 shadow-lg"
            >
              <button
                type="button"
                onClick={() => setScale((s) => Math.max(0.5, +(s - 0.25).toFixed(2)))}
                className="rounded-md p-1 hover:bg-white/10 cursor-pointer"
                title="缩小 (-)"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <span className="w-11 text-center font-mono text-[11.5px] tabular-nums">
                {Math.round(scale * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setScale((s) => Math.min(4, +(s + 0.25).toFixed(2)))}
                className="rounded-md p-1 hover:bg-white/10 cursor-pointer"
                title="放大 (+)"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setScale(1)}
                className="rounded-md p-1 hover:bg-white/10 cursor-pointer"
                title="重置 100% (0)"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
              <a
                href={src}
                download={downloadName || alt || "image.png"}
                className="rounded-md p-1 hover:bg-white/10 cursor-pointer"
                title="下载图片"
              >
                <Download className="h-3.5 w-3.5" />
              </a>
              <span className="mx-0.5 h-3.5 w-px bg-white/15" />
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-md p-1 hover:bg-white/10 cursor-pointer"
                title="关闭 (Esc)"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div
              onClick={(e) => e.stopPropagation()}
              className="max-h-[85vh] max-w-[90vw] overflow-auto rounded-xl"
            >
              <img
                src={src}
                alt={alt}
                style={{ transform: `scale(${scale})`, transformOrigin: "center center" }}
                className="max-h-[82vh] max-w-[88vw] rounded-lg object-contain transition-transform duration-100 select-none"
              />
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};
