import React, { useEffect, useMemo, useRef, useState } from "react";
import { Box, Text, useApp, useStdout } from "ink";
import type { AgentEvent, PlanState } from "../contracts/types.js";
import type { AgentController } from "../input/agentController.js";
import {
  countDiffLines,
  describeToolCall,
  formatCompactDuration,
  isNoisySteerNotice,
} from "./activityFormat.js";
import {
  getFileMentionContext,
  getSlashArgSuggestions,
  getSlashSuggestions,
} from "../input/autocomplete.js";
import {
  buildPickerForCommand,
  SPINNER_FRAMES,
  type ActivePicker,
  type CustomProviderWizard,
  type HistoryItem,
  type InkAutocompleteState,
  type InkStatusState,
  type PendingApproval,
  type PendingContinue,
  type PendingPlanApproval,
  type PendingQuestion,
  type PickerCommand,
} from "./inkAppTypes.js";
import { InkHistoryStaticList } from "./InkRenderers.js";
import { InkOverlays } from "./InkOverlays.js";
import { InkInputFooter } from "./InkInputFooter.js";
import { useInkInputHandler } from "./useInkInputHandler.js";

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

  const autocomplete = useMemo<InkAutocompleteState>(() => {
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

  const [status, setStatus] = useState<InkStatusState>({
    state: "idle",
    step: 0,
    queueLength: 0,
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 },
    contextTokens: 0,
  });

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

  const openPickerFor = async (cmd: PickerCommand) => {
    const res = await buildPickerForCommand(cmd, controller, (models) => setAvailableModels(models));
    if (res.notice) pushHistory({ kind: "notice", body: res.notice });
    if (res.picker) setActivePicker(res.picker);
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
          if (ev.message.startsWith("Queued steering message")) break;
          if (ev.message.startsWith("Injected & persisted") && ev.message.includes("steer message")) {
            setQueuedSteers((prev) => {
              if (prev.length > 0) {
                for (const q of prev) pushHistory({ kind: "user", body: q });
              }
              return [];
            });
            break;
          }
          if (isNoisySteerNotice(ev.message)) break;
          pushHistory({ kind: "notice", body: ev.message, isError: ev.level === "error" });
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
          if (remaining) pushHistory({ kind: "assistant", body: remaining });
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

  useInkInputHandler({
    controller,
    exit,
    pushHistory,
    openPickerFor,
    input,
    setInput,
    cursorPos,
    setCursorPos,
    inputHistory,
    setInputHistory,
    historyCursor,
    setHistoryCursor,
    autocomplete,
    suggestionIdx,
    setSuggestionIdx,
    pendingApproval,
    setPendingApproval,
    pendingQuestion,
    setPendingQuestion,
    pendingContinue,
    setPendingContinue,
    pendingPlanApproval,
    setPendingPlanApproval,
    providerWizard,
    setProviderWizard,
    activePicker,
    setActivePicker,
    setQueuedSteers,
    setConfigTick,
    setVerboseMode,
    verboseModeRef,
    pastedBlocksRef,
    pasteCounterRef,
  });

  const divider = "-".repeat(Math.max(20, safeWidth - 2));
  const bannerRule = "=".repeat(Math.max(20, safeWidth - 2));

  return (
    <Box flexDirection="column" width={safeWidth}>
      <InkHistoryStaticList history={history} safeWidth={safeWidth} bannerRule={bannerRule} />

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

      <InkOverlays
        safeWidth={safeWidth}
        divider={divider}
        pendingApproval={pendingApproval}
        pendingQuestion={pendingQuestion}
        pendingContinue={pendingContinue}
        pendingPlanApproval={pendingPlanApproval}
        providerWizard={providerWizard}
        activePicker={activePicker}
        activePlan={activePlan}
        queuedSteers={queuedSteers}
      />

      <InkInputFooter
        controller={controller}
        safeWidth={safeWidth}
        divider={divider}
        input={input}
        cursorPos={cursorPos}
        status={status}
        autocomplete={autocomplete}
        suggestionIdx={suggestionIdx}
        verboseMode={verboseMode}
      />
    </Box>
  );
};
