import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowUp,
  CornerDownRight,
  Download,
  Folder,
  Loader2,
  MessageCircleQuestion,
  MessageSquare,
  Paperclip,
  Square,
  Wand2,
  X,
} from "lucide-react";
import type { AppState, ImageChip, TimelineItem, WorkspaceEntry } from "../types";
import { Dropdown, type DropdownOption } from "./Dropdown";
import { ContextRing, EFFORT_OPTIONS, PermissionModePopover, SLASH_HINTS, fmtK } from "./chat/ComposerControls";
import { ComposerMediaStrip } from "./chat/MediaAttachmentPreview";
import { ComposerInput, type ComposerChipKind, type ComposerInputHandle } from "./chat/ComposerInput";
import { MessageStream } from "./chat/MessageStream";
import { WelcomeFooterPills } from "./chat/WelcomeEmptyState";
import { useWorkflowLiveStore } from "../stores/workflowLiveStore";
import { WorkspaceBranchBar } from "./chat/WorkspaceBranchBar";
import { chatStore, useChatStore } from "../stores/chatStore";
import { useUIStore } from "../stores/uiStore";
import {
  ComposerPlusPopover,
  ComposerStatusStrips,
  EngineSwitcherBar,
  LiveTraceView,
  MentionSlashPopover,
  MountedWorkflowStrip,
  readSessionTimelineSnapshot,
  useChatPlanFlow,
  useRuntimeModels,
  useSessionChatMeta,
  useSessionEngine,
  writeSessionEngine,
} from "../features/chat";

interface ChatAreaProps {
  state: AppState;
  models: string[];
  workspaces?: WorkspaceEntry[];
  timeline?: TimelineItem[];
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
  onSend: (text?: string, options?: { agentTeam?: boolean; acpEngine?: { agentId: string; model?: string; effort?: string } }) => void;
  onRetry: (mode?: "continue" | "regenerate", acpEngine?: { agentId: string; model?: string; effort?: string }) => void;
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
  timeline: timelineProp,
  busy,
  turnStartedAt = 0,
  tokensPerSec,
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
  const activeGoal = useChatStore((s) => s.activeGoal);
  const { hasMessages, pendingApprovals, pendingQuestions, pendingContinues } = useSessionChatMeta(
    state.sessionId,
    timelineProp,
  );
  const [viewMode, setViewMode] = useState<"chat" | "trace">("chat");
  const [popoverIdx, setPopoverIdx] = useState(0);
  const [slashMenuPinned, setSlashMenuPinned] = useState(false);
  const [textBeforeCaret, setTextBeforeCaret] = useState<string | null>(null);
  const popoverListRef = useRef<HTMLDivElement>(null);
  const [atFiles, setAtFiles] = useState<Array<{ path: string; isDir: boolean }>>([]);
  const [polishing, setPolishing] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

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
  const [workflowOptions, setWorkflowOptions] = useState<ChatWorkflowOption[]>([]);
  const [mountedWorkflow, setMountedWorkflow] = useState<ChatWorkflowOption | null>(null);
  const currentSessionMeta = state.sessions.find((s) => s.sessionId === state.sessionId);
  const sessionHasHistory = hasMessages || Boolean(currentSessionMeta?.messageCount);
  const [mountedAcpAgent, setMountedAcpAgent] = useSessionEngine(state.sessionId, sessionHasHistory, currentSessionMeta?.engine);
  const runtimeModels = useRuntimeModels(mountedAcpAgent?.id);
  const experimentalWorkflows = useUIStore((s) => s.experimentalWorkflows);
  const [mountedWfInputs, setMountedWfInputs] = useState<Record<string, string>>({});

  const wfLiveRunning = useWorkflowLiveStore((s) => s.running);
  const wfLiveName = useWorkflowLiveStore((s) => s.activeWorkflowName);
  const wfLiveStates = useWorkflowLiveStore((s) => s.liveStates);
  const wfLiveProgress = useWorkflowLiveStore((s) => s.liveProgress);
  const wfLiveLogs = useWorkflowLiveStore((s) => s.liveProgressLogs);

