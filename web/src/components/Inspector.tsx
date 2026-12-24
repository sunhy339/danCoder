import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import type { AppState, FileEntry, GitChange } from "../types";
import { GitReviewPane } from "./workbench/GitReviewPane";
import { SideChatPane } from "./workbench/SideChatPane";
import { DeliverablePreviewPane } from "./workbench/DeliverablePreviewPane";
import { PreviewBrowserPane } from "./workbench/PreviewBrowserPane";
import { WorkflowSidePane } from "./workbench/WorkflowSidePane";
import { FileTreeContextMenu } from "./workbench/FileTreeContextMenu";
import { InspectorFilesTabPane } from "./workbench/InspectorFileTreePane";
import { InspectorFileViewerPane } from "./workbench/InspectorFileViewerPane";
import { InspectorTabStrip } from "./workbench/InspectorTabStrip";
import { useUIStore } from "../stores/uiStore";
import { useChatStore } from "../stores/chatStore";
import { InlineFeedbackBanner } from "./ui/ConfirmModal";
import { normalizeWorkspaceFullPath } from "../lib/workbenchUtils";
import { useRovingTree, type TreeNavRow } from "../lib/useRovingTree";

const TerminalDrawer = lazy(() => import("./TerminalDrawer").then((m) => ({ default: m.TerminalDrawer })));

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
  const [reviewDiffs, setReviewDiffs] = useState<Array<{ path: string; status: string; diff: string }>>([]);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const experimentalWorkflows = useUIStore((s) => s.experimentalWorkflows);
  const termCounterRef = useRef(1);
  const activeTabElRef = useRef<HTMLDivElement | null>(null);
  const dirRequestRef = useRef<AbortController | null>(null);
  const gitRequest = useRef<AbortController | null>(null);
  const prevRunningRef = useRef(isAgentRunning);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const wsName = state.workspaceRoot.split(/[\\/]/).filter(Boolean).pop() || "workspace";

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

  useEffect(() => { refreshExpandedDirs(); }, [state.checkpoints.length, state.subagents?.length ?? 0]);

  useEffect(() => {
    const wasRunning = prevRunningRef.current;
    prevRunningRef.current = isAgentRunning;
    if (wasRunning && !isAgentRunning) {
      refreshExpandedDirs();
      void loadGitChanges();
    }
  }, [isAgentRunning]);

  useEffect(() => {
    if (!isAgentRunning || activeTab !== "files") return;
    const timer = window.setInterval(() => {
      refreshExpandedDirs();
      void loadGitChanges();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [isAgentRunning, activeTab]);

  useEffect(() => {
    void loadGitChanges();
    return () => gitRequest.current?.abort();
  }, [state.workspaceRoot, activeTab === "review", state.checkpoints.length]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setCtxMenu(null); };
    window.addEventListener("mousedown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [ctxMenu]);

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
    openNewBrowserTab(`/api/preview/${relPath.replace(/^\/+/, "")}`, relPath.split("/").pop() || "预览");
  };

  const openNewTerminalTab = () => {
    const idx = termCounterRef.current++;
    const id = `terminal:${idx}`;
    setOpenTabs((prev) => [...prev, { id, title: idx === 1 ? "终端" : `终端 ${idx}`, kind: "terminal", path: "", content: "" }]);
    setActiveTab(id);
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
        if (ent.isDir && isOpen) walk(ent.path, depth + 1);
      }
    };
    walk("", 0);
    return out;
  }, [filteredRootEntries, treeMap, expanded]);

  const activeFilePath = useMemo(() => {
    const cur = openTabs.find((t) => t.id === activeTab);
    return cur?.kind === "file" ? cur.path : null;
  }, [openTabs, activeTab]);

  const {
    activePath: treeActivePath,
    handleKeyDown: handleTreeKeyDown,
    registerRow: registerTreeRow,
    setFocusedPath: setTreeFocusedPath,
  } = useRovingTree(visibleTreeRows, {
    selectedPath: activeFilePath,
    onActivate: (row) => (row.isDir ? toggleDir(row.path) : onOpenFileTab(row.path)),
    onToggleDir: (row) => toggleDir(row.path),
  });

  const enterEditMode = async (tab: OpenWorkbenchTab) => {
    if (!tab.truncated) {
      if (editDrafts[tab.id] === undefined) setEditDrafts((prev) => ({ ...prev, [tab.id]: tab.content }));
      setFileViewMode((prev) => ({ ...prev, [tab.id]: "edit" }));
      return;
    }
    setLoadingFullFileId(tab.id);
    setPanelError(null);
    try {
      const res = await fetch(`/api/file?path=${encodeURIComponent(tab.path)}&full=1`);
      const data = (await res.json().catch(() => ({}))) as { content?: string; truncated?: boolean; totalBytes?: number; error?: string };
      if (!res.ok || typeof data.content !== "string") {
        setPanelError(data.error || "加载完整文件内容失败");
        return;
      }
      setOpenTabs((prev) =>
        prev.map((t) =>
          t.id === tab.id
            ? { ...t, content: data.content!, truncated: Boolean(data.truncated), totalBytes: typeof data.totalBytes === "number" ? data.totalBytes : t.totalBytes }
            : t,
        ),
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

  const openFileExternally = async (editor: "vscode" | "explorer" | "default", relPath?: string) => {
    try {
      const fullPath = normalizeWorkspaceFullPath(state.workspaceRoot, relPath);
      if (editor === "explorer") {
        await fetch("/api/open-explorer", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: fullPath }) });
      } else {
        await fetch("/api/open-in-editor", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target: editor, path: fullPath }) });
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

  const currentOpenTab = openTabs.find((t) => t.id === activeTab) ?? openTabs[0];
  const sharedTreeProps = {
    filteredRootEntries,
    treeMap,
    expanded,
    treeActivePath,
    registerTreeRow,
    setTreeFocusedPath,
    handleTreeKeyDown,
    onToggleDir: toggleDir,
    onOpenFileTab,
    onOpenPreviewInBrowser: openPreviewInBrowser,
    onAttachFile,
    onContextMenuEntry: (x: number, y: number, entry: FileEntry) => setCtxMenu({ x, y, entry }),
  };

  const resolveFileMode = (tab: OpenWorkbenchTab): "preview" | "source" | "edit" => {
    const existing = fileViewMode[tab.id];
    if (existing) return existing;
    const isRich =
      tab.kind === "file" &&
      /\.(md|markdown|html?|htm|png|jpe?g|webp|gif|bmp|ico|svg|pdf|csv|tsv)$/i.test(tab.path);
    return isRich ? "preview" : "source";
  };

  return (
    <aside className="relative flex h-full w-full flex-col bg-[var(--dc-bg)]">
      <InspectorTabStrip
        isElectron={isElectron}
        isMacElectron={isMacElectron}
        openTabs={openTabs}
        currentTabId={currentOpenTab?.id}
        activeTab={activeTab}
        activeTabElRef={activeTabElRef}
        experimentalWorkflows={experimentalWorkflows}
        showPlusMenu={showPlusMenu}
        onSetShowPlusMenu={setShowPlusMenu}
        isGitRepo={isGitRepo}
        gitChangesCount={gitChanges.length}
        onSelectTab={setActiveTab}
        onCloseTab={onCloseTab}
        onOpenSingletonTab={openSingletonTab}
        onOpenNewTerminalTab={openNewTerminalTab}
        onOpenNewBrowserTab={() => openNewBrowserTab()}
      />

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
                  setOpenTabs((prev) => prev.map((t) => (t.id === bt.id && t.title !== nextTitle ? { ...t, title: nextTitle } : t)));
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
            <TerminalDrawer embedded workspaceRoot={state.workspaceRoot} termId={currentOpenTab.id} onClose={() => onCloseTab(currentOpenTab.id)} />
          </Suspense>
        ) : currentOpenTab.kind === "deliverables" ? (
          <DeliverablePreviewPane workspaceRoot={state.workspaceRoot} onOpenFileTab={onOpenFileTab} onOpenInBrowserTab={openPreviewInBrowser} />
        ) : currentOpenTab.kind === "workflow" ? (
          <WorkflowSidePane
            sessionId={state.sessionId}
            sessionGoalHint={sessionGoalHint}
            onSendToChat={(text) => { if (onSendWorkflowToChat) onSendWorkflowToChat(text); else onQuickCommand(text); }}
            onOpenFullStudio={() => onOpenWorkflowStudio?.()}
          />
        ) : currentOpenTab.kind === "side_chat" ? (
          <SideChatPane state={state} models={models} onQuickCommand={onQuickCommand} onReportError={setPanelError} />
        ) : currentOpenTab.kind === "review" ? (
          <GitReviewPane isGitRepo={isGitRepo} gitChanges={gitChanges} reviewDiffs={reviewDiffs} reviewLoading={reviewLoading} onRefresh={loadGitChanges} />
        ) : currentOpenTab.kind === "diff" || currentOpenTab.kind === "file" ? (
          <InspectorFileViewerPane
            tab={currentOpenTab}
            wsName={wsName}
            mode={resolveFileMode(currentOpenTab)}
            draft={editDrafts[currentOpenTab.id]}
            savingFile={savingFile}
            loadingFullFile={loadingFullFileId === currentOpenTab.id}
            showFileDrawer={showFileDrawer}
            fileFilter={fileFilter}
            onFileFilterChange={setFileFilter}
            onSaveFile={() => void saveEditedFile(currentOpenTab)}
            onEnterEditMode={() => void enterEditMode(currentOpenTab)}
            onSetViewMode={(nextMode) => setFileViewMode((prev) => ({ ...prev, [currentOpenTab.id]: nextMode }))}
            onDraftChange={(val) => setEditDrafts((prev) => ({ ...prev, [currentOpenTab.id]: val }))}
            onOpenPreviewInBrowser={openPreviewInBrowser}
            onToggleFileDrawer={() => {
              setShowFileDrawer((v) => !v);
              if (!treeMap[""]) void loadDir("");
            }}
            onHidePreviewToFiles={() => {
              setLastPreviewTabId(currentOpenTab.id);
              setShowFileDrawer(false);
              openSingletonTab("files", "文件");
            }}
            onOpenExternally={(editor, relPath) => void openFileExternally(editor, relPath)}
            treeProps={sharedTreeProps}
          />
        ) : currentOpenTab.kind === "files" ? (
          <InspectorFilesTabPane
            rootEntriesCount={(treeMap[""] ?? []).length}
            fileFilter={fileFilter}
            onFileFilterChange={setFileFilter}
            onRefresh={() => { refreshExpandedDirs(); void loadGitChanges(); }}
            lastPreviewTabId={lastPreviewTabId}
            canReturnToPreview={Boolean(lastPreviewTabId && openTabs.some((t) => t.id === lastPreviewTabId))}
            onReturnToPreview={() => { if (lastPreviewTabId) setActiveTab(lastPreviewTabId); }}
            onOpenNewBrowserTab={openNewBrowserTab}
            treeProps={sharedTreeProps}
          />
        ) : null}
      </div>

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
