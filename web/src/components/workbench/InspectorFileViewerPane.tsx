import React, { Suspense, lazy } from "react";
import {
  AlertTriangle,
  ChevronRight,
  Code2,
  ExternalLink,
  Eye,
  Folder,
  Globe,
  Loader2,
  PanelLeftClose,
  Pencil,
  Save,
  Search,
  X,
} from "lucide-react";
import type { OpenWorkbenchTab } from "../Inspector";
import { DiffView, MarkdownView } from "../MarkdownView";
import { InlineHtmlPreview } from "./DeliverablePreviewPane";
import { ZoomableImage } from "../ui/ZoomableImage";
import { DataTablePreview } from "../ui/DataTablePreview";
import { InspectorFileTreeList, type InspectorFileTreeListProps } from "./InspectorFileTreePane";

const CodeEditor = lazy(() => import("../CodeEditor").then((m) => ({ default: m.CodeEditor })));

export interface InspectorFileViewerPaneProps {
  tab: OpenWorkbenchTab;
  wsName: string;
  mode: "preview" | "source" | "edit";
  draft: string | undefined;
  savingFile: boolean;
  loadingFullFile: boolean;
  showFileDrawer: boolean;
  fileFilter: string;
  onFileFilterChange: (value: string) => void;
  onSaveFile: () => void;
  onEnterEditMode: () => void;
  onSetViewMode: (mode: "preview" | "source" | "edit") => void;
  onDraftChange: (val: string) => void;
  onOpenPreviewInBrowser: (relPath: string) => void;
  onToggleFileDrawer: () => void;
  onHidePreviewToFiles: () => void;
  onOpenExternally: (editor: "vscode" | "explorer" | "default", relPath: string) => void;
  treeProps: Omit<InspectorFileTreeListProps, "dir" | "depth" | "highlightPath">;
}

