import React from "react";
import { createPortal } from "react-dom";
import { Box, Command, FileCode2, Folder, Globe, Sparkles } from "lucide-react";
import { usePortalPopover } from "../../hooks/usePortalPopover";

export type AtPopoverEntry =
  | { kind: "skill"; key: string; name: string; desc: string }
  | { kind: "mcp"; key: string; name: string; desc: string }
  | { kind: "file"; key: string; path: string; isDir: boolean };

export interface SlashPopoverEntry {
  cmd: string;
  desc: string;
  kind?: string;
}

export interface MentionSlashPopoverProps {
  activePopoverMode: "at" | "slash";
  direction?: "up" | "down";
  anchorRef?: React.RefObject<HTMLElement | null>;
  popoverListRef: React.RefObject<HTMLDivElement | null>;
  atEntries: AtPopoverEntry[];
  slashMatches: SlashPopoverEntry[];
  popoverIdx: number;
  setPopoverIdx: (idx: number) => void;
  acceptPopoverItem: (idx: number) => void;
}

export const MentionSlashPopover: React.FC<MentionSlashPopoverProps> = ({
  activePopoverMode,
  direction = "up",
  anchorRef,
  popoverListRef,
  atEntries,
  slashMatches,
  popoverIdx,
  setPopoverIdx,
  acceptPopoverItem,
}) => {
  const fallbackRef = React.useRef<HTMLElement | null>(null);
  const portalPos = usePortalPopover({
    open: Boolean(anchorRef),
    anchorRef: anchorRef ?? fallbackRef,
    preferredDirection: direction,
    align: "left",
    matchAnchorWidth: true,
    estimatedHeight: 340,
    offset: 8,
  });

  const body = (
    <div
      onMouseDown={(e) => e.preventDefault()}
      style={portalPos ? portalPos.style : undefined}
      className={
        portalPos
          ? "flex flex-col overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[var(--dc-shadow-popover)]"
          : `absolute left-0 right-0 z-50 overflow-hidden rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[var(--dc-shadow-popover)] ${
              direction === "down" ? "top-full mt-2" : "bottom-full mb-2"
            }`
      }
    >
      <div
        ref={popoverListRef}
        style={portalPos ? { maxHeight: Math.min(288, portalPos.maxListHeight + 36) } : undefined}
        className="max-h-72 overflow-y-auto p-1.5"
      >
      {activePopoverMode === "at"
        ? atEntries.map((entry, idx) => {
            const prevKind = idx > 0 ? atEntries[idx - 1]?.kind : null;
            const showHeader = entry.kind !== prevKind;
            const headerLabel =
              entry.kind === "skill" ? "技能" : entry.kind === "mcp" ? "MCP 服务" : "项目文件";
            return (
              <React.Fragment key={entry.key}>
                {showHeader && (
                  <div
                    className={`px-2.5 pb-1 text-[11px] font-medium text-[var(--dc-muted)] ${
                      idx > 0 ? "mt-1.5 border-t border-[var(--dc-border)] pt-2" : "pt-1"
                    }`}
                  >
                    {headerLabel}
                  </div>
                )}
                <button
                  type="button"
                  data-popover-idx={idx}
                  onMouseEnter={() => setPopoverIdx(idx)}
                  onClick={() => acceptPopoverItem(idx)}
                  className={`flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[12px] cursor-pointer transition-colors ${
                    idx === popoverIdx
                      ? "bg-[var(--dc-active)] text-[var(--dc-text)]"
                      : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
                  }`}
                >
                  {entry.kind === "skill" ? (
                    <span className="inline-flex min-w-0 items-center gap-2">
                      <Box className="h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)]" />
                      <span className="shrink-0 font-medium text-[var(--dc-text)]">{entry.name}</span>
                      <span className="truncate text-[12px] text-[var(--dc-muted)]">{entry.desc}</span>
                    </span>
                  ) : entry.kind === "mcp" ? (
                    <span className="inline-flex min-w-0 items-center gap-2">
                      <Globe className="h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)]" />
                      <span className="shrink-0 font-medium text-[var(--dc-text)]">{entry.name}</span>
                      <span className="truncate text-[12px] text-[var(--dc-muted)]">{entry.desc}</span>
                    </span>
                  ) : (
                    <>
                      <span className="inline-flex min-w-0 items-center gap-2 truncate font-mono">
                        {entry.isDir ? (
                          <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)]" />
                        ) : (
                          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--dc-subtle)]" />
                        )}
                        <span className="truncate text-[var(--dc-text)]">{entry.path}</span>
                      </span>
                      <span className="shrink-0 text-[11px] text-[var(--dc-subtle)]">
                        {entry.isDir ? "folder" : "file"}
                      </span>
                    </>
                  )}
                </button>
              </React.Fragment>
            );
          })
        : slashMatches.map((h, idx) => (
            <button
              key={h.cmd}
              type="button"
              data-popover-idx={idx}
              onMouseEnter={() => setPopoverIdx(idx)}
              onClick={() => acceptPopoverItem(idx)}
              className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-left cursor-pointer transition-colors ${
                idx === popoverIdx
                  ? "bg-[var(--dc-active)] text-[var(--dc-text)]"
                  : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
              }`}
            >
              <span className="mt-0.5 shrink-0 text-[var(--dc-muted)]">
                {h.kind === "skill" ? (
                  <Command className="h-3.5 w-3.5" />
                ) : h.kind === "mcp" ? (
                  <Globe className="h-3.5 w-3.5" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium text-[var(--dc-text)]">{h.cmd}</div>
                <div className="truncate text-[11px] text-[var(--dc-muted)]">{h.desc}</div>
              </div>
            </button>
          ))}
    </div>
    <div className="flex shrink-0 items-center gap-3 border-t border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-3 py-1.5 text-[11px] text-[var(--dc-muted)]">
      <span>↑/↓ 导航</span>
      <span>Enter / Tab 选择</span>
      <span>Esc 关闭</span>
    </div>
  </div>
  );

  if (anchorRef && portalPos && typeof document !== "undefined") {
    return createPortal(body, document.body);
  }
  return body;
};
