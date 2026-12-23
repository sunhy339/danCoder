import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Code2,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  GitBranch,
  Globe,
  Layers,
  Loader2,
  Monitor,
  Pencil,
  RefreshCw,
  Search,
  Smartphone,
  Tablet,
} from "lucide-react";
import { MarkdownView } from "../MarkdownView";
import { ZoomableImage } from "../ui/ZoomableImage";
import { useChatStore } from "../../stores/chatStore";

export interface DeliverableItem {
  path: string;
  name: string;
  kind: "markdown" | "html" | "svg" | "pdf";
  size: number;
  mtimeMs: number;
  hasMermaid: boolean;
  isSourceEntry?: boolean;
  isBuildOutput?: boolean;
}

type ViewportSize = "desktop" | "tablet" | "mobile";

const VIEWPORT_WIDTH: Record<ViewportSize, string> = {
  desktop: "100%",
  tablet: "768px",
  mobile: "390px",
};

export function buildPreviewUrl(relPath: string, nonce?: number): string {
  const encoded = encodeURIComponent(relPath.replace(/\\/g, "/")).replace(/%2F/g, "/");
  return nonce ? `/api/preview/${encoded}?_t=${nonce}` : `/api/preview/${encoded}`;
}

/**
 * Reusable live sandboxed HTML prototype viewer with responsive viewport toggles
 * and instant reload (shared by both DeliverablePreviewPane and inline `.html` tabs).
 */
