import React from "react";
import { Box, Command, FileCode2, Folder, Globe, Sparkles } from "lucide-react";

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
  popoverListRef: React.RefObject<HTMLDivElement | null>;
  atEntries: AtPopoverEntry[];
  slashMatches: SlashPopoverEntry[];
  popoverIdx: number;
  setPopoverIdx: (idx: number) => void;
  acceptPopoverItem: (idx: number) => void;
}

export const MentionSlashPopover: React.FC<MentionSlashPopoverProps> = ({
  activePopoverMode,
  popoverListRef,
  atEntries,
  slashMatches,
  popoverIdx,
  setPopoverIdx,
  acceptPopoverItem,
}) => (
  <div
    onMouseDown={(e) => e.preventDefault()}
    className="absolute bottom-full left-0 right-0 z-40 mb-2 overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-xl"
  >
    <div ref={popoverListRef} className="max-h-72 overflow-y-auto p-1.5">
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
                    className={`px-2.5 pb-1 text-[11px] font-medium text-zinc-400 ${
                      idx > 0 ? "mt-1.5 border-t border-zinc-100 pt-2" : "pt-1"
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
                  className={`flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] cursor-pointer transition-colors ${
                    idx === popoverIdx ? "bg-zinc-100 text-zinc-900" : "text-zinc-700 hover:bg-zinc-50"
                  }`}
                >
                  {entry.kind === "skill" ? (
                    <span className="inline-flex min-w-0 items-center gap-2">
                      <Box className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                      <span className="shrink-0 font-medium text-zinc-900">{entry.name}</span>
                      <span className="truncate text-[12px] text-zinc-400">{entry.desc}</span>
                    </span>
                  ) : entry.kind === "mcp" ? (
                    <span className="inline-flex min-w-0 items-center gap-2">
                      <Globe className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                      <span className="shrink-0 font-medium text-zinc-900">{entry.name}</span>
                      <span className="truncate text-[12px] text-zinc-400">{entry.desc}</span>
                    </span>
                  ) : (
                    <>
                      <span className="inline-flex min-w-0 items-center gap-2 truncate font-mono">
                        {entry.isDir ? (
                          <Folder className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                        ) : (
                          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                        )}
                        <span className="truncate text-zinc-800">{entry.path}</span>
                      </span>
                      <span className="shrink-0 text-[11px] text-zinc-400">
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
                idx === popoverIdx ? "bg-zinc-100 text-zinc-900" : "text-zinc-700 hover:bg-zinc-50"
              }`}
            >
              <span className="mt-0.5 shrink-0 text-zinc-400">
                {h.kind === "skill" ? (
                  <Command className="h-3.5 w-3.5" />
                ) : h.kind === "mcp" ? (
                  <Globe className="h-3.5 w-3.5" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12.5px] font-medium text-zinc-900">{h.cmd}</div>
                <div className="truncate text-[11.5px] text-zinc-400">{h.desc}</div>
              </div>
            </button>
          ))}
    </div>
    <div className="flex items-center gap-3 border-t border-zinc-100 bg-[#FAFAFA] px-3 py-1.5 text-[11px] text-zinc-400">
      <span>↑/↓ 导航</span>
      <span>Enter / Tab 选择</span>
      <span>Esc 关闭</span>
    </div>
  </div>
);
