import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  Folder,
  FolderOpen,
  GitCompare,
  Globe,
  Loader2,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Terminal,
  Workflow,
  X,
} from "lucide-react";
import type { AppState, FileEntry, GitChange } from "../types";
import { DiffView, MarkdownView } from "./MarkdownView";
import { GitReviewPane } from "./workbench/GitReviewPane";
import { SideChatPane } from "./workbench/SideChatPane";
import { useUIStore } from "../stores/uiStore";
import { PreviewBrowserPane } from "./workbench/PreviewBrowserPane";
import { WorkflowSidePane } from "./workbench/WorkflowSidePane";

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
  kind: "files" | "file" | "diff" | "review" | "browser" | "side_chat" | "terminal" | "workflow";
  path: string;
  content: string;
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
        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] bg-blue-50 font-mono text-[8.5px] font-bold tracking-tighter text-blue-600">
          TS
        </span>
      );
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return (
        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] bg-amber-50 font-mono text-[8.5px] font-bold tracking-tighter text-amber-600">
          JS
        </span>
      );
    case "json":
      return (
        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center font-mono text-[11px] font-semibold text-orange-500">
          {"{}"}
        </span>
      );
    case "py":
      return (
        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] bg-emerald-50 font-mono text-[8.5px] font-bold tracking-tighter text-emerald-600">
          PY
        </span>
      );
    case "css":
    case "scss":
      return (
        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] bg-sky-50 font-mono text-[8.5px] font-bold tracking-tighter text-sky-600">
          #
        </span>
      );
    case "html":
    case "htm":
      return (
        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center font-mono text-[10px] font-bold text-orange-500">
          &lt;&gt;
        </span>
      );
    case "md":
    case "markdown":
      return <FileText className="h-3.5 w-3.5 shrink-0 text-zinc-500" />;
    default:
      return <FileText className="h-3.5 w-3.5 shrink-0 text-zinc-400" />;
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
  const [treeMap, setTreeMap] = useState<Record<string, FileEntry[]>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [fileFilter, setFileFilter] = useState("");
  const [showFileDrawer, setShowFileDrawer] = useState(false);
  const [lastPreviewTabId, setLastPreviewTabId] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; entry: FileEntry } | null>(null);
  const [fileViewMode, setFileViewMode] = useState<Record<string, "preview" | "source" | "edit">>({});
  const [editDrafts, setEditDrafts] = useState<Record<string, string>>({});
  const [savingFile, setSavingFile] = useState(false);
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
  const plusMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    activeTabElRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
  }, [activeTab, openTabs.length]);

  const loadDir = async (dir: string) => {
    try {
      const res = await fetch(`/api/files?dir=${encodeURIComponent(dir)}`);
      const data = (await res.json()) as { entries?: FileEntry[] };
      setTreeMap((prev) => ({ ...prev, [dir]: data.entries ?? [] }));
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

  useEffect(() => {
    setTreeMap({});
    setExpanded({});
    setReviewDiffs([]);
    setGitChanges([]);
  }, [state.workspaceRoot]);

  const refreshExpandedDirs = () => {
    void loadDir("");
    for (const dir of Object.keys(expanded)) {
      if (expanded[dir]) void loadDir(dir);
    }
  };

  useEffect(() => {
    refreshExpandedDirs();
  }, [state.workspaceRoot, state.checkpoints.length, state.usage.totalTokens]);

  useEffect(() => {
    void loadGitChanges();
    return () => gitRequest.current?.abort();
  }, [state.workspaceRoot, activeTab === "review", state.checkpoints.length, activeTab === "review" ? null : state.usage.totalTokens]);

  useEffect(() => {
    if (!showPlusMenu) return;
    const onDown = (e: MouseEvent) => {
      if (plusMenuRef.current && !plusMenuRef.current.contains(e.target as Node)) {
        setShowPlusMenu(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [showPlusMenu]);

  const openSingletonTab = (
    kind: "files" | "review" | "browser" | "side_chat" | "terminal" | "workflow",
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

  const saveEditedFile = async (tab: OpenWorkbenchTab) => {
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
      const res = await fetch(`/api/file-content?path=${encodeURIComponent(relPath)}`);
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
                ? "bg-zinc-100 font-medium text-zinc-900"
                : "text-zinc-700 hover:bg-zinc-100/90"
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
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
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
                  className="hidden rounded border border-zinc-200 bg-white px-1.5 py-0.5 text-[10px] text-orange-600 hover:bg-orange-50 group-hover:inline-block cursor-pointer"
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
                className="hidden rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-blue-600 hover:bg-blue-600 hover:text-white group-hover:inline-block cursor-pointer"
              >
                @
              </button>
            </div>
          </div>
          {ent.isDir && isOpen && (
            <div className="relative">
              <span
                style={{ left: `${14 + depth * 16}px` }}
                className="pointer-events-none absolute top-0 bottom-0 w-px bg-zinc-200/75"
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
        return <Folder className="h-3.5 w-3.5 text-zinc-500" />;
      case "browser":
        return <Globe className="h-3.5 w-3.5 text-zinc-500" />;
      case "review":
        return <GitCompare className="h-3.5 w-3.5 text-emerald-600" />;
      case "side_chat":
        return <MessageSquare className="h-3.5 w-3.5 text-blue-600" />;
      case "workflow":
        return <Workflow className="h-3.5 w-3.5 text-indigo-600" />;
      case "terminal":
        return <Terminal className="h-3.5 w-3.5 text-zinc-500" />;
      default: {
        const badge = getFileBadge(ot.path, ot.kind);
        return <span className={`font-mono text-[10px] font-bold ${badge.colorClass}`}>{badge.label}</span>;
      }
    }
  };

  return (
    <aside className="relative flex h-full w-full flex-col bg-white">
      {/* Fully Dynamic Closeable Multi-Tab Bar — exact h-11 alignment */}
      <div className={`flex h-11 shrink-0 items-center border-b border-[#EAEAEA] bg-[#FAFAFA] pl-2 ${isElectron ? "electron-drag pr-[152px]" : "pr-2"}`}>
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
                    ? "bg-white font-medium text-zinc-900 shadow-[var(--dc-shadow-sm)] ring-1 ring-[var(--dc-border)]"
                    : "text-zinc-500 hover:bg-zinc-200/50 hover:text-zinc-800"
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
                  className={`rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 cursor-pointer ${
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
        <div className={`relative ml-1 flex shrink-0 items-center gap-0.5 ${isElectron ? "electron-no-drag" : ""}`} ref={plusMenuRef}>
          {experimentalWorkflows && (
            <button
              type="button"
              title="在右侧栏打开节点编排（与当前对话联动）"
              onClick={() => openSingletonTab("workflow", "节点编排")}
              className={`rounded-md p-1.5 cursor-pointer outline-none ${activeTab === "workflow" ? "bg-indigo-50 text-indigo-600" : "text-zinc-500 hover:bg-zinc-200/70 hover:text-indigo-600"}`}
            >
              <Workflow className="h-3.5 w-3.5" />
            </button>
          )}
          <DropdownMenu open={showPlusMenu} onOpenChange={setShowPlusMenu}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                title="新建工作台标签页"
                className={`rounded-md p-1.5 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 cursor-pointer outline-none ${showPlusMenu ? "bg-zinc-200/70 text-zinc-900" : ""}`}
              >
                <Plus className="h-4 w-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="bottom" sideOffset={6} className="w-56">
              {experimentalWorkflows && (
                <DropdownMenuItem onSelect={() => openSingletonTab("workflow", "节点编排")} className="justify-between">
                  <span className="inline-flex items-center gap-2.5"><Workflow className="h-4 w-4 text-indigo-600" /><span>节点编排（联动对话）</span></span>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => openSingletonTab("side_chat", "侧边聊天")} className="justify-between">
                <span className="inline-flex items-center gap-2.5">
                  <MessageSquare className="h-4 w-4 text-zinc-500" />
                  <span>侧边聊天</span>
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!isGitRepo}
                onSelect={() => openSingletonTab("review", "审查")}
                className="justify-between"
              >
                <span className="inline-flex items-center gap-2.5">
                  <GitCompare className="h-4 w-4 text-zinc-500" />
                  <span>审查</span>
                </span>
                {!isGitRepo ? (
                  <span className="text-[11px] text-zinc-400">不是 Git 仓库</span>
                ) : (
                  <span className="font-mono text-[11px] text-zinc-400">{gitChanges.length}</span>
                )}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openNewTerminalTab()} className="justify-between">
                <span className="inline-flex items-center gap-2.5">
                  <Terminal className="h-4 w-4 text-zinc-500" />
                  <span>终端</span>
                </span>
                <span className="font-mono text-[11px] text-zinc-400">Ctrl+`</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openNewBrowserTab()} className="justify-between">
                <span className="inline-flex items-center gap-2.5">
                  <Globe className="h-4 w-4 text-zinc-500" />
                  <span>浏览器</span>
                </span>
                <span className="font-mono text-[11px] text-zinc-400">Ctrl+T</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openSingletonTab("files", "文件")} className="justify-between">
                <span className="inline-flex items-center gap-2.5">
                  <Folder className="h-4 w-4 text-zinc-500" />
                  <span>文件</span>
                </span>
                <span className="font-mono text-[11px] text-zinc-400">Ctrl+P</span>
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
          <div className="flex h-full flex-col items-center justify-center p-6 text-center text-zinc-400">
            <div className="text-[13px] text-zinc-500">右侧工作台已清空</div>
            <button
              onClick={() => openSingletonTab("files", "文件")}
              className="mt-2 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12px] text-zinc-700 hover:bg-zinc-50 cursor-pointer"
            >
              打开文件树
            </button>
          </div>
        ) : currentOpenTab.kind === "browser" ? null : currentOpenTab.kind === "terminal" ? (
          <Suspense fallback={<div className="flex h-full items-center justify-center text-[12px] text-zinc-400">加载终端中...</div>}>
            <TerminalDrawer
              embedded
              workspaceRoot={state.workspaceRoot}
              termId={currentOpenTab.id}
              onClose={() => onCloseTab(currentOpenTab.id)}
            />
          </Suspense>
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
              fileViewMode[currentOpenTab.id] ?? (isMd || isImage || isPdf || isCsv ? "preview" : "source");
            const previewUrl =
              isImage || isPdf
                ? `/api/preview/${encodeURIComponent(currentOpenTab.path.replace(/\\/g, "/")).replace(/%2F/g, "/")}`
                : "";
            const draft = editDrafts[currentOpenTab.id];
            const isDirty = draft !== undefined && draft !== currentOpenTab.content;
            const segments = currentOpenTab.path.split(/[\\/]/).filter(Boolean);
            return (
              <div className="flex h-full flex-col bg-white">
                {/* File Breadcrumb & Action Bar */}
                <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[#EFEFEF] px-4 text-[12.5px]">
                  <div className="flex min-w-0 items-center gap-1 text-zinc-500">
                    <span className="shrink-0">{wsName}</span>
                    {segments.map((seg, idx) => (
                      <React.Fragment key={idx}>
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-300" />
                        <span
                          className={
                            idx === segments.length - 1
                              ? "inline-flex items-center gap-1.5 truncate font-medium text-zinc-900"
                              : "truncate text-zinc-500"
                          }
                        >
                          <span className="truncate">{seg}</span>
                          {idx === segments.length - 1 && isDirty && (
                            <span title="有未保存修改" className="h-2 w-2 shrink-0 rounded-full bg-amber-500" />
                          )}
                        </span>
                      </React.Fragment>
                    ))}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {currentOpenTab.kind === "file" && mode === "edit" && isDirty && (
                      <button
                        onClick={() => void saveEditedFile(currentOpenTab)}
                        disabled={savingFile}
                        className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-blue-700 disabled:opacity-60 cursor-pointer"
                      >
                        {savingFile ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                        <span>保存</span>
                      </button>
                    )}
                    {currentOpenTab.kind === "file" && !isPdf && (!isImage || isSvg) && (
                      <button
                        onClick={() => {
                          if (mode === "edit") {
                            setFileViewMode((prev) => ({
                              ...prev,
                              [currentOpenTab.id]: isMd || isCsv ? "preview" : "source",
                            }));
                          } else {
                            if (editDrafts[currentOpenTab.id] === undefined) {
                              setEditDrafts((prev) => ({ ...prev, [currentOpenTab.id]: currentOpenTab.content }));
                            }
                            setFileViewMode((prev) => ({ ...prev, [currentOpenTab.id]: "edit" }));
                          }
                        }}
                        title={mode === "edit" ? "退出编辑模式" : "直接编辑此文件 (Ctrl+S 保存)"}
                        className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] transition-colors cursor-pointer ${
                          mode === "edit"
                            ? "bg-zinc-900 font-medium text-white"
                            : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
                        }`}
                      >
                        <Pencil className="h-3 w-3" />
                        <span>{mode === "edit" ? "完成" : "编辑"}</span>
                      </button>
                    )}
                    {isHtml && (
                      <button
                        onClick={() => openPreviewInBrowser(currentOpenTab.path)}
                        className="inline-flex items-center gap-1 rounded-lg border border-orange-200 bg-orange-50 px-2 py-1 text-[11.5px] font-medium text-orange-700 hover:bg-orange-100 cursor-pointer"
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
                          ? "bg-zinc-100 text-zinc-900 ring-1 ring-zinc-200/80"
                          : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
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
                      className="rounded-lg bg-zinc-100 p-1.5 text-zinc-700 ring-1 ring-zinc-200/80 hover:bg-zinc-200/70 hover:text-zinc-900 transition-colors cursor-pointer"
                    >
                      <PanelLeftClose className="h-3.5 w-3.5" />
                    </button>
                    {(isMd || isSvg || isCsv) && (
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
                            ? "bg-zinc-100 text-zinc-900 ring-1 ring-zinc-200/80"
                            : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
                        }`}
                      >
                        {mode === "preview" ? <Code2 className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    )}
                    <button
                      onClick={() => void openFileExternally("vscode", currentOpenTab.path)}
                      title="在 VS Code 中打开此文件"
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-200/90 bg-white px-2.5 py-1 text-[12px] text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 cursor-pointer"
                    >
                      <ExternalLink className="h-3 w-3 text-blue-600" />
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
                    <Suspense fallback={<div className="flex h-full items-center justify-center text-[12px] text-zinc-400">加载编辑器中...</div>}>
                      {isMd ? (
                        /* Markdown Split-Screen Live Editor (CodeMirror 6 + Live Preview) */
                        <div className="grid h-full grid-cols-2 divide-x divide-[#EFEFEF]">
                          <CodeEditor
                            value={draft ?? currentOpenTab.content}
                            filePath={currentOpenTab.path}
                            onChange={(val) =>
                              setEditDrafts((prev) => ({ ...prev, [currentOpenTab.id]: val }))
                            }
                            onSave={() => void saveEditedFile(currentOpenTab)}
                          />
                          <div className="h-full overflow-y-auto bg-white px-6 py-5">
                            <MarkdownView content={draft ?? currentOpenTab.content} />
                          </div>
                        </div>
                      ) : (
                        <CodeEditor
                          value={draft ?? currentOpenTab.content}
                          filePath={currentOpenTab.path}
                          onChange={(val) =>
                            setEditDrafts((prev) => ({ ...prev, [currentOpenTab.id]: val }))
                          }
                          onSave={() => void saveEditedFile(currentOpenTab)}
                        />
                      )}
                    </Suspense>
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
                      <div className="mt-3 font-mono text-[11.5px] text-[var(--dc-muted)]">
                        {currentOpenTab.path} · 点击图片支持滚轮缩放与下载
                      </div>
                    </div>
                  ) : isMd && mode === "preview" ? (
                    <div className="h-full overflow-y-auto">
                      <div className="mx-auto max-w-3xl px-7 py-6">
                        <MarkdownView content={currentOpenTab.content} />
                      </div>
                    </div>
                  ) : (
                    <Suspense
                      fallback={
                        <div className="flex h-full items-center justify-center text-[12px] text-zinc-400">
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
                    <div className="absolute top-0 right-0 bottom-0 z-30 flex w-64 flex-col border-l border-[var(--dc-border)] bg-white shadow-[-8px_0_24px_rgba(0,0,0,0.06)]">
                      <div className="flex h-9 shrink-0 items-center justify-between border-b border-zinc-100 px-3">
                        <span className="text-[12px] font-medium text-zinc-600">工作区文件</span>
                        <button
                          type="button"
                          onClick={() => setShowFileDrawer(false)}
                          title="关闭文件树"
                          className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="px-2.5 pt-2 pb-1.5">
                        <div className="flex items-center gap-1.5 rounded-lg border border-zinc-200/90 bg-[#FAFAFA] px-2.5 py-1 focus-within:border-zinc-300 focus-within:bg-white transition-colors">
                          <Search className="h-3.5 w-3.5 text-zinc-400" />
                          <input
                            value={fileFilter}
                            onChange={(e) => setFileFilter(e.target.value)}
                            placeholder="筛选文件..."
                            className="w-full bg-transparent text-[12px] text-zinc-800 outline-none placeholder:text-zinc-400"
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
          <div className="flex h-full flex-col bg-white">
            <div className="flex h-9 shrink-0 items-center justify-between border-b border-[#EFEFEF] px-3.5 font-mono text-[12px] text-zinc-500">
              <span>/</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => { refreshExpandedDirs(); void loadGitChanges(); }}
                  title="刷新文件树"
                  className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 transition-colors cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
                {lastPreviewTabId && openTabs.some((t) => t.id === lastPreviewTabId) && (
                  <button
                    type="button"
                    onClick={() => setActiveTab(lastPreviewTabId)}
                    title="返回上次代码预览"
                    className="inline-flex items-center gap-1 rounded-lg bg-zinc-100 px-2 py-1 font-sans text-[11.5px] text-zinc-700 ring-1 ring-zinc-200/80 hover:bg-zinc-200/70 hover:text-zinc-900 transition-colors cursor-pointer"
                  >
                    <PanelLeftOpen className="h-3.5 w-3.5" />
                    <span>返回预览</span>
                  </button>
                )}
              </div>
            </div>
            <div className="px-3 pt-2.5 pb-1.5">
              <div className="flex items-center gap-2 rounded-lg border border-zinc-200/90 bg-white px-2.5 py-1.5 focus-within:border-zinc-300 transition-colors">
                <Search className="h-3.5 w-3.5 text-zinc-400" />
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
                  className="w-full bg-transparent text-[12.5px] text-zinc-800 outline-none placeholder:text-zinc-400"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-2 py-1">
              {(treeMap[""] ?? []).length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center py-20 text-center text-zinc-400">
                  <Folder className="mb-2.5 h-8 w-8 stroke-[1.5] text-zinc-300" />
                  <div className="text-[13px] font-medium text-zinc-500">当前工作区暂无文件</div>
                  <div className="mt-1 text-[11.5px] text-zinc-400">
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
        <div
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          className="fixed z-50 w-48 rounded-2xl border border-[var(--dc-border)] bg-white p-1.5 shadow-[var(--dc-shadow-lg)] text-[13px] text-zinc-700"
        >
          <button
            type="button"
            onClick={() => {
              onAttachFile(ctxMenu.entry.isDir ? `${ctxMenu.entry.path}/` : ctxMenu.entry.path);
              setCtxMenu(null);
            }}
            className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
          >
            <span>添加到对话</span>
          </button>
          <button
            type="button"
            onClick={() => {
              void openFileExternally("default", ctxMenu.entry.path);
              setCtxMenu(null);
            }}
            className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
          >
            <ExternalLink className="h-3.5 w-3.5 text-zinc-500" />
            <span>系统默认应用</span>
          </button>
          <button
            type="button"
            onClick={() => {
              void openFileExternally("vscode", ctxMenu.entry.path);
              setCtxMenu(null);
            }}
            className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
          >
            <Code2 className="h-3.5 w-3.5 text-blue-600" />
            <span>VS Code</span>
          </button>

          <div className="my-1 h-px bg-zinc-100" />

          <button
            type="button"
            onClick={() => {
              void openFileExternally("explorer", ctxMenu.entry.path);
              setCtxMenu(null);
            }}
            className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
          >
            <FolderOpen className="h-3.5 w-3.5 text-zinc-500" />
            <span>打开所在文件夹</span>
          </button>
          {!ctxMenu.entry.isDir && (
            <button
              type="button"
              onClick={() => {
                onOpenFileTab(ctxMenu.entry.path);
                setCtxMenu(null);
              }}
              className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
            >
              <Eye className="h-3.5 w-3.5 text-zinc-500" />
              <span>工作台预览</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const full = normalizeWorkspaceFullPath(state.workspaceRoot, ctxMenu.entry.path);
              navigator.clipboard?.writeText(full);
              setCtxMenu(null);
            }}
            className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
          >
            <Copy className="h-3.5 w-3.5 text-zinc-500" />
            <span>复制路径</span>
          </button>
          {!ctxMenu.entry.isDir && (
            <button
              type="button"
              onClick={() => {
                void copyFileContentToClipboard(ctxMenu.entry.path);
                setCtxMenu(null);
              }}
              className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
            >
              <FileText className="h-3.5 w-3.5 text-zinc-500" />
              <span>复制文件内容</span>
            </button>
          )}
        </div>
      )}
    </aside>
  );
};