export const InlineHtmlPreview: React.FC<{
  relPath: string;
  title?: string;
  nonce?: number;
  onRefresh?: () => void;
  onOpenExternal?: () => void;
}> = ({ relPath, title, nonce = 1, onRefresh, onOpenExternal }) => {
  const [viewport, setViewport] = useState<ViewportSize>("desktop");
  const src = buildPreviewUrl(relPath, nonce);

  return (
    <div className="flex h-full flex-col bg-[var(--dc-surface-2)]">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 text-[11px]">
        <div className="flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] p-0.5">
          {(
            [
              ["desktop", "桌面", Monitor],
              ["tablet", "平板", Tablet],
              ["mobile", "手机", Smartphone],
            ] as const
          ).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              onClick={() => setViewport(key)}
              title={`${label}视图`}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 transition-colors cursor-pointer ${
                viewport === key
                  ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-[var(--dc-shadow-sm)]"
                  : "text-[var(--dc-muted)] hover:text-[var(--dc-text)]"
              }`}
            >
              <Icon className="h-3 w-3" />
              <span>{label}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              title="刷新实时预览"
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
            >
              <RefreshCw className="h-3 w-3" />
              <span>刷新</span>
            </button>
          )}
          {onOpenExternal && (
            <button
              type="button"
              onClick={onOpenExternal}
              title="在完整浏览器标签中打开"
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
            >
              <ExternalLink className="h-3 w-3" />
              <span>新窗口</span>
            </button>
          )}
        </div>
      </div>
      <div className="flex flex-1 items-stretch justify-center overflow-auto p-0">
        <iframe
          key={`${relPath}:${nonce}`}
          src={src}
          title={title || relPath}
          sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads"
          style={{ width: VIEWPORT_WIDTH[viewport] }}
          className={`h-full border-0 bg-white transition-[width] duration-200 ${
            viewport !== "desktop" ? "my-3 rounded-xl border border-[var(--dc-border)] shadow-[var(--dc-shadow-card)]" : ""
          }`}
        />
      </div>
    </div>
  );
};

interface DeliverablePreviewPaneProps {
  workspaceRoot: string;
  onOpenFileTab: (relPath: string) => void;
  onOpenInBrowserTab?: (relPath: string) => void;
}

export const DeliverablePreviewPane: React.FC<DeliverablePreviewPaneProps> = ({
  workspaceRoot,
  onOpenFileTab,
  onOpenInBrowserTab,
}) => {
  const isAgentRunning = useChatStore((s) => s.agentStatus.state !== "idle");
  const prevRunningRef = useRef(isAgentRunning);
  const [items, setItems] = useState<DeliverableItem[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [selectedPath, setSelectedPath] = useState<string>("");
  const [filter, setFilter] = useState("");
  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const [content, setContent] = useState<string>("");
  const [loadingContent, setLoadingContent] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(1);

  const loadDeliverables = useCallback(async () => {
    setLoadingList(true);
    try {
      const res = await fetch("/api/deliverables");
      if (!res.ok) return;
      const data = (await res.json()) as { items?: DeliverableItem[] };
      const list = Array.isArray(data.items) ? data.items : [];
      setItems(list);
      setSelectedPath((prev) => {
        if (prev && list.some((it) => it.path === prev)) return prev;
        return list[0]?.path ?? "";
      });
    } catch {
      /* ignore network transient */
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    void loadDeliverables();
  }, [workspaceRoot, loadDeliverables]);

  // Auto-refresh deliverables and live preview when an agent turn completes
  useEffect(() => {
    if (prevRunningRef.current && !isAgentRunning) {
      void loadDeliverables();
      setRefreshNonce((n) => n + 1);
    }
    prevRunningRef.current = isAgentRunning;
  }, [isAgentRunning, loadDeliverables]);

  const activeItem = useMemo(
    () => items.find((i) => i.path === selectedPath) ?? items[0] ?? null,
    [items, selectedPath],
  );

  useEffect(() => {
    if (!activeItem) {
      setContent("");
      return;
    }
    if (activeItem.kind === "pdf") {
      setContent("");
      return;
    }
    if (activeItem.kind === "html" && viewMode === "preview") {
      return;
    }
    let cancelled = false;
    setLoadingContent(true);
    fetch(`/api/file?path=${encodeURIComponent(activeItem.path)}&full=1`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { content?: string } | null) => {
        if (!cancelled && data && typeof data.content === "string") {
          setContent(data.content);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingContent(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeItem?.path, activeItem?.kind, viewMode, refreshNonce]);

  const filteredItems = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return items;
    return items.filter((it) => it.path.toLowerCase().includes(q) || it.name.toLowerCase().includes(q));
  }, [items, filter]);

  const handleManualRefresh = () => {
    void loadDeliverables();
    setRefreshNonce((n) => n + 1);
  };

  return (
    <div className="flex h-full flex-col bg-[var(--dc-bg)]">
      {/* Header + Deliverable Quick Switcher */}
      <div className="shrink-0 border-b border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[12px] font-medium text-[var(--dc-text)]">
            <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--dc-brand)]" />
            <span>成果预览</span>
            <span className="rounded-full bg-[var(--dc-surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--dc-muted)]">
              {items.length}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {activeItem && activeItem.kind !== "pdf" && (
              <button
                type="button"
                onClick={() => setViewMode((m) => (m === "preview" ? "source" : "preview"))}
                title={viewMode === "preview" ? "查看源码" : "切回实时预览"}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2 py-1 text-[11px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
              >
                {viewMode === "preview" ? <Code2 className="h-3 w-3 shrink-0" /> : <Eye className="h-3 w-3 shrink-0" />}
                <span>{viewMode === "preview" ? "源码" : "预览"}</span>
              </button>
            )}
            {activeItem && (
              <button
                type="button"
                onClick={() => onOpenFileTab(activeItem.path)}
                title="在文件标签页中编辑"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2 py-1 text-[11px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
              >
                <Pencil className="h-3 w-3 shrink-0" />
                <span>编辑</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleManualRefresh}
              title="重新扫描工作区成果"
              className="shrink-0 rounded-lg p-1 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {items.length > 5 && (
          <div className="mt-1.5 flex items-center gap-1.5 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface-2)] px-2 py-1">
            <Search className="h-3 w-3 shrink-0 text-[var(--dc-subtle)]" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="筛选文档、Mermaid 图或 HTML 原型..."
              className="w-full bg-transparent text-[11px] text-[var(--dc-text)] outline-none placeholder:text-[var(--dc-subtle)]"
            />
          </div>
        )}

        {/* Deliverable Pills Strip */}
        {filteredItems.length > 0 && (
          <div className="no-scrollbar mt-2 flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {filteredItems.map((it) => {
              const isAct = activeItem?.path === it.path;
              return (
                <button
                  key={it.path}
                  type="button"
                  onClick={() => {
                    setSelectedPath(it.path);
                    setViewMode("preview");
                  }}
                  title={it.path}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] transition-colors cursor-pointer ${
                    isAct
                      ? "border-[var(--dc-brand)] bg-[var(--dc-brand-soft)] font-medium text-[var(--dc-brand-ink)]"
                      : "border-[var(--dc-border)] bg-[var(--dc-surface-2)] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)]"
                  }`}
                >
                  {it.kind === "html" ? (
                    <Globe className="h-3 w-3 text-[var(--dc-wn)]" />
                  ) : it.hasMermaid ? (
                    <GitBranch className="h-3 w-3 text-[var(--dc-brand)]" />
                  ) : (
                    <FileText className="h-3 w-3 text-[var(--dc-muted)]" />
                  )}
                  <span className="max-w-[160px] truncate">{it.path}</span>
                  {it.kind === "html" && (
                    <span className="rounded bg-[var(--dc-wn-soft)] px-1 text-[9px] font-medium text-[var(--dc-wn-ink)]">
                      {it.isBuildOutput ? "构建" : it.isSourceEntry ? "源码" : "原型"}
                    </span>
                  )}
                  {it.hasMermaid && (
                    <span className="rounded bg-[var(--dc-brand-soft)] px-1 text-[9px] font-medium text-[var(--dc-brand-ink)]">
                      图
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Main Live Preview Area */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {loadingList && items.length === 0 ? (
          <div className="flex h-full items-center justify-center gap-2 text-[12px] text-[var(--dc-muted)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--dc-brand)]" />
            <span>正在扫描工作区文档、Mermaid 图与 HTML 原型...</span>
          </div>
        ) : !activeItem ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-[12px] text-[var(--dc-muted)]">
            <FileCode2 className="h-8 w-8 text-[var(--dc-subtle)]" />
            <div className="font-medium text-[var(--dc-text-2)]">当前工作区暂无可预览成果</div>
            <div className="max-w-xs text-[11px] leading-relaxed">
              生成 Markdown 文档、Mermaid 流程图或 HTML 交互原型后，这里会自动发现并实时渲染。
            </div>
          </div>
        ) : activeItem.kind === "html" && activeItem.isSourceEntry && viewMode === "preview" ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-[12px] text-[var(--dc-muted)]">
            <FileCode2 className="h-8 w-8 text-[var(--dc-subtle)]" />
            <div className="font-medium text-[var(--dc-text)]">此文件为前端源码入口（引用了 /src/ 模块）</div>
            <div className="max-w-sm text-[11.5px] leading-relaxed">
              浏览器无法直接静态运行未打包的源码入口。请查看已构建产物 <span className="font-mono text-[var(--dc-text-2)]">dist/index.html</span>，或在启动开发服务器后通过浏览器标签预览。
            </div>
            <div className="flex items-center gap-2">
              {items.some((i) => i.path === "dist/index.html") && (
                <button
                  type="button"
                  onClick={() => setSelectedPath("dist/index.html")}
                  className="rounded-lg bg-[var(--dc-brand)] px-3 py-1.5 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 cursor-pointer"
                >
                  打开 dist/index.html 实时预览
                </button>
              )}
              <button
                type="button"
                onClick={() => setViewMode("source")}
                className="rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 text-[12px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] cursor-pointer"
              >
                查看 HTML 源码
              </button>
            </div>
          </div>
        ) : activeItem.kind === "html" && viewMode === "preview" ? (
          <InlineHtmlPreview
            relPath={activeItem.path}
            title={activeItem.name}
            nonce={refreshNonce}
            onRefresh={handleManualRefresh}
            onOpenExternal={onOpenInBrowserTab ? () => onOpenInBrowserTab(activeItem.path) : undefined}
          />
        ) : activeItem.kind === "pdf" ? (
          <iframe
            src={buildPreviewUrl(activeItem.path, refreshNonce)}
            title={activeItem.name}
            className="h-full w-full border-0 bg-[var(--dc-surface-2)]"
          />
        ) : activeItem.kind === "svg" && viewMode === "preview" ? (
          <div className="flex h-full items-center justify-center overflow-auto bg-[var(--dc-surface-2)] p-6">
            <ZoomableImage
              src={buildPreviewUrl(activeItem.path, refreshNonce)}
              alt={activeItem.name}
              downloadName={activeItem.name}
              className="max-h-[75vh] max-w-full rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-4"
            />
          </div>
        ) : loadingContent ? (
          <div className="flex h-full items-center justify-center gap-2 text-[12px] text-[var(--dc-muted)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--dc-brand)]" />
            <span>加载 {activeItem.name}...</span>
          </div>
        ) : viewMode === "source" ? (
          <pre className="h-full overflow-auto bg-[var(--dc-surface-2)] p-4 font-mono text-[12px] leading-relaxed text-[var(--dc-text)]">
            {content}
          </pre>
        ) : (
          <div className="h-full overflow-y-auto">
            <div className="mx-auto max-w-3xl px-6 py-5">
              <MarkdownView content={content} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
