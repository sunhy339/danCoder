import React from "react";
import { Copy, Download, MoreHorizontal, Pencil, Pin, PinOff, Trash2 } from "lucide-react";
import type { SessionSummary } from "../../types";
import { SessionEngineBadge } from "./WorkspaceGitBadges";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { StatusDot } from "../ui/Badge";

export interface SidebarSessionRowProps {
  session: SessionSummary;
  workspacePath: string;
  isPinned: boolean;
  isActive: boolean;
  needsAttention: boolean;
  isRunning: boolean;
  isRenaming: boolean;
  renameDraft: string;
  isMenuOpen: boolean;
  formatRelTime: (ts: number) => string;
  onResumeSession: (id: string, workspacePath: string) => void;
  onSetOpenMenuId: (id: string | null) => void;
  onTogglePinSession: (id: string) => void;
  onStartRename: (id: string, currentPreview: string) => void;
  onRenameDraftChange: (val: string) => void;
  onCancelRename: () => void;
  onSubmitRename: (id: string, prevPreview: string) => void;
  onRequestDelete: (session: SessionSummary) => void;
}

function cleanSessionPreview(raw: string): string {
  return (raw || "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/`/g, "")
    .replace(/^#+\s+/, "")
    .trim();
}

export const SidebarSessionRow: React.FC<SidebarSessionRowProps> = ({
  session: s,
  workspacePath,
  isPinned,
  isActive,
  needsAttention,
  isRunning,
  isRenaming,
  renameDraft,
  isMenuOpen,
  formatRelTime,
  onResumeSession,
  onSetOpenMenuId,
  onTogglePinSession,
  onStartRename,
  onRenameDraftChange,
  onCancelRename,
  onSubmitRename,
  onRequestDelete,
}) => (
  <div
    onClick={() => { if (!isRenaming) onResumeSession(s.sessionId, workspacePath); }}
    onContextMenu={(e) => {
      e.preventDefault();
      e.stopPropagation();
      onSetOpenMenuId(s.sessionId);
    }}
    className={`group relative flex w-full items-center justify-between gap-1.5 rounded-lg py-1.5 pl-2.5 pr-2 text-left transition-colors cursor-pointer ${
      isActive
        ? "bg-[var(--dc-active)] text-[var(--dc-text)] font-medium"
        : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
    }`}
  >
    {isRenaming ? (
      <input
        autoFocus
        value={renameDraft}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => onRenameDraftChange(e.target.value)}
        onBlur={() => onSubmitRename(s.sessionId, s.preview)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
          if (e.key === "Enter") onSubmitRename(s.sessionId, s.preview);
          if (e.key === "Escape") onCancelRename();
        }}
        className="flex-1 min-w-0 rounded border border-[var(--dc-brand-border)] bg-[var(--dc-surface)] px-1.5 py-0.5 text-[12px] text-[var(--dc-text)] outline-none"
      />
    ) : (
      <>
        <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
          {needsAttention ? (
            <StatusDot tone="warning" pulse title="等待审批或回复" />
          ) : isRunning ? (
            <StatusDot tone="brand" pulse title="后台执行中" />
          ) : isPinned ? (
            <Pin className="h-3 w-3 shrink-0 text-[var(--dc-brand)]" />
          ) : null}
          <span className="truncate text-[13px]">{cleanSessionPreview(s.preview)}</span>
        </span>
        <span className={`inline-flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-[var(--dc-muted)] ${isMenuOpen ? "hidden" : "group-hover:hidden"}`}>
          <SessionEngineBadge sessionId={s.sessionId} engine={s.engine} />
          {formatRelTime(s.createdAt)}
        </span>
        <div
          className={`shrink-0 items-center ${isMenuOpen ? "flex" : "hidden group-hover:flex"}`}
          onClick={(e) => e.stopPropagation()}
        >
          <DropdownMenu open={isMenuOpen} onOpenChange={(open) => onSetOpenMenuId(open ? s.sessionId : null)}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className={`flex h-5 w-5 items-center justify-center rounded-md cursor-pointer outline-none ${
                  isMenuOpen
                    ? "bg-[var(--dc-active)] text-[var(--dc-text)]"
                    : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
                }`}
              >
                <MoreHorizontal className="h-3.5 w-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={4} className="w-40">
              <DropdownMenuItem onSelect={() => onTogglePinSession(s.sessionId)}>
                {isPinned ? (
                  <><PinOff className="h-3.5 w-3.5 text-[var(--dc-muted)]" /><span>取消置顶</span></>
                ) : (
                  <><Pin className="h-3.5 w-3.5 text-[var(--dc-muted)]" /><span>置顶对话</span></>
                )}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onStartRename(s.sessionId, s.preview)}>
                <Pencil className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                <span>重命名</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={async () => {
                  try {
                    const res = await fetch(`/api/sessions/${encodeURIComponent(s.sessionId)}/export`);
                    const data = await res.json();
                    if (!res.ok || !data.markdown) return;
                    const blob = new Blob([data.markdown], { type: "text/markdown;charset=utf-8" });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    const safeName = (data.title || s.sessionId).replace(/[\\/:*?"<>|]+/g, "_").slice(0, 48);
                    a.href = url;
                    a.download = `${safeName}.md`;
                    a.click();
                    URL.revokeObjectURL(url);
                  } catch {
                    // ignore export failure
                  }
                }}
              >
                <Download className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                <span>导出 Markdown</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => { navigator.clipboard?.writeText(s.sessionId); }}>
                <Copy className="h-3.5 w-3.5 text-[var(--dc-muted)]" />
                <span>复制 ID</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => onRequestDelete(s)}
                className="text-[var(--dc-er)] focus:bg-[var(--dc-er-soft)] focus:text-[var(--dc-er-ink)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除会话</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </>
    )}
  </div>
);
