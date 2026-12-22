import React from "react";
import { Activity, Download, Folder, MessageCircleQuestion, MessageSquare } from "lucide-react";
import type { AppState } from "../../types";
import { fmtK } from "../../components/chat/ComposerControls";

interface ChatConversationHeaderProps {
  hasMessages: boolean;
  sessionTitle: string;
  wsName: string;
  busy: boolean;
  state: AppState;
  viewMode: "chat" | "trace";
  onChangeViewMode: (mode: "chat" | "trace") => void;
  onExportMarkdown: () => void;
  onOpenSideChat?: () => void;
}

export const ChatConversationHeader: React.FC<ChatConversationHeaderProps> = ({
  hasMessages,
  sessionTitle,
  wsName,
  busy,
  state,
  viewMode,
  onChangeViewMode,
  onExportMarkdown,
  onOpenSideChat,
}) => {
  if (!hasMessages) {
    if (!onOpenSideChat) return null;
    return (
      <div className="flex shrink-0 items-center justify-end px-6 pt-2.5">
        <button
          onClick={onOpenSideChat}
          title="打开右侧临时侧边聊天（不污染主会话）"
          className="rounded-lg p-1.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
        >
          <MessageCircleQuestion className="h-4 w-4" />
        </button>
      </div>
    );
  }

  return (
    <div className="flex shrink-0 items-center justify-between border-b border-[var(--dc-border)] px-8 py-2.5">
      <div className="min-w-0 pr-4">
        <div className="truncate text-[14px] font-semibold text-[var(--dc-text)]">{sessionTitle}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--dc-muted)]">
          <span className="inline-flex items-center gap-1">
            <Folder className="h-3.5 w-3.5 text-[var(--dc-subtle)]" /> {wsName}
          </span>
          {busy && (
            <>
              <span>·</span>
              <span className="font-medium text-[var(--dc-brand)]">会话活跃中</span>
            </>
          )}
          {state.usage.totalTokens > 0 && (
            <>
              <span>·</span>
              <span className="font-mono text-[11px] text-[var(--dc-subtle)]">
                {fmtK(state.usage.totalTokens)} tokens
                {state.cacheHitRate > 0 ? ` · 缓存 ${state.cacheHitRate}%` : ""}
              </span>
            </>
          )}
        </div>
      </div>

      <div className="relative flex shrink-0 items-center gap-1.5">
        <div className="inline-flex rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-0.5 text-[12px]">
          <button
            onClick={() => onChangeViewMode("chat")}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-all cursor-pointer ${
              viewMode === "chat"
                ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs"
                : "text-[var(--dc-muted)] hover:text-[var(--dc-text)]"
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" /> 对话
          </button>
          <button
            onClick={() => onChangeViewMode("trace")}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-all cursor-pointer ${
              viewMode === "trace"
                ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs"
                : "text-[var(--dc-muted)] hover:text-[var(--dc-text)]"
            }`}
          >
            <Activity className="h-3.5 w-3.5" /> 轨迹
          </button>
        </div>
        <button
          type="button"
          onClick={onExportMarkdown}
          title="导出当前对话为 Markdown"
          className="rounded-lg p-1.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
        >
          <Download className="h-4 w-4" />
        </button>
        {onOpenSideChat && (
          <button
            onClick={onOpenSideChat}
            title="打开右侧临时侧边聊天（不污染主会话）"
            className="rounded-lg p-1.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            <MessageCircleQuestion className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
};
