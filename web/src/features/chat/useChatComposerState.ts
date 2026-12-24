import { useEffect, useMemo, useRef, useState } from "react";
import type React from "react";
import type { AppState, ImageChip, TimelineItem } from "../../types";
import { SLASH_HINTS } from "../../components/chat/ComposerControls";
import { useUIStore } from "../../stores/uiStore";
import type { ComposerChipKind, ComposerInputHandle } from "../../components/chat/ComposerInput";
import { readSessionTimelineSnapshot } from "./useSessionChatMeta";

export interface ChatWorkflowOption {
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

export type SlashEntry = {
  cmd: string;
  desc: string;
  kind: "command" | "skill" | "mcp" | "plugin";
};

export type AtEntry =
  | { kind: "skill"; key: string; name: string; desc: string }
  | { kind: "mcp"; key: string; name: string; desc: string }
  | { kind: "file"; key: string; path: string; isDir: boolean };

export function useChatComposerState(params: {
  state: AppState;
  timelineProp?: TimelineItem[];
  input: string;
  setInput: React.Dispatch<React.SetStateAction<string>>;
  setImages: React.Dispatch<React.SetStateAction<ImageChip[]>>;
  composerRef: React.RefObject<ComposerInputHandle | null>;
  onReportError: (msg: string) => void;
}) {
  const { state, timelineProp, input, setInput, setImages, composerRef, onReportError } = params;
  const [popoverIdx, setPopoverIdx] = useState(0);
  const [slashMenuPinned, setSlashMenuPinned] = useState(false);
  const [textBeforeCaret, setTextBeforeCaret] = useState<string | null>(null);
  const popoverListRef = useRef<HTMLDivElement>(null);
  const [atFiles, setAtFiles] = useState<Array<{ path: string; isDir: boolean }>>([]);
  const [polishing, setPolishing] = useState(false);
  const historyIdxRef = useRef<number>(-1);
  const draftBeforeHistoryRef = useRef<string>("");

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
        for (const item of saved) if (typeof item === "string") pushUnique(item);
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

  const handlePolishPrompt = async () => {
    const raw = input.trim();
    if (!raw || polishing) return;
    setPolishing(true);
    try {
      const res = await fetch("/api/side-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "polish", messages: [{ role: "user", content: raw }] }),
      });
      const data = (await res.json()) as { reply?: string; error?: string };
      if (data.reply) setInput(data.reply);
      else onReportError(data.error || "优化提示词失败");
    } catch (err) {
      onReportError(`优化失败: ${(err as Error).message}`);
    } finally {
      setPolishing(false);
    }
  };

  const knownSkillNames = useMemo(() => new Set((state.skills ?? []).map((s) => s.name)), [state.skills]);
  const knownMcpNames = useMemo(() => new Set((state.mcpServers ?? []).map((m) => m.name)), [state.mcpServers]);
  const knownCommandNames = useMemo(() => new Set(SLASH_HINTS.map((h) => h.cmd)), []);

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

  const experimentalWorkflows = useUIStore((s) => s.experimentalWorkflows);
  const allSlashEntries = useMemo<SlashEntry[]>(() => {
    const entries: SlashEntry[] = SLASH_HINTS.filter(
      (h) => experimentalWorkflows || (h.cmd !== "/wf" && h.cmd !== "/workflow"),
    ).map((h) => ({ cmd: h.cmd, desc: h.desc, kind: "command" }));
    const seen = new Set(entries.map((e) => e.cmd.toLowerCase()));
    for (const s of state.skills ?? []) {
      const cmd = `/${s.name}`;
      if (seen.has(cmd.toLowerCase())) continue;
      seen.add(cmd.toLowerCase());
      entries.push({ cmd, desc: s.description || `技能 (${s.scope})`, kind: "skill" });
    }
    for (const m of state.mcpServers ?? []) {
      const cmd = `/mcp:${m.name}`;
      if (seen.has(cmd.toLowerCase())) continue;
      seen.add(cmd.toLowerCase());
      entries.push({ cmd, desc: m.toolCount > 0 ? `MCP 服务 · ${m.toolCount} 个工具` : "MCP 服务", kind: "mcp" });
    }
    for (const p of state.plugins ?? []) {
      for (const c of p.commandNames ?? []) {
        const cmd = `/${c}`;
        if (seen.has(cmd.toLowerCase())) continue;
        seen.add(cmd.toLowerCase());
        entries.push({ cmd, desc: `插件: ${p.name}`, kind: "plugin" });
      }
    }
    return entries;
  }, [experimentalWorkflows, state.skills, state.mcpServers, state.plugins]);