  const loadChatWorkflows = async () => {
    try {
      const wfRes = await fetch("/api/acp/workflows");
      if (wfRes.ok) {
        const d = (await wfRes.json()) as { workflows?: ChatWorkflowOption[] };
        if (Array.isArray(d.workflows)) setWorkflowOptions(d.workflows);
      }
    } catch {
      // ignore
    }
  };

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
    setTimeout(() => composerRef.current?.focus(true), 0);
  };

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

  const planFlow = useChatPlanFlow({
    onSendSingle: (t) => onSend(t, { agentTeam: false }),
    onSelectWorkflowById: (wfId) => {
      const hit = workflowOptions.find((w) => w.id === wfId);
      if (hit) selectMountedWorkflow(hit);
    },
    onOpenWorkflowStudio: () => onOpenWorkflowStudio?.(),
    onReportError: (msg) => reportError(msg),
    onRefreshState: () => void refreshAuthoritativeState(),
  });

  const handleSelectSessionAcpAgent = (agent: { id: string; name: string } | null) => {
    setMountedAcpAgent(agent);
    writeSessionEngine(state.sessionId, agent);
  };

  const triggerRetry = (mode?: "continue" | "regenerate") => {
    if (mountedAcpAgent) {
      onRetry(mode, { agentId: mountedAcpAgent.id, ...runtimeModels.getSelection() });
      return;
    }
    onRetry(mode);
  };

  const triggerComposerSend = (explicitText?: string) => {
    const raw = (explicitText ?? input).trim();
    if (mountedAcpAgent && (raw || images.length > 0) && !raw.startsWith("/")) {
      const sel = runtimeModels.getSelection();
      writeSessionEngine(state.sessionId, mountedAcpAgent);
      setTextBeforeCaret(null);
      onSend(explicitText, { agentTeam: false, acpEngine: { agentId: mountedAcpAgent.id, ...sel } });
      return;
    }
    if (raw && !raw.startsWith("/")) writeSessionEngine(state.sessionId, null);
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
    if (!agentTeamEnabled || images.length > 0 || !raw || raw.startsWith("/")) {
      onSend(explicitText, { agentTeam: agentTeamEnabled });
      return;
    }
    void planFlow.routeAndDispatch(raw, workflowOptions, () => {
      setInput("");
      setTextBeforeCaret(null);
    });
  };

  const historyIdxRef = useRef<number>(-1);
  const draftBeforeHistoryRef = useRef<string>("");
  const composerRef = useRef<ComposerInputHandle>(null);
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
    const currentTimeline = readSessionTimelineSnapshot(state.sessionId, timelineProp);
    for (let i = currentTimeline.length - 1; i >= 0; i--) {
      const it = currentTimeline[i];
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
      planFlow.setExecutionMode(next ? "team" : "single");
      return next;
    });
  };

  const pendingApprovalCallIds = useMemo(
    () => new Set(pendingApprovals.map((a) => a.request.callId)),
    [pendingApprovals],
  );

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
      const extMime: Record<string, string> = { ".pdf": "application/pdf", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".flac": "audio/flac", ".mp4": "video/mp4", ".webm": "video/webm" };
      const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
      const mime = file.type || extMime[ext] || "";
      if (!mime.startsWith("image/") && mime !== "application/pdf" && !mime.startsWith("audio/") && !mime.startsWith("video/")) return;
      const reader = new FileReader();
      reader.onload = () => {
        setImages((prev) => [
          ...prev,
          { path: file.name || `media-${Date.now()}`, mimeType: mime, dataUrl: String(reader.result) },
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
      className="relative flex flex-1 flex-col overflow-hidden bg-[var(--dc-bg)]"
    >
      {dragOver && (
        <div className="pointer-events-none absolute inset-3 z-50 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-[var(--dc-brand)] bg-[var(--dc-brand-soft)] backdrop-blur-[2px]">
          <Paperclip className="mb-2 h-7 w-7 text-[var(--dc-brand)]" />
          <div className="text-[14px] font-medium text-[var(--dc-brand-ink)]">松开即可附加图片到当前对话</div>
        </div>
      )}

      {/* Conversation Header (slim in active chat, borderless on welcome screen) */}
      {hasMessages ? (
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
                onClick={() => setViewMode("chat")}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-all cursor-pointer ${
                  viewMode === "chat"
                    ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-text)] shadow-2xs"
                    : "text-[var(--dc-muted)] hover:text-[var(--dc-text)]"
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5" /> 对话
              </button>
              <button
                onClick={() => setViewMode("trace")}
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
              onClick={() => void handleExportMarkdown()}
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
      ) : onOpenSideChat ? (
        <div className="flex shrink-0 items-center justify-end px-6 pt-2.5">
          <button
            onClick={onOpenSideChat}
            title="打开右侧临时侧边聊天（不污染主会话）"
            className="rounded-lg p-1.5 text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] cursor-pointer"
          >
            <MessageCircleQuestion className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      {/* Trace View Mode vs Modular Message Stream */}
      {viewMode === "trace" && hasMessages ? (
        <LiveTraceView sessionId={state.sessionId} timelineProp={timelineProp} />
      ) : (
        <MessageStream
          sessionId={state.sessionId}
          wsName={wsName}
          engineName={mountedAcpAgent?.name}
          timeline={timelineProp}
          busy={busy}
          turnStartedAt={turnStartedAt}
          agentStatus={agentStatus}
          latestCheckpoint={latestCp}
          pendingApprovalCallIds={pendingApprovalCallIds}
          subagents={state.subagents}
          onSend={(text) => triggerComposerSend(text)}
          onRetry={triggerRetry}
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
      <div className={!hasMessages ? "relative z-10 flex-1 overflow-y-auto px-8 pt-2 pb-10" : "relative z-10 px-8 pb-5 pt-2"}>
        <div className="relative mx-auto max-w-[780px]">
          {inlineError && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[var(--dc-er-border)] bg-[var(--dc-er-soft)] px-3 py-1.5 text-[12px] text-[var(--dc-er-ink)]">
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{inlineError}</span>
              </span>
              <button
                type="button"
                onClick={() => setInlineError(null)}
                className="rounded p-0.5 text-[var(--dc-er)] hover:bg-[var(--dc-er-soft)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <ComposerStatusStrips
            activeGoal={activeGoal}
            state={state}
            pendingApprovals={pendingApprovals}
            pendingQuestions={pendingQuestions}
            pendingContinues={pendingContinues}
            queuedSteers={queuedSteers}
            onQuickCommand={onQuickCommand}
            onRefreshState={() => void refreshAuthoritativeState()}
            onResolveApproval={onResolveApproval}
            onResolveQuestion={onResolveQuestion}
            onResolveContinue={onResolveContinue}
            onSteerNow={onSteerNow}
            onEditQueuedSteer={onEditQueuedSteer}
            onRemoveQueuedSteer={onRemoveQueuedSteer}
            draftPlan={planFlow.draftPlan}
            planBusy={planFlow.planBusy}
            planError={planFlow.planError}
            onConfirmPlan={(p, key) => void planFlow.confirmPlan(p, key)}
            onRevisePlan={planFlow.revisePlan}
            onCancelPlan={(id) => void planFlow.cancelPlan(id)}
            onSwitchPlanToSingle={(goal) => void planFlow.switchDraftToSingle(goal)}
            onOpenWorkflowStudio={() => onOpenWorkflowStudio?.()}
          />

          {/* Composer Dock Card (relative anchor for @ and / popover) */}
          <div className="relative rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] px-4 py-3 shadow-[var(--dc-shadow-composer)] focus-within:border-[var(--dc-border-strong)] transition-[border-color,box-shadow] duration-150">
            {/* Keyboard-First Popover for @files or /commands */}
            {activePopoverMode && (
              <MentionSlashPopover
                activePopoverMode={activePopoverMode}
                direction={!hasMessages ? "down" : "up"}
                popoverListRef={popoverListRef}
                atEntries={atEntries}
                slashMatches={slashMatches}
                popoverIdx={popoverIdx}
                setPopoverIdx={setPopoverIdx}
                acceptPopoverItem={acceptPopoverItem}
              />
            )}
            <ComposerMediaStrip
              items={images}
              onRemove={(idx) => setImages((prev) => prev.filter((_, i) => i !== idx))}
            />

            <MountedWorkflowStrip
              wfLiveRunning={wfLiveRunning}
              wfLiveName={wfLiveName}
              wfLiveStates={wfLiveStates}
              wfLiveLogs={wfLiveLogs}
              wfLiveProgress={wfLiveProgress}
              onOpenWorkflowPane={onOpenWorkflowPane}
              mountedAcpAgent={mountedAcpAgent}
              onSelectAcpAgent={handleSelectSessionAcpAgent}
              onClearAcpAgent={() => handleSelectSessionAcpAgent(null)}
              mountedWorkflow={mountedWorkflow}
              mountedStartFields={mountedStartFields}
              mountedWfInputs={mountedWfInputs}
              setMountedWfInputs={setMountedWfInputs}
              onOpenWorkflowStudio={onOpenWorkflowStudio}
              onClearWorkflow={() => { setMountedWorkflow(null); setMountedWfInputs({}); }}
              reportError={reportError}
            />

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
                  ? "随便问点什么..."
                  : mountedWorkflow
                    ? `输入任务目标，直接触发工作流「${mountedWorkflow.name}」（可 @文件）...`
                    : !busy && state.promptSuggestion
                      ? state.promptSuggestion
                      : "随便问点什么..."
              }
            />

            {/* Subtle cc-haha-style ghost suggestion bar (Tab to fill, click to send) */}
            {!busy && !input.trim() && state.promptSuggestion && (
              <div className="mt-1 flex items-center justify-between gap-2 text-[12px] text-[var(--dc-muted)]">
                <button
                  type="button"
                  onClick={() => {
                    const sug = state.promptSuggestion?.trim();
                    if (!sug) return;
                    recordInputHistory(sug);
                    triggerComposerSend(sug);
                  }}
                  title="点击直接发送此建议，或按 Tab 填入编辑"
                  className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] transition-colors cursor-pointer"
                >
                  <CornerDownRight className="h-3 w-3 shrink-0 text-[var(--dc-subtle)]" />
                  <span className="truncate">{state.promptSuggestion}</span>
                </button>
                <span className="shrink-0 select-none text-[11px] text-[var(--dc-subtle)]">Tab 填入</span>
              </div>
            )}

            {/* Bottom Controls: Left (actions + mode/permission), Right (model/effort + context + send) */}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1">
                <ComposerPlusPopover
                  hasMessages={hasMessages}
                  mountedAcpAgent={mountedAcpAgent}
                  agentTeamEnabled={agentTeamEnabled}
                  experimentalWorkflows={experimentalWorkflows}
                  workflows={workflowOptions}
                  allSlashEntries={allSlashEntries}
                  onToggleAgentTeam={toggleAgentTeam}
                  onMediaFilesSelected={handleImageFiles}
                  onInsertFileMention={(relPath) => {
                    setInput((prev) => `${prev ? `${prev} ` : ""}@${relPath} `);
                    requestAnimationFrame(() => composerRef.current?.focus(true));
                  }}
                  onApplySlashCommand={(cmd, kind) => applySlashCommand(cmd, kind as SlashEntry["kind"])}
                  onOpenSlashInput={() => {
                    setSlashMenuPinned(true);
                    setInput((prev) => (!prev ? "/" : prev.startsWith("/") ? prev : `/ ${prev}`));
                    setTimeout(() => composerRef.current?.focusAfterLeadingSlash(), 0);
                  }}
                  onLoadWorkflows={() => void loadChatWorkflows()}
                  onSelectWorkflow={(wf) => selectMountedWorkflow(wf as ChatWorkflowOption)}
                  onOpenWorkflowStudio={onOpenWorkflowStudio ? () => onOpenWorkflowStudio() : undefined}
                  onReportError={reportError}
                />

                <PermissionModePopover
                  value={state.permissionMode}
                  direction={!hasMessages ? "down" : "up"}
                  workspaceRoot={state.workspaceRoot}
                  onChange={(v) => onQuickCommand(`/mode ${v}`)}
                />
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <Dropdown
                  ghost
                  direction={!hasMessages ? "down" : "up"}
                  align="right"
                  searchable
                  maxWidthClass="max-w-[180px]"
                  value={runtimeModels.active ? runtimeModels.selectedModel : state.model}
                  options={runtimeModels.active ? runtimeModels.modelOptions : modelOptions}
                  onChange={(v) => (runtimeModels.active ? runtimeModels.setSelectedModel(v) : onQuickCommand(`/model ${v}`))}
                />

                {(!runtimeModels.active || runtimeModels.effortOptions.length > 0) && (
                  <Dropdown
                    ghost
                    direction={!hasMessages ? "down" : "up"}
                    align="right"
                    value={runtimeModels.active ? runtimeModels.selectedEffort : state.reasoningEffort}
                    options={runtimeModels.active ? runtimeModels.effortOptions : EFFORT_OPTIONS}
                    onChange={(v) => (runtimeModels.active ? runtimeModels.setSelectedEffort(v) : onQuickCommand(`/effort ${v}`))}
                  />
                )}

                {!runtimeModels.active && (
                  <ContextRing
                    state={state}
                    pct={ctxPct}
                    tokensPerSec={tokensPerSec}
                    direction={!hasMessages ? "down" : "up"}
                    onCompact={() => onQuickCommand("/compact")}
                  />
                )}

                {(input.trim().length > 0 || polishing) && !busy && (
                  <button
                    onClick={() => void handlePolishPrompt()}
                    disabled={!input.trim() || polishing}
                    title="AI 润色当前输入提示词"
                    className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--dc-muted)] hover:bg-[var(--dc-hover)] hover:text-[var(--dc-text)] disabled:opacity-40 cursor-pointer"
                  >
                    {polishing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
                  </button>
                )}

                {busy ? (
                  <button
                    onClick={onStop}
                    title="停止生成"
                    className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--dc-text)] text-[var(--dc-bg)] hover:opacity-90 transition-opacity cursor-pointer"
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
                    className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--dc-text)] text-[var(--dc-bg)] hover:opacity-90 disabled:bg-[var(--dc-surface-2)] disabled:text-[var(--dc-subtle)] transition-colors cursor-pointer"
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
            isWorktree={state.isWorktree}
            workspaces={workspaces}
            isEmptyTimeline={!hasMessages}
            onSwitchWorkspace={onSwitchWorkspace}
            onAddWorkspace={onAddWorkspace}
            onCreateWorkspace={onCreateWorkspace}
            onQuickCommand={onQuickCommand}
            onError={reportError}
            rightSlot={<EngineSwitcherBar mountedAcpAgent={mountedAcpAgent} onSelectAcpAgent={handleSelectSessionAcpAgent} locked={sessionHasHistory} />}
          />

          {/* Empty-state Quick Pills & Recent Sessions (hidden while plan confirmation card is active) */}
          {!hasMessages && !planFlow.draftPlan && (
            <WelcomeFooterPills
              wsName={wsName}
              gitBranch={state.gitBranch}
              sessions={state.sessions}
              onSend={(p) => triggerComposerSend(p)}
              onResumeSession={onResumeSession}
            />
          )}
        </div>
      </div>
    </main>
  );
};
