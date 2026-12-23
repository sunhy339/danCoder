import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Code2,
  ExternalLink,
  Eye,
  FileText,
  Folder,
  GitCompare, Globe, Layers, Loader2, MessageSquare, PanelLeftClose, PanelLeftOpen,
  Pencil, Plus, RefreshCw, Save, Search, Terminal, Workflow, X,
} from "lucide-react";
import type { AppState, FileEntry, GitChange } from "../types";
import { DiffView, MarkdownView } from "./MarkdownView";
import { GitReviewPane } from "./workbench/GitReviewPane";
import { SideChatPane } from "./workbench/SideChatPane";
import { DeliverablePreviewPane, InlineHtmlPreview } from "./workbench/DeliverablePreviewPane";
import { useUIStore } from "../stores/uiStore";
import { useChatStore } from "../stores/chatStore";
import { PreviewBrowserPane } from "./workbench/PreviewBrowserPane";
import { WorkflowSidePane } from "./workbench/WorkflowSidePane";
import { FileTreeContextMenu } from "./workbench/FileTreeContextMenu";

const CodeEditor = lazy(() => import("./CodeEditor").then((m) => ({ default: m.CodeEditor })));
const TerminalDrawer = lazy(() => import("./TerminalDrawer").then((m) => ({ default: m.TerminalDrawer })));
import { InlineFeedbackBanner } from "./ui/ConfirmModal";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { ZoomableImage } from "./ui/ZoomableImage";
import { DataTablePreview } from "./ui/DataTablePreview";
import { getFileBadge, normalizeWorkspaceFullPath } from "../lib/workbenchUtils";
import { useRovingTree, type TreeNavRow } from "../lib/useRovingTree";

export interface OpenWorkbenchTab {
  id: string;
  title: string;
  kind: "files" | "file" | "diff" | "review" | "browser" | "side_chat" | "terminal" | "workflow" | "deliverables";
  path: string;
  content: string;
  truncated?: boolean;
  totalBytes?: number;
}

interface InspectorProps {
  state: AppState;
  models: string[];
  activeTab: string;
  setActiveTab: (id: string) => void;
  openTabs: OpenWorkbenchTab[];
  setOpenTabs: React.Dispatch<React.SetStateAction<OpenWorkbenchTab[]>>;
  onOpenFileTab: (relPath: string) => void;
  onOpenDiffTab: (relPath: string) => void;
  onCloseTab: (id: string) => void;
  onAttachFile: (relPath: string) => void;
  onRefresh: () => void;
  onQuickCommand: (cmd: string) => void;
  onToggleTerminal?: () => void;
  sessionGoalHint?: string;
  onSendWorkflowToChat?: (text: string) => void;
  onOpenWorkflowStudio?: () => void;
}

