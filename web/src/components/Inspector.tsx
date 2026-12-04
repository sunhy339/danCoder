import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Code2,
  Columns2,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  GitCompare,
  Globe,
  History,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Rows2,
  Save,
  Search,
  Sparkles,
  Terminal,
  Trash2,
  Undo2,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import type { AppState, FileEntry, GitChange } from "../types";
import { CodeFileView, DiffView, MarkdownView } from "./MarkdownView";
import { CodeEditor } from "./CodeEditor";
import { Dropdown, type DropdownOption } from "./Dropdown";
import { TerminalDrawer } from "./TerminalDrawer";

export interface OpenWorkbenchTab {
  id: string;
  title: string;
  kind: "files" | "file" | "diff" | "review" | "browser" | "side_chat" | "terminal";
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
}

const SIDE_EFFORT_OPTIONS: DropdownOption[] = [
  { value: "none", label: "无" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
];

function fmtK(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n || 0);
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

function fileBadge(filePath: string, kind: OpenWorkbenchTab["kind"]): { label: string; colorClass: string } {
  if (kind === "diff") return { label: "DIFF", colorClass: "text-emerald-600" };
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "ts":
      return { label: "TS", colorClass: "text-blue-600" };
    case "tsx":
      return { label: "TSX", colorClass: "text-indigo-600" };
    case "js":
    case "jsx":
    case "mjs":
      return { label: "JS", colorClass: "text-amber-600" };
    case "html":
    case "htm":
      return { label: "HTML", colorClass: "text-orange-600" };
    case "css":
      return { label: "CSS", colorClass: "text-sky-600" };
    case "json":
      return { label: "JSON", colorClass: "text-yellow-600" };
    case "md":
      return { label: "MD", colorClass: "text-zinc-500" };
    case "py":
      return { label: "PY", colorClass: "text-emerald-600" };
    default:
      return { label: ext ? ext.toUpperCase().slice(0, 4) : "FILE", colorClass: "text-zinc-500" };
  }
}

