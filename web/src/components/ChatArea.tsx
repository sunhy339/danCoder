import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowUp,
  Box,
  Command,
  CornerDownRight,
  Download,
  FileCode2,
  Folder,
  Globe,
  Image as ImageIcon,
  Loader2,
  MessageCircleQuestion,
  MessageSquare,
  Monitor,
  Paperclip,
  Pause,
  Pencil,
  Plus,
  Repeat,
  Search,
  Sparkles,
  Square,
  Target,
  Trash2,
  Users,
  Wand2,
  Workflow,
  X,
} from "lucide-react";
import type { AppState, ImageChip, TimelineItem, WorkspaceEntry } from "../types";
import { Dropdown, type DropdownOption } from "./Dropdown";
import { ZoomableImage } from "./ui/ZoomableImage";
import { ContextRing, EFFORT_OPTIONS, PermissionModePopover, SLASH_HINTS, fmtK } from "./chat/ComposerControls";
import { ApprovalCard, QuestionCard } from "./chat/ChatCards";
import { ComposerInput, type ComposerChipKind, type ComposerInputHandle } from "./chat/ComposerInput";
import { BackgroundTasksStrip } from "./chat/BackgroundTasksStrip";
import { MessageStream } from "./chat/MessageStream";
import { WelcomeFooterPills } from "./chat/WelcomeEmptyState";
import { useWorkflowLiveStore } from "../stores/workflowLiveStore";
import { WorkspaceBranchBar } from "./chat/WorkspaceBranchBar";
import { TraceView } from "./TraceView";
import { chatStore, useChatStore } from "../stores/chatStore";

interface ChatAreaProps {
  state: AppState;
  models: string[];
  workspaces?: WorkspaceEntry[];
  timeline: TimelineItem[];
  busy: boolean;
  turnStartedAt?: number;
  tokensPerSec?: number;
  agentStatus: { state: string; step: number };
  onSwitchWorkspace?: (path: string) => void;
  onAddWorkspace?: () => void;
  onCreateWorkspace?: (name: string) => void;
  queuedSteers?: Array<{ id: string; text: string; images?: ImageChip[] }>;
  onEditQueuedSteer?: (id: string, text: string, images?: ImageChip[]) => void;
  onRemoveQueuedSteer?: (id: string) => void;
  onSteerNow?: (id: string, text: string, images?: ImageChip[]) => void;
  input: string;
  setInput: React.Dispatch<React.SetStateAction<string>>;
  images: ImageChip[];
  setImages: React.Dispatch<React.SetStateAction<ImageChip[]>>;
  onSend: (text?: string, options?: { agentTeam?: boolean }) => void;
  onRetry: (mode?: "continue" | "regenerate") => void;
  onStop: () => void;
  onQuickCommand: (cmd: string) => void;
  onOpenSideChat?: () => void;
  onOpenWorkflowPane?: () => void;
  onOpenWorkflowStudio?: (workflowId?: string) => void;
  onOpenDiffTab?: (relPath: string) => void;
  onOpenFileTab?: (relPath: string) => void;
  onResumeSession?: (id: string) => void;
  onResolveApproval: (callId: string, decision: string, reason?: string) => void;
  onResolveQuestion: (id: string, selected: string[], customText?: string, cancelled?: boolean) => void;
  onResolvePlan: (id: string, decision: string) => void;
  onResolveContinue?: (id: string, continueRunning: boolean, extraSteps?: number) => void;
}