function renderFileTypeIcon(fileName: string): React.ReactNode {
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

export const Inspector: React.FC<InspectorProps> = ({
  state,
  models,
  activeTab,
  setActiveTab,
  openTabs,
  setOpenTabs,
  onOpenFileTab,
  onCloseTab,
  onAttachFile,
  onRefresh,
  onQuickCommand,
  sessionGoalHint,
  onSendWorkflowToChat,
  onOpenWorkflowStudio,
}) => {
  const isElectron = Boolean(window.dancoderDesktop?.isElectron);
  const isMacElectron = isElectron && window.dancoderDesktop?.platform === "darwin";
  const isAgentRunning = useChatStore((s) => s.agentStatus.state !== "idle");
  const [treeMap, setTreeMap] = useState<Record<string, FileEntry[]>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [fileFilter, setFileFilter] = useState("");
  const [showFileDrawer, setShowFileDrawer] = useState(false);
  const [lastPreviewTabId, setLastPreviewTabId] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; entry: FileEntry } | null>(null);
  const [fileViewMode, setFileViewMode] = useState<Record<string, "preview" | "source" | "edit">>({});
  const [editDrafts, setEditDrafts] = useState<Record<string, string>>({});
  const [savingFile, setSavingFile] = useState(false);
  const [loadingFullFileId, setLoadingFullFileId] = useState<string | null>(null);
  const [gitChanges, setGitChanges] = useState<GitChange[]>([]);
  const [isGitRepo, setIsGitRepo] = useState(true);
  const [showPlusMenu, setShowPlusMenu] = useState(false);
  const experimentalWorkflows = useUIStore((s) => s.experimentalWorkflows);
  const termCounterRef = useRef(1);
  const wsName = state.workspaceRoot.split(/[\\/]/).filter(Boolean).pop() || "workspace";

  // Review tab states (diff loading owned here so tab-switch refreshes stay synchronized)
  const [reviewDiffs, setReviewDiffs] = useState<Array<{ path: string; status: string; diff: string }>>([]);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);

  const activeTabElRef = useRef<HTMLDivElement | null>(null);
  const dirRequestRef = useRef<AbortController | null>(null);
  const prevRunningRef = useRef(isAgentRunning);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

  useEffect(() => {
    activeTabElRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
  }, [activeTab, openTabs.length]);

  const loadDir = async (dir: string, signal?: AbortSignal) => {
    try {
      const res = await fetch(`/api/files?dir=${encodeURIComponent(dir)}`, { signal });
      if (!res.ok || signal?.aborted) return;
      const data = (await res.json()) as { entries?: FileEntry[] };
      if (!signal?.aborted) setTreeMap((prev) => ({ ...prev, [dir]: data.entries ?? [] }));
    } catch {
      // ignore
    }
  };

  const gitRequest = useRef<AbortController | null>(null);
  const loadGitChanges = async () => {
    gitRequest.current?.abort();
    const request = new AbortController();
    gitRequest.current = request;
    const { signal } = request;
    const reviewing = activeTab === "review";
    setReviewLoading(reviewing);
    try {
      const res = await fetch("/api/git-changes", { signal });
      if (!res.ok) return;
      const data = (await res.json()) as { isGitRepo?: boolean; files?: GitChange[] };
      if (signal.aborted) return;
      setIsGitRepo(data.isGitRepo !== false);
      const list = data.files ?? [];
      setGitChanges(list);
      if (!reviewing) return;
      const results = await Promise.all(
        list.slice(0, 20).map(async (f) => {
          try {
            const dRes = await fetch(`/api/git-diff?path=${encodeURIComponent(f.path)}`, { signal });
            if (!dRes.ok) throw new Error(`HTTP ${dRes.status}`);
            const dData = (await dRes.json()) as { diff?: string };
            return { path: f.path, status: f.status, diff: dData.diff?.trim() || "(新文件或无可展示的文本 Diff)" };
          } catch {
            return { path: f.path, status: f.status, diff: "(读取 Diff 失败)" };
          }
        }),
      );
      if (!signal.aborted) setReviewDiffs(results);
    } catch {
      if (!signal.aborted) setReviewDiffs([]);
    } finally {
      if (!signal.aborted) setReviewLoading(false);
    }
  };

  const refreshExpandedDirs = (dirsOverride?: string[]) => {
    dirRequestRef.current?.abort();
    const ac = new AbortController();
    dirRequestRef.current = ac;
    const dirs = dirsOverride ?? ["", ...Object.keys(expandedRef.current).filter((d) => expandedRef.current[d])];
    for (const dir of dirs) void loadDir(dir, ac.signal);
  };

  useEffect(() => {
    setTreeMap({});
    setExpanded({});
    setReviewDiffs([]);
    setGitChanges([]);
    refreshExpandedDirs([""]);
    return () => { dirRequestRef.current?.abort(); };
  }, [state.workspaceRoot]);

  useEffect(() => {
    refreshExpandedDirs();
  }, [state.checkpoints.length]);

  useEffect(() => {
    const wasRunning = prevRunningRef.current;
    prevRunningRef.current = isAgentRunning;
    if (wasRunning && !isAgentRunning) {
      refreshExpandedDirs();
      void loadGitChanges();
    }
  }, [isAgentRunning]);

  useEffect(() => {
    void loadGitChanges();
    return () => gitRequest.current?.abort();
  }, [state.workspaceRoot, activeTab === "review", state.checkpoints.length]);

  const openSingletonTab = (
    kind: "files" | "review" | "browser" | "side_chat" | "terminal" | "workflow" | "deliverables",
    title: string,
  ) => {
    setOpenTabs((prev) =>
      prev.some((t) => t.id === kind) ? prev : [...prev, { id: kind, title, kind, path: "", content: "" }],
    );
    setActiveTab(kind);
  };

  const openNewBrowserTab = (initialUrl = "", title = "新标签页") => {
    const id = `browser:${Date.now()}`;
    setOpenTabs((prev) => [...prev, { id, title, kind: "browser", path: initialUrl, content: "" }]);
    setActiveTab(id);
  };

  const openPreviewInBrowser = (relPath: string) => {
    const target = `/api/preview/${relPath.replace(/^\/+/, "")}`;
    openNewBrowserTab(target, relPath.split("/").pop() || "预览");
  };

  const toggleDir = (relPath: string) => {
    const next = !expanded[relPath];
    setExpanded((prev) => ({ ...prev, [relPath]: next }));
    if (next) void loadDir(relPath);
  };

  const filteredRootEntries = useMemo(() => {
    const list = treeMap[""] ?? [];
    const q = fileFilter.trim().toLowerCase();
    if (!q) return list;
    return list.filter((e) => e.name.toLowerCase().includes(q) || e.path.toLowerCase().includes(q));
  }, [treeMap, fileFilter]);

  const visibleTreeRows = useMemo<TreeNavRow[]>(() => {
    const out: TreeNavRow[] = [];
    const walk = (dir: string, depth: number) => {
      const entries = dir === "" ? filteredRootEntries : treeMap[dir] ?? [];
      for (const ent of entries) {
        const isOpen = Boolean(expanded[ent.path]);
        out.push({ path: ent.path, depth, isDir: ent.isDir, expanded: isOpen });
        if (ent.isDir && isOpen) {
          walk(ent.path, depth + 1);
        }
      }
    };
    walk("", 0);
    return out;
  }, [filteredRootEntries, treeMap, expanded]);

  const activeFilePath = useMemo(() => {
    const cur = openTabs.find((t) => t.id === activeTab);
    return cur?.kind === "file" ? cur.path : null;
  }, [openTabs, activeTab]);

  const { activePath: treeActivePath, handleKeyDown: handleTreeKeyDown, registerRow: registerTreeRow, setFocusedPath: setTreeFocusedPath } =
    useRovingTree(visibleTreeRows, {
      selectedPath: activeFilePath,
      onActivate: (row) => (row.isDir ? toggleDir(row.path) : onOpenFileTab(row.path)),
      onToggleDir: (row) => toggleDir(row.path),
    });

  const openNewTerminalTab = () => {
    const idx = termCounterRef.current++;
    const id = `terminal:${idx}`;
    const title = idx === 1 ? "终端" : `终端 ${idx}`;
    setOpenTabs((prev) => [...prev, { id, title, kind: "terminal", path: "", content: "" }]);
    setActiveTab(id);
  };

  const enterEditMode = async (tab: OpenWorkbenchTab) => {
    if (!tab.truncated) {
      if (editDrafts[tab.id] === undefined) {
        setEditDrafts((prev) => ({ ...prev, [tab.id]: tab.content }));
      }
      setFileViewMode((prev) => ({ ...prev, [tab.id]: "edit" }));
      return;
    }
    setLoadingFullFileId(tab.id);
    setPanelError(null);
    try {
      const res = await fetch(`/api/file?path=${encodeURIComponent(tab.path)}&full=1`);
      const data = (await res.json().catch(() => ({}))) as {
        content?: string; truncated?: boolean; totalBytes?: number; error?: string;
      };
      if (!res.ok || typeof data.content !== "string") {
        setPanelError(data.error || "加载完整文件内容失败");
        return;
      }
      const nextTruncated = Boolean(data.truncated);
      const nextBytes = typeof data.totalBytes === "number" ? data.totalBytes : tab.totalBytes;
      setOpenTabs((prev) =>
        prev.map((t) => (t.id === tab.id ? { ...t, content: data.content!, truncated: nextTruncated, totalBytes: nextBytes } : t)),
      );
      setEditDrafts((prev) => ({ ...prev, [tab.id]: data.content! }));
      setFileViewMode((prev) => ({ ...prev, [tab.id]: "edit" }));
    } catch (err) {
      setPanelError(`加载完整文件失败: ${(err as Error).message}`);
    } finally {
      setLoadingFullFileId(null);
    }
  };

  const saveEditedFile = async (tab: OpenWorkbenchTab) => {
    if (tab.truncated) {
      setPanelError("该文件超过 2MB，已禁止内置保存以防截断丢失数据，请使用外部编辑器打开");
      return;
    }
    const draft = editDrafts[tab.id];
    if (draft === undefined || savingFile) return;
    setSavingFile(true);
    setPanelError(null);
    try {
      const res = await fetch("/api/file/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: tab.path, content: draft }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        setPanelError(d.error || "保存文件失败");
        return;
      }
      setOpenTabs((prev) => prev.map((t) => (t.id === tab.id ? { ...t, content: draft } : t)));
      setEditDrafts((prev) => {
        const next = { ...prev };
        delete next[tab.id];
        return next;
      });
      void loadGitChanges();
    } catch (err) {
      setPanelError(`保存失败: ${(err as Error).message}`);
    } finally {
      setSavingFile(false);
    }
  };

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCtxMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [ctxMenu]);

  const openFileExternally = async (editor: "vscode" | "explorer" | "default", relPath?: string) => {
    try {
      const fullPath = normalizeWorkspaceFullPath(state.workspaceRoot, relPath);
      if (editor === "explorer") {
        await fetch("/api/open-explorer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: fullPath }),
        });
      } else {
        await fetch("/api/open-in-editor", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ target: editor, path: fullPath }),
        });
      }
    } catch {
      setPanelError("打开外部应用失败");
    }
  };

  const copyFileContentToClipboard = async (relPath: string) => {
    try {
      const res = await fetch(`/api/file?path=${encodeURIComponent(relPath)}`);
      const data = (await res.json()) as { content?: string; error?: string };
      if (!res.ok || typeof data.content !== "string") {
        setPanelError(data.error || "读取文件内容失败");
        return;
      }
      await navigator.clipboard?.writeText(data.content);
    } catch {
      setPanelError("复制文件内容失败");
    }
  };

  const renderTree = (dir: string, depth = 0, highlightPath?: string): React.ReactNode => {
    const entries = dir === "" ? filteredRootEntries : treeMap[dir] ?? [];
    return entries.map((ent) => {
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
              if (ent.isDir) toggleDir(ent.path);
              else onOpenFileTab(ent.path);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const menuW = 196;
              const menuH = ent.isDir ? 210 : 270;
              const x = Math.min(e.clientX, window.innerWidth - menuW - 12);
              const y = Math.min(e.clientY, window.innerHeight - menuH - 12);
              setCtxMenu({ x: Math.max(8, x), y: Math.max(8, y), entry: ent });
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
                    openPreviewInBrowser(ent.path);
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
              {renderTree(ent.path, depth + 1, highlightPath)}
            </div>
          )}
        </div>
      );
    });
  };

  const currentOpenTab = openTabs.find((t) => t.id === activeTab) ?? openTabs[0];

  const renderTabIcon = (ot: OpenWorkbenchTab) => {
    switch (ot.kind) {
      case "files":
        return <Folder className="h-3.5 w-3.5 text-[var(--dc-muted)]" />;
      case "browser":
        return <Globe className="h-3.5 w-3.5 text-[var(--dc-muted)]" />;
      case "review":
        return <GitCompare className="h-3.5 w-3.5 text-[var(--dc-ok)]" />;
      case "side_chat":
        return <MessageSquare className="h-3.5 w-3.5 text-[var(--dc-brand)]" />;
      case "workflow":
        return <Workflow className="h-3.5 w-3.5 text-[var(--dc-info)]" />;
      case "deliverables":
        return <Layers className="h-3.5 w-3.5 text-[var(--dc-brand)]" />;
      case "terminal":
        return <Terminal className="h-3.5 w-3.5 text-[var(--dc-muted)]" />;
      default: {
        const badge = getFileBadge(ot.path, ot.kind);
        return <span className={`font-mono text-[11px] font-bold ${badge.colorClass}`}>{badge.label}</span>;
      }
    }
  };

  return (
    <aside className="relative flex h-full w-full flex-col bg-[var(--dc-bg)]">
      {/* Fully Dynamic Closeable Multi-Tab Bar — exact h-11 alignment */}
      <div className={`flex h-11 shrink-0 items-center border-b border-[var(--dc-border)] bg-[var(--dc-surface-2)] pl-2 ${isElectron ? (isMacElectron ? "electron-drag pr-2" : "electron-drag pr-[152px]") : "pr-2"}`}>
        <div className={`no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto ${isElectron ? "electron-no-drag" : ""}`}>
          {openTabs.map((ot) => {
            const isAct = currentOpenTab?.id === ot.id;
            return (
              <div
                key={ot.id}
                ref={isAct ? activeTabElRef : null}
                onClick={() => setActiveTab(ot.id)}
                className={`group inline-flex shrink-0 items-center gap-1.5 rounded-xl px-2.5 py-1 text-[12px] transition-colors cursor-pointer ${
                  isAct
                    ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-[var(--dc-shadow-sm)] ring-1 ring-[var(--dc-border)]"
                    : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
                }`}
              >
                {renderTabIcon(ot)}
                <span className="max-w-[116px] truncate">{ot.title}</span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(ot.id);
                  }}
                  title="关闭标签页"
                  className={`rounded p-0.5 text-[var(--dc-muted)] hover:bg-[var(--dc-active)] hover:text-[var(--dc-text)] cursor-pointer ${
                    isAct ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                  }`}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>

        {/* Action Menu Button */}
        <div className={`relative ml-1 flex shrink-0 items-center gap-0.5 ${isElectron ? "electron-no-drag" : ""}`}>
          <button
            type="button"
            title="成果实时预览（Markdown / Mermaid 图 / HTML 原型）"
            onClick={() => openSingletonTab("deliverables", "成果预览")}
            className={`rounded-md p-1.5 cursor-pointer outline-none ${activeTab === "deliverables" ? "bg-[var(--dc-brand-soft)] text-[var(--dc-brand-ink)]" : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-brand)]"}`}
          >
            <Layers className="h-3.5 w-3.5" />
          </button>
          {experimentalWorkflows && (
            <button
              type="button"
              title="在右侧栏打开节点编排（与当前对话联动）"
              onClick={() => openSingletonTab("workflow", "节点编排")}
              className={`rounded-md p-1.5 cursor-pointer outline-none ${activeTab === "workflow" ? "bg-[var(--dc-brand-soft)] text-[var(--dc-brand-ink)]" : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-brand)]"}`}
            >
              <Workflow className="h-3.5 w-3.5" />
            </button>
          )}
          <DropdownMenu open={showPlusMenu} onOpenChange={setShowPlusMenu}>
            <DropdownMenuTrigger asChild>
              <button type="button" title="新建工作台标签页" className={`rounded-md p-1.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer outline-none ${showPlusMenu ? "bg-[var(--dc-active)] text-[var(--dc-text)]" : ""}`}>
                <Plus className="h-4 w-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="bottom" sideOffset={6} className="w-56">
              <DropdownMenuItem onSelect={() => openSingletonTab("deliverables", "成果预览")} className="justify-between">
                <span className="inline-flex items-center gap-2.5"><Layers className="h-4 w-4 text-[var(--dc-brand)]" /><span>成果实时预览</span></span>
              </DropdownMenuItem>
              {experimentalWorkflows && (
                <DropdownMenuItem onSelect={() => openSingletonTab("workflow", "节点编排")} className="justify-between">
                  <span className="inline-flex items-center gap-2.5"><Workflow className="h-4 w-4 text-[var(--dc-brand)]" /><span>节点编排（联动对话）</span></span>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => openSingletonTab("side_chat", "侧边聊天")} className="justify-between">
                <span className="inline-flex items-center gap-2.5"><MessageSquare className="h-4 w-4 text-[var(--dc-muted)]" /><span>侧边聊天</span></span>
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!isGitRepo} onSelect={() => openSingletonTab("review", "审查")} className="justify-between">
                <span className="inline-flex items-center gap-2.5"><GitCompare className="h-4 w-4 text-[var(--dc-muted)]" /><span>审查</span></span>
                {!isGitRepo ? <span className="text-[11px] text-[var(--dc-muted)]">不是 Git 仓库</span> : <span className="font-mono text-[11px] text-[var(--dc-muted)]">{gitChanges.length}</span>}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openNewTerminalTab()} className="justify-between">
                <span className="inline-flex items-center gap-2.5"><Terminal className="h-4 w-4 text-[var(--dc-muted)]" /><span>终端</span></span>
                <span className="font-mono text-[11px] text-[var(--dc-muted)]">Ctrl+`</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openNewBrowserTab()} className="justify-between">
                <span className="inline-flex items-center gap-2.5"><Globe className="h-4 w-4 text-[var(--dc-muted)]" /><span>浏览器</span></span>
                <span className="font-mono text-[11px] text-[var(--dc-muted)]">Ctrl+T</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openSingletonTab("files", "文件")} className="justify-between">
                <span className="inline-flex items-center gap-2.5"><Folder className="h-4 w-4 text-[var(--dc-muted)]" /><span>文件</span></span>
                <span className="font-mono text-[11px] text-[var(--dc-muted)]">Ctrl+P</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Tab Content */}
      <div className="relative flex-1 overflow-hidden">
        {panelError && (
          <div className="px-3 pt-2">
            <InlineFeedbackBanner message={panelError} onDismiss={() => setPanelError(null)} />
          </div>
        )}
        {openTabs
          .filter((t) => t.kind === "browser")
          .map((bt) => (
            <div key={bt.id} className={currentOpenTab?.id === bt.id ? "h-full w-full" : "hidden"}>
              <PreviewBrowserPane
                isElectron={isElectron}
                initialUrl={bt.path}
                onTitleChange={(nextTitle) => {
                  setOpenTabs((prev) =>
                    prev.map((t) => (t.id === bt.id && t.title !== nextTitle ? { ...t, title: nextTitle } : t)),
                  );
                }}
              />
            </div>
          ))}
        {!currentOpenTab ? (
          <div className="flex h-full flex-col items-center justify-center p-6 text-center text-[var(--dc-muted)]">
            <div className="text-[13px] text-[var(--dc-text-2)]">右侧工作台已清空</div>
            <button
              onClick={() => openSingletonTab("files", "文件")}
              className="mt-2 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-3 py-1.5 text-[12px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
            >
              打开文件树
            </button>
          </div>
        ) : currentOpenTab.kind === "browser" ? null : currentOpenTab.kind === "terminal" ? (
          <Suspense fallback={<div className="flex h-full items-center justify-center text-[12px] text-[var(--dc-muted)]">加载终端中...</div>}>
            <TerminalDrawer
              embedded
              workspaceRoot={state.workspaceRoot}
              termId={currentOpenTab.id}
              onClose={() => onCloseTab(currentOpenTab.id)}
            />
          </Suspense>
        ) : currentOpenTab.kind === "deliverables" ? (
          <DeliverablePreviewPane
            workspaceRoot={state.workspaceRoot}
            onOpenFileTab={onOpenFileTab}
            onOpenInBrowserTab={openPreviewInBrowser}
          />
        ) : currentOpenTab.kind === "workflow" ? (
          <WorkflowSidePane
            sessionId={state.sessionId}
            sessionGoalHint={sessionGoalHint}
            onSendToChat={(text) => {
              if (onSendWorkflowToChat) onSendWorkflowToChat(text);
              else onQuickCommand(text);
            }}
            onOpenFullStudio={() => onOpenWorkflowStudio?.()}
          />
        ) : currentOpenTab.kind === "side_chat" ? (
          <SideChatPane
            state={state}
            models={models}
            onQuickCommand={onQuickCommand}
            onReportError={setPanelError}
          />
        ) : currentOpenTab.kind === "review" ? (
          <GitReviewPane
            isGitRepo={isGitRepo}
            gitChanges={gitChanges}
            reviewDiffs={reviewDiffs}
            reviewLoading={reviewLoading}
            onRefresh={loadGitChanges}
          />
        ) : currentOpenTab.kind === "diff" || currentOpenTab.kind === "file" ? (
          (() => {
            const isMd = currentOpenTab.kind === "file" && /\.(md|markdown)$/i.test(currentOpenTab.path);
            const isHtml = currentOpenTab.kind === "file" && /\.(html?|htm)$/i.test(currentOpenTab.path);
            const isImage =
              currentOpenTab.kind === "file" &&
              /\.(png|jpe?g|webp|gif|bmp|ico|svg)$/i.test(currentOpenTab.path);
            const isSvg = currentOpenTab.kind === "file" && /\.svg$/i.test(currentOpenTab.path);
            const isPdf = currentOpenTab.kind === "file" && /\.pdf$/i.test(currentOpenTab.path);
            const isCsv = currentOpenTab.kind === "file" && /\.(csv|tsv)$/i.test(currentOpenTab.path);
            const mode =
              fileViewMode[currentOpenTab.id] ?? (isMd || isHtml || isImage || isPdf || isCsv ? "preview" : "source");
            const previewUrl =
              isImage || isPdf
                ? `/api/preview/${encodeURIComponent(currentOpenTab.path.replace(/\\/g, "/")).replace(/%2F/g, "/")}`
                : "";
            const draft = editDrafts[currentOpenTab.id];
            const isDirty = draft !== undefined && draft !== currentOpenTab.content;
            const segments = currentOpenTab.path.split(/[\\/]/).filter(Boolean);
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
                    {currentOpenTab.kind === "file" && mode === "edit" && isDirty && (
                      <button
                        onClick={() => void saveEditedFile(currentOpenTab)}
                        disabled={savingFile || Boolean(currentOpenTab.truncated)}
                        title={currentOpenTab.truncated ? "文件超过 2MB，已禁用保存以防截断丢失" : "保存修改 (Ctrl+S)"}
                        className="inline-flex items-center gap-1 rounded-lg bg-[var(--dc-brand)] px-2.5 py-1 text-[12px] font-medium text-[var(--dc-accent-fg)] hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                      >
                        {savingFile ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                        <span>保存</span>
                      </button>
                    )}
                    {currentOpenTab.kind === "file" && !isPdf && (!isImage || isSvg) && (
                      <button
                        disabled={loadingFullFileId === currentOpenTab.id}
                        onClick={() => {
                          if (mode === "edit") {
                            setFileViewMode((prev) => ({
                              ...prev,
                              [currentOpenTab.id]: isMd || isCsv ? "preview" : "source",
                            }));
                          } else {
                            void enterEditMode(currentOpenTab);
                          }
                        }}
                        title={mode === "edit" ? "退出编辑模式" : "直接编辑此文件 (Ctrl+S 保存)"}
                        className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] transition-colors cursor-pointer disabled:opacity-50 ${
                          mode === "edit"
                            ? "bg-[var(--dc-accent)] font-medium text-[var(--dc-accent-fg)]"
                            : "text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)]"
                        }`}
                      >
                        {loadingFullFileId === currentOpenTab.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Pencil className="h-3 w-3" />}
                        <span>{mode === "edit" ? "完成" : "编辑"}</span>
                      </button>
                    )}
                    {isHtml && mode !== "preview" && (
                      <button
                        onClick={() => openPreviewInBrowser(currentOpenTab.path)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-wn-border)] bg-[var(--dc-wn-soft)] px-2 py-1 text-[12px] font-medium text-[var(--dc-wn-ink)] hover:opacity-90 cursor-pointer"
                      >
                        <Globe className="h-3.5 w-3.5" /> 预览
                      </button>
                    )}
                    <button
                      onClick={() => {
                        setShowFileDrawer((v) => !v);
                        if (!treeMap[""]) void loadDir("");
                      }}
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
                      onClick={() => {
                        setLastPreviewTabId(currentOpenTab.id);
                        setShowFileDrawer(false);
                        openSingletonTab("files", "文件");
                      }}
                      title="隐藏代码预览，返回文件树"
                      className="rounded-lg bg-[var(--dc-surface-2)] p-1.5 text-[var(--dc-text-2)] ring-1 ring-[var(--dc-border)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
                    >
                      <PanelLeftClose className="h-3.5 w-3.5" />
                    </button>
                    {(isMd || isHtml || isSvg || isCsv) && (
                      <button
                        onClick={() =>
                          setFileViewMode((prev) => ({
                            ...prev,
                            [currentOpenTab.id]: mode === "preview" ? "source" : "preview",
                          }))
                        }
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
                      onClick={() => void openFileExternally("vscode", currentOpenTab.path)}
                      title="在 VS Code 中打开此文件"
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--dc-border)] bg-[var(--dc-surface)] px-2.5 py-1 text-[12px] text-[var(--dc-text-2)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
                    >
                      <ExternalLink className="h-3 w-3 text-[var(--dc-brand)]" />
                      <span>打开</span>
                    </button>
                  </div>
                </div>

                <div className="relative flex-1 overflow-hidden">
                  {currentOpenTab.kind === "diff" ? (
                    <div className="h-full overflow-y-auto p-3.5">
                      <DiffView diff={currentOpenTab.content} filePath={currentOpenTab.path} maxLines={500} />
                    </div>
                  ) : mode === "edit" ? (
                    <div className="flex h-full flex-col overflow-hidden">
                      {currentOpenTab.truncated && (
                        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--dc-wn-border)] bg-[var(--dc-wn-soft)] px-3.5 py-2 text-[12px] text-[var(--dc-wn-ink)]">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--dc-wn)]" />
                          <span>
                            文件体积超过 2MB{currentOpenTab.totalBytes ? `（约 ${(currentOpenTab.totalBytes / 1024 / 1024).toFixed(2)} MB）` : ""}，为避免截断覆盖造成数据丢失，已禁用内置保存，请点击右上角「打开」在外部编辑器中编辑。
                          </span>
                        </div>
                      )}
                      <div className="min-h-0 flex-1 overflow-hidden">
                        <Suspense fallback={<div className="flex h-full items-center justify-center text-[12px] text-[var(--dc-muted)]">加载编辑器中...</div>}>
                          {isMd ? (
                            <div className="grid h-full grid-cols-2 divide-x divide-[var(--dc-border)]">
                              <CodeEditor
                                value={draft ?? currentOpenTab.content}
                                filePath={currentOpenTab.path}
                                readOnly={Boolean(currentOpenTab.truncated)}
                                onChange={(val) => setEditDrafts((prev) => ({ ...prev, [currentOpenTab.id]: val }))}
                                onSave={() => { if (!currentOpenTab.truncated) void saveEditedFile(currentOpenTab); }}
                              />
                              <div className="h-full overflow-y-auto bg-[var(--dc-bg)] px-6 py-5">
                                <MarkdownView content={draft ?? currentOpenTab.content} />
                              </div>
                            </div>
                          ) : (
                            <CodeEditor
                              value={draft ?? currentOpenTab.content}
                              filePath={currentOpenTab.path}
                              readOnly={Boolean(currentOpenTab.truncated)}
                              onChange={(val) => setEditDrafts((prev) => ({ ...prev, [currentOpenTab.id]: val }))}
                              onSave={() => { if (!currentOpenTab.truncated) void saveEditedFile(currentOpenTab); }}
                            />
                          )}
                        </Suspense>
                      </div>
                    </div>
                  ) : isPdf ? (
                    <div className="flex h-full flex-col bg-[var(--dc-surface-2)]">
                      <iframe
                        src={previewUrl}
                        title={currentOpenTab.title}
                        className="h-full w-full border-0"
                      />
                    </div>
                  ) : isCsv && mode === "preview" ? (
                    <DataTablePreview content={currentOpenTab.content} filePath={currentOpenTab.path} />
                  ) : isImage && mode === "preview" ? (
                    <div className="flex h-full flex-col items-center justify-center overflow-auto bg-[var(--dc-surface-2)] p-8">
                      <ZoomableImage
                        src={previewUrl}
                        alt={currentOpenTab.title}
                        downloadName={currentOpenTab.title}
                        className="max-h-[70vh] max-w-full rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface)] object-contain shadow-[var(--dc-shadow-card)]"
                      />
                      <div className="mt-3 font-mono text-[11px] text-[var(--dc-muted)]">
                        {currentOpenTab.path} · 点击图片支持滚轮缩放与下载
                      </div>
                    </div>
                  ) : isHtml && mode === "preview" ? (
                    <InlineHtmlPreview
                      relPath={currentOpenTab.path}
                      title={currentOpenTab.title}
                      onOpenExternal={() => openPreviewInBrowser(currentOpenTab.path)}
                    />
                  ) : isMd && mode === "preview" ? (
                    <div className="h-full overflow-y-auto">
                      <div className="mx-auto max-w-3xl px-7 py-6">
                        <MarkdownView content={currentOpenTab.content} />
                      </div>
                    </div>
                  ) : (
                    <Suspense
                      fallback={
                        <div className="flex h-full items-center justify-center text-[12px] text-[var(--dc-muted)]">
                          加载代码预览中...
                        </div>
                      }
                    >
                      <CodeEditor
                        value={currentOpenTab.content}
                        filePath={currentOpenTab.path}
                        readOnly
                      />
                    </Suspense>
                  )}

                  {/* Floating In-App File Tree Drawer Overlay */}
                  {showFileDrawer && (
                    <div className="absolute top-0 right-0 bottom-0 z-30 flex w-64 flex-col border-l border-[var(--dc-border)] bg-[var(--dc-surface)] shadow-[var(--dc-shadow-lg)]">
                      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--dc-border)] px-3">
                        <span className="text-[12px] font-medium text-[var(--dc-text-2)]">工作区文件</span>
                        <button
                          type="button"
                          onClick={() => setShowFileDrawer(false)}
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
                            onChange={(e) => setFileFilter(e.target.value)}
                            placeholder="筛选文件..."
                            className="w-full bg-transparent text-[12px] text-[var(--dc-text)] outline-none placeholder:text-[var(--dc-subtle)]"
                          />
                        </div>
                      </div>
                      <div className="flex-1 overflow-y-auto px-1.5 py-1">
                        {renderTree("", 0, currentOpenTab.path)}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })()
        ) : currentOpenTab.kind === "files" ? (
          <div className="flex h-full flex-col bg-[var(--dc-bg)]">
            <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--dc-border)] px-3.5 font-mono text-[12px] text-[var(--dc-muted)]">
              <span>/</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => { refreshExpandedDirs(); void loadGitChanges(); }}
                  title="刷新文件树"
                  className="rounded-md p-1 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
                {lastPreviewTabId && openTabs.some((t) => t.id === lastPreviewTabId) && (
                  <button
                    type="button"
                    onClick={() => setActiveTab(lastPreviewTabId)}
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
                  onChange={(e) => setFileFilter(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && /^https?:\/\//i.test(fileFilter.trim())) {
                      const target = fileFilter.trim();
                      setFileFilter("");
                      let title = "浏览器";
                      try {
                        title = new URL(target).host || "浏览器";
                      } catch {
                        // ignore
                      }
                      openNewBrowserTab(target, title);
                    }
                  }}
                  placeholder="筛选文件..."
                  className="w-full bg-transparent text-[12px] text-[var(--dc-text)] outline-none placeholder:text-[var(--dc-subtle)]"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-2 py-1">
              {(treeMap[""] ?? []).length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center py-20 text-center text-[var(--dc-muted)]">
                  <Folder className="mb-2.5 h-8 w-8 stroke-[1.5] text-[var(--dc-subtle)]" />
                  <div className="text-[13px] font-medium text-[var(--dc-text-2)]">当前工作区暂无文件</div>
                  <div className="mt-1 text-[12px] text-[var(--dc-muted)]">
                    在左侧让 DanCoder 创建文件后会实时出现在这里
                  </div>
                </div>
              ) : (
                <div>{renderTree("")}</div>
              )}
            </div>
          </div>
        ) : null}
      </div>
      {/* Native-style Custom Context Menu for File Tree */}
      {ctxMenu && (
        <FileTreeContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          entry={ctxMenu.entry}
          workspaceRoot={state.workspaceRoot}
          onAttachFile={onAttachFile}
          onOpenExternally={(editor, relPath) => void openFileExternally(editor, relPath)}
          onOpenFileTab={onOpenFileTab}
          onCopyContent={(relPath) => void copyFileContentToClipboard(relPath)}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </aside>
  );
};
