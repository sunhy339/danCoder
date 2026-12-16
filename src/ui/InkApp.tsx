import React, { useEffect, useMemo, useRef, useState } from "react";
import { Box, Static, Text, useApp, useInput, useStdout } from "ink";
import type {
  AgentEvent,
  ApprovalDecision,
  ApprovalRequest,
  ContinueDecision,
  PlanApprovalDecision,
  PlanState,
  TokenUsage,
  UserQuestionAnswer,
  UserQuestionRequest,
} from "../contracts/types.js";
import type { AgentController } from "../input/agentController.js";
import { saveClipboardImage } from "../input/clipboardImage.js";
import {
  countDiffLines,
  describeToolCall,
  formatCompactDuration,
  isNoisySteerNotice,
} from "./activityFormat.js";
import {
  EFFORT_OPTIONS,
  getFileMentionContext,
  getSlashArgSuggestions,
  getSlashSuggestions,
  MODE_OPTIONS,
  SANDBOX_OPTIONS,
  type SuggestionItem,
} from "../input/autocomplete.js";

interface HistoryItem {
  id: string;
  kind: "banner" | "user" | "assistant" | "tool" | "notice" | "error";
  title?: string;
  body: string;
  meta?: string;
  isError?: boolean;
  compact?: boolean;
  diffStats?: { added: number; removed: number } | null;
}

interface PendingApproval {
  request: ApprovalRequest;
  resolve: (d: ApprovalDecision) => void;
  denyReasonMode?: boolean;
  denyReasonBuffer?: string;
}

interface PendingQuestion {
  request: UserQuestionRequest;
  resolve: (a: UserQuestionAnswer) => void;
  cursorIdx: number;
  selected: number[];
  customMode: boolean;
  customBuffer: string;
}

interface PendingContinue {
  reason: string;
  step: number;
  resolve: (d: ContinueDecision) => void;
}

interface PendingPlanApproval {
  plan: PlanState;
  resolve: (d: PlanApprovalDecision) => void;
}

interface ActivePicker {
  title: string;
  commandPrefix: "/model" | "/provider use" | "/mode" | "/sandbox" | "/effort" | "/rewind" | "/resume";
  currentValue: string;
  items: SuggestionItem[];
  filter: string;
  selectedIdx: number;
}

interface CustomProviderWizard {
  step: "name" | "baseUrl" | "apiKey" | "model";
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  buffer: string;
}

const SPINNER_FRAMES = ["|", "/", "-", "\\"];

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function moveCursorVertical(text: string, pos: number, dir: -1 | 1): number | null {
  if (!text.includes("\n")) return null;
  const lines = text.split("\n");
  let offset = 0;
  let curLine = 0;
  let curCol = 0;
  for (let i = 0; i < lines.length; i++) {
    const end = offset + lines[i].length;
    if (pos <= end) {
      curLine = i;
      curCol = pos - offset;
      break;
    }
    offset = end + 1;
  }
  const targetLine = curLine + dir;
  if (targetLine < 0 || targetLine >= lines.length) return null;
  let targetStart = 0;
  for (let i = 0; i < targetLine; i++) {
    targetStart += lines[i].length + 1;
  }
  return targetStart + Math.min(curCol, lines[targetLine].length);
}

const DiffAwareBody: React.FC<{ body: string; maxLines?: number }> = ({ body, maxLines = 24 }) => {
  const allLines = body.split(/\r?\n/);
  const clipped = allLines.length > maxLines;
  const lines = clipped ? allLines.slice(0, maxLines) : allLines;
  return (
    <Box flexDirection="column">
      {lines.map((line, i) => {
        if (line.startsWith("diff --git ") || line.startsWith("index ")) {
          return (
            <Text key={i} bold color="cyan">
              {line}
            </Text>
          );
        }
        if (line.startsWith("@@ ")) {
          return (
            <Text key={i} color="cyan">
              {line}
            </Text>
          );
        }
        if (line.startsWith("+++") || line.startsWith("+")) {
          return (
            <Text key={i} color="green">
              {line}
            </Text>
          );
        }
        if (line.startsWith("---") || line.startsWith("-")) {
          return (
            <Text key={i} color="red">
              {line}
            </Text>
          );
        }
        return (
          <Text key={i} dimColor>
            {line}
          </Text>
        );
      })}
      {clipped && (
        <Text dimColor>... ({allLines.length - maxLines} more lines omitted)</Text>
      )}
    </Box>
  );
};

const InlineRichText: React.FC<{ line: string }> = ({ line }) => {
  const parts = line.split(/(\*\*[^*]+\*\*)/g);
  return (
    <Text>
      {parts.map((part, idx) => {
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
          return (
            <Text key={idx} bold>
              {part.slice(2, -2)}
            </Text>
          );
        }
        return <Text key={idx}>{part}</Text>;
      })}
    </Text>
  );
};

const MarkdownLite: React.FC<{ text: string }> = ({ text }) => {
  const lines = text.split(/\r?\n/);
  let inCode = false;
  return (
    <Box flexDirection="column">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (trimmed.startsWith("```")) {
          inCode = !inCode;
          return (
            <Text key={i} dimColor>
              {line}
            </Text>
          );
        }
        if (inCode) {
          return (
            <Text key={i} color="gray">
              {"  "}
              {line}
            </Text>
          );
        }
        if (/^#{1,4}\s+/.test(line)) {
          return (
            <Text key={i} bold color="cyan">
              {line.replace(/^#{1,4}\s+/, "")}
            </Text>
          );
        }
        if (trimmed.startsWith("> ")) {
          return (
            <Text key={i} color="cyan" dimColor>
              {"  | "}
              {trimmed.slice(2)}
            </Text>
          );
        }
        if (/^\|[\s-:|]+\|$/.test(trimmed)) {
          return (
            <Text key={i} dimColor>
              {"  " + "-".repeat(Math.min(60, trimmed.length))}
            </Text>
          );
        }
        if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
          const cells = trimmed
            .slice(1, -1)
            .split("|")
            .map((c) => c.trim());
          return (
            <Text key={i}>
              {"  "}
              {cells.join("  |  ")}
            </Text>
          );
        }
        return <InlineRichText key={i} line={line} />;
      })}
    </Box>
  );
};

/**
 * Node: final_output (Inline Ink TUI with <Static> scrollback)
 */