  const slashMatch = input.startsWith("/") ? /^\/([^\s]*)/.exec(input) : null;
  const slashMenuOpen = slashMatch !== null && (!input.includes(" ") || slashMenuPinned);
  const slashMatches = useMemo(() => {
    if (!slashMenuOpen || !slashMatch) return [];
    const q = slashMatch[1].toLowerCase();
    if (!q) return allSlashEntries;
    const prefixHits: SlashEntry[] = [];
    const fuzzyHits: SlashEntry[] = [];
    for (const item of allSlashEntries) {
      const cmdLower = item.cmd.slice(1).toLowerCase();
      if (cmdLower.startsWith(q) || cmdLower.startsWith(`mcp:${q}`)) prefixHits.push(item);
      else if (cmdLower.includes(q) || item.desc.toLowerCase().includes(q)) fuzzyHits.push(item);
    }
    return [...prefixHits, ...fuzzyHits];
  }, [slashMenuOpen, slashMatch, allSlashEntries]);

  useEffect(() => {
    setPopoverIdx(0);
    if (!input.startsWith("/")) setSlashMenuPinned(false);
  }, [input]);

  const atEntries = useMemo<AtEntry[]>(() => {
    if (atQuery === null) return [];
    const q = atQuery.trim().toLowerCase();
    const out: AtEntry[] = [];
    for (const s of state.skills ?? []) {
      if (!q || s.name.toLowerCase().includes(q) || `skill:${s.name}`.toLowerCase().includes(q) || (s.description || "").toLowerCase().includes(q)) {
        out.push({ kind: "skill", key: `skill:${s.name}`, name: s.name, desc: s.description || `技能 (${s.scope})` });
      }
      if (out.length >= 12) break;
    }
    let mcpCount = 0;
    for (const m of state.mcpServers ?? []) {
      if (!q || m.name.toLowerCase().includes(q) || `mcp:${m.name}`.toLowerCase().includes(q)) {
        out.push({ kind: "mcp", key: `mcp:${m.name}`, name: m.name, desc: m.toolCount > 0 ? `MCP 服务 · ${m.toolCount} 个工具` : "MCP 服务" });
        mcpCount += 1;
        if (mcpCount >= 8) break;
      }
    }
    for (const f of atFiles) out.push({ kind: "file", key: `file:${f.path}`, path: f.path, isDir: f.isDir });
    return out;
  }, [atQuery, state.skills, state.mcpServers, atFiles]);

  const activePopoverMode: "at" | "slash" | null =
    atQuery !== null && atEntries.length > 0 ? "at" : slashMatches.length > 0 ? "slash" : null;

