import React from "react";
import { ChevronDown, ChevronRight, FileText, Folder, PanelLeftOpen, RefreshCw, Search } from "lucide-react";
import type { FileEntry } from "../../types";
import type { TreeNavRow } from "../../lib/useRovingTree";

export function renderFileTypeIcon(fileName: string): React.ReactNode {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "ts":
    case "tsx":
      return (
        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] bg-[var(--dc-brand-soft)] font-mono text-[9px] font-bold tracking-tighter text-[var(--dc-brand-ink)]">
          TS
        </span>
      );
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return (
        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] bg-[var(--dc-wn-soft)] font-mono text-[9px] font-bold tracking-tighter text-[var(--dc-wn-ink)]">
          JS
        </span>
      );
    case "json":
      return (
        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center font-mono text-[11px] font-semibold text-[var(--dc-wn)]">
          {"{}"}
        </span>
      );
    case "py":
      return (
        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] bg-[var(--dc-ok-soft)] font-mono text-[9px] font-bold tracking-tighter text-[var(--dc-ok-ink)]">
          PY
        </span>
      );
    case "css":
    case "scss":
      return (
        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] bg-[var(--dc-info-soft)] font-mono text-[9px] font-bold tracking-tighter text-[var(--dc-info-ink)]">
          #
        </span>
      );
    case "html":
    case "htm":
      return (
        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center font-mono text-[10px] font-bold text-[var(--dc-wn)]">
          &lt;&gt;
        </span>
      );
    case "md":
    case "markdown":
      return <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)]" />;
    default:
      return <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--dc-subtle)]" />;
  }
}

export interface InspectorFileTreeListProps {
  dir?: string;
  depth?: number;
  highlightPath?: string;
  filteredRootEntries: FileEntry[];
  treeMap: Record<string, FileEntry[]>;
  expanded: Record<string, boolean>;
  treeActivePath: string | null;
  registerTreeRow: (path: string) => (el: HTMLDivElement | null) => void;
  setTreeFocusedPath: (path: string) => void;
  handleTreeKeyDown: (e: React.KeyboardEvent, row: TreeNavRow) => void;
  onToggleDir: (relPath: string) => void;
  onOpenFileTab: (relPath: string) => void;
  onOpenPreviewInBrowser: (relPath: string) => void;
  onAttachFile: (relPath: string) => void;
  onContextMenuEntry: (x: number, y: number, entry: FileEntry) => void;
}

