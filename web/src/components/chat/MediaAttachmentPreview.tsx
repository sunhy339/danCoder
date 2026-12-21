import React from "react";
import { FileText, Film, Music, X } from "lucide-react";
import { ZoomableImage } from "../ui/ZoomableImage";
import type { ImageChip } from "../../types";

function detectDataUrlKind(src: string, mimeHint?: string): "image" | "pdf" | "audio" | "video" | "other" {
  const m = (mimeHint || (/^data:([^;,]+)/i.exec(src)?.[1] ?? "")).toLowerCase();
  if (m.startsWith("image/")) return "image";
  if (m === "application/pdf") return "pdf";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("video/")) return "video";
  return "other";
}

export const MediaAttachmentList: React.FC<{
  items?: string[];
  compact?: boolean;
}> = ({ items, compact = false }) => {
  if (!items || items.length === 0) return null;
  return (
    <div className={`${compact ? "mt-2" : "mb-2"} flex flex-wrap gap-2`}>
      {items.map((src, idx) => {
        const kind = detectDataUrlKind(src);
        if (kind === "image") {
          return (
            <ZoomableImage
              key={idx}
              src={src}
              alt={`attachment-${idx}`}
              className={`${compact ? "max-h-40 max-w-[200px]" : "max-h-48 max-w-[240px]"} rounded-xl border border-[var(--dc-border)] object-contain bg-[var(--dc-surface)]`}
            />
          );
        }
        if (kind === "audio") {
          return (
            <div key={idx} className="inline-flex items-center gap-2 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1.5">
              <Music className="h-3.5 w-3.5 shrink-0 text-[var(--dc-brand)]" />
              <audio controls src={src} className="h-7 max-w-[210px]" />
            </div>
          );
        }
        if (kind === "video") {
          return (
            <video
              key={idx}
              controls
              src={src}
              className="max-h-44 max-w-[260px] rounded-xl border border-[var(--dc-border)] bg-black"
            />
          );
        }
        return (
          <a
            key={idx}
            href={src}
            download={`attachment-${idx + 1}.pdf`}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--dc-text-2)] hover:text-[var(--dc-text)]"
          >
            <FileText className="h-3.5 w-3.5 shrink-0 text-rose-500" />
            <span>PDF 文档 #{idx + 1}</span>
          </a>
        );
      })}
    </div>
  );
};

export const ComposerMediaStrip: React.FC<{
  items: ImageChip[];
  onRemove: (idx: number) => void;
}> = ({ items, onRemove }) => {
  if (items.length === 0) return null;
  return (
    <div className="mb-2 flex flex-wrap gap-2">
      {items.map((img, i) => {
        const kind = detectDataUrlKind(img.dataUrl, img.mimeType);
        return (
          <div key={i} className="group relative">
            {kind === "image" ? (
              <div className="h-14 w-14">
                <ZoomableImage
                  src={img.dataUrl}
                  alt={img.path}
                  hideHoverBadge
                  wrapperClassName="h-full w-full block"
                  className="h-full w-full rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] object-cover shadow-2xs"
                />
              </div>
            ) : (
              <div className="flex h-14 max-w-[180px] items-center gap-2 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2.5 text-[11.5px] text-[var(--dc-text-2)] shadow-2xs">
                {kind === "pdf" ? (
                  <FileText className="h-4 w-4 shrink-0 text-rose-500" />
                ) : kind === "audio" ? (
                  <Music className="h-4 w-4 shrink-0 text-[var(--dc-brand)]" />
                ) : (
                  <Film className="h-4 w-4 shrink-0 text-indigo-500" />
                )}
                <span className="truncate font-medium" title={img.path}>{img.path}</span>
              </div>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRemove(i);
              }}
              title="移除附件"
              className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-zinc-900/75 text-white shadow-sm transition-colors hover:bg-rose-500 cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