function resolveBrowserTarget(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  if (s.startsWith("/api/preview/")) return s;
  if (/^https?:\/\//i.test(s)) return s;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/.*)?$/i.test(s)) return `http://${s}`;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(s) && !s.endsWith(".html") && !s.endsWith(".htm")) {
    return `https://${s}`;
  }
  const clean = s.replace(/^\/+/, "");
  return `/api/preview/${clean}`;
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
  const termCounterRef = useRef(1);
  const wsName = state.workspaceRoot.split(/[\\/]/).filter(Boolean).pop() || "workspace";

  // Review tab states
  const [reviewLayout, setReviewLayout] = useState<"inline" | "split">("inline");
  const [reviewDiffs, setReviewDiffs] = useState<Array<{ path: string; status: string; diff: string }>>([]);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [selectedReviewPath, setSelectedReviewPath] = useState<string | null>(null);
  const [commitMsg, setCommitMsg] = useState("");
  const [generatingCommit, setGeneratingCommit] = useState(false);
  const [committing, setCommitting] = useState(false);

  // Browser tab states
  const [browserInput, setBrowserInput] = useState("");
  const [browserUrl, setBrowserUrl] = useState("");
  const [browserHistory, setBrowserHistory] = useState<string[]>([]);
  const [browserHistIdx, setBrowserHistIdx] = useState(-1);
  const [browserRefreshKey, setBrowserRefreshKey] = useState(0);

  // Ephemeral Side Chat states (independent model + effort, cleared when tab closes)
  const [sideMsgs, setSideMsgs] = useState<Array<{ role: "user" | "assistant"; content: string }>>([]);
  const [sideInput, setSideInput] = useState("");
  const [sideBusy, setSideBusy] = useState(false);
  const [sidePolishing, setSidePolishing] = useState(false);
  const [sideModel, setSideModel] = useState(state.model);
  const [sideEffort, setSideEffort] = useState<"none" | "low" | "medium" | "high">("medium");
  const [sideListening, setSideListening] = useState(false);
  const [showSidePlusMenu, setShowSidePlusMenu] = useState(false);
  const sideRecognitionRef = useRef<any>(null);
  const sidePlusRef = useRef<HTMLDivElement>(null);
  const activeTabElRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    activeTabElRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
  }, [activeTab, openTabs.length]);

  useEffect(() => {
    if (!showSidePlusMenu) return;
    const onDown = (e: MouseEvent) => {
      if (sidePlusRef.current && !sidePlusRef.current.contains(e.target as Node)) setShowSidePlusMenu(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [showSidePlusMenu]);

  useEffect(() => {
    return () => {
      try {
        sideRecognitionRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  const toggleSideVoice = () => {
    if (sideListening) {
      try {
        sideRecognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setSideListening(false);
      return;
    }
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: any; webkitSpeechRecognition?: any }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: any }).webkitSpeechRecognition;
    if (!SpeechRec) {
      toast.error("当前环境不支持 Web Speech 语音输入");
      return;
    }
    try {
      const rec = new SpeechRec();
      rec.lang = "zh-CN";
      rec.continuous = true;
      rec.interimResults = false;
      rec.onresult = (event: any) => {
        let transcript = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (event.results[i].isFinal) {
            transcript += event.results[i][0]?.transcript || "";
          }
        }
        if (transcript.trim()) {
          setSideInput((prev) => (prev ? `${prev} ${transcript.trim()}` : transcript.trim()));
        }
      };
      rec.onerror = () => setSideListening(false);
      rec.onend = () => setSideListening(false);
      sideRecognitionRef.current = rec;
      rec.start();
      setSideListening(true);
    } catch {
      setSideListening(false);
    }
  };

  const sideEstimatedTokens = useMemo(() => {
    const chars = sideMsgs.reduce((acc, m) => acc + m.content.length, 0) + sideInput.length;
    return Math.ceil(chars / 3.2);
  }, [sideMsgs, sideInput]);

  const plusMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!sideModel) setSideModel(state.model);
  }, [state.model, sideModel]);

  const modelOptions: DropdownOption[] = useMemo(() => {
    const list = models.includes(state.model) ? models : [state.model, ...models];
    return list.map((m) => ({ value: m, label: m }));
  }, [models, state.model]);

  const sendSideChat = async () => {
    const text = sideInput.trim();
    if (!text || sideBusy) return;
    const nextMsgs: Array<{ role: "user" | "assistant"; content: string }> = [
      ...sideMsgs,
      { role: "user", content: text },
    ];
    setSideMsgs(nextMsgs);
    setSideInput("");
    setSideBusy(true);
    try {
      const res = await fetch("/api/side-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: nextMsgs,
          model: sideModel || state.model,
          reasoningEffort: sideEffort,
        }),
      });
      const data = (await res.json()) as { reply?: string; error?: string };
      setSideMsgs((prev) => [
        ...prev,
        { role: "assistant", content: data.reply || data.error || "(无回复)" },
      ]);
    } catch (err) {
      setSideMsgs((prev) => [
        ...prev,
        { role: "assistant", content: `请求失败: ${(err as Error).message}` },
      ]);
    } finally {
      setSideBusy(false);
    }
  };

  const polishSidePrompt = async () => {
    const raw = sideInput.trim();
    if (!raw || sidePolishing || sideBusy) return;
    setSidePolishing(true);
    try {
      const res = await fetch("/api/side-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "polish",
          model: sideModel || state.model,
          messages: [{ role: "user", content: raw }],
        }),
      });
      const data = (await res.json()) as { reply?: string; error?: string };
      if (data.reply) {
        setSideInput(data.reply);
        toast.success("已润色侧边聊天提示词");
      }
    } finally {
      setSidePolishing(false);
    }
  };

  const loadDir = async (dir: string) => {
    try {
      const res = await fetch(`/api/files?dir=${encodeURIComponent(dir)}`);
      const data = (await res.json()) as { entries?: FileEntry[] };
      setTreeMap((prev) => ({ ...prev, [dir]: data.entries ?? [] }));
    } catch {
      // ignore
    }
  };

  const loadGitChanges = async () => {
    try {
      const res = await fetch("/api/git-changes");
      const data = (await res.json()) as { isGitRepo?: boolean; files?: GitChange[] };
      setIsGitRepo(data.isGitRepo !== false);
      setGitChanges(data.files ?? []);
    } catch {
      // ignore
    }
  };

  const loadReviewDiffs = async () => {
    setReviewLoading(true);
    try {
      const res = await fetch("/api/git-changes");
      const data = (await res.json()) as { isGitRepo?: boolean; files?: GitChange[] };
      setIsGitRepo(data.isGitRepo !== false);
      const list = data.files ?? [];
      setGitChanges(list);
      const results = await Promise.all(
        list.slice(0, 20).map(async (f) => {
          try {
            const dRes = await fetch(`/api/git-diff?path=${encodeURIComponent(f.path)}`);
            const dData = (await dRes.json()) as { diff?: string };
            return { path: f.path, status: f.status, diff: dData.diff?.trim() || "(新文件或无可展示的文本 Diff)" };
          } catch {
            return { path: f.path, status: f.status, diff: "(读取 Diff 失败)" };
          }
        }),
      );
      setReviewDiffs(results);
    } finally {
      setReviewLoading(false);
    }
  };

  useEffect(() => {
    setTreeMap({});
    setExpanded({});
    void loadDir("");
    void loadGitChanges();
  }, [state.workspaceRoot]);

  useEffect(() => {
    void loadDir("");
    void loadGitChanges();
  }, [state.checkpoints.length, state.usage.totalTokens]);

  useEffect(() => {
    if (activeTab === "review") {
      void loadReviewDiffs();
    }
  }, [activeTab]);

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
    kind: "files" | "review" | "browser" | "side_chat" | "terminal",
    title: string,
  ) => {
    setOpenTabs((prev) =>
      prev.some((t) => t.id === kind) ? prev : [...prev, { id: kind, title, kind, path: "", content: "" }],
    );
    setActiveTab(kind);
  };

  const navigateBrowser = (rawTarget: string) => {
    const resolved = resolveBrowserTarget(rawTarget);
    if (!resolved) return;
    setBrowserInput(rawTarget);
    setBrowserUrl(resolved);
    setBrowserHistory((prev) => {
      const next = [...prev.slice(0, browserHistIdx + 1), resolved];
      setBrowserHistIdx(next.length - 1);
      return next;
    });
  };

  const openPreviewInBrowser = (relPath: string) => {
    const target = `/api/preview/${relPath.replace(/^\/+/, "")}`;
    openSingletonTab("browser", relPath.split("/").pop() || "预览");
    navigateBrowser(target);
  };

  const toggleDir = (relPath: string) => {
    const next = !expanded[relPath];
    setExpanded((prev) => ({ ...prev, [relPath]: next }));
    if (next && !treeMap[relPath]) void loadDir(relPath);
  };

  const filteredRootEntries = useMemo(() => {
    const list = treeMap[""] ?? [];
    const q = fileFilter.trim().toLowerCase();
    if (!q) return list;
    return list.filter((e) => e.name.toLowerCase().includes(q) || e.path.toLowerCase().includes(q));
  }, [treeMap, fileFilter]);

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
    try {
      const res = await fetch("/api/file/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: tab.path, content: draft }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(d.error || "保存失败");
        return;
      }
      setOpenTabs((prev) => prev.map((t) => (t.id === tab.id ? { ...t, content: draft } : t)));
      setEditDrafts((prev) => {
        const next = { ...prev };
        delete next[tab.id];
        return next;
      });
      toast.success(`已保存 ${tab.title}`);
      void loadGitChanges();
    } catch (err) {
      toast.error(`保存失败: ${(err as Error).message}`);
    } finally {
      setSavingFile(false);
    }
  };

  const runGitFileAction = async (action: "stage" | "discard", relPath: string) => {
    try {
      const res = await fetch(`/api/git/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: relPath }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(d.error || "Git 操作失败");
        return;
      }
      await loadReviewDiffs();
      void loadGitChanges();
    } catch (err) {
      toast.error(`Git 操作失败: ${(err as Error).message}`);
    }
  };

  const generateCommitMessage = async () => {
    if (generatingCommit) return;
    setGeneratingCommit(true);
    try {
      const res = await fetch("/api/git/generate-commit", { method: "POST" });
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok || !data.message) {
        toast.error(data.error || "生成提交信息失败");
        return;
      }
      setCommitMsg(data.message);
    } catch (err) {
      toast.error(`生成失败: ${(err as Error).message}`);
    } finally {
      setGeneratingCommit(false);
    }
  };

  const submitGitCommit = async () => {
    const msg = commitMsg.trim();
    if (!msg || committing) return;
    setCommitting(true);
    try {
      const res = await fetch("/api/git/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: msg }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        toast.error(data.error || "提交失败");
        return;
      }
      setCommitMsg("");
      setSelectedReviewPath(null);
      toast.success("已成功提交到本地仓库");
      await loadReviewDiffs();
      void loadGitChanges();
    } catch (err) {
      toast.error(`提交失败: ${(err as Error).message}`);
    } finally {
      setCommitting(false);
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
      const fullPath = relPath
        ? `${state.workspaceRoot.replace(/[\\/]+$/, "")}/${relPath.replace(/^\/+/, "")}`
        : state.workspaceRoot;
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
      toast.error("打开外部应用失败");
    }
  };

  const copyFileContentToClipboard = async (relPath: string) => {
    try {
      const res = await fetch(`/api/file-content?path=${encodeURIComponent(relPath)}`);
      const data = (await res.json()) as { content?: string; error?: string };
      if (!res.ok || typeof data.content !== "string") {
        toast.error(data.error || "读取文件内容失败");
        return;
      }
      await navigator.clipboard?.writeText(data.content);
      toast.success("已复制文件内容");
    } catch {
      toast.error("复制文件内容失败");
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
            style={{ paddingLeft: `${8 + depth * 16}px` }}
            className={`group flex items-center justify-between rounded-md py-[5px] pr-2 text-[13px] cursor-pointer transition-colors ${
              isCurrent
                ? "bg-zinc-100 font-medium text-zinc-900"
                : "text-zinc-700 hover:bg-zinc-100/90"
            }`}
            onClick={() => (ent.isDir ? toggleDir(ent.path) : onOpenFileTab(ent.path))}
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
      case "terminal":
        return <Terminal className="h-3.5 w-3.5 text-zinc-500" />;
      default: {
        const badge = fileBadge(ot.path, ot.kind);
        return <span className={`font-mono text-[10px] font-bold ${badge.colorClass}`}>{badge.label}</span>;
      }
    }
  };

  return (
    <aside className="relative flex h-full w-full flex-col bg-white">
      {/* Fully Dynamic Closeable Multi-Tab Bar — exact h-11 alignment */}
      <div className={`flex h-11 shrink-0 items-center justify-between border-b border-[#EAEAEA] bg-[#FAFAFA] px-2 ${isElectron ? "electron-drag pr-36" : ""}`}>
        <div className={`no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pr-1 ${isElectron ? "electron-no-drag" : ""}`}>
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
                    if (ot.kind === "side_chat") {
                      setSideMsgs([]);
                      setSideInput("");
                    }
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

        {/* + Action Menu Button */}
        <div className={`relative shrink-0 ${isElectron ? "electron-no-drag" : ""}`} ref={plusMenuRef}>
          <button
            onClick={() => setShowPlusMenu((v) => !v)}
            title="新建工作台标签页"
            className={`rounded-md p-1.5 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 cursor-pointer ${
              showPlusMenu ? "bg-zinc-200/70 text-zinc-900" : ""
            }`}
          >
            <Plus className="h-4 w-4" />
          </button>

          {showPlusMenu && (
            <div className="absolute right-0 top-9 z-40 w-56 rounded-2xl border border-zinc-200/90 bg-white p-1.5 shadow-xl text-[13px]">
              <button
                onClick={() => {
                  setShowPlusMenu(false);
                  openSingletonTab("side_chat", "侧边聊天");
                }}
                className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-zinc-800 hover:bg-zinc-100 cursor-pointer"
              >
                <span className="inline-flex items-center gap-2.5">
                  <MessageSquare className="h-4 w-4 text-zinc-500" />
                  <span>侧边聊天</span>
                </span>
              </button>

              <button
                disabled={!isGitRepo}
                onClick={() => {
                  setShowPlusMenu(false);
                  openSingletonTab("review", "审查");
                }}
                className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left transition-colors ${
                  isGitRepo
                    ? "text-zinc-800 hover:bg-zinc-100 cursor-pointer"
                    : "text-zinc-300 cursor-not-allowed"
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <GitCompare className="h-4 w-4" />
                  <span>审查</span>
                </span>
                {!isGitRepo ? (
                  <span className="text-[11.5px] text-zinc-300">不是 Git 仓库</span>
                ) : (
                  <span className="font-mono text-[11px] text-zinc-400">{gitChanges.length}</span>
                )}
              </button>

              <button
                onClick={() => {
                  setShowPlusMenu(false);
                  openNewTerminalTab();
                }}
                className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-zinc-800 hover:bg-zinc-100 cursor-pointer"
              >
                <span className="inline-flex items-center gap-2.5">
                  <Terminal className="h-4 w-4 text-zinc-500" />
                  <span>终端</span>
                </span>
                <span className="font-mono text-[11.5px] text-zinc-400">Ctrl+`</span>
              </button>

              <button
                onClick={() => {
                  setShowPlusMenu(false);
                  openSingletonTab("browser", "新标签页");
                }}
                className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-zinc-800 hover:bg-zinc-100 cursor-pointer"
              >
                <span className="inline-flex items-center gap-2.5">
                  <Globe className="h-4 w-4 text-zinc-500" />
                  <span>浏览器</span>
                </span>
                <span className="font-mono text-[11.5px] text-zinc-400">Ctrl+T</span>
              </button>

              <button
                onClick={() => {
                  setShowPlusMenu(false);
                  openSingletonTab("files", "文件");
                }}
                className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-zinc-800 hover:bg-zinc-100 cursor-pointer"
              >
                <span className="inline-flex items-center gap-2.5">
                  <Folder className="h-4 w-4 text-zinc-500" />
                  <span>文件</span>
                </span>
                <span className="font-mono text-[11.5px] text-zinc-400">Ctrl+P</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Tab Content */}
      <div className="flex-1 overflow-hidden">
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
        ) : currentOpenTab.kind === "terminal" ? (
          <TerminalDrawer
            embedded
            workspaceRoot={state.workspaceRoot}
            termId={currentOpenTab.id}
            onClose={() => onCloseTab(currentOpenTab.id)}
          />
        ) : currentOpenTab.kind === "side_chat" ? (
          /* Ephemeral Side Chat Tab with Independent Model & Effort Composer */
          <div className="flex h-full flex-col bg-white">
            <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3.5">
              {sideMsgs.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center text-center px-4">
                  <div className="text-[15px] font-semibold text-zinc-800">侧边聊天</div>
                  <div className="mt-1.5 text-[12.5px] text-zinc-400">
                    此临时对话将在关闭标签页或退出应用后清空。
                  </div>
                </div>
              ) : (
                sideMsgs.map((m, idx) =>
                  m.role === "user" ? (
                    <div key={idx} className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl bg-[#F4F4F5] px-3.5 py-2 text-[13px] text-zinc-900 whitespace-pre-wrap">
                        {m.content}
                      </div>
                    </div>
                  ) : (
                    <div key={idx} className="text-[13px]">
                      <MarkdownView content={m.content} />
                    </div>
                  ),
                )
              )}
              {sideBusy && (
                <div className="inline-flex items-center gap-2 text-[12px] text-zinc-400">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" /> 正在思考...
                </div>
              )}
            </div>

            <div className="p-3 pt-1">
              <div className="rounded-[20px] border border-[var(--dc-border)] bg-white px-4 pt-3.5 pb-2.5 shadow-[0_2px_12px_rgba(0,0,0,0.035)] focus-within:border-[var(--dc-border-strong)] transition-all">
                <textarea
                  value={sideInput}
                  onChange={(e) => setSideInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void sendSideChat();
                    }
                  }}
                  rows={2}
                  placeholder="让 DanCoder 编辑、调试或解释代码..."
                  className="min-h-[44px] max-h-36 w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-zinc-900 placeholder:text-zinc-400 outline-none"
                />
                <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
                  <div className="relative flex items-center gap-1" ref={sidePlusRef}>
                    <button
                      type="button"
                      onClick={() => setShowSidePlusMenu((v) => !v)}
                      title="更多操作"
                      className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 transition-colors cursor-pointer"
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                    {showSidePlusMenu && (
                      <div className="absolute bottom-9 left-0 z-30 w-44 rounded-xl border border-[var(--dc-border)] bg-white p-1 shadow-[var(--dc-shadow-lg)] text-[12px]">
                        <button
                          type="button"
                          onClick={() => {
                            setShowSidePlusMenu(false);
                            setSideInput((prev) =>
                              prev ? `${prev}\n工作区: ${state.workspaceRoot}` : `工作区: ${state.workspaceRoot}\n`,
                            );
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                        >
                          <Folder className="h-3.5 w-3.5 text-zinc-400" />
                          <span>插入工作区路径</span>
                        </button>
                        <button
                          type="button"
                          disabled={sideMsgs.length === 0}
                          onClick={() => {
                            setShowSidePlusMenu(false);
                            setSideMsgs([]);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-600 hover:bg-rose-50 disabled:opacity-40 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>清空临时对话</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    <span
                      title="独立临时上下文，关闭标签页后自动清空"
                      className="inline-flex h-7 items-center gap-1.5 rounded-xl border border-[var(--dc-border)] bg-white px-2.5 text-[11.5px] font-medium text-zinc-700"
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      <span>临时对话</span>
                    </span>

                    <span
                      title={
                        sideEstimatedTokens > 0
                          ? `当前临时上下文约 ${fmtK(sideEstimatedTokens)} tokens`
                          : "当前临时上下文为空"
                      }
                      className="inline-flex h-7 items-center gap-1 rounded-lg px-1.5 font-mono text-[11px] text-zinc-400"
                    >
                      <Circle className="h-3.5 w-3.5 stroke-[2.2] text-zinc-300" />
                      <span>{sideEstimatedTokens > 0 ? fmtK(sideEstimatedTokens) : "--"}</span>
                    </span>

                    <div className="inline-flex items-center">
                      <Sparkles className="mr-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                      <Dropdown
                        ghost
                        direction="up"
                        align="right"
                        searchable
                        maxWidthClass="max-w-[130px]"
                        value={sideModel || state.model}
                        options={modelOptions}
                        onChange={setSideModel}
                      />
                      <span className="mx-0.5 h-3.5 w-px bg-zinc-200" />
                      <Dropdown
                        ghost
                        direction="up"
                        align="right"
                        value={sideEffort}
                        options={SIDE_EFFORT_OPTIONS}
                        onChange={(v) => setSideEffort(v as "none" | "low" | "medium" | "high")}
                      />
                    </div>

                    <button
                      type="button"
                      onClick={toggleSideVoice}
                      disabled={sideBusy}
                      title={sideListening ? "点击停止语音输入" : "语音输入"}
                      className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors cursor-pointer disabled:opacity-35 ${
                        sideListening
                          ? "bg-rose-50 text-rose-600 ring-1 ring-rose-300 animate-pulse"
                          : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800"
                      }`}
                    >
                      {sideListening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                    </button>

                    <button
                      type="button"
                      onClick={() => void polishSidePrompt()}
                      disabled={!sideInput.trim() || sidePolishing || sideBusy}
                      title="AI 润色提示词"
                      className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-35 cursor-pointer"
                    >
                      {sidePolishing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Wand2 className="h-3.5 w-3.5" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => void sendSideChat()}
                      disabled={!sideInput.trim() || sideBusy}
                      title="发送 (Enter)"
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-zinc-900 text-white hover:bg-zinc-800 disabled:bg-zinc-100 disabled:text-zinc-400 transition-colors cursor-pointer"
                    >
                      <ArrowUp className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : currentOpenTab.kind === "browser" ? (
          /* Embedded Preview Browser */
          <div className="flex h-full flex-col bg-white">
            <div className="flex items-center gap-1.5 border-b border-[#EAEAEA] px-3 py-2">
              <button
                disabled={browserHistIdx <= 0}
                onClick={() => {
                  if (browserHistIdx <= 0) return;
                  const idx = browserHistIdx - 1;
                  setBrowserHistIdx(idx);
                  setBrowserUrl(browserHistory[idx]);
                  setBrowserInput(browserHistory[idx]);
                }}
                className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
              </button>
              <button
                disabled={browserHistIdx >= browserHistory.length - 1}
                onClick={() => {
                  if (browserHistIdx >= browserHistory.length - 1) return;
                  const idx = browserHistIdx + 1;
                  setBrowserHistIdx(idx);
                  setBrowserUrl(browserHistory[idx]);
                  setBrowserInput(browserHistory[idx]);
                }}
                className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 cursor-pointer"
              >
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => setBrowserRefreshKey((k) => k + 1)}
                className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
              <div className="flex flex-1 items-center gap-2 rounded-full border border-zinc-200 bg-[#F7F7F8] px-3 py-1">
                <Globe className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                <input
                  value={browserInput}
                  onChange={(e) => setBrowserInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") navigateBrowser(browserInput);
                  }}
                  placeholder="搜索或输入网址 / 工作区路径 (如 gomoku/index.html)"
                  className="w-full bg-transparent text-[12.5px] text-zinc-800 outline-none placeholder:text-zinc-400"
                />
              </div>
              {browserUrl && (
                <a
                  href={browserUrl}
                  target="_blank"
                  rel="noreferrer"
                  title="在系统浏览器中打开"
                  className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
            </div>

            {browserUrl ? (
              isElectron ? (
                <webview
                  key={`${browserUrl}:${browserRefreshKey}`}
                  src={browserUrl.startsWith("/") ? `${window.location.origin}${browserUrl}` : browserUrl}
                  className="h-full w-full flex-1 bg-white"
                />
              ) : (
                <iframe
                  key={`${browserUrl}:${browserRefreshKey}`}
                  src={browserUrl}
                  title="DanCoder Preview Browser"
                  className="h-full w-full flex-1 border-0 bg-white"
                />
              )
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
                <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F4F4F5] text-zinc-500">
                  <Globe className="h-6 w-6" />
                </div>
                <div className="text-[15px] font-medium text-zinc-800">开始浏览</div>
                <div className="mt-1 text-[12.5px] text-zinc-400">
                  输入 URL（如 localhost:5173）或工作区 HTML 路径（如 gomoku/index.html）实时预览
                </div>
              </div>
            )}
          </div>
        ) : currentOpenTab.kind === "review" ? (
          /* Independent Review Tab */
          <div className="flex h-full flex-col bg-white">
            <div className="flex items-center justify-between border-b border-[#EAEAEA] px-3 py-2 text-[12px]">
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 font-medium text-zinc-700">
                  <GitBranch className="h-3.5 w-3.5 text-emerald-600" />
                  未提交改动 ({gitChanges.length})
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setReviewLayout("inline")}
                  title="行内视图"
                  className={`rounded-md p-1.5 cursor-pointer ${
                    reviewLayout === "inline" ? "bg-zinc-200/70 text-zinc-900" : "text-zinc-400 hover:bg-zinc-100"
                  }`}
                >
                  <Rows2 className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => setReviewLayout("split")}
                  title="分栏对比视图"
                  className={`rounded-md p-1.5 cursor-pointer ${
                    reviewLayout === "split" ? "bg-zinc-200/70 text-zinc-900" : "text-zinc-400 hover:bg-zinc-100"
                  }`}
                >
                  <Columns2 className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => void loadReviewDiffs()}
                  title="刷新改动"
                  className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${reviewLoading ? "animate-spin" : ""}`} />
                </button>
              </div>
            </div>

            {/* Git Commit + Changed Files Bar */}
            {isGitRepo && gitChanges.length > 0 && (
              <div className="border-b border-[#EFEFEF] bg-[#FAFAFA] px-3 py-2.5 space-y-2">
                <div className="flex items-center gap-1.5">
                  <input
                    value={commitMsg}
                    onChange={(e) => setCommitMsg(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                        e.preventDefault();
                        void submitGitCommit();
                      }
                    }}
                    placeholder="输入 Commit 信息（或点击右侧 AI 自动生成）..."
                    className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[12px] text-zinc-800 outline-none focus:border-blue-500"
                  />
                  <button
                    onClick={() => void generateCommitMessage()}
                    disabled={generatingCommit}
                    title="AI 根据当前 Diff 生成规范 Commit 信息"
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
                  >
                    {generatingCommit ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5 text-blue-600" />}
                    <span>AI 生成</span>
                  </button>
                  <button
                    onClick={() => void submitGitCommit()}
                    disabled={!commitMsg.trim() || committing}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-zinc-900 px-3 py-1.5 text-[11.5px] font-medium text-white hover:bg-zinc-800 disabled:bg-zinc-200 disabled:text-zinc-400 cursor-pointer"
                  >
                    {committing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    <span>提交</span>
                  </button>
                </div>

                {/* Compact File List with Stage / Discard */}
                <div className="max-h-28 overflow-y-auto space-y-0.5">
                  {gitChanges.map((ch) => {
                    const isSel = selectedReviewPath === ch.path;
                    return (
                      <div
                        key={ch.path}
                        onClick={() => setSelectedReviewPath(isSel ? null : ch.path)}
                        className={`group flex items-center justify-between gap-2 rounded-md px-2 py-1 text-[11.5px] cursor-pointer ${
                          isSel ? "bg-white font-medium text-zinc-900 ring-1 ring-zinc-200" : "text-zinc-600 hover:bg-zinc-200/50"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="w-5 shrink-0 font-mono text-[10.5px] font-semibold text-amber-600">
                            {ch.status}
                          </span>
                          <span className="truncate font-mono">{ch.path}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1 opacity-70 group-hover:opacity-100" onClick={(e) => e.stopPropagation()}>
                          <button
                            onClick={() => void runGitFileAction("stage", ch.path)}
                            title="暂存此文件 (git add)"
                            className="rounded p-0.5 text-zinc-500 hover:bg-emerald-50 hover:text-emerald-700 cursor-pointer"
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                          <button
                            onClick={() => void runGitFileAction("discard", ch.path)}
                            title="撤销此文件未提交修改"
                            className="rounded p-0.5 text-zinc-500 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                          >
                            <Undo2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
              {reviewLoading ? (
                <div className="flex items-center justify-center py-20 text-zinc-400">
                  <Loader2 className="h-5 w-5 animate-spin" />
                </div>
              ) : !isGitRepo ? (
                <div className="rounded-xl border border-zinc-200 bg-[#FAFAFA] p-6 text-center text-[12.5px] text-zinc-500">
                  当前工作区不是 Git 仓库
                </div>
              ) : reviewDiffs.length === 0 ? (
                <div className="rounded-xl border border-zinc-200 bg-[#FAFAFA] p-6 text-center text-[12.5px] text-zinc-500">
                  工作区干净，暂无未提交改动
                </div>
              ) : (
                reviewDiffs
                  .filter((item) => !selectedReviewPath || item.path === selectedReviewPath)
                  .map((item) => (
                    <DiffView
                      key={item.path}
                      diff={item.diff}
                      filePath={item.path}
                      maxLines={400}
                      viewMode={reviewLayout}
                    />
                  ))
              )}
            </div>
          </div>
        ) : currentOpenTab.kind === "diff" || currentOpenTab.kind === "file" ? (
          (() => {
            const isMd = currentOpenTab.kind === "file" && /\.(md|markdown)$/i.test(currentOpenTab.path);
            const isHtml = currentOpenTab.kind === "file" && /\.(html?|htm)$/i.test(currentOpenTab.path);
            const mode = fileViewMode[currentOpenTab.id] ?? (isMd ? "preview" : "source");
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
                    {currentOpenTab.kind === "file" && (
                      <button
                        onClick={() => {
                          if (mode === "edit") {
                            setFileViewMode((prev) => ({
                              ...prev,
                              [currentOpenTab.id]: isMd ? "preview" : "source",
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
                    {isMd && (
                      <button
                        onClick={() =>
                          setFileViewMode((prev) => ({
                            ...prev,
                            [currentOpenTab.id]: mode === "preview" ? "source" : "preview",
                          }))
                        }
                        title={mode === "preview" ? "切换为 Markdown 源码" : "切换为 Markdown 富文本预览"}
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
                    isMd ? (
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
                    )
                  ) : isMd && mode === "preview" ? (
                    <div className="h-full overflow-y-auto">
                      <div className="mx-auto max-w-3xl px-7 py-6">
                        <MarkdownView content={currentOpenTab.content} />
                      </div>
                    </div>
                  ) : (
                    <CodeEditor
                      value={currentOpenTab.content}
                      filePath={currentOpenTab.path}
                      readOnly
                    />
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
            <div className="px-3 pt-2.5 pb-1.5">
              <div className="flex items-center gap-2 rounded-lg border border-zinc-200/90 bg-white px-2.5 py-1.5 focus-within:border-zinc-300 transition-colors">
                <Search className="h-3.5 w-3.5 text-zinc-400" />
                <input
                  value={fileFilter}
                  onChange={(e) => setFileFilter(e.target.value)}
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
              const full = `${state.workspaceRoot.replace(/[\\/]+$/, "")}/${ctxMenu.entry.path.replace(/^\/+/, "")}`;
              navigator.clipboard?.writeText(full);
              toast.success("已复制路径");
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