  const applySlashCommand = (cmd: string, kindHint?: SlashEntry["kind"]) => {
    setSlashMenuPinned(false);
    const chipKind: ComposerChipKind =
      kindHint === "skill" ? "skill" : kindHint === "mcp" || cmd.startsWith("/mcp:") ? "mcp" : knownSkillNames.has(cmd.slice(1)) ? "skill" : "command";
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
      if (entry.kind === "skill") composerRef.current?.insertAtChip(`@skill:${entry.name}`, `@${entry.name}`, "skill");
      else if (entry.kind === "mcp") composerRef.current?.insertAtChip(`@mcp:${entry.name}`, `@${entry.name}`, "mcp");
      else composerRef.current?.insertAtChip(`@${entry.path}`, `@${entry.path}`, entry.isDir ? "folder" : "file");
      setAtFiles([]);
      setTextBeforeCaret(null);
      requestAnimationFrame(() => composerRef.current?.focus());
    } else if (activePopoverMode === "slash" && slashMatches[idx]) {
      applySlashCommand(slashMatches[idx].cmd, slashMatches[idx].kind);
    }
  };

  useEffect(() => {
    if (!activePopoverMode) return;
    const activeEl = popoverListRef.current?.querySelector<HTMLElement>(`[data-popover-idx="${popoverIdx}"]`);
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [activePopoverMode, popoverIdx]);

  const handleImageFiles = (files: FileList | null) => {
    if (!files) return;
    const extMime: Record<string, string> = { ".pdf": "application/pdf", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".flac": "audio/flac", ".mp4": "video/mp4", ".webm": "video/webm" };
    Array.from(files).forEach((file) => {
      const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
      const mime = file.type || extMime[ext] || "";
      if (!mime.startsWith("image/") && mime !== "application/pdf" && !mime.startsWith("audio/") && !mime.startsWith("video/")) return;
      const reader = new FileReader();
      reader.onload = () => {
        setImages((prev) => [...prev, { path: file.name || `media-${Date.now()}`, mimeType: mime, dataUrl: String(reader.result) }]);
      };
      reader.readAsDataURL(file);
    });
  };

  const handleExportMarkdown = async () => {
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(state.sessionId)}/export`);
      const data = (await res.json()) as { markdown?: string; title?: string; error?: string };
      if (!res.ok || !data.markdown) {
        onReportError(data.error || "导出对话失败");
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
      onReportError(`导出失败: ${(err as Error).message}`);
    }
  };

  const handleComposerKeyDown = (
    e: React.KeyboardEvent,
    opts: { busy: boolean; promptSuggestion?: string | null; onTriggerSend: () => void },
  ) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Tab" && !activePopoverMode && !opts.busy && !input.trim() && opts.promptSuggestion) {
      e.preventDefault();
      setInput(opts.promptSuggestion);
      requestAnimationFrame(() => composerRef.current?.focus(true));
      return;
    }
    if (activePopoverMode) {
      const len = activePopoverMode === "at" ? atEntries.length : slashMatches.length;
      if (e.key === "ArrowDown") { e.preventDefault(); setPopoverIdx((i) => (i + 1) % len); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setPopoverIdx((i) => (i - 1 + len) % len); return; }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) { e.preventDefault(); acceptPopoverItem(popoverIdx); return; }
      if (e.key === "Escape") { e.preventDefault(); setAtFiles([]); setSlashMenuPinned(false); setTextBeforeCaret(""); return; }
    }
    if (e.key === "ArrowUp" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (input.length === 0 || historyIdxRef.current >= 0 || (composerRef.current?.isOnFirstLine() ?? true)) {
        const hist = getSentHistory();
        if (hist.length > 0) {
          e.preventDefault();
          if (historyIdxRef.current === -1) draftBeforeHistoryRef.current = input;
          const nextIdx = Math.min(historyIdxRef.current + 1, hist.length - 1);
          historyIdxRef.current = nextIdx;
          setInput(hist[nextIdx]);
          setTextBeforeCaret(null);
          requestAnimationFrame(() => composerRef.current?.focus(true));
          return;
        }
      }
    }
    if (e.key === "ArrowDown" && historyIdxRef.current >= 0 && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (composerRef.current?.isOnLastLine() ?? true) {
        const hist = getSentHistory();
        e.preventDefault();
        const nextIdx = historyIdxRef.current - 1;
        historyIdxRef.current = nextIdx;
        setInput(nextIdx < 0 ? draftBeforeHistoryRef.current : (hist[nextIdx] ?? ""));
        setTextBeforeCaret(null);
        requestAnimationFrame(() => composerRef.current?.focus(true));
        return;
      }
    }
    if (sendKey === "ctrl-enter" ? e.key === "Enter" && (e.ctrlKey || e.metaKey) : e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      recordInputHistory(input);
      setTextBeforeCaret(null);
      opts.onTriggerSend();
    }
  };

  return {
    popoverIdx, setPopoverIdx, slashMenuPinned, setSlashMenuPinned, setTextBeforeCaret, popoverListRef, setAtFiles,
    polishing, sendKey, historyIdxRef, draftBeforeHistoryRef, getSentHistory, recordInputHistory, handlePolishPrompt,
    knownSkillNames, knownMcpNames, knownCommandNames, allSlashEntries, slashMatches, atEntries, activePopoverMode,
    applySlashCommand, acceptPopoverItem, handleImageFiles, handleExportMarkdown, handleComposerKeyDown,
  };
}
