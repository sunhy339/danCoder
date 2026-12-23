import React, { useMemo } from "react";
import { ArrowDown, ChevronDown, ChevronUp, ListTree, Search, X } from "lucide-react";
import type { TimelineItem } from "../../types";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";

export interface MessageNavigationOverlaysProps {
  userTurns: Array<Extract<TimelineItem, { kind: "user" }>>;
  activeTurnId: string | null;
  entryIndexByUserId: Map<string, number>;
  searchOpen: boolean;
  searchQuery: string;
  searchCursor: number;
  searchMatches: Array<{ entryIdx: number; itemId: string; text: string }>;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  outlineOpen: boolean;
  outlineFilter: string;
  isNearBottom: boolean;
  onSetSearchOpen: (open: boolean) => void;
  onSetSearchQuery: (q: string) => void;
  onSetSearchCursor: (cursor: number) => void;
  onSetOutlineOpen: (open: boolean) => void;
  onSetOutlineFilter: (filter: string) => void;
  onSetActiveTurnId: (id: string) => void;
  onJumpToEntry: (entryIdx: number, itemId: string) => void;
  onScrollToBottom: () => void;
}

export const MessageNavigationOverlays: React.FC<MessageNavigationOverlaysProps> = ({
  userTurns,
  activeTurnId,
  entryIndexByUserId,
  searchOpen,
  searchQuery,
  searchCursor,
  searchMatches,
  searchInputRef,
  outlineOpen,
  outlineFilter,
  isNearBottom,
  onSetSearchOpen,
  onSetSearchQuery,
  onSetSearchCursor,
  onSetOutlineOpen,
  onSetOutlineFilter,
  onSetActiveTurnId,
  onJumpToEntry,
  onScrollToBottom,
}) => {
  const tickRail = useMemo(
    () =>
      userTurns.length >= 2 ? (
        <div className="pointer-events-auto absolute left-1.5 top-1/2 z-20 -translate-y-1/2 flex flex-col items-start gap-1.5 py-2">
          {userTurns.map((u, idx) => {
            const isCur = activeTurnId ? activeTurnId === u.id : idx === userTurns.length - 1;
            const preview = u.text.replace(/\s+/g, " ").slice(0, 28);
            return (
              <button
                key={u.id}
                onClick={() => {
                  const eIdx = entryIndexByUserId.get(u.id);
                  if (eIdx !== undefined) onJumpToEntry(eIdx, u.id);
                  onSetActiveTurnId(u.id);
                }}
                title={`#${idx + 1} ${preview}`}
                className="group relative flex h-2 items-center justify-start pr-3 cursor-pointer"
              >
                <span className="pointer-events-none absolute left-5 hidden whitespace-nowrap rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] text-[var(--dc-text-2)] shadow-[var(--dc-shadow-md)] group-hover:block">
                  {preview}
                  {u.text.length > 28 ? "…" : ""}
                </span>
                <span
                  className={`block h-[1.5px] rounded-full transition-all ${
                    isCur
                      ? "w-3 bg-[var(--dc-brand)]"
                      : "w-1.5 bg-[var(--dc-border-strong)] group-hover:w-3 group-hover:bg-[var(--dc-muted)]"
                  }`}
                />
              </button>
            );
          })}
        </div>
      ) : null,
    [userTurns, activeTurnId, entryIndexByUserId, onJumpToEntry, onSetActiveTurnId],
  );

  return (
    <>
      {(userTurns.length >= 2 || searchOpen) && (
        <div className="pointer-events-auto absolute right-4 top-16 z-30 flex items-center gap-1.5">
          {searchOpen ? (
            <div className="flex items-center gap-1.5 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 shadow-[var(--dc-shadow-overlay)]">
              <Search className="h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)]" />
              <input
                ref={searchInputRef}
                value={searchQuery}
                onChange={(e) => {
                  onSetSearchQuery(e.target.value);
                  onSetSearchCursor(0);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
                  if (e.key === "Enter" && searchMatches.length > 0) {
                    e.preventDefault();
                    const next = e.shiftKey
                      ? (searchCursor - 1 + searchMatches.length) % searchMatches.length
                      : (searchCursor + 1) % searchMatches.length;
                    onSetSearchCursor(next);
                    const hit = searchMatches[next];
                    if (hit) onJumpToEntry(hit.entryIdx, hit.itemId);
                  } else if (e.key === "Escape") {
                    onSetSearchOpen(false);
                    onSetSearchQuery("");
                  }
                }}
                placeholder="搜索本会话内容..."
                className="w-40 bg-transparent text-[12px] text-[var(--dc-text)] outline-none placeholder:text-[var(--dc-muted)]"
              />
              {searchQuery.trim() && (
                <span className="font-mono text-[11px] tabular-nums text-[var(--dc-muted)]">
                  {searchMatches.length > 0 ? `${searchCursor + 1}/${searchMatches.length}` : "0/0"}
                </span>
              )}
              <button
                type="button"
                disabled={searchMatches.length === 0}
                title="上一个匹配 (Shift+Enter)"
                onClick={() => {
                  if (searchMatches.length === 0) return;
                  const next = (searchCursor - 1 + searchMatches.length) % searchMatches.length;
                  onSetSearchCursor(next);
                  onJumpToEntry(searchMatches[next].entryIdx, searchMatches[next].itemId);
                }}
                className="rounded p-0.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] disabled:opacity-35 cursor-pointer"
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={searchMatches.length === 0}
                title="下一个匹配 (Enter)"
                onClick={() => {
                  if (searchMatches.length === 0) return;
                  const next = (searchCursor + 1) % searchMatches.length;
                  onSetSearchCursor(next);
                  onJumpToEntry(searchMatches[next].entryIdx, searchMatches[next].itemId);
                }}
                className="rounded p-0.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] disabled:opacity-35 cursor-pointer"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                title="关闭搜索 (Esc)"
                onClick={() => {
                  onSetSearchOpen(false);
                  onSetSearchQuery("");
                }}
                className="rounded p-0.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                onSetSearchOpen(true);
                requestAnimationFrame(() => searchInputRef.current?.focus());
              }}
              title="搜索本会话内容 (Ctrl+F)"
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)]/90 px-2 text-[11.5px] text-[var(--dc-text-2)] shadow-[var(--dc-shadow-sm)] backdrop-blur-xs hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
            >
              <Search className="h-3 w-3" />
            </button>
          )}

          {userTurns.length >= 2 && (
            <Popover open={outlineOpen} onOpenChange={onSetOutlineOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  title="对话轮次目录（快速跳转）"
                  className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)]/90 px-2.5 text-[11.5px] font-medium text-[var(--dc-text-2)] shadow-[var(--dc-shadow-sm)] backdrop-blur-xs hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer outline-none"
                >
                  <ListTree className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                  <span className="tabular-nums">{userTurns.length} 轮</span>
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" side="bottom" sideOffset={6} className="w-76 p-0 overflow-hidden">
                <div className="border-b border-[var(--dc-border)] px-3 py-2">
                  <div className="flex items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2 py-1">
                    <Search className="h-3 w-3 shrink-0 text-[var(--dc-muted)]" />
                    <input
                      value={outlineFilter}
                      onChange={(e) => onSetOutlineFilter(e.target.value)}
                      placeholder={`筛选 ${userTurns.length} 轮提问...`}
                      className="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--dc-text)] outline-none placeholder:text-[var(--dc-muted)]"
                    />
                    {outlineFilter && (
                      <button
                        type="button"
                        onClick={() => onSetOutlineFilter("")}
                        className="text-[var(--dc-muted)] hover:text-[var(--dc-text)] cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="max-h-72 overflow-y-auto p-1.5 space-y-0.5">
                  {outlineOpen &&
                    userTurns
                      .map((u, idx) => ({ u, idx }))
                      .filter(
                        ({ u }) =>
                          !outlineFilter.trim() ||
                          u.text.toLowerCase().includes(outlineFilter.trim().toLowerCase()),
                      )
                      .map(({ u, idx }) => {
                        const isCur = activeTurnId ? activeTurnId === u.id : idx === userTurns.length - 1;
                        const preview = u.text.replace(/\s+/g, " ").trim();
                        return (
                          <button
                            key={u.id}
                            type="button"
                            onClick={() => {
                              const eIdx = entryIndexByUserId.get(u.id);
                              if (eIdx !== undefined) onJumpToEntry(eIdx, u.id);
                              onSetActiveTurnId(u.id);
                              onSetOutlineOpen(false);
                            }}
                            className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition-colors cursor-pointer ${
                              isCur
                                ? "bg-[var(--dc-brand-soft)] font-medium text-[var(--dc-brand-ink)]"
                                : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
                            }`}
                          >
                            <span className="shrink-0 font-mono text-[10.5px] tabular-nums opacity-70 pt-0.5">
                              #{idx + 1}
                            </span>
                            <span className="min-w-0 flex-1 line-clamp-2 leading-snug">{preview}</span>
                          </button>
                        );
                      })}
                </div>
              </PopoverContent>
            </Popover>
          )}
        </div>
      )}

      {tickRail}

      {!isNearBottom && (
        <button
          type="button"
          onClick={onScrollToBottom}
          className="absolute bottom-36 right-6 z-30 inline-flex items-center gap-1.5 rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--dc-text)] shadow-[0_4px_16px_rgba(0,0,0,0.08)] hover:bg-[var(--dc-surface-2)] transition-all cursor-pointer"
        >
          <ArrowDown className="h-3.5 w-3.5" />
          <span>回到最新</span>
        </button>
      )}
    </>
  );
};