export const InkApp: React.FC<{ controller: AgentController }> = ({ controller }) => {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [safeWidth, setSafeWidth] = useState(() => Math.max(40, (stdout.columns || 80) - 4));
  const idCounter = useRef(0);
  const nextId = () => `h_${++idCounter.current}`;

  useEffect(() => {
    const onResize = () => {
      setSafeWidth(Math.max(40, (stdout.columns || 80) - 4));
    };
    stdout.on("resize", onResize);
    return () => {
      stdout.off("resize", onResize);
    };
  }, [stdout]);

  const [history, setHistory] = useState<HistoryItem[]>(() => {
    const initial: HistoryItem[] = [
      {
        id: "banner_0",
        kind: "banner",
        title: "DanCoder · Terminal Coding Agent (TypeScript + Ink)",
        body: [
          `Workspace : ${controller.config.workspaceRoot}`,
          `Model     : ${controller.config.model} (${controller.config.baseUrl})`,
          `Mode      : ${controller.permissionGate.getMode()} | Sandbox: ${controller.config.sandboxMode}`,
          `Session   : ${controller.getSessionId()}`,
          `Tips      : Type /help for commands, Shift+Tab to cycle mode, !cmd for shell, @file/folder to attach, Esc to interrupt.`,
        ].join("\n"),
      },
    ];
    const replayed = controller.getRecentSessionMessages(10);
    if (replayed.length > 0) {
      initial.push({
        id: "resume_notice",
        kind: "notice",
        body: `Continued session ${controller.getSessionId()} (showing last ${replayed.length} message(s)):`,
      });
      replayed.forEach((m, idx) => {
        initial.push({
          id: `replay_${idx}`,
          kind: m.role === "user" ? "user" : "assistant",
          body: m.content,
        });
      });
    }
    return initial;
  });

  const [input, setInput] = useState("");
  const [cursorPos, setCursorPos] = useState(0);
  const pastedBlocksRef = useRef<Map<string, string>>(new Map());
  const pasteCounterRef = useRef(0);
  const [pendingQuestion, setPendingQuestion] = useState<PendingQuestion | null>(null);
  const [inputHistory, setInputHistory] = useState<string[]>([]);
  const [historyCursor, setHistoryCursor] = useState<number>(-1);
  const [suggestionIdx, setSuggestionIdx] = useState(0);
  const [availableModels, setAvailableModels] = useState<string[]>(() => [controller.config.model]);
  const [activePicker, setActivePicker] = useState<ActivePicker | null>(null);
  const [providerWizard, setProviderWizard] = useState<CustomProviderWizard | null>(null);
  const [, setConfigTick] = useState(0);
  const [spinnerFrame, setSpinnerFrame] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const turnStartMsRef = useRef<number | null>(null);

  const autocomplete = useMemo<{
    mode: "slash" | "slash_arg" | "file" | "shell" | "none";
    items: SuggestionItem[];
    replaceStart: number;
  }>(() => {
    if (!input || activePicker || providerWizard) return { mode: "none", items: [], replaceStart: 0 };
    if (input.startsWith("!")) {
      return { mode: "shell", items: [], replaceStart: 0 };
    }
    const getMcpServerList = () => {
      const counts = new Map<string, number>();
      for (const srv of controller.config.mcpServers ?? []) {
        if (srv.name) counts.set(srv.name, 0);
      }
      try {
        for (const td of controller.mcpClient.createToolDefinitions()) {
          const m = td.name.match(/^mcp__([^_]+)__/);
          const srv = m ? m[1] : "mcp";
          counts.set(srv, (counts.get(srv) ?? 0) + 1);
        }
      } catch {
        // ignore
      }
      return [...counts.entries()].map(([name, toolCount]) => ({ name, toolCount }));
    };

    if (input.startsWith("/")) {
      if (!input.includes(" ")) {
        const items = getSlashSuggestions(
          input,
          controller.config.workspaceRoot,
          controller.skillLoader.listSkills(),
          controller.pluginLoader.getCommands(),
          getMcpServerList(),
        );
        return { mode: items.length > 0 ? "slash" : "none", items, replaceStart: 0 };
      }
      const argCtx = getSlashArgSuggestions(input, availableModels);
      if (argCtx) {
        return { mode: "slash_arg", items: argCtx.items, replaceStart: argCtx.replaceStart };
      }
      return { mode: "none", items: [], replaceStart: 0 };
    }
    const fileCtx = getFileMentionContext(
      input,
      controller.config.workspaceRoot,
      controller.skillLoader.listSkills(),
      getMcpServerList(),
    );
    if (fileCtx && fileCtx.suggestions.length > 0) {
      return { mode: "file", items: fileCtx.suggestions, replaceStart: fileCtx.tokenStart };
    }
    return { mode: "none", items: [], replaceStart: 0 };
  }, [input, activePicker, providerWizard, controller.config.workspaceRoot, availableModels]);

  useEffect(() => {
    setSuggestionIdx(0);
  }, [input]);

  const openPickerFor = async (
    cmd: "/model" | "/provider" | "/mode" | "/sandbox" | "/effort" | "/rewind" | "/resume",
  ) => {
    if (cmd === "/resume") {
      const sessions = controller.listSavedSessions();
      if (sessions.length === 0) {
        pushHistory({ kind: "notice", body: "No saved sessions with messages in this workspace yet." });
        return;
      }
      const items: SuggestionItem[] = sessions.map((s) => {
        const dt = s.createdAt ? new Date(s.createdAt).toLocaleString() : "";
        return {
          value: s.sessionId,
          label: `${s.preview.slice(0, 46)}`,
          description: `${s.messageCount} msgs · ${dt}`,
        };
      });
      setActivePicker({
        title: "Resume Previous Session (Enter to load & replay)",
        commandPrefix: "/resume",
        currentValue: controller.getSessionId(),
        items,
        filter: "",
        selectedIdx: 0,
      });
      return;
    }

    if (cmd === "/rewind") {
      const cps = controller.checkpointManager.listCheckpoints();
      if (cps.length === 0) {
        pushHistory({ kind: "notice", body: "No checkpoints recorded in this session yet." });
        return;
      }
      const items: SuggestionItem[] = cps.map((cp) => {
        const fc = Object.keys(cp.files).length;
        return {
          value: cp.id,
          label: `Turn ${cp.turnIndex}: ${cp.promptPreview}`,
          description: `${fc} file${fc === 1 ? "" : "s"} changed`,
        };
      });
      setActivePicker({
        title: "Rewind Workspace Files & Conversation Before Turn",
        commandPrefix: "/rewind",
        currentValue: "",
        items,
        filter: "",
        selectedIdx: 0,
      });
      return;
    }
    if (cmd === "/provider") {
      const items: SuggestionItem[] = [
        ...controller.config.providers.map((p) => ({
          value: p.name,
          label: p.name,
          description: `${p.baseUrl}${p.defaultModel ? ` (${p.defaultModel})` : ""}`,
        })),
        {
          value: "__custom__",
          label: "+ custom",
          description: "Add & save a custom provider (baseUrl / apiKey / model)",
        },
      ];
      const curMatch = controller.config.providers.find((p) => p.baseUrl === controller.config.baseUrl);
      const cur = curMatch?.name ?? "";
      const idx = Math.max(0, items.findIndex((i) => i.value === cur));
      setActivePicker({
        title: `Select LLM Provider (current: ${controller.config.baseUrl})`,
        commandPrefix: "/provider use",
        currentValue: cur,
        items,
        filter: "",
        selectedIdx: idx,
      });
      return;
    }
    if (cmd === "/mode") {
      const cur = controller.permissionGate.getMode();
      const idx = Math.max(0, MODE_OPTIONS.findIndex((i) => i.value === cur));
      setActivePicker({
        title: "Select Permission Mode",
        commandPrefix: "/mode",
        currentValue: cur,
        items: MODE_OPTIONS,
        filter: "",
        selectedIdx: idx,
      });
      return;
    }
    if (cmd === "/sandbox") {
      const cur = controller.config.sandboxMode;
      const idx = Math.max(0, SANDBOX_OPTIONS.findIndex((i) => i.value === cur));
      setActivePicker({
        title: "Select Sandbox Backend",
        commandPrefix: "/sandbox",
        currentValue: cur,
        items: SANDBOX_OPTIONS,
        filter: "",
        selectedIdx: idx,
      });
      return;
    }
    if (cmd === "/effort") {
      const cur = controller.config.reasoningEffort;
      const idx = Math.max(0, EFFORT_OPTIONS.findIndex((i) => i.value === cur));
      setActivePicker({
        title: "Select Reasoning Effort",
        commandPrefix: "/effort",
        currentValue: cur,
        items: EFFORT_OPTIONS,
        filter: "",
        selectedIdx: idx,
      });
      return;
    }
    if (cmd === "/model") {
      const models = await controller.listAvailableModels(true);
      setAvailableModels(models);
      const cur = controller.config.model;
      const items: SuggestionItem[] = models.map((m) => ({
        value: m,
        label: m,
        description: m === cur ? "(current)" : "provider model",
      }));
      const idx = Math.max(0, items.findIndex((i) => i.value === cur));
      setActivePicker({
        title: `Select Model (${models.length} available — type to filter)`,
        commandPrefix: "/model",
        currentValue: cur,
        items,
        filter: "",
        selectedIdx: idx,
      });
    }
  };

  const [streamText, setStreamText] = useState("");
  const [streamThinking, setStreamThinking] = useState("");
  const [activeTool, setActiveTool] = useState<string | null>(null);
  const [activeToolTail, setActiveToolTail] = useState<string[]>([]);
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  const [pendingContinue, setPendingContinue] = useState<PendingContinue | null>(null);
  const [pendingPlanApproval, setPendingPlanApproval] = useState<PendingPlanApproval | null>(null);
  const [activePlan, setActivePlan] = useState<PlanState | null>(() => controller.planTracker.getPlan());
  const [queuedSteers, setQueuedSteers] = useState<string[]>([]);
  const [verboseMode, setVerboseMode] = useState(false);
  const verboseModeRef = useRef(false);
  const activeToolArgsRef = useRef(new Map<string, Record<string, unknown>>());

  const [status, setStatus] = useState<{
    state: string;
    step: number;
    queueLength: number;
    usage: TokenUsage;
    contextTokens: number;
  }>({
    state: "idle",
    step: 0,
    queueLength: 0,
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 },
    contextTokens: 0,
  });

  // Animate ASCII spinner and elapsed timer while agent is actively working
  useEffect(() => {
    if (status.state === "idle") {
      turnStartMsRef.current = null;
      setElapsedSec(0);
      return;
    }
    if (!turnStartMsRef.current) {
      turnStartMsRef.current = Date.now();
    }
    const timer = setInterval(() => {
      setSpinnerFrame((f) => (f + 1) % SPINNER_FRAMES.length);
      if (turnStartMsRef.current) {
        setElapsedSec((Date.now() - turnStartMsRef.current) / 1000);
      }
    }, 150);
    return () => clearInterval(timer);
  }, [status.state]);

  const streamTextRef = useRef("");
  const streamThinkingRef = useRef("");
  const flushTimerRef = useRef<NodeJS.Timeout | null>(null);

  const scheduleStreamFlush = () => {
    if (flushTimerRef.current) return;
    flushTimerRef.current = setTimeout(() => {
      flushTimerRef.current = null;
      setStreamText(streamTextRef.current);
      setStreamThinking(streamThinkingRef.current);
    }, 60);
  };

  const clearStreamFlush = () => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
  };

  const pushHistory = (item: Omit<HistoryItem, "id">) => {
    setHistory((prev) => [...prev, { ...item, id: nextId() }]);
  };

  useEffect(() => {
    void controller.start();
    void controller.listAvailableModels().then((models) => {
      if (models.length > 0) setAvailableModels(models);
    });

    const unsub = controller.eventBus.subscribe((ev: AgentEvent) => {
      switch (ev.type) {
        case "turn_start":
          clearStreamFlush();
          streamTextRef.current = "";
          streamThinkingRef.current = "";
          setStreamText("");
          setStreamThinking("");
          break;

        case "thinking_delta":
          streamThinkingRef.current += ev.delta;
          scheduleStreamFlush();
          break;

        case "text_delta":
          streamTextRef.current += ev.delta;
          scheduleStreamFlush();
          break;

        case "stream_reset":
          clearStreamFlush();
          streamTextRef.current = "";
          streamThinkingRef.current = "";
          setStreamText("");
          setStreamThinking("");
          break;

        case "tool_start": {
          clearStreamFlush();
          // Flush any accumulated assistant text before tool card for clean chronological order
          if (streamTextRef.current.trim()) {
            pushHistory({ kind: "assistant", body: streamTextRef.current.trimEnd() });
            streamTextRef.current = "";
            setStreamText("");
          }
          if (streamThinkingRef.current.trim()) {
            pushHistory({
              kind: "notice",
              body: verboseModeRef.current
                ? `~ 已思考:\n${streamThinkingRef.current.trim()}`
                : "~ 已思考",
              compact: !verboseModeRef.current,
            });
          }
          streamThinkingRef.current = "";
          setStreamThinking("");
          const args = (ev.args ?? {}) as Record<string, unknown>;
          activeToolArgsRef.current.set(ev.callId, args);
          const desc = describeToolCall(ev.toolName, args);
          setActiveTool(desc.label);
          setActiveToolTail([]);
          break;
        }

        case "tool_output_delta": {
          const newLines = ev.chunk
            .split(/\r?\n/)
            .map((l) => l.trimEnd())
            .filter(Boolean);
          if (newLines.length > 0) {
            setActiveToolTail((prev) => [...prev, ...newLines].slice(-4));
          }
          break;
        }

        case "tool_end": {
          setActiveTool(null);
          setActiveToolTail([]);
          const args = activeToolArgsRef.current.get(ev.callId) ?? {};
          activeToolArgsRef.current.delete(ev.callId);
          const desc = describeToolCall(ev.toolName, args, ev.summary);
          const diffStats = countDiffLines(ev.diff);
          const dur = formatCompactDuration(ev.durationMs);
          const rightParts = [desc.metaRight, dur ? `(${dur})` : ""].filter(Boolean).join("  ");
          pushHistory({
            kind: "tool",
            title: `${ev.isError ? "x" : "+"} ${desc.label}`,
            body: ev.diff ? `${ev.summary}\n${ev.diff}` : ev.summary,
            meta: rightParts || undefined,
            isError: ev.isError,
            compact: !ev.isError && !verboseModeRef.current,
            diffStats,
          });
          break;
        }

        case "ask_approval":
          setPendingApproval({ request: ev.request, resolve: ev.resolve });
          break;

        case "ask_continue":
          setPendingContinue({ reason: ev.reason, step: ev.step, resolve: ev.resolve });
          break;

        case "ask_plan_approval":
          setPendingPlanApproval({ plan: ev.plan, resolve: ev.resolve });
          break;

        case "ask_user_question":
          setPendingQuestion({
            request: ev.request,
            resolve: ev.resolve,
            cursorIdx: 0,
            selected: [],
            customMode: false,
            customBuffer: "",
          });
          break;

        case "plan_update":
          setActivePlan(ev.plan);
          break;

        case "status_update":
          setStatus({
            state: ev.state,
            step: ev.step,
            queueLength: ev.queueLength,
            usage: ev.usage,
            contextTokens: ev.contextTokens,
          });
          break;

        case "system_notice":
          if (ev.message.startsWith("Queued steering message")) {
            break;
          }
          if (ev.message.startsWith("Injected & persisted") && ev.message.includes("steer message")) {
            setQueuedSteers((prev) => {
              if (prev.length > 0) {
                for (const q of prev) {
                  pushHistory({ kind: "user", body: q });
                }
              }
              return [];
            });
            break;
          }
          if (isNoisySteerNotice(ev.message)) break;
          pushHistory({
            kind: "notice",
            body: ev.message,
            isError: ev.level === "error",
          });
          break;

        case "error":
          pushHistory({ kind: "error", body: ev.message, isError: true });
          break;

        case "goal_progress":
          pushHistory({
            kind: "notice",
            body: `🎯 Goal [${ev.status} · ${ev.iteration}/${ev.maxIterations} · $${ev.costUsd.toFixed(4)}] ${ev.lastSummary || ev.goal}`,
            isError: ev.status === "failed",
          });
          break;

        case "turn_end": {
          clearStreamFlush();
          const remaining = streamTextRef.current.trimEnd();
          if (remaining) {
            pushHistory({ kind: "assistant", body: remaining });
          }
          streamTextRef.current = "";
          streamThinkingRef.current = "";
          setStreamText("");
          setStreamThinking("");
          setActiveTool(null);
          setQueuedSteers([]);
          break;
        }
      }
    });

    return () => {
      clearStreamFlush();
      unsub();
    };
  }, [controller]);

  useInput((ch, key) => {
    // 1. Inline Permission Approval intercept (supports Allow Once / Session / Always Persist / Deny with Reason)
    if (pendingApproval) {
      if (pendingApproval.denyReasonMode) {
        if (key.escape) {
          setPendingApproval((prev) => (prev ? { ...prev, denyReasonMode: false, denyReasonBuffer: "" } : null));
          return;
        }
        if (key.return) {
          const cur = pendingApproval;
          const reason = cur.denyReasonBuffer?.trim() || "User declined in TUI.";
          setPendingApproval(null);
          cur.resolve({ callId: cur.request.callId, decision: "deny", reason });
          return;
        }
        if (key.backspace || key.delete) {
          setPendingApproval((prev) =>
            prev ? { ...prev, denyReasonBuffer: (prev.denyReasonBuffer ?? "").slice(0, -1) } : null,
          );
          return;
        }
        if (!key.ctrl && !key.meta && ch) {
          setPendingApproval((prev) =>
            prev ? { ...prev, denyReasonBuffer: (prev.denyReasonBuffer ?? "") + ch } : null,
          );
        }
        return;
      }

      const lower = ch.toLowerCase();
      if (lower === "y" || key.return) {
        const cur = pendingApproval;
        setPendingApproval(null);
        pushHistory({ kind: "notice", body: `  [放行: 允许一次] ${cur.request.summary}`, compact: true });
        cur.resolve({ callId: cur.request.callId, decision: "allow" });
      } else if (lower === "a") {
        const cur = pendingApproval;
        setPendingApproval(null);
        pushHistory({ kind: "notice", body: `  [放行: 本会话] ${cur.request.summary}`, compact: true });
        cur.resolve({ callId: cur.request.callId, decision: "allow_session" });
      } else if (lower === "p") {
        const cur = pendingApproval;
        setPendingApproval(null);
        pushHistory({ kind: "notice", body: `  [放行: 永久规则] ${cur.request.summary}`, compact: true });
        cur.resolve({ callId: cur.request.callId, decision: "allow_always" });
      } else if (lower === "r") {
        setPendingApproval((prev) => (prev ? { ...prev, denyReasonMode: true, denyReasonBuffer: "" } : null));
      } else if (lower === "n" || key.escape) {
        const cur = pendingApproval;
        setPendingApproval(null);
        pushHistory({ kind: "notice", body: `  [已拒绝] ${cur.request.summary}`, compact: true });
        cur.resolve({
          callId: cur.request.callId,
          decision: "deny",
          reason: "User declined in TUI.",
        });
      }
      return;
    }

    // 1.5 Interactive User Question Card (ask_user_question)
    if (pendingQuestion) {
      const totalOpts = pendingQuestion.request.options.length + 1; // +1 for "Other"
      const otherIdx = pendingQuestion.request.options.length;

      if (pendingQuestion.customMode) {
        if (key.escape) {
          setPendingQuestion((prev) => (prev ? { ...prev, customMode: false, customBuffer: "" } : null));
          return;
        }
        if (key.return) {
          const cur = pendingQuestion;
          const customText = cur.customBuffer.trim();
          setPendingQuestion(null);
          const selectedLabels = cur.selected.map((i) => cur.request.options[i]?.label).filter(Boolean);
          cur.resolve({ selected: selectedLabels, customText: customText || undefined });
          return;
        }
        if (key.backspace || key.delete) {
          setPendingQuestion((prev) => (prev ? { ...prev, customBuffer: prev.customBuffer.slice(0, -1) } : null));
          return;
        }
        if (!key.ctrl && !key.meta && ch) {
          setPendingQuestion((prev) => (prev ? { ...prev, customBuffer: prev.customBuffer + ch } : null));
        }
        return;
      }

      if (key.escape) {
        const cur = pendingQuestion;
        setPendingQuestion(null);
        cur.resolve({ selected: [], cancelled: true });
        return;
      }
      if (key.upArrow) {
        setPendingQuestion((prev) =>
          prev ? { ...prev, cursorIdx: (prev.cursorIdx - 1 + totalOpts) % totalOpts } : null,
        );
        return;
      }
      if (key.downArrow) {
        setPendingQuestion((prev) =>
          prev ? { ...prev, cursorIdx: (prev.cursorIdx + 1) % totalOpts } : null,
        );
        return;
      }
      if (ch === " " && pendingQuestion.request.multiSelect && pendingQuestion.cursorIdx < otherIdx) {
        setPendingQuestion((prev) => {
          if (!prev) return null;
          const exists = prev.selected.includes(prev.cursorIdx);
          const nextSel = exists
            ? prev.selected.filter((i) => i !== prev.cursorIdx)
            : [...prev.selected, prev.cursorIdx];
          return { ...prev, selected: nextSel };
        });
        return;
      }
      if (key.return) {
        if (pendingQuestion.cursorIdx === otherIdx) {
          setPendingQuestion((prev) => (prev ? { ...prev, customMode: true, customBuffer: "" } : null));
          return;
        }
        const cur = pendingQuestion;
        setPendingQuestion(null);
        if (cur.request.multiSelect) {
          const indices = cur.selected.length > 0 ? cur.selected : [cur.cursorIdx];
          const labels = indices.map((i) => cur.request.options[i]?.label).filter(Boolean);
          cur.resolve({ selected: labels });
        } else {
          const chosen = cur.request.options[cur.cursorIdx]?.label;
          cur.resolve({ selected: chosen ? [chosen] : [] });
        }
        return;
      }
      return;
    }

    // 2. Inline Continue (soft fuse) intercept
    if (pendingContinue) {
      const lower = ch.toLowerCase();
      if (lower === "y" || key.return) {
        const cur = pendingContinue;
        setPendingContinue(null);
        cur.resolve({ continueRunning: true, extraSteps: 10 });
      } else if (lower === "n" || key.escape) {
        const cur = pendingContinue;
        setPendingContinue(null);
        cur.resolve({ continueRunning: false });
      }
      return;
    }

    // 2.2 Inline Plan Approval (exit_plan_mode) intercept
    if (pendingPlanApproval) {
      const lower = ch.toLowerCase();
      if (lower === "1" || lower === "y" || key.return) {
        const cur = pendingPlanApproval;
        setPendingPlanApproval(null);
        cur.resolve({ decision: "approve_auto_edit" });
        setConfigTick((t) => t + 1);
      } else if (lower === "2") {
        const cur = pendingPlanApproval;
        setPendingPlanApproval(null);
        cur.resolve({ decision: "approve_default" });
        setConfigTick((t) => t + 1);
      } else if (lower === "3" || lower === "n" || key.escape) {
        const cur = pendingPlanApproval;
        setPendingPlanApproval(null);
        cur.resolve({ decision: "keep_planning" });
      }
      return;
    }

    // 2.4 Custom Provider Inline Wizard
    if (providerWizard) {
      if (key.escape) {
        setProviderWizard(null);
        return;
      }
      if (key.backspace || key.delete) {
        setProviderWizard((prev) => (prev ? { ...prev, buffer: prev.buffer.slice(0, -1) } : null));
        return;
      }
      if (key.return) {
        const val = providerWizard.buffer.trim();
        if (providerWizard.step === "name") {
          const name = val || "custom";
          setProviderWizard({ ...providerWizard, name, step: "baseUrl", buffer: "" });
        } else if (providerWizard.step === "baseUrl") {
          if (!val) return; // baseUrl is required
          setProviderWizard({ ...providerWizard, baseUrl: val, step: "apiKey", buffer: "" });
        } else if (providerWizard.step === "apiKey") {
          setProviderWizard({ ...providerWizard, apiKey: val, step: "model", buffer: "" });
        } else if (providerWizard.step === "model") {
          const finalName = providerWizard.name;
          const finalUrl = providerWizard.baseUrl;
          const finalKey = providerWizard.apiKey || controller.config.apiKey;
          const finalModel = val || controller.config.model;
          setProviderWizard(null);
          const setCmd = `/provider set ${finalUrl} ${finalKey} ${finalModel}`;
          const saveCmd = `/provider save ${finalName}`;
          void controller
            .submitInput(setCmd)
            .then(() => controller.submitInput(saveCmd))
            .then(() => setConfigTick((t) => t + 1));
        }
        return;
      }
      if (!key.ctrl && !key.meta && ch) {
        setProviderWizard((prev) => (prev ? { ...prev, buffer: prev.buffer + ch } : null));
      }
      return;
    }

    // 2.5 Interactive Inline Picker (/model, /provider, /mode, /sandbox, /effort) with sliding scroll
    if (activePicker) {
      const filtered = activePicker.items.filter(
        (item) =>
          !activePicker.filter ||
          item.value.toLowerCase().includes(activePicker.filter.toLowerCase()),
      );
      const total = filtered.length;

      if (key.escape) {
        setActivePicker(null);
        return;
      }
      if (key.upArrow && total > 0) {
        setActivePicker((prev) =>
          prev ? { ...prev, selectedIdx: (prev.selectedIdx - 1 + total) % total } : null,
        );
        return;
      }
      if (key.downArrow && total > 0) {
        setActivePicker((prev) =>
          prev ? { ...prev, selectedIdx: (prev.selectedIdx + 1) % total } : null,
        );
        return;
      }
      if (key.pageUp && total > 0) {
        setActivePicker((prev) =>
          prev ? { ...prev, selectedIdx: Math.max(0, prev.selectedIdx - 10) } : null,
        );
        return;
      }
      if (key.pageDown && total > 0) {
        setActivePicker((prev) =>
          prev ? { ...prev, selectedIdx: Math.min(total - 1, prev.selectedIdx + 10) } : null,
        );
        return;
      }
      if (key.return) {
        const chosen = filtered[activePicker.selectedIdx] ?? filtered[0];
        const cmd = activePicker.commandPrefix;
        setActivePicker(null);
        if (chosen) {
          if (chosen.value === "__custom__") {
            setProviderWizard({
              step: "name",
              name: "",
              baseUrl: "",
              apiKey: "",
              model: "",
              buffer: "",
            });
            return;
          }
          const fullCmd = `${cmd} ${chosen.value}`;
          pushHistory({ kind: "user", body: fullCmd });
          void controller.submitInput(fullCmd).then(() => {
            if (cmd === "/resume") {
              const replayed = controller.getRecentSessionMessages(8);
              for (const m of replayed) {
                pushHistory({ kind: m.role === "user" ? "user" : "assistant", body: m.content });
              }
            }
            setConfigTick((t) => t + 1);
          });
        }
        return;
      }
      if (key.backspace || key.delete) {
        setActivePicker((prev) =>
          prev ? { ...prev, filter: prev.filter.slice(0, -1), selectedIdx: 0 } : null,
        );
        return;
      }
      if (!key.ctrl && !key.meta && ch) {
        setActivePicker((prev) =>
          prev ? { ...prev, filter: prev.filter + ch, selectedIdx: 0 } : null,
        );
      }
      return;
    }

    // 3. Global Ctrl+C / Esc handling
    if (key.ctrl && ch === "c") {
      if (controller.isRunning()) {
        controller.interrupt();
      } else {
        exit();
      }
      return;
    }

    if (key.escape && controller.isRunning()) {
      controller.interrupt();
      return;
    }

    // 3.5 Shift+Tab cycles permission mode (default -> auto-edit -> plan) like Claude Code
    if (key.tab && key.shift) {
      const next = controller.cyclePermissionMode();
      setConfigTick((t) => t + 1);
      pushHistory({
        kind: "notice",
        body: `Mode switched to "${next}" (Shift+Tab to cycle).`,
      });
      return;
    }

    // 3.6 Ctrl+O toggles compact vs verbose tool output mode
    if (key.ctrl && ch === "o") {
      const next = !verboseModeRef.current;
      verboseModeRef.current = next;
      setVerboseMode(next);
      pushHistory({
        kind: "notice",
        body: `  [输出模式] ${next ? "详细展开 (显示全部工具输出与 Diff)" : "极简单行 (按 Ctrl+O 展开详情)"}`,
        compact: true,
      });
      return;
    }

    // 4. Autocomplete navigation (Tab to accept, Up/Down to select)
    if (autocomplete.items.length > 0) {
      if (key.tab) {
        const chosen = autocomplete.items[suggestionIdx] ?? autocomplete.items[0];
        if (chosen) {
          const prefix = input.slice(0, autocomplete.replaceStart);
          const next = prefix + chosen.value + " ";
          setInput(next);
          setCursorPos(next.length);
        }
        return;
      }
      if (key.upArrow) {
        setSuggestionIdx((prev) => (prev - 1 + autocomplete.items.length) % autocomplete.items.length);
        return;
      }
      if (key.downArrow) {
        setSuggestionIdx((prev) => (prev + 1) % autocomplete.items.length);
        return;
      }
    }

    // 5. Input line editing (full-duplex + multiline via Ctrl+J / trailing \, Ctrl+V clipboard image, paste fold)
    if (key.ctrl && ch === "v") {
      const relImg = saveClipboardImage(controller.config.workspaceRoot);
      if (relImg) {
        const token = `@${relImg} `;
        setInput((prev) => prev.slice(0, cursorPos) + token + prev.slice(cursorPos));
        setCursorPos((pos) => pos + token.length);
        pushHistory({ kind: "notice", body: `Attached clipboard image: ${relImg}` });
      } else {
        pushHistory({
          kind: "notice",
          body: "No image found in clipboard (copy a screenshot first, or attach via @path/to/image.png).",
        });
      }
      return;
    }

    if (key.ctrl && ch === "j") {
      setInput((prev) => prev.slice(0, cursorPos) + "\n" + prev.slice(cursorPos));
      setCursorPos((pos) => pos + 1);
      return;
    }

    if (key.return) {
      // Trailing backslash + Enter inserts a newline for multi-line prompts
      if (input.endsWith("\\") && cursorPos === input.length) {
        setInput((prev) => prev.slice(0, -1) + "\n");
        return;
      }
      let submitted = input.trim();
      // If user typed a partial /cmd or /cmd arg and hit Enter with a highlighted suggestion, complete it
      if (autocomplete.mode === "slash" && autocomplete.items.length > 0) {
        const chosen = autocomplete.items[suggestionIdx] ?? autocomplete.items[0];
        if (chosen && chosen.value !== submitted) {
          submitted = chosen.value;
        }
      } else if (autocomplete.mode === "slash_arg" && autocomplete.items.length > 0) {
        const chosen = autocomplete.items[suggestionIdx] ?? autocomplete.items[0];
        if (chosen) {
          submitted = input.slice(0, autocomplete.replaceStart) + chosen.value;
        }
      }
      setInput("");
      setCursorPos(0);
      setHistoryCursor(-1);
      if (!submitted) return;

      // Expand any folded large-paste tokens [Pasted #N · ...] back to full raw text for controller
      const displaySubmitted = submitted;
      if (pastedBlocksRef.current.size > 0) {
        for (const [token, raw] of pastedBlocksRef.current.entries()) {
          if (submitted.includes(token)) {
            submitted = submitted.split(token).join(raw);
          }
        }
        pastedBlocksRef.current.clear();
      }

      // Open interactive inline picker when bare /model, /provider, /mode, /sandbox, /effort, /rewind, or /resume is entered
      if (
        submitted === "/model" ||
        submitted === "/provider" ||
        submitted === "/mode" ||
        submitted === "/sandbox" ||
        submitted === "/effort" ||
        submitted === "/rewind" ||
        submitted === "/resume"
      ) {
        void openPickerFor(submitted);
        return;
      }

      setInputHistory((prev) => [displaySubmitted, ...prev.slice(0, 49)]);
      if (controller.isRunning() && !submitted.startsWith("/") && !submitted.startsWith("!")) {
        setQueuedSteers((prev) => [...prev, displaySubmitted]);
      } else {
        pushHistory({ kind: "user", body: displaySubmitted });
      }
      void controller.submitInput(submitted).then(() => setConfigTick((t) => t + 1));
      return;
    }

    if (key.leftArrow) {
      setCursorPos((pos) => Math.max(0, pos - 1));
      return;
    }

    if (key.rightArrow) {
      setCursorPos((pos) => Math.min(input.length, pos + 1));
      return;
    }

    if (key.ctrl && ch === "a") {
      setCursorPos(0);
      return;
    }

    if (key.ctrl && ch === "e") {
      setCursorPos(input.length);
      return;
    }

    if (key.backspace || key.delete) {
      if (cursorPos > 0) {
        setInput((prev) => prev.slice(0, cursorPos - 1) + prev.slice(cursorPos));
        setCursorPos((pos) => Math.max(0, pos - 1));
      }
      return;
    }

    if (key.upArrow) {
      const movedUp = moveCursorVertical(input, cursorPos, -1);
      if (movedUp !== null) {
        setCursorPos(movedUp);
        return;
      }
      if (inputHistory.length === 0) return;
      const nextIdx = Math.min(historyCursor + 1, inputHistory.length - 1);
      setHistoryCursor(nextIdx);
      setInput(inputHistory[nextIdx]);
      setCursorPos(inputHistory[nextIdx].length);
      return;
    }

    if (key.downArrow) {
      const movedDown = moveCursorVertical(input, cursorPos, 1);
      if (movedDown !== null) {
        setCursorPos(movedDown);
        return;
      }
      if (historyCursor <= 0) {
        setHistoryCursor(-1);
        setInput("");
        setCursorPos(0);
      } else {
        const nextIdx = historyCursor - 1;
        setHistoryCursor(nextIdx);
        setInput(inputHistory[nextIdx]);
        setCursorPos(inputHistory[nextIdx].length);
      }
      return;
    }

    if (!key.ctrl && !key.meta && ch) {
      const normalizedPaste = ch.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      const pasteLines = normalizedPaste.split("\n").length;
      if (pasteLines >= 4 || normalizedPaste.length >= 250) {
        const tagId = ++pasteCounterRef.current;
        const token = `[Pasted #${tagId} · ${pasteLines}L/${normalizedPaste.length}c]`;
        pastedBlocksRef.current.set(token, normalizedPaste);
        setInput((prev) => prev.slice(0, cursorPos) + token + prev.slice(cursorPos));
        setCursorPos((pos) => pos + token.length);
      } else {
        setInput((prev) => prev.slice(0, cursorPos) + normalizedPaste + prev.slice(cursorPos));
        setCursorPos((pos) => pos + normalizedPaste.length);
      }
    }
  });

  const divider = "-".repeat(Math.max(20, safeWidth - 2));
  const bannerRule = "=".repeat(Math.max(20, safeWidth - 2));

  return (
    <Box flexDirection="column" width={safeWidth}>
      {/* Native terminal scrollback via <Static> */}
      <Static items={history}>
        {(item) => (
          <Box key={item.id} flexDirection="column" marginBottom={1} width={safeWidth}>
            {item.kind === "banner" && (
              <Box flexDirection="column" width={safeWidth}>
                <Text color="cyan">{bannerRule}</Text>
                <Text bold color="cyan">
                  {" "}
                  {item.title}
                </Text>
                <Text>{item.body}</Text>
                <Text color="cyan">{bannerRule}</Text>
              </Box>
            )}
            {item.kind === "user" && (
              <Text>
                <Text bold color="green">
                  {">"}{" "}
                </Text>
                <Text>{item.body}</Text>
              </Text>
            )}
            {item.kind === "assistant" && (
              <Box flexDirection="column">
                <MarkdownLite text={item.body} />
              </Box>
            )}
            {item.kind === "tool" && (
              <Box flexDirection="column" paddingLeft={2}>
                <Text>
                  <Text bold color={item.isError ? "red" : "green"}>
                    {item.title}
                  </Text>
                  {item.diffStats ? (
                    <Text>
                      {"  "}
                      <Text color="green">+{item.diffStats.added}</Text>{" "}
                      <Text color="red">-{item.diffStats.removed}</Text>
                    </Text>
                  ) : null}
                  {item.meta ? <Text dimColor>{"  "}{item.meta}</Text> : null}
                </Text>
                {!item.compact && <DiffAwareBody body={item.body} />}
              </Box>
            )}
            {item.kind === "notice" && (
              item.compact ? (
                <Text dimColor>{item.body}</Text>
              ) : item.body.includes("diff --git ") || item.body.includes("\n@@ ") ? (
                <DiffAwareBody body={item.body} maxLines={48} />
              ) : (
                <Text color={item.isError ? "red" : "blue"}>{item.body}</Text>
              )
            )}
            {item.kind === "error" && (
              <Text bold color="red">
                Error: {item.body}
              </Text>
            )}
          </Box>
        )}
      </Static>

      {/* Active streaming output & working spinner */}
      {streamThinking && (
        <Box marginBottom={1} paddingLeft={1} width={safeWidth}>
          <Text dimColor italic wrap="truncate">
            [thinking]{" "}
            {streamThinking
              .replace(/\*\*/g, "")
              .replace(/\s+/g, " ")
              .trim()
              .slice(-Math.max(30, safeWidth - 16))}
          </Text>
        </Box>
      )}
      {streamText && (
        <Box marginBottom={1}>
          <Text>{streamText}</Text>
        </Box>
      )}
      {status.state !== "idle" && !pendingApproval && !pendingContinue && (
        <Box marginBottom={1} paddingLeft={1}>
          <Text color={status.state === "tool_running" ? "yellow" : "cyan"}>
            [{SPINNER_FRAMES[spinnerFrame]}]{" "}
            {status.state === "tool_running" && activeTool
              ? `Running ${activeTool}`
              : status.state === "compacting"
                ? "Compacting conversation context..."
                : streamText
                  ? "Streaming response..."
                  : "Thinking..."}
          </Text>
          <Text dimColor>
            {" "}
            ({elapsedSec.toFixed(1)}s · step {Math.max(1, status.step)} · Esc to interrupt)
          </Text>
        </Box>
      )}
      {activeToolTail.length > 0 && status.state === "tool_running" && (
        <Box flexDirection="column" marginBottom={1} paddingLeft={3} width={safeWidth}>
          {activeToolTail.map((line, i) => (
            <Text key={i} dimColor>
              | {line.slice(0, Math.max(20, safeWidth - 6))}
            </Text>
          ))}
        </Box>
      )}

      {/* Inline Approval Prompt */}
      {pendingApproval && (
        <Box flexDirection="column" marginBottom={1} width={safeWidth}>
          <Text color="yellow">{divider}</Text>
          <Text bold color="yellow">
            [Permission Required · {pendingApproval.request.riskLevel}]
          </Text>
          <Text>{pendingApproval.request.summary}</Text>
          {pendingApproval.denyReasonMode ? (
            <Text>
              <Text bold color="red">Deny reason (Enter to send, Esc back): </Text>
              <Text>{pendingApproval.denyReasonBuffer ?? ""}</Text>
              <Text inverse> </Text>
            </Text>
          ) : (
            <Text dimColor>
              [Y/Enter] Allow once · [A] Session "{pendingApproval.request.scopeRule}" · [P] Always save · [R] Deny+reason · [N/Esc] Deny
            </Text>
          )}
          <Text color="yellow">{divider}</Text>
        </Box>
      )}

      {/* Interactive User Question Card (ask_user_question) */}
      {pendingQuestion && (
        <Box flexDirection="column" marginBottom={1} width={safeWidth}>
          <Text color="cyan">{divider}</Text>
          <Text bold color="cyan">
            [Question{pendingQuestion.request.multiSelect ? " · multi-select" : ""}] {pendingQuestion.request.question}
          </Text>
          {pendingQuestion.request.options.map((opt, idx) => {
            const active = idx === pendingQuestion.cursorIdx && !pendingQuestion.customMode;
            const checked = pendingQuestion.selected.includes(idx);
            const marker = pendingQuestion.request.multiSelect
              ? checked ? "[x] " : "[ ] "
              : active ? "> " : "  ";
            return (
              <Text key={idx} color={active ? "cyan" : undefined} bold={active}>
                {"  "}
                {marker}
                {idx + 1}. {opt.label}
                {opt.description ? ` — ${opt.description}` : ""}
              </Text>
            );
          })}
          {(() => {
            const otherIdx = pendingQuestion.request.options.length;
            const active = pendingQuestion.cursorIdx === otherIdx || pendingQuestion.customMode;
            return (
              <Text color={active ? "cyan" : undefined} bold={active}>
                {"  "}
                {active ? "> " : "  "}
                {otherIdx + 1}. Other (type custom answer)
                {pendingQuestion.customMode ? `: ${pendingQuestion.customBuffer}` : ""}
                {pendingQuestion.customMode && <Text inverse> </Text>}
              </Text>
            );
          })()}
          <Text dimColor>
            {pendingQuestion.customMode
              ? "  (Enter submit custom answer · Esc back)"
              : pendingQuestion.request.multiSelect
                ? "  (Up/Down move · Space toggle · Enter submit · Esc cancel)"
                : "  (Up/Down move · Enter select · Esc cancel)"}
          </Text>
          <Text color="cyan">{divider}</Text>
        </Box>
      )}

      {/* Inline Continue Prompt */}
      {pendingContinue && (
        <Box flexDirection="column" marginBottom={1} width={safeWidth}>
          <Text color="magenta">{divider}</Text>
          <Text bold color="magenta">
            [Loop Guard · Step {pendingContinue.step}]
          </Text>
          <Text>{pendingContinue.reason}</Text>
          <Text dimColor>[Y / Enter] Continue (+10 steps)   [N / Esc] Stop</Text>
          <Text color="magenta">{divider}</Text>
        </Box>
      )}

      {/* Inline Plan Approval Card (exit_plan_mode) */}
      {pendingPlanApproval && (
        <Box flexDirection="column" marginBottom={1} width={safeWidth}>
          <Text color="magenta">{divider}</Text>
          <Text bold color="magenta">
            [Plan Ready for Approval] {pendingPlanApproval.plan.goal}
          </Text>
          <Text dimColor>Saved to: {pendingPlanApproval.plan.planFilePath}</Text>
          <Text color="green">  [1 / Enter] Approve &amp; execute (auto-edit)</Text>
          <Text color="yellow">  [2]         Approve &amp; execute (default — ask before edits)</Text>
          <Text dimColor>  [3 / Esc]   Keep planning (revise plan)</Text>
          <Text color="magenta">{divider}</Text>
        </Box>
      )}

      {/* Custom Provider Inline Wizard */}
      {providerWizard && (
        <Box flexDirection="column" marginBottom={1} width={safeWidth}>
          <Text color="cyan">{divider}</Text>
          <Text bold color="cyan">
            [Add Custom LLM Provider] (Enter next · Esc cancel)
          </Text>
          {providerWizard.name && <Text dimColor>  Name    : {providerWizard.name}</Text>}
          {providerWizard.baseUrl && <Text dimColor>  BaseURL : {providerWizard.baseUrl}</Text>}
          {providerWizard.step === "model" && (
            <Text dimColor>
              {"  "}API Key : {providerWizard.apiKey ? "******" : "(keep current)"}
            </Text>
          )}
          <Text>
            <Text bold color="green">
              {providerWizard.step === "name"
                ? "  Profile Name (e.g. my-relay): "
                : providerWizard.step === "baseUrl"
                  ? "  Base URL (e.g. https://api.xxx.com/v1): "
                  : providerWizard.step === "apiKey"
                    ? "  API Key (leave empty to keep current): "
                    : "  Default Model (leave empty to keep current): "}
            </Text>
            <Text>
              {providerWizard.step === "apiKey"
                ? "*".repeat(providerWizard.buffer.length)
                : providerWizard.buffer}
            </Text>
            <Text inverse> </Text>
          </Text>
          <Text color="cyan">{divider}</Text>
        </Box>
      )}

      {/* Interactive Inline Picker (/model, /provider, /mode, /sandbox, /effort) with sliding scroll */}
      {activePicker && (() => {
        const filtered = activePicker.items.filter(
          (item) =>
            !activePicker.filter ||
            item.value.toLowerCase().includes(activePicker.filter.toLowerCase()),
        );
        const windowSize = 10;
        const clampedIdx = Math.min(activePicker.selectedIdx, Math.max(0, filtered.length - 1));
        const scrollStart = Math.max(
          0,
          Math.min(clampedIdx - Math.floor(windowSize / 2), Math.max(0, filtered.length - windowSize)),
        );
        const visible = filtered.slice(scrollStart, scrollStart + windowSize);
        const rangeInfo =
          filtered.length > windowSize
            ? ` [${scrollStart + 1}-${scrollStart + visible.length} / ${filtered.length}]`
            : "";
        return (
          <Box flexDirection="column" marginBottom={1} width={safeWidth}>
            <Text color="cyan">{divider}</Text>
            <Text bold color="cyan">
              {activePicker.title}
              {rangeInfo}
              {activePicker.filter ? ` [filter: ${activePicker.filter}]` : ""}
            </Text>
            {visible.length === 0 ? (
              <Text dimColor>  (no matching options)</Text>
            ) : (
              visible.map((item, idx) => {
                const realIdx = scrollStart + idx;
                const selected = realIdx === clampedIdx;
                const isCur = item.value === activePicker.currentValue;
                return (
                  <Box key={item.value} justifyContent="space-between">
                    <Text color={selected ? "cyan" : undefined} bold={selected}>
                      {selected ? "> " : "  "}
                      {item.label}
                      {isCur ? " *" : ""}
                    </Text>
                    <Text dimColor>{item.description}</Text>
                  </Box>
                );
              })
            )}
            <Text dimColor>  (Up/Down/PgUp/PgDn scroll · Type to filter · Enter select · Esc cancel)</Text>
            <Text color="cyan">{divider}</Text>
          </Box>
        );
      })()}

      {/* Live Plan Progress Panel */}
      {activePlan && activePlan.steps.length > 0 && (() => {
        const doneCount = activePlan.steps.filter((s) => s.status === "done").length;
        return (
          <Box flexDirection="column" marginBottom={1} paddingX={1} width={safeWidth}>
            <Text bold color="cyan">
              [Plan: {activePlan.goal.slice(0, Math.max(20, safeWidth - 20))} ({doneCount}/{activePlan.steps.length})]
            </Text>
            {activePlan.steps.map((s, idx) => {
              const mark =
                s.status === "done"
                  ? "[x]"
                  : s.status === "in_progress"
                    ? "[>]"
                    : s.status === "failed"
                      ? "[!]"
                      : "[ ]";
              const color =
                s.status === "done"
                  ? "green"
                  : s.status === "in_progress"
                    ? "yellow"
                    : s.status === "failed"
                      ? "red"
                      : undefined;
              return (
                <Text key={s.id} color={color} dimColor={s.status === "done"}>
                  {"  "}
                  {mark} {idx + 1}. {s.title}
                </Text>
              );
            })}
          </Box>
        );
      })()}

      {/* Queued Mid-Turn Steering Bar (ASCII only per GT-02) */}
      {queuedSteers.length > 0 && (
        <Box flexDirection="column" paddingX={1} marginBottom={0} width={safeWidth}>
          {queuedSteers.map((q, idx) => (
            <Text key={idx} dimColor wrap="truncate">
              {"  "}[排队引导] {q} (等待下一步注入)
            </Text>
          ))}
        </Box>
      )}

      {/* Full-duplex Input Box (pure ASCII dividers to avoid Windows CJK box-drawing wrap) */}
      <Box flexDirection="column" width={safeWidth}>
        <Text
          wrap="truncate"
          color={
            autocomplete.mode === "shell"
              ? "yellow"
              : status.state === "idle"
                ? "gray"
                : "cyan"
          }
        >
          {divider}
        </Text>
        <Box paddingX={1} width={safeWidth} flexDirection="column">
          {(() => {
            const before = input.slice(0, cursorPos);
            const at = input[cursorPos] ?? " ";
            const after = input.slice(cursorPos + 1);
            const fullLines = `${before}\u0000${at}\u0001${after}`.split("\n");
            return fullLines.map((ln, idx) => {
              const markerIdx = ln.indexOf("\u0000");
              const prefix =
                idx === 0
                  ? autocomplete.mode === "shell"
                    ? "! "
                    : status.state === "idle"
                      ? "> "
                      : "* "
                  : "  ";
              if (markerIdx === -1) {
                return (
                  <Text key={idx}>
                    <Text bold color={autocomplete.mode === "shell" ? "yellow" : status.state === "idle" ? "green" : "cyan"}>
                      {prefix}
                    </Text>
                    <Text>{ln}</Text>
                  </Text>
                );
              }
              const endIdx = ln.indexOf("\u0001", markerIdx + 1);
              const pre = ln.slice(0, markerIdx);
              const curChar = ln.slice(markerIdx + 1, endIdx);
              const post = ln.slice(endIdx + 1);
              return (
                <Text key={idx}>
                  <Text bold color={autocomplete.mode === "shell" ? "yellow" : status.state === "idle" ? "green" : "cyan"}>
                    {prefix}
                  </Text>
                  <Text>{pre}</Text>
                  <Text inverse>{curChar}</Text>
                  <Text>{post}</Text>
                </Text>
              );
            });
          })()}
        </Box>
        <Text
          wrap="truncate"
          color={
            autocomplete.mode === "shell"
              ? "yellow"
              : status.state === "idle"
                ? "gray"
                : "cyan"
          }
        >
          {divider}
        </Text>
      </Box>

      {/* Autocomplete Popup for /commands, @files, or !shell hint */}
      {autocomplete.mode === "shell" && (
        <Box paddingX={1} width={safeWidth}>
          <Text color="yellow" dimColor>
            [Shell Passthrough] Runs directly in {controller.config.sandboxMode} sandbox without calling LLM.
          </Text>
        </Box>
      )}
      {autocomplete.items.length > 0 && (() => {
        const MAX_VISIBLE = 8;
        const total = autocomplete.items.length;
        const safeIdx = Math.min(suggestionIdx, Math.max(0, total - 1));
        const half = Math.floor(MAX_VISIBLE / 2);
        const start = Math.max(0, Math.min(safeIdx - half, Math.max(0, total - MAX_VISIBLE)));
        const visible = autocomplete.items.slice(start, start + MAX_VISIBLE);
        return (
          <Box flexDirection="column" paddingX={1} width={safeWidth}>
            {visible.map((item, vIdx) => {
              const actualIdx = start + vIdx;
              const active = actualIdx === safeIdx;
              return (
                <Box key={item.value} justifyContent="space-between">
                  <Text color={active ? "cyan" : undefined} bold={active} wrap="truncate">
                    {active ? "> " : "  "}
                    {item.label}
                  </Text>
                  <Text dimColor wrap="truncate">{item.description}</Text>
                </Box>
              );
            })}
            <Text dimColor wrap="truncate">
              {"  "}(Up/Down select · Tab complete · Enter run · {safeIdx + 1}/{total})
            </Text>
          </Box>
        );
      })()}

      {/* Compact Status Bar */}
      <Box justifyContent="space-between" gap={2} paddingX={1} width={safeWidth}>
        <Text dimColor wrap="truncate">
          [{status.state}
          {status.step > 0 ? ` s${status.step}` : ""}] {controller.config.model} (
          {controller.config.reasoningEffort}) |{" "}
          <Text
            color={
              controller.permissionGate.getMode() === "plan"
                ? "magenta"
                : controller.permissionGate.getMode() === "auto-edit"
                  ? "green"
                  : undefined
            }
          >
            {controller.permissionGate.getMode()}
          </Text>
          {controller.isAgentTeamEnabled() && (
            <Text color="cyan" bold>
              {" "}
              | TEAM
            </Text>
          )}{" "}
          | {controller.config.sandboxMode} | {verboseMode ? "verbose" : "compact"} (Ctrl+O)
        </Text>
        <Text dimColor wrap="truncate">
          tok: {formatCompactTokens(status.usage.totalTokens)} | cache:{" "}
          {formatCompactTokens(status.usage.cachedTokens ?? 0)}
          {status.usage.promptTokens > 0
            ? ` (${Math.round(((status.usage.cachedTokens ?? 0) / status.usage.promptTokens) * 100)}%)`
            : ""}
          {status.queueLength > 0 ? ` | q:${status.queueLength}` : ""}
        </Text>
      </Box>
    </Box>
  );
};