export const InspectorFileTreeList: React.FC<InspectorFileTreeListProps> = ({
  dir = "",
  depth = 0,
  highlightPath,
  filteredRootEntries,
  treeMap,
  expanded,
  treeActivePath,
  registerTreeRow,
  setTreeFocusedPath,
  handleTreeKeyDown,
  onToggleDir,
  onOpenFileTab,
  onOpenPreviewInBrowser,
  onAttachFile,
  onContextMenuEntry,
}) => {
  const entries = dir === "" ? filteredRootEntries : treeMap[dir] ?? [];
  return (
    <>
      {entries.map((ent) => {
        const isOpen = Boolean(expanded[ent.path]);
        const isCurrent = Boolean(highlightPath && ent.path === highlightPath);
        return (
          <div key={ent.path}>
            <div
              ref={registerTreeRow(ent.path)}
              role="treeitem"
              aria-level={depth + 1}
              aria-expanded={ent.isDir ? isOpen : undefined}
              aria-selected={isCurrent}
              tabIndex={treeActivePath === ent.path ? 0 : -1}
              style={{ paddingLeft: `${8 + depth * 16}px` }}
              className={`group flex items-center justify-between rounded-md py-[5px] pr-2 text-[13px] cursor-pointer outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--dc-brand-border)] ${
                isCurrent
                  ? "bg-[var(--dc-active)] font-medium text-[var(--dc-text)]"
                  : "text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
              }`}
              onFocus={() => setTreeFocusedPath(ent.path)}
              onKeyDown={(e) => handleTreeKeyDown(e, { path: ent.path, depth, isDir: ent.isDir, expanded: isOpen })}
              onClick={() => {
                setTreeFocusedPath(ent.path);
                if (ent.isDir) onToggleDir(ent.path);
                else onOpenFileTab(ent.path);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const menuW = 196;
                const menuH = ent.isDir ? 210 : 270;
                const x = Math.min(e.clientX, window.innerWidth - menuW - 12);
                const y = Math.min(e.clientY, window.innerHeight - menuH - 12);
                onContextMenuEntry(Math.max(8, x), Math.max(8, y), ent);
              }}
            >
              <div className="flex min-w-0 items-center gap-2">
                {ent.isDir ? (
                  isOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)]" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)]" />
                  )
                ) : (
                  renderFileTypeIcon(ent.name)
                )}
                <span className="truncate">{ent.name}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {!ent.isDir && /\.(html?|htm)$/i.test(ent.name) && (
                  <button
                    title="在内置浏览器预览"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenPreviewInBrowser(ent.path);
                    }}
                    className="hidden rounded border border-[var(--dc-wn-border)] bg-[var(--dc-surface)] px-1.5 py-0.5 text-[11px] text-[var(--dc-wn-ink)] hover:bg-[var(--dc-wn-soft)] group-hover:inline-block cursor-pointer"
                  >
                    预览
                  </button>
                )}
                <button
                  title={`引用 @${ent.path}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onAttachFile(ent.isDir ? `${ent.path}/` : ent.path);
                  }}
                  className="hidden rounded border border-[var(--dc-border)] bg-[var(--dc-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--dc-brand)] hover:bg-[var(--dc-brand)] hover:text-[var(--dc-accent-fg)] group-hover:inline-block cursor-pointer"
                >
                  @
                </button>
              </div>
            </div>
            {ent.isDir && isOpen && (
              <div className="relative">
                <span
                  style={{ left: `${14 + depth * 16}px` }}
                  className="pointer-events-none absolute top-0 bottom-0 w-px bg-[var(--dc-border)]"
                />
                <InspectorFileTreeList
                  dir={ent.path}
                  depth={depth + 1}
                  highlightPath={highlightPath}
                  filteredRootEntries={filteredRootEntries}
                  treeMap={treeMap}
                  expanded={expanded}
                  treeActivePath={treeActivePath}
                  registerTreeRow={registerTreeRow}
                  setTreeFocusedPath={setTreeFocusedPath}
                  handleTreeKeyDown={handleTreeKeyDown}
                  onToggleDir={onToggleDir}
                  onOpenFileTab={onOpenFileTab}
                  onOpenPreviewInBrowser={onOpenPreviewInBrowser}
                  onAttachFile={onAttachFile}
                  onContextMenuEntry={onContextMenuEntry}
                />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
};

export interface InspectorFilesTabPaneProps {
  rootEntriesCount: number;
  fileFilter: string;
  onFileFilterChange: (value: string) => void;
  onRefresh: () => void;
  lastPreviewTabId: string | null;
  canReturnToPreview: boolean;
  onReturnToPreview: () => void;
  onOpenNewBrowserTab: (url: string, title: string) => void;
  treeProps: Omit<InspectorFileTreeListProps, "dir" | "depth" | "highlightPath">;
}

export const InspectorFilesTabPane: React.FC<InspectorFilesTabPaneProps> = ({
  rootEntriesCount,
  fileFilter,
  onFileFilterChange,
  onRefresh,
  canReturnToPreview,
  onReturnToPreview,
  onOpenNewBrowserTab,
  treeProps,
}) => (
  <div className="flex h-full flex-col bg-[var(--dc-bg)]">
    <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--dc-border)] px-3.5 font-mono text-[12px] text-[var(--dc-muted)]">
      <span>/</span>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onRefresh}
          title="刷新文件树"
          className="rounded-md p-1 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
        {canReturnToPreview && (
          <button
            type="button"
            onClick={onReturnToPreview}
            title="返回上次代码预览"
            className="inline-flex items-center gap-1 rounded-lg bg-[var(--dc-surface-2)] px-2 py-1 font-sans text-[12px] text-[var(--dc-text-2)] ring-1 ring-[var(--dc-border)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
          >
            <PanelLeftOpen className="h-3.5 w-3.5" />
            <span>返回预览</span>
          </button>
        )}
      </div>
    </div>
    <div className="px-3 pt-2.5 pb-1.5">
      <div className="flex items-center gap-2 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1.5 focus-within:border-[var(--dc-border-strong)] transition-colors">
        <Search className="h-3.5 w-3.5 text-[var(--dc-subtle)]" />
        <input
          value={fileFilter}
          onChange={(e) => onFileFilterChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && /^https?:\/\//i.test(fileFilter.trim())) {
              const target = fileFilter.trim();
              onFileFilterChange("");
              let title = "浏览器";
              try {
                title = new URL(target).host || "浏览器";
              } catch {
                // ignore
              }
              onOpenNewBrowserTab(target, title);
            }
          }}
          placeholder="筛选文件..."
          className="w-full bg-transparent text-[12px] text-[var(--dc-text)] outline-none placeholder:text-[var(--dc-subtle)]"
        />
      </div>
    </div>
    <div className="flex-1 overflow-y-auto px-2 py-1">
      {rootEntriesCount === 0 ? (
        <div className="flex h-full flex-col items-center justify-center py-20 text-center text-[var(--dc-muted)]">
          <Folder className="mb-2.5 h-8 w-8 stroke-[1.5] text-[var(--dc-subtle)]" />
          <div className="text-[13px] font-medium text-[var(--dc-text-2)]">当前工作区暂无文件</div>
          <div className="mt-1 text-[12px] text-[var(--dc-muted)]">
            在左侧让 DanCoder 创建文件后会实时出现在这里
          </div>
        </div>
      ) : (
        <div>
          <InspectorFileTreeList {...treeProps} />
        </div>
      )}
    </div>
  </div>
);