export const InspectorFileViewerPane: React.FC<InspectorFileViewerPaneProps> = ({
  tab,
  wsName,
  mode,
  draft,
  savingFile,
  loadingFullFile,
  showFileDrawer,
  fileFilter,
  onFileFilterChange,
  onSaveFile,
  onEnterEditMode,
  onSetViewMode,
  onDraftChange,
  onOpenPreviewInBrowser,
  onToggleFileDrawer,
  onHidePreviewToFiles,
  onOpenExternally,
  treeProps,
}) => {
  const isMd = tab.kind === "file" && /\.(md|markdown)$/i.test(tab.path);
  const isHtml = tab.kind === "file" && /\.(html?|htm)$/i.test(tab.path);
  const isImage = tab.kind === "file" && /\.(png|jpe?g|webp|gif|bmp|ico|svg)$/i.test(tab.path);
  const isSvg = tab.kind === "file" && /\.svg$/i.test(tab.path);
  const isPdf = tab.kind === "file" && /\.pdf$/i.test(tab.path);
  const isCsv = tab.kind === "file" && /\.(csv|tsv)$/i.test(tab.path);
  const previewUrl =
    isImage || isPdf
      ? `/api/preview/${encodeURIComponent(tab.path.replace(/\\/g, "/")).replace(/%2F/g, "/")}`
      : "";
  const isDirty = draft !== undefined && draft !== tab.content;
  const segments = tab.path.split(/[\\/]/).filter(Boolean);

  return (
    <div className="flex h-full flex-col bg-[var(--dc-bg)]">
      {/* File Breadcrumb & Action Bar */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--dc-border)] px-4 text-[12px]">
        <div className="flex min-w-0 items-center gap-1 text-[var(--dc-muted)]">
          <span className="shrink-0">{wsName}</span>
          {segments.map((seg, idx) => (
            <React.Fragment key={idx}>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--dc-subtle)]" />
              <span
                className={
                  idx === segments.length - 1
                    ? "inline-flex items-center gap-1.5 truncate font-medium text-[var(--dc-text)]"
                    : "truncate text-[var(--dc-muted)]"
                }
              >
                <span className="truncate">{seg}</span>
                {idx === segments.length - 1 && isDirty && (
                  <span title="有未保存修改" className="h-2 w-2 shrink-0 rounded-full bg-[var(--dc-wn)]" />
                )}
              </span>
            </React.Fragment>
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {tab.kind === "file" && mode === "edit" && isDirty && (
            <button
              onClick={onSaveFile}
              disabled={savingFile || Boolean(tab.truncated)}
              title={tab.truncated ? "文件超过 2MB，已禁用保存以防截断丢失" : "保存修改 (Ctrl+S)"}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--dc-brand)] px-2.5 py-1 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {savingFile ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
              <span>保存</span>
            </button>
          )}
          {tab.kind === "file" && !isPdf && (!isImage || isSvg) && (
            <button
              disabled={loadingFullFile}
              onClick={() => {
                if (mode === "edit") onSetViewMode(isMd || isCsv ? "preview" : "source");
                else onEnterEditMode();
              }}
              title={mode === "edit" ? "退出编辑模式" : "直接编辑此文件 (Ctrl+S 保存)"}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] transition-colors cursor-pointer disabled:opacity-50 ${
                mode === "edit"
                  ? "bg-[var(--dc-accent)] font-medium text-[var(--dc-accent-fg)]"
                  : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
              }`}
            >
              {loadingFullFile ? <Loader2 className="h-3 w-3 animate-spin" /> : <Pencil className="h-3 w-3" />}
              <span>{mode === "edit" ? "完成" : "编辑"}</span>
            </button>
          )}
          {isHtml && mode !== "preview" && (
            <button
              onClick={() => onOpenPreviewInBrowser(tab.path)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-wn-border)] bg-[var(--dc-wn-soft)] px-2 py-1 text-[12px] font-medium text-[var(--dc-wn-ink)] hover:opacity-90 cursor-pointer"
            >
              <Globe className="h-3.5 w-3.5" /> 预览
            </button>
          )}
          <button
            onClick={onToggleFileDrawer}
            title={showFileDrawer ? "关闭浮动文件树" : "展开浮动文件树"}
            className={`rounded-lg p-1.5 transition-colors cursor-pointer ${
              showFileDrawer
                ? "bg-[var(--dc-active)] text-[var(--dc-text)] ring-1 ring-[var(--dc-border)]"
                : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
            }`}
          >
            <Folder className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={onHidePreviewToFiles}
            title="隐藏代码预览，返回文件树"
            className="rounded-lg bg-[var(--dc-surface-2)] p-1.5 text-[var(--dc-text-2)] ring-1 ring-[var(--dc-border)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
          >
            <PanelLeftClose className="h-3.5 w-3.5" />
          </button>
          {(isMd || isHtml || isSvg || isCsv) && (
            <button
              onClick={() => onSetViewMode(mode === "preview" ? "source" : "preview")}
              title={mode === "preview" ? "切换为源码" : "切换为富媒体预览"}
              className={`rounded-lg p-1.5 transition-colors cursor-pointer ${
                mode === "source"
                  ? "bg-[var(--dc-active)] text-[var(--dc-text)] ring-1 ring-[var(--dc-border)]"
                  : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
              }`}
            >
              {mode === "preview" ? <Code2 className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
          )}
          <button
            onClick={() => onOpenExternally("vscode", tab.path)}
            title="在 VS Code 中打开此文件"
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[12px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            <ExternalLink className="h-3 w-3 text-[var(--dc-brand)]" />
            <span>打开</span>
          </button>
        </div>
      </div>

      <div className="relative flex-1 overflow-hidden">
        {tab.kind === "diff" ? (
          <div className="h-full overflow-y-auto p-3.5">
            <DiffView diff={tab.content} filePath={tab.path} maxLines={500} />
          </div>
        ) : mode === "edit" ? (
          <div className="flex h-full flex-col overflow-hidden">
            {tab.truncated && (
              <div className="flex shrink-0 items-center gap-2 border-b border-[var(--dc-wn-border)] bg-[var(--dc-wn-soft)] px-3.5 py-2 text-[12px] text-[var(--dc-wn-ink)]">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--dc-wn)]" />
                <span>
                  文件体积超过 2MB{tab.totalBytes ? `（约 ${(tab.totalBytes / 1024 / 1024).toFixed(2)} MB）` : ""}，为避免截断覆盖造成数据丢失，已禁用内置保存，请点击右上角「打开」在外部编辑器中编辑。
                </span>
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-hidden">
              <Suspense fallback={<div className="flex h-full items-center justify-center text-[12px] text-[var(--dc-muted)]">加载编辑器中...</div>}>
                {isMd ? (
                  <div className="grid h-full grid-cols-2 divide-x divide-[var(--dc-border)]">
                    <CodeEditor
                      value={draft ?? tab.content}
                      filePath={tab.path}
                      readOnly={Boolean(tab.truncated)}
                      onChange={onDraftChange}
                      onSave={() => { if (!tab.truncated) onSaveFile(); }}
                    />
                    <div className="h-full overflow-y-auto bg-[var(--dc-bg)] px-6 py-5">
                      <MarkdownView content={draft ?? tab.content} />
                    </div>
                  </div>
                ) : (
                  <CodeEditor
                    value={draft ?? tab.content}
                    filePath={tab.path}
                    readOnly={Boolean(tab.truncated)}
                    onChange={onDraftChange}
                    onSave={() => { if (!tab.truncated) onSaveFile(); }}
                  />
                )}
              </Suspense>
            </div>
          </div>
        ) : isPdf ? (
          <div className="flex h-full flex-col bg-[var(--dc-surface-2)]">
            <iframe src={previewUrl} title={tab.title} className="h-full w-full border-0" />
          </div>
        ) : isCsv && mode === "preview" ? (
          <DataTablePreview content={tab.content} filePath={tab.path} />
        ) : isImage && mode === "preview" ? (
          <div className="flex h-full flex-col items-center justify-center overflow-auto bg-[var(--dc-surface-2)] p-8">
            <ZoomableImage
              src={previewUrl}
              alt={tab.title}
              downloadName={tab.title}
              className="max-h-[70vh] max-w-full rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] object-contain shadow-[var(--dc-shadow-card)]"
            />
            <div className="mt-3 font-mono text-[11px] text-[var(--dc-muted)]">
              {tab.path} · 点击图片支持滚轮缩放与下载
            </div>
          </div>
        ) : isHtml && mode === "preview" ? (
          <InlineHtmlPreview
            relPath={tab.path}
            title={tab.title}
            onOpenExternal={() => onOpenPreviewInBrowser(tab.path)}
          />
        ) : isMd && mode === "preview" ? (
          <div className="h-full overflow-y-auto">
            <div className="mx-auto max-w-3xl px-7 py-6">
              <MarkdownView content={tab.content} />
            </div>
          </div>
        ) : (
          <Suspense fallback={<div className="flex h-full items-center justify-center text-[12px] text-[var(--dc-muted)]">加载代码预览中...</div>}>
            <CodeEditor value={tab.content} filePath={tab.path} readOnly />
          </Suspense>
        )}

        {showFileDrawer && (
          <div className="absolute top-0 right-0 bottom-0 z-30 flex w-64 flex-col border-l border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[var(--dc-shadow-lg)]">
            <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--dc-border)] px-3">
              <span className="text-[12px] font-medium text-[var(--dc-text-2)]">工作区文件</span>
              <button
                type="button"
                onClick={onToggleFileDrawer}
                title="关闭文件树"
                className="rounded-md p-1 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="px-2.5 pt-2 pb-1.5">
              <div className="flex items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2.5 py-1 focus-within:border-[var(--dc-border-strong)] focus-within:bg-[var(--dc-surface)] transition-colors">
                <Search className="h-3.5 w-3.5 text-[var(--dc-subtle)]" />
                <input
                  value={fileFilter}
                  onChange={(e) => onFileFilterChange(e.target.value)}
                  placeholder="筛选文件..."
                  className="w-full bg-transparent text-[12px] text-[var(--dc-text)] outline-none placeholder:text-[var(--dc-subtle)]"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-1.5 py-1">
              <InspectorFileTreeList {...treeProps} highlightPath={tab.path} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
