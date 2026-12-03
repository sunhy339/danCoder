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
} from "../contracts/types.js";
import type { AgentController } from "../input/agentController.js";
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
}

interface PendingApproval {
  request: ApprovalRequest;
  resolve: (d: ApprovalDecision) => void;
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
  commandPrefix: "/model" | "/provider use" | "/mode" | "/sandbox" | "/effort" | "/rewind";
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

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const totalSec = ms / 1000;
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`;
  const mins = Math.floor(totalSec / 60);
  const remSec = Math.round(totalSec % 60);
  return `${mins}m ${remSec}s`;
}

const DiffAwareBody: React.FC<{ body: string; maxLines?: number }> = ({ body, maxLines = 16 }) => {
  const allLines = body.split(/\r?\n/);
  const clipped = allLines.length > maxLines;
  const lines = clipped ? allLines.slice(0, maxLines) : allLines;
  return (
    <Box flexDirection="column">
      {lines.map((line, i) => {
        if (line.startsWith("+ ") || line.startsWith("+++")) {
          return (
            <Text key={i} color="green">
              {line}
            </Text>
          );
        }
        if (line.startsWith("- ") || line.startsWith("---")) {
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

  const [history, setHistory] = useState<HistoryItem[]>(() => [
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
  ]);

  const [input, setInput] = useState("");
  const [cursorPos, setCursorPos] = useState(0);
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
    if (input.startsWith("/")) {
      if (!input.includes(" ")) {
        const items = getSlashSuggestions(
          input,
          controller.config.workspaceRoot,
          controller.skillLoader.listSkills(),
        );
        return { mode: items.length > 0 ? "slash" : "none", items, replaceStart: 0 };
      }
      const argCtx = getSlashArgSuggestions(input, availableModels);
      if (argCtx) {
        return { mode: "slash_arg", items: argCtx.items, replaceStart: argCtx.replaceStart };
      }
      return { mode: "none", items: [], replaceStart: 0 };
    }
    const fileCtx = getFileMentionContext(input, controller.config.workspaceRoot);
    if (fileCtx && fileCtx.suggestions.length > 0) {
      return { mode: "file", items: fileCtx.suggestions, replaceStart: fileCtx.tokenStart };
    }
    return { mode: "none", items: [], replaceStart: 0 };
  }, [input, activePicker, controller.config.workspaceRoot, availableModels]);

  useEffect(() => {
    setSuggestionIdx(0);
  }, [input]);

  const openPickerFor = async (cmd: "/model" | "/provider" | "/mode" | "/sandbox" | "/effort" | "/rewind") => {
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

        case "tool_start":
          clearStreamFlush();
          // Flush any accumulated assistant text before tool card for clean chronological order
          if (streamTextRef.current.trim()) {
            pushHistory({ kind: "assistant", body: streamTextRef.current.trimEnd() });
            streamTextRef.current = "";
            setStreamText("");
          }
          streamThinkingRef.current = "";
          setStreamThinking("");
          setActiveTool(`${ev.toolName}(${JSON.stringify(ev.args).slice(0, 90)})`);
          setActiveToolTail([]);
          break;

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

        case "tool_end":
          setActiveTool(null);
          setActiveToolTail([]);
          pushHistory({
            kind: "tool",
            title: `${ev.isError ? "✗" : "✓"} ${ev.toolName} (${formatDuration(ev.durationMs)})`,
            body: ev.diff ? `${ev.summary}\n${ev.diff}` : ev.summary,
            meta: ev.truncatedRef ? `full output: ${ev.truncatedRef}` : undefined,
            isError: ev.isError,
          });
          break;

        case "ask_approval":
          setPendingApproval({ request: ev.request, resolve: ev.resolve });
          break;

        case "ask_continue":
          setPendingContinue({ reason: ev.reason, step: ev.step, resolve: ev.resolve });
          break;

        case "ask_plan_approval":
          setPendingPlanApproval({ plan: ev.plan, resolve: ev.resolve });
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
          pushHistory({
            kind: "notice",
            body: ev.message,
            isError: ev.level === "error",
          });
          break;

        case "error":
          pushHistory({ kind: "error", body: ev.message, isError: true });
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
    // 1. Inline Permission Approval intercept
    if (pendingApproval) {
      const lower = ch.toLowerCase();
      if (lower === "y" || key.return) {
        const cur = pendingApproval;
        setPendingApproval(null);
        cur.resolve({ callId: cur.request.callId, decision: "allow" });
      } else if (lower === "a") {
        const cur = pendingApproval;
        setPendingApproval(null);
        cur.resolve({ callId: cur.request.callId, decision: "allow_session" });
      } else if (lower === "n" || key.escape) {
        const cur = pendingApproval;
        setPendingApproval(null);
        cur.resolve({
          callId: cur.request.callId,
          decision: "deny",
          reason: "User declined in TUI.",
        });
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
          void controller.submitInput(fullCmd).then(() => setConfigTick((t) => t + 1));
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

    // 5. Input line editing (full-duplex + multiline via Ctrl+J or trailing backslash + Enter)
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

      // Open interactive inline picker when bare /model, /provider, /mode, /sandbox, /effort, or /rewind is entered
      if (
        submitted === "/model" ||
        submitted === "/provider" ||
        submitted === "/mode" ||
        submitted === "/sandbox" ||
        submitted === "/effort" ||
        submitted === "/rewind"
      ) {
        void openPickerFor(submitted);
        return;
      }

      setInputHistory((prev) => [submitted, ...prev.slice(0, 49)]);
      pushHistory({ kind: "user", body: submitted });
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
      if (inputHistory.length === 0) return;
      const nextIdx = Math.min(historyCursor + 1, inputHistory.length - 1);
      setHistoryCursor(nextIdx);
      setInput(inputHistory[nextIdx]);
      setCursorPos(inputHistory[nextIdx].length);
      return;
    }

    if (key.downArrow) {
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
      setInput((prev) => prev.slice(0, cursorPos) + ch + prev.slice(cursorPos));
      setCursorPos((pos) => pos + ch.length);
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
                <Text bold color={item.isError ? "red" : "yellow"}>
                  {item.title}
                </Text>
                <DiffAwareBody body={item.body} />
                {item.meta && <Text dimColor>({item.meta})</Text>}
              </Box>
            )}
            {item.kind === "notice" && (
              <Text color={item.isError ? "red" : "blue"}>{item.body}</Text>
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
          <Text dimColor>
            [Y / Enter] Allow once   [A] Allow "{pendingApproval.request.scopeRule}" for session   [N / Esc] Deny
          </Text>
          <Text color="yellow">{divider}</Text>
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
          </Text>{" "}
          | {controller.config.sandboxMode}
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