export const ChatArea: React.FC<ChatAreaProps> = ({
  state,
  models,
  workspaces = [],
  timeline,
  busy,
  turnStartedAt = 0,
  tokensPerSec = 0,
  agentStatus,
  onSwitchWorkspace,
  onAddWorkspace,
  onCreateWorkspace,
  queuedSteers = [],
  onEditQueuedSteer,
  onRemoveQueuedSteer,
  onSteerNow,
  input,
  setInput,
  images,
  setImages,
  onSend,
  onRetry,
  onStop,
  onQuickCommand,
  onOpenSideChat,
  onOpenWorkflowPane,
  onOpenWorkflowStudio,
  onOpenDiffTab,
  onOpenFileTab,
  onResumeSession,
  onResolveApproval,
  onResolveQuestion,
  onResolvePlan,
  onResolveContinue,
}) => {
  const { activeGoal } = useChatStore();
  const [viewMode, setViewMode] = useState<"chat" | "trace">("chat");
  const [popoverIdx, setPopoverIdx] = useState(0);
  const [slashMenuPinned, setSlashMenuPinned] = useState(false);
  const [textBeforeCaret, setTextBeforeCaret] = useState<string | null>(null);
  const popoverListRef = useRef<HTMLDivElement>(null);
  const [atFiles, setAtFiles] = useState<Array<{ path: string; isDir: boolean }>>([]);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [polishing, setPolishing] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [showPlusMenu, setShowPlusMenu] = useState(false);
  const [plusSearch, setPlusSearch] = useState("");
  const [plusFileHits, setPlusFileHits] = useState<Array<{ path: string; isDir: boolean }>>([]);
  const [dragOver, setDragOver] = useState(false);
  const [browserEnabled, setBrowserEnabled] = useState(false);
  const [browserToggling, setBrowserToggling] = useState(false);
  const [computerUseEnabled, setComputerUseEnabled] = useState(false);
  const [computerUseToggling, setComputerUseToggling] = useState(false);

  // Composer Workflow Mount State (zero-friction Chat <-> Workflow invocation)
  interface ChatWorkflowOption {
    id: string;
    name: string;
    description?: string;
    nodes: Array<{
      id: string;
      kind?: string;
      inputSchema?: Array<{
        key: string;
        label: string;
        type?: "text" | "textarea" | "select" | "boolean" | "file";
        defaultValue?: string;
        options?: string[];
        placeholder?: string;
      }>;
    }>;
  }
  const [workflowMenuOpen, setWorkflowMenuOpen] = useState(false);
  const [workflowOptions, setWorkflowOptions] = useState<ChatWorkflowOption[]>([]);
  const [acpAgentOptions, setAcpAgentOptions] = useState<Array<{ id: string; name: string; available: boolean }>>([]);
  const [mountedWorkflow, setMountedWorkflow] = useState<ChatWorkflowOption | null>(null);
  const [mountedAcpAgent, setMountedAcpAgent] = useState<{ id: string; name: string } | null>(null);
  const [mountedWfInputs, setMountedWfInputs] = useState<Record<string, string>>({});
  const workflowMenuRef = useRef<HTMLDivElement>(null);

  const wfLiveRunning = useWorkflowLiveStore((s) => s.running);
  const wfLiveName = useWorkflowLiveStore((s) => s.activeWorkflowName);
  const wfLiveStates = useWorkflowLiveStore((s) => s.liveStates);
  const wfLiveProgress = useWorkflowLiveStore((s) => s.liveProgress);
  const wfLiveLogs = useWorkflowLiveStore((s) => s.liveProgressLogs);

  const loadChatWorkflows = async () => {
    try {
      const [wfRes, agRes] = await Promise.all([fetch("/api/acp/workflows"), fetch("/api/acp/agents")]);
      if (wfRes.ok) {
        const d = (await wfRes.json()) as { workflows?: ChatWorkflowOption[] };
        if (Array.isArray(d.workflows)) setWorkflowOptions(d.workflows);
      }
      if (agRes.ok) {
        const d = (await agRes.json()) as { agents?: Array<{ id: string; name: string; available: boolean }> };
        if (Array.isArray(d.agents)) setAcpAgentOptions(d.agents.filter((a) => a.id !== "dancoder"));
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!workflowMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (workflowMenuRef.current && !workflowMenuRef.current.contains(e.target as Node)) {
        setWorkflowMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [workflowMenuOpen]);

  const mountedStartFields = useMemo(() => {
    if (!mountedWorkflow) return [];
    const out: NonNullable<ChatWorkflowOption["nodes"][number]["inputSchema"]> = [];
    for (const n of mountedWorkflow.nodes) {
      if (n.kind === "start" && Array.isArray(n.inputSchema)) {
        out.push(...n.inputSchema);
      }
    }
    return out;
  }, [mountedWorkflow]);

  const selectMountedWorkflow = (wf: ChatWorkflowOption) => {
    setMountedAcpAgent(null);
    setMountedWorkflow(wf);
    const defaults: Record<string, string> = {};
    for (const n of wf.nodes) {
      if (n.kind === "start" && Array.isArray(n.inputSchema)) {
        for (const f of n.inputSchema) {
          if (f.key) defaults[f.key] = f.defaultValue ?? (f.type === "select" ? f.options?.[0] ?? "" : "");
        }
      }
    }
    setMountedWfInputs(defaults);
    setWorkflowMenuOpen(false);
    setTimeout(() => composerRef.current?.focus(true), 0);
  };

  const triggerComposerSend = (explicitText?: string) => {
    const raw = (explicitText ?? input).trim();
    if (mountedAcpAgent && raw && !raw.startsWith("/")) {
      const cmd = `/acp run ${mountedAcpAgent.id} ${raw}`;
      setInput("");
      setTextBeforeCaret(null);
      if (images.length > 0) setImages([]);
      onSend(cmd, { agentTeam: false });
      return;
    }
    if (mountedWorkflow && raw && !raw.startsWith("/")) {
      const pairs = Object.entries(mountedWfInputs)
        .filter(([, v]) => String(v ?? "").trim() !== "")
        .map(([k, v]) => `${k}=${String(v).trim()}`);
      const varPrefix = pairs.length > 0 ? `[会话变量: ${pairs.join("; ")}] ` : "";
      const cmd = `/wf ${mountedWorkflow.id} ${varPrefix}${raw}`;
      setInput("");
      setTextBeforeCaret(null);
      if (images.length > 0) setImages([]);
      onSend(cmd, { agentTeam: false });
      return;
    }
    onSend(explicitText, { agentTeam: agentTeamEnabled });
  };

  const historyIdxRef = useRef<number>(-1);
  const draftBeforeHistoryRef = useRef<string>("");
  const plusMenuRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<ComposerInputHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const errorTimerRef = useRef<number | null>(null);

  const reportError = (msg: string) => {
    setInlineError(msg);
    if (errorTimerRef.current !== null) window.clearTimeout(errorTimerRef.current);
    errorTimerRef.current = window.setTimeout(() => {
      setInlineError(null);
      errorTimerRef.current = null;
    }, 6000);
  };

  useEffect(() => {
    return () => {
      if (errorTimerRef.current !== null) window.clearTimeout(errorTimerRef.current);
    };
  }, []);

  const refreshAuthoritativeState = async () => {
    try {
      const res = await fetch("/api/state");
      if (res.ok) {
        const s = (await res.json()) as AppState;
        chatStore.applyAuthoritativeState(s);
      }
    } catch {
      // ignore transient network errors
    }
  };

  const getSentHistory = (): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    const pushUnique = (raw: string) => {
      const s = raw.trim();
      if (!s || seen.has(s)) return;
      seen.add(s);
      out.push(s);
    };
    for (let i = timeline.length - 1; i >= 0; i--) {
      const it = timeline[i];
      if (it.kind === "user" && it.text) pushUnique(it.text);
    }
    try {
      const saved = JSON.parse(localStorage.getItem("dancoder_input_history") || "[]");
      if (Array.isArray(saved)) {
        for (const item of saved) {
          if (typeof item === "string") pushUnique(item);
        }
      }
    } catch {
      // ignore
    }
    return out;
  };

  const recordInputHistory = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    historyIdxRef.current = -1;
    draftBeforeHistoryRef.current = "";
    try {
      const prev = JSON.parse(localStorage.getItem("dancoder_input_history") || "[]");
      const list = Array.isArray(prev) ? prev.filter((x): x is string => typeof x === "string" && x !== clean) : [];
      localStorage.setItem("dancoder_input_history", JSON.stringify([clean, ...list].slice(0, 50)));
    } catch {
      // ignore
    }
  };

  const [sendKey, setSendKey] = useState<"enter" | "ctrl-enter">(() => {
    try {
      return localStorage.getItem("dc_send_key") === "ctrl-enter" ? "ctrl-enter" : "enter";
    } catch {
      return "enter";
    }
  });
  useEffect(() => {
    const onGeneralCfg = (ev: Event) => {
      const d = (ev as CustomEvent<{ sendKey?: "enter" | "ctrl-enter" }>).detail;
      if (d?.sendKey) setSendKey(d.sendKey);
    };
    window.addEventListener("dc-general-config-changed", onGeneralCfg);
    return () => window.removeEventListener("dc-general-config-changed", onGeneralCfg);
  }, []);

  const [agentTeamEnabled, setAgentTeamEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem("dc_agent_team_enabled") === "1";
    } catch {
      return false;
    }
  });
  const toggleAgentTeam = () => {
    setAgentTeamEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("dc_agent_team_enabled", next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  };

  const pendingApprovals = useMemo(
    () =>
      timeline.filter(
        (it): it is Extract<TimelineItem, { kind: "approval" }> => it.kind === "approval" && !it.resolved,
      ),
    [timeline],
  );
  const pendingQuestions = useMemo(
    () =>
      timeline.filter(
        (it): it is Extract<TimelineItem, { kind: "question" }> => it.kind === "question" && !it.resolved,
      ),
    [timeline],
  );
  const pendingContinues = useMemo(
    () =>
      timeline.filter(
        (it): it is Extract<TimelineItem, { kind: "continue" }> => it.kind === "continue" && !it.resolved,
      ),
    [timeline],
  );
  const pendingApprovalCallIds = useMemo(
    () => new Set(pendingApprovals.map((a) => a.request.callId)),
    [pendingApprovals],
  );

  useEffect(() => {
    fetch("/api/browser/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { enabled?: boolean } | null) => {
        if (d && typeof d.enabled === "boolean") setBrowserEnabled(d.enabled);
      })
      .catch(() => {});
    fetch("/api/computer-use/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { enabled?: boolean } | null) => {
        if (d && typeof d.enabled === "boolean") setComputerUseEnabled(d.enabled);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!showPlusMenu) return;
    fetch("/api/browser/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { enabled?: boolean } | null) => {
        if (d && typeof d.enabled === "boolean") setBrowserEnabled(d.enabled);
      })
      .catch(() => {});
    fetch("/api/computer-use/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { enabled?: boolean } | null) => {
        if (d && typeof d.enabled === "boolean") setComputerUseEnabled(d.enabled);
      })
      .catch(() => {});
    const onDown = (e: MouseEvent) => {
      if (plusMenuRef.current && !plusMenuRef.current.contains(e.target as Node)) {
        setShowPlusMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowPlusMenu(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [showPlusMenu]);

  useEffect(() => {
    if (!showPlusMenu) return;
    const q = plusSearch.trim();
    if (!q) {
      setPlusFileHits([]);
      return;
    }
    const timer = setTimeout(() => {
      fetch(`/api/files-search?q=${encodeURIComponent(q)}`)
        .then((r) => (r.ok ? r.json() : { items: [] }))
        .then((d: { items?: Array<{ path: string; isDir: boolean }> }) => setPlusFileHits((d.items ?? []).slice(0, 6)))
        .catch(() => setPlusFileHits([]));
    }, 120);
    return () => clearTimeout(timer);
  }, [showPlusMenu, plusSearch]);

  const toggleComputerUse = async () => {
    if (computerUseToggling) return;
    const next = !computerUseEnabled;
    setComputerUseToggling(true);
    try {
      const res = await fetch("/api/computer-use/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      if (res.ok) {
        const d = (await res.json()) as { enabled?: boolean };
        setComputerUseEnabled(Boolean(d.enabled));
      } else {
        reportError("切换操作电脑开关失败");
      }
    } catch {
      reportError("无法连接到本地后端服务");
    } finally {
      setComputerUseToggling(false);
    }
  };

  const toggleBrowserControl = async () => {
    if (browserToggling) return;
    const next = !browserEnabled;
    setBrowserToggling(true);
    try {
      const res = await fetch("/api/browser/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      if (res.ok) {
        const d = (await res.json()) as { enabled?: boolean };
        setBrowserEnabled(Boolean(d.enabled));
      } else {
        reportError("切换浏览器操控开关失败");
      }
    } catch {
      reportError("无法连接到本地后端服务");
    } finally {
      setBrowserToggling(false);
    }
  };

  const handlePolishPrompt = async () => {
    const raw = input.trim();
    if (!raw || polishing) return;
    setPolishing(true);
    try {
      const res = await fetch("/api/side-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "polish",
          messages: [{ role: "user", content: raw }],
        }),
      });
      const data = (await res.json()) as { reply?: string; error?: string };
      if (data.reply) {
        setInput(data.reply);
      } else {
        reportError(data.error || "优化提示词失败");
      }
    } catch (err) {
      reportError(`优化失败: ${(err as Error).message}`);
    } finally {
      setPolishing(false);
    }
  };

  useEffect(() => {
    if (!busy) {
      setElapsedSec(0);
      return;
    }
    const start = turnStartedAt > 0 ? turnStartedAt : Date.now();
    setElapsedSec(Math.max(0, (Date.now() - start) / 1000));
    const timer = setInterval(() => {
      setElapsedSec(Math.max(0, (Date.now() - start) / 1000));
    }, 100);
    return () => clearInterval(timer);
  }, [busy, turnStartedAt]);

  const knownSkillNames = useMemo(
    () => new Set((state.skills ?? []).map((s) => s.name)),
    [state.skills],
  );
  const knownMcpNames = useMemo(
    () => new Set((state.mcpServers ?? []).map((m) => m.name)),
    [state.mcpServers],
  );
  const knownCommandNames = useMemo(
    () => new Set(SLASH_HINTS.map((h) => h.cmd)),
    [],
  );

  const atSource = textBeforeCaret !== null ? textBeforeCaret : input;
  const atMatch = /(?:^|\s)@([^\s]*)$/.exec(atSource);
  const atQuery = atMatch ? atMatch[1] : null;

  useEffect(() => {
    if (atQuery === null) {
      setAtFiles([]);
      return;
    }
    let cancelled = false;
    fetch(`/api/search-files?q=${encodeURIComponent(atQuery)}`)
      .then((r) => r.json())
      .then((d: { items?: Array<{ path: string; isDir: boolean }> }) => {
        if (!cancelled) {
          setAtFiles(d.items ?? []);
          setPopoverIdx(0);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [atQuery]);

  type SlashEntry = {
    cmd: string;
    desc: string;
    kind: "command" | "skill" | "mcp" | "plugin";
  };

  const allSlashEntries = useMemo<SlashEntry[]>(() => {
    const entries: SlashEntry[] = SLASH_HINTS.map((h) => ({
      cmd: h.cmd,
      desc: h.desc,
      kind: "command",
    }));
    const seen = new Set(entries.map((e) => e.cmd.toLowerCase()));

    for (const s of state.skills ?? []) {
      const cmd = `/${s.name}`;
      if (seen.has(cmd.toLowerCase())) continue;
      seen.add(cmd.toLowerCase());
      entries.push({
        cmd,
        desc: s.description || `技能 (${s.scope})`,
        kind: "skill",
      });
    }

    for (const m of state.mcpServers ?? []) {
      const cmd = `/mcp:${m.name}`;
      if (seen.has(cmd.toLowerCase())) continue;
      seen.add(cmd.toLowerCase());
      entries.push({
        cmd,
        desc: m.toolCount > 0 ? `MCP 服务 · ${m.toolCount} 个工具` : "MCP 服务",
        kind: "mcp",
      });
    }

    for (const p of state.plugins ?? []) {
      for (const c of p.commandNames ?? []) {
        const cmd = `/${c}`;
        if (seen.has(cmd.toLowerCase())) continue;
        seen.add(cmd.toLowerCase());
        entries.push({
          cmd,
          desc: `插件: ${p.name}`,
          kind: "plugin",
        });
      }
    }
    return entries;
  }, [state.skills, state.mcpServers, state.plugins]);

  const slashMatch = input.startsWith("/") ? /^\/([^\s]*)/.exec(input) : null;
  const slashMenuOpen =
    slashMatch !== null && (!input.includes(" ") || slashMenuPinned);
  const slashMatches = useMemo(() => {
    if (!slashMenuOpen || !slashMatch) return [];
    const q = slashMatch[1].toLowerCase();
    if (!q) return allSlashEntries;
    const prefixHits: SlashEntry[] = [];
    const fuzzyHits: SlashEntry[] = [];
    for (const item of allSlashEntries) {
      const cmdLower = item.cmd.slice(1).toLowerCase();
      if (cmdLower.startsWith(q) || cmdLower.startsWith(`mcp:${q}`)) {
        prefixHits.push(item);
      } else if (cmdLower.includes(q) || item.desc.toLowerCase().includes(q)) {
        fuzzyHits.push(item);
      }
    }
    return [...prefixHits, ...fuzzyHits];
  }, [slashMenuOpen, slashMatch, allSlashEntries]);

  useEffect(() => {
    setPopoverIdx(0);
    if (!input.startsWith("/")) {
      setSlashMenuPinned(false);
    }
  }, [input]);

  type AtEntry =
    | { kind: "skill"; key: string; name: string; desc: string }
    | { kind: "mcp"; key: string; name: string; desc: string }
    | { kind: "file"; key: string; path: string; isDir: boolean };

  const atEntries = useMemo<AtEntry[]>(() => {
    if (atQuery === null) return [];
    const q = atQuery.trim().toLowerCase();
    const out: AtEntry[] = [];

    for (const s of state.skills ?? []) {
      if (
        !q ||
        s.name.toLowerCase().includes(q) ||
        `skill:${s.name}`.toLowerCase().includes(q) ||
        (s.description || "").toLowerCase().includes(q)
      ) {
        out.push({
          kind: "skill",
          key: `skill:${s.name}`,
          name: s.name,
          desc: s.description || `技能 (${s.scope})`,
        });
      }
      if (out.length >= 12) break;
    }

    let mcpCount = 0;
    for (const m of state.mcpServers ?? []) {
      if (
        !q ||
        m.name.toLowerCase().includes(q) ||
        `mcp:${m.name}`.toLowerCase().includes(q)
      ) {
        out.push({
          kind: "mcp",
          key: `mcp:${m.name}`,
          name: m.name,
          desc: m.toolCount > 0 ? `MCP 服务 · ${m.toolCount} 个工具` : "MCP 服务",
        });
        mcpCount += 1;
        if (mcpCount >= 8) break;
      }
    }

    for (const f of atFiles) {
      out.push({
        kind: "file",
        key: `file:${f.path}`,
        path: f.path,
        isDir: f.isDir,
      });
    }
    return out;
  }, [atQuery, state.skills, state.mcpServers, atFiles]);

  const activePopoverMode: "at" | "slash" | null =
    atQuery !== null && atEntries.length > 0
      ? "at"
      : slashMatches.length > 0
        ? "slash"
        : null;

  const applySlashCommand = (cmd: string, kindHint?: SlashEntry["kind"]) => {
    setSlashMenuPinned(false);
    const chipKind: ComposerChipKind =
      kindHint === "skill"
        ? "skill"
        : kindHint === "mcp" || cmd.startsWith("/mcp:")
          ? "mcp"
          : knownSkillNames.has(cmd.slice(1))
            ? "skill"
            : "command";
    if (composerRef.current) {
      composerRef.current.insertLeadingSlashChip(cmd, cmd, chipKind);
    } else {
      setInput((prev) => {
        const trimmed = prev.trimStart();
        if (trimmed.startsWith("/")) {
          const rest = trimmed.replace(/^\/[^\s]*/, "").trimStart();
          return rest ? `${cmd} ${rest}` : `${cmd} `;
        }
        return trimmed ? `${cmd} ${trimmed}` : `${cmd} `;
      });
    }
    requestAnimationFrame(() => composerRef.current?.focus());
  };

  const acceptPopoverItem = (idx: number) => {
    if (activePopoverMode === "at" && atEntries[idx]) {
      const entry = atEntries[idx];
      if (entry.kind === "skill") {
        composerRef.current?.insertAtChip(`@skill:${entry.name}`, `@${entry.name}`, "skill");
      } else if (entry.kind === "mcp") {
        composerRef.current?.insertAtChip(`@mcp:${entry.name}`, `@${entry.name}`, "mcp");
      } else {
        composerRef.current?.insertAtChip(
          `@${entry.path}`,
          `@${entry.path}`,
          entry.isDir ? "folder" : "file",
        );
      }
      setAtFiles([]);
      setTextBeforeCaret(null);
      requestAnimationFrame(() => composerRef.current?.focus());
    } else if (activePopoverMode === "slash" && slashMatches[idx]) {
      applySlashCommand(slashMatches[idx].cmd, slashMatches[idx].kind);
    }
  };

  useEffect(() => {
    if (!activePopoverMode) return;
    const container = popoverListRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>(`[data-popover-idx="${popoverIdx}"]`);
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [activePopoverMode, popoverIdx]);

  const handleImageFiles = (files: FileList | null) => {
    if (!files) return;
    Array.from(files).forEach((file) => {
      if (!file.type.startsWith("image/")) return;
      const reader = new FileReader();
      reader.onload = () => {
        setImages((prev) => [
          ...prev,
          { path: file.name || `clip-${Date.now()}.png`, mimeType: file.type, dataUrl: String(reader.result) },
        ]);
      };
      reader.readAsDataURL(file);
    });
  };

  const handleExportMarkdown = async () => {
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(state.sessionId)}/export`);
      const data = (await res.json()) as { markdown?: string; title?: string; error?: string };
      if (!res.ok || !data.markdown) {
        reportError(data.error || "导出对话失败");
        return;
      }
      const blob = new Blob([data.markdown], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${(data.title || state.sessionId).replace(/[\\/:*?"<>|]+/g, "_").slice(0, 48)}.md`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      reportError(`导出失败: ${(err as Error).message}`);
    }
  };

  const wsName = state.workspaceRoot.split(/[\\/]/).filter(Boolean).pop() || state.workspaceRoot;
  const currentSess = state.sessions.find((s) => s.sessionId === state.sessionId);
  const sessionTitle =
    currentSess?.preview?.replace(/<attached_(?:directory|file)\b[\s\S]*$/i, "").trim() || "新对话 · DanCoder 工作台";
  const ctxPct = Math.min(100, Math.round((state.contextTokens / Math.max(1, state.maxContextTokens)) * 100));
  const latestCp = state.checkpoints[state.checkpoints.length - 1];

  const modelOptions: DropdownOption[] = (
    models.includes(state.model) ? models : [state.model, ...models]
  ).map((m) => ({ value: m, label: m }));

  return (
    <main
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes("Files")) {
          e.preventDefault();
          if (!dragOver) setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const files = e.dataTransfer?.files;
        if (files && files.length > 0) {
          handleImageFiles(files);
        }
      }}
      className="relative flex flex-1 flex-col overflow-hidden bg-white"
    >
      {dragOver && (
        <div className="pointer-events-none absolute inset-3 z-50 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-blue-400 bg-blue-50/75 backdrop-blur-[2px]">
          <Paperclip className="mb-2 h-7 w-7 text-blue-600" />
          <div className="text-[14px] font-medium text-blue-700">松开即可附加图片到当前对话</div>
        </div>
      )}

      {/* Conversation Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-[#EFEFEF] px-8 py-3">
        <div className="min-w-0 pr-4">
          <div className="truncate text-[14.5px] font-semibold text-zinc-900">{sessionTitle}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-zinc-500">
            <span className="inline-flex items-center gap-1">
              <Folder className="h-3.5 w-3.5 text-zinc-400" /> {wsName}
            </span>
            {busy && (
              <>
                <span>·</span>
                <span className="font-medium text-blue-600">会话活跃中</span>
              </>
            )}
            {state.usage.totalTokens > 0 && (
              <>
                <span>·</span>
                <span className="font-mono text-[11.5px] text-zinc-400">
                  {fmtK(state.usage.totalTokens)} tokens
                  {state.cacheHitRate > 0 ? ` (缓存 ${state.cacheHitRate}%)` : ""}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="relative flex shrink-0 items-center gap-1.5">
          {timeline.length > 0 && (
            <>
              <div className="inline-flex rounded-lg border border-zinc-200/80 bg-[#F4F4F5] p-0.5 text-[12px]">
                <button
                  onClick={() => setViewMode("chat")}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-all cursor-pointer ${
                    viewMode === "chat"
                      ? "bg-white font-medium text-zinc-900 shadow-2xs"
                      : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  <MessageSquare className="h-3.5 w-3.5" /> 对话
                </button>
                <button
                  onClick={() => setViewMode("trace")}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-all cursor-pointer ${
                    viewMode === "trace"
                      ? "bg-white font-medium text-zinc-900 shadow-2xs"
                      : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  <Activity className="h-3.5 w-3.5" /> 轨迹
                </button>
              </div>
              <button
                type="button"
                onClick={() => void handleExportMarkdown()}
                title="导出当前对话为 Markdown"
                className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
              >
                <Download className="h-4 w-4" />
              </button>
            </>
          )}
          {onOpenSideChat && (
            <button
              onClick={onOpenSideChat}
              title="打开右侧临时侧边聊天（不污染主会话）"
              className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
            >
              <MessageCircleQuestion className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Trace View Mode vs Modular Message Stream */}
      {viewMode === "trace" && timeline.length > 0 ? (
        <TraceView timeline={timeline} />
      ) : (
        <MessageStream
          sessionId={state.sessionId}
          wsName={wsName}
          timeline={timeline}
          busy={busy}
          elapsedSec={elapsedSec}
          agentStatus={agentStatus}
          latestCheckpoint={latestCp}
          pendingApprovalCallIds={pendingApprovalCallIds}
          subagents={state.subagents}
          onSend={(text) => onSend(text)}
          onRetry={onRetry}
          onEditUserMessage={(text) => {
            setInput(text);
            setTextBeforeCaret(null);
            setTimeout(() => composerRef.current?.focus(true), 0);
          }}
          onQuickCommand={onQuickCommand}
          onOpenDiffTab={onOpenDiffTab}
          onOpenFileTab={onOpenFileTab}
          onOpenWorkflowPane={onOpenWorkflowPane}
          onOpenWorkflowStudio={onOpenWorkflowStudio}
          onResolveApproval={onResolveApproval}
          onResolveQuestion={onResolveQuestion}
          onResolvePlan={onResolvePlan}
        />
      )}

      {/* Floating Rounded Composer */}
      <div className={timeline.length === 0 ? "flex-1 px-8 pt-2 pb-10" : "px-8 pb-5 pt-2"}>
        <div className="relative mx-auto max-w-[780px]">
          {inlineError && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-[12px] text-rose-700">
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{inlineError}</span>
              </span>
              <button
                type="button"
                onClick={() => setInlineError(null)}
                className="rounded p-0.5 text-rose-500 hover:bg-rose-100 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Docked Active Goal Loop Strip */}
          {activeGoal &&
            (activeGoal.status === "running" ||
              activeGoal.status === "verifying" ||
              activeGoal.status === "reviewing" ||
              activeGoal.status === "pausing") && (
              <div className="mb-2 flex items-center justify-between gap-2.5 rounded-xl border border-indigo-200/80 bg-indigo-50/70 px-3 py-2 text-[12px] text-indigo-950">
                <div className="flex min-w-0 items-center gap-2">
                  <Target className="h-3.5 w-3.5 shrink-0 animate-pulse text-indigo-600" />
                  <span className="truncate font-medium" title={activeGoal.goal}>
                    {activeGoal.goal}
                  </span>
                  <span className="shrink-0 rounded-full bg-white/90 px-2 py-0.5 font-mono text-[11px] font-semibold text-indigo-700 tabular-nums">
                    {activeGoal.status === "verifying"
                      ? `命令验收中 · 第 ${activeGoal.iteration} 轮`
                      : activeGoal.status === "reviewing"
                        ? `独立终审中 · 第 ${activeGoal.iteration} 轮`
                        : activeGoal.status === "pausing"
                          ? `本轮后暂停 · 第 ${activeGoal.iteration} 轮`
                          : `第 ${activeGoal.iteration} 轮 · 上限 ${activeGoal.maxIterations}`}
                  </span>
                  <span className="hidden shrink-0 font-mono text-[11px] text-indigo-600/80 tabular-nums sm:inline">
                    ${activeGoal.costUsd.toFixed(4)}
                    {activeGoal.budgetUsd ? ` / $${activeGoal.budgetUsd.toFixed(2)}` : ""}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={activeGoal.status === "pausing"}
                    onClick={() => onQuickCommand("/goal pause")}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-white px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-50 disabled:opacity-50 cursor-pointer"
                    title="当前轮次与验收结束后优雅暂停并保存进度"
                  >
                    <Pause className="h-3 w-3" />
                    <span>{activeGoal.status === "pausing" ? "等待暂停" : "暂停"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onQuickCommand("/goal stop")}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2 py-0.5 text-[11px] font-medium text-rose-600 hover:bg-rose-50 cursor-pointer"
                    title="立即中止长任务"
                  >
                    <Square className="h-3 w-3" />
                    <span>停止</span>
                  </button>
                </div>
              </div>
            )}

          {/* Docked Active /loop Recurring Timer Strip */}
          {state.activeLoops && state.activeLoops.length > 0 && (
            <div className="mb-2 flex items-center justify-between gap-2.5 rounded-xl border border-violet-200/80 bg-violet-50/60 px-3 py-1.5 text-[11.5px] text-violet-950">
              <div className="flex min-w-0 items-center gap-2">
                <Repeat className="h-3.5 w-3.5 shrink-0 text-violet-600" />
                <span className="shrink-0 font-medium">
                  {state.activeLoops.length} 个定时轮询运行中
                </span>
                <span className="truncate text-violet-700/80">
                  每 {state.activeLoops[0].intervalLabel} · {state.activeLoops[0].command}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onQuickCommand("/loop stop all")}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-violet-200 bg-white px-2 py-0.5 text-[11px] font-medium text-violet-700 hover:bg-rose-50 hover:border-rose-200 hover:text-rose-600 cursor-pointer"
              >
                <Square className="h-2.5 w-2.5" />
                <span>全部停止</span>
              </button>
            </div>
          )}

          {/* Docked Active Background Tasks & Subagents Strip */}
          <BackgroundTasksStrip
            backgroundTasks={state.backgroundTasks}
            subagents={state.subagents}
            onRefreshState={() => void refreshAuthoritativeState()}
          />

          {/* Docked Pending Approval, Question & Continue Cards */}
          {(pendingApprovals.length > 0 || pendingQuestions.length > 0 || pendingContinues.length > 0) && (
            <div className="mb-3 space-y-2.5">
              {pendingApprovals.map((item) => (
                <ApprovalCard key={item.id} item={item} onResolve={onResolveApproval} />
              ))}
              {pendingQuestions.map((item) => (
                <QuestionCard key={item.id} item={item} onResolve={onResolveQuestion} />
              ))}
              {pendingContinues.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200/90 bg-amber-50/70 px-3.5 py-2.5 text-[12.5px] shadow-2xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-amber-950">
                      已连续执行 {item.step} 步，是否继续？
                    </div>
                    <div className="mt-0.5 truncate text-[11.5px] text-amber-800/80" title={item.reason}>
                      {item.reason}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onResolveContinue?.(item.continueId, true, 20)}
                      className="rounded-lg bg-zinc-900 px-2.5 py-1 text-[12px] font-medium text-white hover:bg-zinc-800 cursor-pointer"
                    >
                      继续 +20 步
                    </button>
                    <button
                      type="button"
                      onClick={() => onResolveContinue?.(item.continueId, true, 50)}
                      className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[12px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                    >
                      +50 步
                    </button>
                    <button
                      type="button"
                      onClick={() => onResolveContinue?.(item.continueId, false, 0)}
                      className="rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-[12px] text-rose-700 hover:bg-rose-50 cursor-pointer"
                    >
                      停止
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Dashed Queued Steering Pills */}
          {queuedSteers.length > 0 && (
            <div className="mb-2 space-y-1.5">
              {queuedSteers.map((q) => (
                <div
                  key={q.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-dashed border-zinc-300 bg-[#FAFAFA] px-3.5 py-2 text-[13px]"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="shrink-0 text-[12px] text-zinc-400">已排队</span>
                    {q.images && q.images.length > 0 && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-zinc-200/70 px-1.5 py-0.5 text-[11px] text-zinc-600">
                        <ImageIcon className="h-3 w-3" /> {q.images.length}
                      </span>
                    )}
                    <span className="truncate text-zinc-700">
                      {q.text || (q.images && q.images.length > 0 ? `[${q.images.length} 张图片]` : "")}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 text-zinc-400">
                    <button
                      type="button"
                      onClick={() => onSteerNow?.(q.id, q.text, q.images)}
                      title="不中断当前步骤，在下一步无缝注入此引导"
                      className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[12px] text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900 cursor-pointer"
                    >
                      <CornerDownRight className="h-3.5 w-3.5" /> 引导
                    </button>
                    <button
                      onClick={() => onEditQueuedSteer?.(q.id, q.text, q.images)}
                      title="重新编辑"
                      className="rounded p-1 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => onRemoveQueuedSteer?.(q.id)}
                      title="移除排队"
                      className="rounded p-1 hover:bg-zinc-200/70 hover:text-rose-500 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Keyboard-First Popover for @files or /commands */}
          {activePopoverMode && (
            <div
              onMouseDown={(e) => e.preventDefault()}
              className="absolute bottom-full left-0 right-0 z-40 mb-2 overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-xl"
            >
              <div ref={popoverListRef} className="max-h-72 overflow-y-auto p-1.5">
                {activePopoverMode === "at"
                  ? atEntries.map((entry, idx) => {
                      const prevKind = idx > 0 ? atEntries[idx - 1]?.kind : null;
                      const showHeader = entry.kind !== prevKind;
                      const headerLabel =
                        entry.kind === "skill" ? "技能" : entry.kind === "mcp" ? "MCP 服务" : "项目文件";
                      return (
                        <React.Fragment key={entry.key}>
                          {showHeader && (
                            <div
                              className={`px-2.5 pb-1 text-[11px] font-medium text-zinc-400 ${
                                idx > 0 ? "mt-1.5 border-t border-zinc-100 pt-2" : "pt-1"
                              }`}
                            >
                              {headerLabel}
                            </div>
                          )}
                          <button
                            type="button"
                            data-popover-idx={idx}
                            onMouseEnter={() => setPopoverIdx(idx)}
                            onClick={() => acceptPopoverItem(idx)}
                            className={`flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] cursor-pointer transition-colors ${
                              idx === popoverIdx
                                ? "bg-zinc-100 text-zinc-900"
                                : "text-zinc-700 hover:bg-zinc-50"
                            }`}
                          >
                            {entry.kind === "skill" ? (
                              <span className="inline-flex min-w-0 items-center gap-2">
                                <Box className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                                <span className="shrink-0 font-medium text-zinc-900">{entry.name}</span>
                                <span className="truncate text-[12px] text-zinc-400">{entry.desc}</span>
                              </span>
                            ) : entry.kind === "mcp" ? (
                              <span className="inline-flex min-w-0 items-center gap-2">
                                <Globe className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                                <span className="shrink-0 font-medium text-zinc-900">{entry.name}</span>
                                <span className="truncate text-[12px] text-zinc-400">{entry.desc}</span>
                              </span>
                            ) : (
                              <>
                                <span className="inline-flex min-w-0 items-center gap-2 truncate font-mono">
                                  {entry.isDir ? (
                                    <Folder className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                                  ) : (
                                    <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                                  )}
                                  <span className="truncate text-zinc-800">{entry.path}</span>
                                </span>
                                <span className="shrink-0 text-[11px] text-zinc-400">
                                  {entry.isDir ? "folder" : "file"}
                                </span>
                              </>
                            )}
                          </button>
                        </React.Fragment>
                      );
                    })
                  : slashMatches.map((h, idx) => (
                      <button
                        key={h.cmd}
                        type="button"
                        data-popover-idx={idx}
                        onMouseEnter={() => setPopoverIdx(idx)}
                        onClick={() => acceptPopoverItem(idx)}
                        className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-left cursor-pointer transition-colors ${
                          idx === popoverIdx
                            ? "bg-zinc-100 text-zinc-900"
                            : "text-zinc-700 hover:bg-zinc-50"
                        }`}
                      >
                        <span className="mt-0.5 shrink-0 text-zinc-400">
                          {h.kind === "skill" ? (
                            <Command className="h-3.5 w-3.5" />
                          ) : h.kind === "mcp" ? (
                            <Globe className="h-3.5 w-3.5" />
                          ) : (
                            <Sparkles className="h-3.5 w-3.5" />
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[12.5px] font-medium text-zinc-900">{h.cmd}</div>
                          <div className="truncate text-[11.5px] text-zinc-400">{h.desc}</div>
                        </div>
                      </button>
                    ))}
              </div>
              <div className="flex items-center gap-3 border-t border-zinc-100 bg-[#FAFAFA] px-3 py-1.5 text-[11px] text-zinc-400">
                <span>↑/↓ 导航</span>
                <span>Enter / Tab 选择</span>
                <span>Esc 关闭</span>
              </div>
            </div>
          )}

          {/* Composer Dock Card */}
          <div className="rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-4 py-3 shadow-[var(--dc-shadow-composer)] focus-within:border-[var(--dc-border-strong)] transition-[border-color,box-shadow] duration-150">
            {images.length > 0 && (
              <div className="mb-2.5 flex flex-wrap gap-2">
                {images.map((img, i) => (
                  <div
                    key={i}
                    title={img.path}
                    className="group relative h-16 w-16 shrink-0"
                  >
                    <ZoomableImage
                      src={img.dataUrl}
                      alt={img.path}
                      hideHoverBadge
                      wrapperClassName="h-full w-full block"
                      className="h-full w-full rounded-xl border border-[var(--dc-border)] bg-[var(--dc-surface-2)] object-cover shadow-2xs"
                    />
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setImages((prev) => prev.filter((_, idx) => idx !== i));
                      }}
                      title="移除图片"
                      className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-zinc-900/75 text-white shadow-sm transition-colors hover:bg-rose-500 cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* In-chat Live Workflow Progress Card (shows real-time node steps while running) */}
            {wfLiveRunning && (
              <div className="mb-2 space-y-1.5 rounded-xl border border-blue-200 bg-blue-50/50 px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-blue-900">
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600" />
                    <span className="truncate">正在运行工作流：{wfLiveName || "ACP 编排"}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {onOpenWorkflowPane && (
                      <button
                        type="button"
                        onClick={onOpenWorkflowPane}
                        className="rounded-md border border-blue-200 bg-white px-1.5 py-0.5 text-[10.5px] text-blue-700 hover:bg-blue-100 cursor-pointer"
                      >
                        详情
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        void fetch("/api/acp/pipeline/cancel", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({}),
                        }).catch(() => {});
                      }}
                      className="rounded-md border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10.5px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
                    >
                      停止
                    </button>
                  </div>
                </div>
                <div className="space-y-1">
                  {Object.entries(wfLiveStates).map(([nid, st]) => {
                    const logs = wfLiveLogs[nid];
                    const latest = logs?.[logs.length - 1] ?? wfLiveProgress[nid];
                    return (
                      <div key={nid} className="flex items-center justify-between gap-2 rounded-lg bg-white/90 px-2 py-1 text-[11px]">
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                          <span>{st === "running" ? "🔄" : st === "done" ? "✅" : st === "error" ? "❌" : "⏳"}</span>
                          <span className="shrink-0 font-mono font-medium text-zinc-800">{nid}</span>
                          {latest && <span className="truncate text-zinc-500">{latest}</span>}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Mounted Standalone ACP Agent Strip */}
            {mountedAcpAgent && (
              <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-amber-200/90 bg-amber-50/50 px-3 py-1.5">
                <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-amber-900">
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                  <span className="truncate">单独 ACP 模式：{mountedAcpAgent.name}</span>
                  <span className="shrink-0 font-mono text-[10px] font-normal text-amber-700">
                    /acp run {mountedAcpAgent.id}
                  </span>
                </div>
                <button
                  type="button"
                  title="退出 ACP 单步模式"
                  onClick={() => setMountedAcpAgent(null)}
                  className="rounded-md p-0.5 text-amber-500 hover:bg-amber-100 hover:text-amber-800 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* Mounted Workflow Strip (zero-friction Chat <-> Workflow trigger with inline Start params) */}
            {mountedWorkflow && (
              <div className="mb-2 space-y-2 rounded-xl border border-indigo-200/90 bg-indigo-50/50 px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-indigo-900">
                    <Workflow className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
                    <span className="truncate">工作流模式：{mountedWorkflow.name}</span>
                    <span className="shrink-0 rounded bg-white/80 px-1.5 py-0.5 font-mono text-[10px] font-normal text-indigo-600">
                      {mountedWorkflow.nodes.length} 节点
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {onOpenWorkflowStudio && (
                      <button
                        type="button"
                        onClick={() => onOpenWorkflowStudio(mountedWorkflow.id)}
                        className="rounded-md border border-indigo-200 bg-white px-1.5 py-0.5 text-[10.5px] text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                      >
                        去画布编辑
                      </button>
                    )}
                    <button
                      type="button"
                      title="退出工作流模式"
                      onClick={() => {
                        setMountedWorkflow(null);
                        setMountedWfInputs({});
                      }}
                      className="rounded-md p-0.5 text-indigo-400 hover:bg-indigo-100 hover:text-indigo-700 cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                {mountedStartFields.length > 0 && (
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {mountedStartFields.map((f) => (
                      <div key={f.key} className="flex items-center gap-1.5 rounded-lg border border-indigo-200/70 bg-white px-2 py-1">
                        <span className="shrink-0 text-[10.5px] font-medium text-zinc-500">{f.label || f.key}:</span>
                        {f.type === "select" && Array.isArray(f.options) && f.options.length > 0 ? (
                          <div className="min-w-0 flex-1">
                            <Dropdown
                              value={mountedWfInputs[f.key] ?? f.defaultValue ?? f.options[0] ?? ""}
                              onChange={(v) => setMountedWfInputs((prev) => ({ ...prev, [f.key]: v }))}
                              direction="up"
                              maxWidthClass="max-w-none"
                              triggerClassName="border-0 bg-transparent px-1 py-0 text-[11px] font-normal text-zinc-800 hover:bg-indigo-50/60 rounded-md"
                              menuClassName="w-[240px]"
                              options={f.options.map((opt) => ({ value: opt, label: opt }))}
                            />
                          </div>
                        ) : f.type === "file" ? (
                          <div className="flex min-w-0 flex-1 items-center gap-1">
                            <input
                              type="text"
                              value={mountedWfInputs[f.key] ?? ""}
                              onChange={(e) => setMountedWfInputs((prev) => ({ ...prev, [f.key]: e.target.value }))}
                              placeholder={f.placeholder || "上传或填路径..."}
                              className="min-w-0 flex-1 bg-transparent font-mono text-[10.5px] text-zinc-800 placeholder:text-zinc-400 outline-none"
                            />
                            <label className="shrink-0 cursor-pointer rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 hover:bg-indigo-100">
                              上传
                              <input
                                type="file"
                                className="hidden"
                                onChange={async (e) => {
                                  const picked = e.target.files?.[0];
                                  e.target.value = "";
                                  if (!picked) return;
                                  try {
                                    const dataBase64 = await new Promise<string>((resolve, reject) => {
                                      const reader = new FileReader();
                                      reader.onload = () => resolve(String(reader.result ?? ""));
                                      reader.onerror = () => reject(new Error("读取失败"));
                                      reader.readAsDataURL(picked);
                                    });
                                    const res = await fetch("/api/acp/upload", {
                                      method: "POST",
                                      headers: { "Content-Type": "application/json" },
                                      body: JSON.stringify({ name: picked.name, mimeType: picked.type, dataBase64 }),
                                    });
                                    const d = await res.json();
                                    if (res.ok && d.ok && d.path) {
                                      setMountedWfInputs((prev) => ({ ...prev, [f.key]: String(d.path) }));
                                    } else {
                                      reportError(d.error || `文件上传失败 (HTTP ${res.status})`);
                                    }
                                  } catch (err) {
                                    reportError((err as Error).message || "文件上传失败");
                                  }
                                }}
                              />
                            </label>
                          </div>
                        ) : f.type === "boolean" ? (
                          <label className="inline-flex items-center gap-1 text-[11px] text-zinc-700 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={(mountedWfInputs[f.key] ?? f.defaultValue ?? "") === "true"}
                              onChange={(e) =>
                                setMountedWfInputs((prev) => ({ ...prev, [f.key]: e.target.checked ? "true" : "false" }))
                              }
                            />
                            <span>{(mountedWfInputs[f.key] ?? f.defaultValue ?? "") === "true" ? "是" : "否"}</span>
                          </label>
                        ) : (
                          <input
                            type="text"
                            value={mountedWfInputs[f.key] ?? ""}
                            onChange={(e) => setMountedWfInputs((prev) => ({ ...prev, [f.key]: e.target.value }))}
                            placeholder={f.placeholder || (f.defaultValue ? `默认 ${f.defaultValue}` : "可选")}
                            className="min-w-0 flex-1 bg-transparent text-[11px] text-zinc-800 placeholder:text-zinc-400 outline-none"
                          />
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <ComposerInput
              ref={composerRef}
              value={input}
              knownSkillNames={knownSkillNames}
              knownMcpNames={knownMcpNames}
              knownCommandNames={knownCommandNames}
              onChange={(next, beforeCaret) => {
                historyIdxRef.current = -1;
                setInput(next);
                setTextBeforeCaret(beforeCaret ?? next);
              }}
              onCaretChange={(beforeCaret) => {
                setTextBeforeCaret(beforeCaret);
              }}
              onClickFileChip={(relPath) => {
                onOpenFileTab?.(relPath);
              }}
              onPasteImages={(files) => {
                files.forEach((f) => {
                  const reader = new FileReader();
                  reader.onload = () => {
                    setImages((prev) => [
                      ...prev,
                      { path: f.name || `clipboard-${Date.now()}.png`, mimeType: f.type, dataUrl: String(reader.result) },
                    ]);
                  };
                  reader.readAsDataURL(f);
                });
              }}
              onKeyDown={(e) => {
                // Never intercept IME composition Enter/arrows (Chinese/Japanese/Korean input)
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (
                  e.key === "Tab" &&
                  !activePopoverMode &&
                  !busy &&
                  !input.trim() &&
                  state.promptSuggestion
                ) {
                  e.preventDefault();
                  setInput(state.promptSuggestion);
                  requestAnimationFrame(() => composerRef.current?.focus(true));
                  return;
                }
                if (activePopoverMode) {
                  const len = activePopoverMode === "at" ? atEntries.length : slashMatches.length;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setPopoverIdx((i) => (i + 1) % len);
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setPopoverIdx((i) => (i - 1 + len) % len);
                    return;
                  }
                  if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                    e.preventDefault();
                    acceptPopoverItem(popoverIdx);
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setAtFiles([]);
                    setSlashMenuPinned(false);
                    setTextBeforeCaret("");
                    return;
                  }
                }
                if (e.key === "ArrowUp" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
                  const onFirstLine = composerRef.current?.isOnFirstLine() ?? true;
                  if (input.length === 0 || historyIdxRef.current >= 0 || onFirstLine) {
                    const hist = getSentHistory();
                    if (hist.length > 0) {
                      e.preventDefault();
                      if (historyIdxRef.current === -1) {
                        draftBeforeHistoryRef.current = input;
                      }
                      const nextIdx = Math.min(historyIdxRef.current + 1, hist.length - 1);
                      historyIdxRef.current = nextIdx;
                      const nextVal = hist[nextIdx];
                      setInput(nextVal);
                      setTextBeforeCaret(null);
                      requestAnimationFrame(() => composerRef.current?.focus(true));
                      return;
                    }
                  }
                }
                if (e.key === "ArrowDown" && historyIdxRef.current >= 0 && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
                  const onLastLine = composerRef.current?.isOnLastLine() ?? true;
                  if (onLastLine) {
                    const hist = getSentHistory();
                    e.preventDefault();
                    const nextIdx = historyIdxRef.current - 1;
                    historyIdxRef.current = nextIdx;
                    const nextVal = nextIdx < 0 ? draftBeforeHistoryRef.current : (hist[nextIdx] ?? "");
                    setInput(nextVal);
                    setTextBeforeCaret(null);
                    requestAnimationFrame(() => composerRef.current?.focus(true));
                    return;
                  }
                }
                if (sendKey === "ctrl-enter") {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    recordInputHistory(input);
                    setTextBeforeCaret(null);
                    triggerComposerSend();
                  }
                } else if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  recordInputHistory(input);
                  setTextBeforeCaret(null);
                  triggerComposerSend();
                }
              }}
              placeholder={
                mountedAcpAgent
                  ? `输入任务直接交由外部 ACP「${mountedAcpAgent.name}」执行...`
                  : mountedWorkflow
                    ? `输入任务目标，直接触发工作流「${mountedWorkflow.name}」（可 @文件）...`
                    : !busy && state.promptSuggestion
                      ? state.promptSuggestion
                      : "让 DanCoder 编辑、调试或解释代码..."
              }
            />

            {/* Subtle cc-haha-style ghost suggestion bar (Tab to fill, click to send) */}
            {!busy && !input.trim() && state.promptSuggestion && (
              <div className="mt-1 flex items-center justify-between gap-2 text-[11.5px] text-zinc-400">
                <button
                  type="button"
                  onClick={() => {
                    const sug = state.promptSuggestion?.trim();
                    if (!sug) return;
                    recordInputHistory(sug);
                    onSend(sug, { agentTeam: agentTeamEnabled });
                  }}
                  title="点击直接发送此建议，或按 Tab 填入编辑"
                  className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 transition-colors cursor-pointer"
                >
                  <CornerDownRight className="h-3 w-3 shrink-0 text-zinc-400" />
                  <span className="truncate">{state.promptSuggestion}</span>
                </button>
                <span className="shrink-0 select-none text-[10.5px] text-zinc-400">Tab 填入</span>
              </div>
            )}

            {/* Bottom Controls */}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <div ref={plusMenuRef} className="relative flex items-center gap-1">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => handleImageFiles(e.target.files)}
                />
                <button
                  onClick={() => {
                    setPlusSearch("");
                    setShowPlusMenu((v) => !v);
                  }}
                  title="添加文件、运行方式与斜杠命令"
                  className={`relative flex h-7 w-7 items-center justify-center rounded-lg border transition-colors cursor-pointer ${
                    showPlusMenu
                      ? "border-zinc-300 bg-zinc-100 text-zinc-900"
                      : "border-zinc-200/80 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
                  }`}
                >
                  <Plus className="h-4 w-4" />
                  {(browserEnabled || agentTeamEnabled || computerUseEnabled) && (
                    <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-blue-500 ring-2 ring-white" />
                  )}
                </button>
                {agentTeamEnabled && (
                  <button
                    type="button"
                    onClick={toggleAgentTeam}
                    title="智能体团队已开启（点击关闭）"
                    className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 ring-1 ring-blue-200/80 hover:bg-blue-100 cursor-pointer whitespace-nowrap"
                  >
                    <Users className="h-3 w-3 shrink-0" />
                    <span>智能体团队</span>
                    <X className="h-2.5 w-2.5 opacity-60" />
                  </button>
                )}

                {showPlusMenu && (() => {
                  const q = plusSearch.trim().toLowerCase();
                  const allCmds = q
                    ? allSlashEntries.filter(
                        (h) => h.cmd.toLowerCase().includes(q) || h.desc.toLowerCase().includes(q),
                      )
                    : [];
                  return (
                    <div
                      className={`absolute left-0 z-50 w-[290px] overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-[0_12px_36px_rgba(0,0,0,0.12)] ${
                        timeline.length === 0 ? "top-full mt-2" : "bottom-full mb-2"
                      }`}
                    >
                      <div className="flex items-center gap-2 border-b border-zinc-100 px-3 py-2.5">
                        <Search className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                        <input
                          autoFocus
                          value={plusSearch}
                          onChange={(e) => setPlusSearch(e.target.value)}
                          placeholder="搜索技能、文件、斜杠命令..."
                          className="min-w-0 flex-1 bg-transparent text-[13px] text-zinc-800 placeholder-zinc-400 outline-none"
                        />
                        <kbd className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                          Esc
                        </kbd>
                      </div>

                      {q ? (
                        <div className="max-h-64 overflow-y-auto p-1.5 space-y-1">
                          {allCmds.length === 0 && plusFileHits.length === 0 ? (
                            <div className="px-2.5 py-3 text-center text-[12px] text-zinc-400">无匹配项</div>
                          ) : (
                            <>
                              {plusFileHits.length > 0 && (
                                <div>
                                  <div className="px-2 py-0.5 text-[10.5px] font-medium text-zinc-400">工作区文件</div>
                                  {plusFileHits.map((f) => (
                                    <button
                                      key={f.path}
                                      onClick={() => {
                                        setInput((prev) => `${prev ? `${prev} ` : ""}@${f.path} `);
                                        setShowPlusMenu(false);
                                        requestAnimationFrame(() => composerRef.current?.focus(true));
                                      }}
                                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                                    >
                                      {f.isDir ? (
                                        <Folder className="h-3.5 w-3.5 shrink-0 text-blue-500" />
                                      ) : (
                                        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                                      )}
                                      <span className="truncate font-mono">{f.path}</span>
                                    </button>
                                  ))}
                                </div>
                              )}
                              {allCmds.length > 0 && (
                                <div>
                                  <div className="px-2 py-0.5 text-[10.5px] font-medium text-zinc-400">命令与技能</div>
                                  {allCmds.map((h) => (
                                    <button
                                      key={h.cmd}
                                      onClick={() => {
                                        applySlashCommand(h.cmd, h.kind);
                                        setShowPlusMenu(false);
                                      }}
                                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] hover:bg-zinc-100 cursor-pointer"
                                    >
                                      <span className="font-medium text-zinc-900">{h.cmd}</span>
                                      <span className="truncate text-[11.5px] text-zinc-400">{h.desc}</span>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      ) : (
                        <>
                          <div className="p-2">
                            <div className="px-2 pb-1 text-[11px] font-medium text-zinc-400">给这次任务用</div>
                            <button
                              onClick={() => {
                                setShowPlusMenu(false);
                                fileInputRef.current?.click();
                              }}
                              className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px] text-zinc-800 hover:bg-zinc-100 transition-colors cursor-pointer"
                            >
                              <Paperclip className="h-4 w-4 text-zinc-500" />
                              <span>添加文件或图片</span>
                            </button>
                          </div>

                          <div className="border-t border-zinc-100 p-2">
                            <div className="px-2 pb-1 text-[11px] font-medium text-zinc-400">运行方式</div>
                            <button
                              onClick={toggleAgentTeam}
                              className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[13px] text-zinc-800 hover:bg-zinc-100 transition-colors cursor-pointer"
                            >
                              <span className="inline-flex items-center gap-2.5">
                                <Users className="h-4 w-4 text-zinc-500" />
                                <span>智能体团队</span>
                              </span>
                              <span
                                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                                  agentTeamEnabled ? "bg-blue-600" : "bg-zinc-200"
                                }`}
                              >
                                <span
                                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                                    agentTeamEnabled ? "translate-x-4.5" : "translate-x-0.5"
                                  }`}
                                />
                              </span>
                            </button>
                            <button
                              onClick={() => void toggleBrowserControl()}
                              disabled={browserToggling}
                              className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[13px] text-zinc-800 hover:bg-zinc-100 transition-colors cursor-pointer"
                            >
                              <span className="inline-flex items-center gap-2.5">
                                <Globe className="h-4 w-4 text-zinc-500" />
                                <span>浏览器操控</span>
                              </span>
                              <span
                                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                                  browserEnabled ? "bg-blue-600" : "bg-zinc-200"
                                }`}
                              >
                                <span
                                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                                    browserEnabled ? "translate-x-4.5" : "translate-x-0.5"
                                  }`}
                                />
                              </span>
                            </button>
                            <button
                              onClick={() => void toggleComputerUse()}
                              disabled={computerUseToggling}
                              className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[13px] text-zinc-800 hover:bg-zinc-100 transition-colors cursor-pointer"
                            >
                              <span className="inline-flex items-center gap-2.5">
                                <Monitor className="h-4 w-4 text-zinc-500" />
                                <span>操作电脑</span>
                              </span>
                              <span
                                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                                  computerUseEnabled ? "bg-blue-600" : "bg-zinc-200"
                                }`}
                              >
                                <span
                                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                                    computerUseEnabled ? "translate-x-4.5" : "translate-x-0.5"
                                  }`}
                                />
                              </span>
                            </button>
                          </div>

                          <div className="border-t border-zinc-100 p-1.5">
                            <button
                              onClick={() => {
                                setShowPlusMenu(false);
                                setSlashMenuPinned(true);
                                setInput((prev) => {
                                  if (!prev) return "/";
                                  if (prev.startsWith("/")) return prev;
                                  return `/ ${prev}`;
                                });
                                setTimeout(() => {
                                  composerRef.current?.focusAfterLeadingSlash();
                                }, 0);
                              }}
                              className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[13px] text-zinc-700 hover:bg-zinc-100 transition-colors cursor-pointer"
                            >
                              <span className="inline-flex items-center gap-2.5">
                                <span className="inline-flex h-4 w-4 items-center justify-center font-mono text-[13px] text-zinc-500">
                                  /
                                </span>
                                <span>斜杠命令</span>
                              </span>
                              <kbd className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[11px] text-zinc-400">
                                /
                              </kbd>
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })()}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <div ref={workflowMenuRef} className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      const next = !workflowMenuOpen;
                      setWorkflowMenuOpen(next);
                      if (next) void loadChatWorkflows();
                    }}
                    title="在当前对话直接挂载并运行工作流（无需记命令）"
                    className={`inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11.5px] font-medium transition-colors cursor-pointer ${
                      mountedWorkflow || mountedAcpAgent
                        ? "border border-indigo-200 bg-indigo-50 text-indigo-700"
                        : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800"
                    }`}
                  >
                    <Workflow className="h-3.5 w-3.5" />
                    <span>{mountedAcpAgent ? `ACP:${mountedAcpAgent.id}` : mountedWorkflow ? "已挂载工作流" : "工作流 / ACP"}</span>
                  </button>
                  {workflowMenuOpen && (
                    <div
                      className={`absolute left-0 z-40 w-[300px] overflow-hidden rounded-2xl border border-zinc-200 bg-white p-1.5 shadow-2xl ${
                        timeline.length === 0 ? "top-8" : "bottom-8"
                      }`}
                    >
                      <div className="flex items-center justify-between px-2.5 py-1.5 text-[11px] font-semibold text-zinc-500">
                        <span>选择一个工作流在对话中运行</span>
                        {onOpenWorkflowStudio && (
                          <button
                            type="button"
                            onClick={() => {
                              setWorkflowMenuOpen(false);
                              onOpenWorkflowStudio();
                            }}
                            className="text-[10.5px] font-medium text-indigo-600 hover:underline cursor-pointer"
                          >
                            打开画布
                          </button>
                        )}
                      </div>
                      <div className="max-h-64 space-y-1 overflow-y-auto">
                        {workflowOptions.length === 0 ? (
                          <div className="py-5 text-center text-[11.5px] text-zinc-400">正在加载工作流...</div>
                        ) : (
                          workflowOptions.map((wf) => (
                            <button
                              key={wf.id}
                              type="button"
                              onClick={() => selectMountedWorkflow(wf)}
                              className={`block w-full rounded-xl px-2.5 py-2 text-left transition-colors cursor-pointer ${
                                mountedWorkflow?.id === wf.id ? "bg-indigo-50 text-indigo-800" : "hover:bg-zinc-50"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate text-[12px] font-semibold text-zinc-800">{wf.name}</span>
                                <span className="shrink-0 font-mono text-[10px] text-zinc-400">{wf.nodes.length} 步</span>
                              </div>
                              {wf.description && (
                                <p className="mt-0.5 line-clamp-1 text-[10.5px] text-zinc-500">{wf.description}</p>
                              )}
                            </button>
                          ))
                        )}
                      </div>
                      {acpAgentOptions.length > 0 && (
                        <div className="mt-1.5 border-t border-zinc-100 pt-1.5">
                          <div className="px-2.5 py-1 text-[10.5px] font-semibold text-zinc-400">
                            单独调用外部 ACP Agent
                          </div>
                          <div className="grid grid-cols-2 gap-1 px-1">
                            {acpAgentOptions.map((ag) => (
                              <button
                                key={ag.id}
                                type="button"
                                onClick={() => {
                                  setMountedWorkflow(null);
                                  setMountedAcpAgent({ id: ag.id, name: ag.name });
                                  setWorkflowMenuOpen(false);
                                  setTimeout(() => composerRef.current?.focus(true), 0);
                                }}
                                className="flex items-center gap-1.5 rounded-lg border border-zinc-200/80 bg-zinc-50/70 px-2 py-1.5 text-left text-[11px] text-zinc-700 hover:border-amber-300 hover:bg-amber-50/50 cursor-pointer"
                              >
                                <span
                                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${ag.available ? "bg-emerald-500" : "bg-zinc-300"}`}
                                />
                                <span className="truncate font-medium">{ag.id}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <PermissionModePopover
                  value={state.permissionMode}
                  direction={timeline.length === 0 ? "down" : "up"}
                  workspaceRoot={state.workspaceRoot}
                  onChange={(v) => onQuickCommand(`/mode ${v}`)}
                />

                <ContextRing
                  state={state}
                  pct={ctxPct}
                  tokensPerSec={tokensPerSec}
                  direction={timeline.length === 0 ? "down" : "up"}
                  onCompact={() => onQuickCommand("/compact")}
                />

                <Dropdown
                  ghost
                  direction={timeline.length === 0 ? "down" : "up"}
                  align="right"
                  searchable
                  maxWidthClass="max-w-[180px]"
                  value={state.model}
                  options={modelOptions}
                  onChange={(v) => onQuickCommand(`/model ${v}`)}
                />

                <Dropdown
                  ghost
                  direction={timeline.length === 0 ? "down" : "up"}
                  align="right"
                  value={state.reasoningEffort}
                  options={EFFORT_OPTIONS}
                  onChange={(v) => onQuickCommand(`/effort ${v}`)}
                />

                <button
                  onClick={() => void handlePolishPrompt()}
                  disabled={!input.trim() || polishing || busy}
                  title="AI 润色当前输入提示词"
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-35 cursor-pointer"
                >
                  {polishing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
                </button>

                {busy ? (
                  <button
                    onClick={onStop}
                    title="停止生成"
                    className="flex h-8 w-8 items-center justify-center rounded-lg bg-zinc-900 text-white hover:bg-zinc-800 cursor-pointer"
                  >
                    <Square className="h-3 w-3 fill-current" />
                  </button>
                ) : (
                  <button
                    onClick={() => {
                      recordInputHistory(input);
                      setTextBeforeCaret(null);
                      triggerComposerSend();
                    }}
                    disabled={!input.trim() && images.length === 0}
                    title={sendKey === "ctrl-enter" ? "发送 (Ctrl+Enter)" : "发送 (Enter)"}
                    className="flex h-8 w-8 items-center justify-center rounded-lg bg-zinc-900 text-white hover:bg-zinc-800 disabled:bg-zinc-200 disabled:text-zinc-400 cursor-pointer"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Interactive Workspace / New-Folder & Git Branch / Worktree Bar */}
          <WorkspaceBranchBar
            wsName={wsName}
            workspaceRoot={state.workspaceRoot}
            gitBranch={state.gitBranch}
            workspaces={workspaces}
            isEmptyTimeline={timeline.length === 0}
            onSwitchWorkspace={onSwitchWorkspace}
            onAddWorkspace={onAddWorkspace}
            onCreateWorkspace={onCreateWorkspace}
            onQuickCommand={onQuickCommand}
            onError={reportError}
          />

          {/* Empty-state Quick Pills & Recent Sessions */}
          {timeline.length === 0 && (
            <WelcomeFooterPills
              wsName={wsName}
              gitBranch={state.gitBranch}
              sessions={state.sessions}
              onSend={(p) => onSend(p)}
              onResumeSession={onResumeSession}
            />
          )}
        </div>
      </div>
    </main>
  );
};
