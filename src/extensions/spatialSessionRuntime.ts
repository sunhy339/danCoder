import fs from "node:fs";
import path from "node:path";
import type {
  AgentEvent,
  DanCoderConfig,
  LLMProvider,
  PermissionMode,
  TokenUsage,
  ToolDefinition,
} from "../contracts/types.js";
import { ContextManager } from "../core/contextManager.js";
import { AgentEventBus } from "../core/eventBus.js";
import { ReActLoop } from "../core/reactLoop.js";
import { SessionStore } from "../core/sessionStore.js";
import { createBuiltinTools } from "../tools/builtinTools.js";
import { FileStateTracker } from "../tools/fileStateTracker.js";
import { HookEngine } from "../tools/hookEngine.js";
import { createImageGenTool } from "../tools/imageGenTool.js";
import { PermissionGate } from "../tools/permissionGate.js";
import { createSandboxBackend } from "../tools/sandbox.js";
import { ToolPipeline } from "../tools/toolPipeline.js";
import { MemoryStore } from "./memoryStore.js";

export interface SpatialToolStep {
  callId: string;
  toolName: string;
  target?: string;
  status: "running" | "done" | "error";
  durationMs?: number;
  outputPreview?: string;
}

export type SpatialRuntimeStreamEvent =
  | { kind: "text_delta"; delta: string }
  | { kind: "reasoning_delta"; delta: string }
  | { kind: "tool_start"; step: SpatialToolStep }
  | { kind: "tool_end"; step: SpatialToolStep }
  | { kind: "progress"; line: string };

export interface SpatialFullAgentTurnResult {
  text: string;
  reasoning: string;
  sessionId: string;
  toolSteps: SpatialToolStep[];
  toolLogs: string[];
  usage?: TokenUsage;
  steps: number;
  toolCalls: number;
  toolErrors: number;
  model: string;
  provider?: string;
  ttftMs?: number;
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 64) || "window";
}

export function buildWorkspaceProfilePrompt(effectiveCwd: string, workspaceRoot: string): string {
  const parts: string[] = [];
  let entries: string[] = [];
  try {
    entries = fs
      .readdirSync(effectiveCwd)
      .filter((n) => n !== ".git" && n !== ".dancoder" && n !== "node_modules")
      .slice(0, 30);
  } catch {
    entries = [];
  }

  if (entries.length === 0) {
    parts.push(
      `[工作区自动探测] 当前工作目录 (${effectiveCwd}) 是全新的空项目目录。` +
        `请直接按主流轻量、易启动的技术栈自主规划目录结构并动手创建可运行代码与验证测试，不要反问用户索要 PRD 或技术栈。`,
    );
  } else {
    parts.push(`[工作区自动探测] 当前目录 (${effectiveCwd}) 已有顶层条目：${entries.join(", ")}`);
    const pkgPath = path.join(effectiveCwd, "package.json");
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
          name?: string;
          scripts?: Record<string, string>;
          dependencies?: Record<string, string>;
        };
        const deps = Object.keys(pkg.dependencies ?? {}).slice(0, 12).join(", ");
        const scripts = Object.keys(pkg.scripts ?? {}).slice(0, 8).join(", ");
        parts.push(`package.json: name=${pkg.name ?? "unknown"}, deps=[${deps}], scripts=[${scripts}]`);
      } catch {
        // ignore malformed package.json
      }
    }
  }

  try {
    const memoryText = new MemoryStore(workspaceRoot).buildPromptSection();
    if (memoryText && memoryText.trim()) {
      parts.push(`[项目记忆]\n${memoryText.trim().slice(0, 2400)}`);
    }
  } catch {
    // ignore memory load failure
  }

  parts.push(
    `[执行要求] 你是运行在 DanCoder 多 Agent 工作台中的完整全功能工程 Agent，拥有文件读写、搜索、终端命令等全部工具。` +
      `请先用工具核实目录与代码，再直接动手修改/创建文件并运行命令验证，最后清晰列出变更文件与验证结论。`,
  );
  return parts.join("\n\n");
}

function summarizeToolTarget(args?: Record<string, unknown>): string | undefined {
  if (!args) return undefined;
  const val =
    (typeof args.path === "string" && args.path) ||
    (typeof args.filePath === "string" && args.filePath) ||
    (typeof args.command === "string" && args.command) ||
    (typeof args.query === "string" && args.query) ||
    (typeof args.pattern === "string" && args.pattern) ||
    undefined;
  return val ? (val.length > 72 ? `${val.slice(0, 71)}…` : val) : undefined;
}

/**
 * Run a full-capability, persistent multi-turn DanCoder Agent inside a Spatial Canvas window.
 * Reuses ReActLoop, SessionStore JSONL persistence, Project Memory, full built-in + image + MCP tools,
 * and streams real-time text_delta / thinking_delta / tool_start / tool_end events.
 */
export async function runSpatialFullAgentTurn(input: {
  baseConfig: DanCoderConfig;
  provider: LLMProvider;
  workspaceRoot: string;
  effectiveCwd: string;
  windowId: string;
  prompt: string;
  model?: string;
  isolateWorktree: boolean;
  extraTools?: ToolDefinition[];
  extraStableSections?: string[];
  abortSignal?: AbortSignal;
  onEvent?: (ev: SpatialRuntimeStreamEvent) => void;
}): Promise<SpatialFullAgentTurnResult> {
  const sessionId = `spatial_${sanitizeId(input.windowId)}`;
  const permMode: PermissionMode = input.isolateWorktree ? "bypass" : "auto-edit";
  const sessionsRoot = path.join(input.workspaceRoot, ".dancoder", "spatial-sessions");
  const scopedCfg: DanCoderConfig = {
    ...input.baseConfig,
    workspaceRoot: input.effectiveCwd,
    sessionsDir: sessionsRoot,
    permissionMode: permMode,
    model: input.model?.trim() || input.baseConfig.model,
  };

  const localBus = new AgentEventBus();
  const profileSection = buildWorkspaceProfilePrompt(input.effectiveCwd, input.workspaceRoot);
  const stableSections = [profileSection, ...(input.extraStableSections ?? []).filter((s) => s && s.trim())];
  const contextManager = new ContextManager(scopedCfg, stableSections, sessionId);
  const sessionStore = new SessionStore(sessionsRoot, input.effectiveCwd, scopedCfg.model, sessionId);

  const sandbox = createSandboxBackend(scopedCfg);
  const gate = new PermissionGate(permMode, localBus, scopedCfg.permissions);
  const builtin = createBuiltinTools({ fileStateTracker: new FileStateTracker() });
  const rawTools: ToolDefinition[] = [
    ...builtin,
    createImageGenTool(() => scopedCfg),
    ...(input.extraTools ?? []),
  ];
  const seenToolNames = new Set<string>();
  const tools = rawTools.filter((t) => {
    if (seenToolNames.has(t.name)) return false;
    seenToolNames.add(t.name);
    return true;
  });
  const pipeline = new ToolPipeline(
    scopedCfg,
    tools,
    new HookEngine(input.effectiveCwd),
    gate,
    sandbox,
    localBus,
    () => sessionsRoot,
    () => sessionId,
  );

  const toolSteps: SpatialToolStep[] = [];
  const stepMap = new Map<string, SpatialToolStep>();
  const toolLogs: string[] = [];
  let reasoning = "";
  let toolErrors = 0;
  let lastErrorNotice = "";
  let firstDeltaAt: number | undefined;
  const startedAt = Date.now();

  const unsubscribe = localBus.subscribe((ev: AgentEvent) => {
    if (ev.type === "text_delta" && ev.delta) {
      if (firstDeltaAt === undefined) firstDeltaAt = Date.now();
      input.onEvent?.({ kind: "text_delta", delta: ev.delta });
    } else if (ev.type === "thinking_delta" && ev.delta) {
      if (firstDeltaAt === undefined) firstDeltaAt = Date.now();
      reasoning += ev.delta;
      input.onEvent?.({ kind: "reasoning_delta", delta: ev.delta });
    } else if (ev.type === "tool_start") {
      const target = summarizeToolTarget(ev.args);
      const step: SpatialToolStep = {
        callId: ev.callId,
        toolName: ev.toolName,
        target,
        status: "running",
      };
      stepMap.set(ev.callId, step);
      toolSteps.push(step);
      const line = `调用 ${ev.toolName}${target ? `(${target})` : ""}`;
      toolLogs.push(line);
      input.onEvent?.({ kind: "tool_start", step });
      input.onEvent?.({ kind: "progress", line });
    } else if (ev.type === "tool_end") {
      const existing = stepMap.get(ev.callId);
      const ok = !ev.isError;
      if (!ok) toolErrors += 1;
      const preview = String(ev.output ?? ev.summary ?? "").trim().slice(0, 400);
      const updated: SpatialToolStep = existing
        ? { ...existing, status: ok ? "done" : "error", durationMs: ev.durationMs, outputPreview: preview }
        : {
            callId: ev.callId,
            toolName: ev.toolName,
            status: ok ? "done" : "error",
            durationMs: ev.durationMs,
            outputPreview: preview,
          };
      if (existing) Object.assign(existing, updated);
      else toolSteps.push(updated);
      const line = `${ok ? "✓" : "✗"} ${ev.toolName} (${ev.durationMs}ms)`;
      toolLogs.push(line);
      input.onEvent?.({ kind: "tool_end", step: updated });
      input.onEvent?.({ kind: "progress", line });
    } else if (ev.type === "error" && ev.message) {
      lastErrorNotice = ev.message.trim();
      input.onEvent?.({ kind: "progress", line: `✗ ${lastErrorNotice.slice(0, 160)}` });
    } else if (ev.type === "ask_continue") {
      ev.resolve({ continueRunning: false });
    } else if (ev.type === "ask_approval") {
      const notice = input.isolateWorktree
        ? `空间画布无交互式审批通道，已拒绝高风险操作 ${ev.request.toolName}，请在主对话中执行。`
        : `空间画布未开启「独立工作副本 (Worktree)」，无法弹出交互式审批，已拒绝执行 ${ev.request.toolName}。请在窗口开启独立工作副本或在主对话中运行该操作。`;
      input.onEvent?.({ kind: "progress", line: `✗ ${notice}` });
      ev.resolve({
        callId: ev.request.callId,
        decision: "deny",
        decisionSource: "dont_ask",
        reason: notice,
      });
    } else if (ev.type === "ask_plan_approval") {
      ev.resolve(
        input.isolateWorktree
          ? { decision: "approve_auto_edit" }
          : {
              decision: "keep_planning",
              feedback: "空间画布未开启独立工作副本且无交互式计划审批，已取消提权。",
            },
      );
    } else if (ev.type === "ask_user_question") {
      ev.resolve({
        selected: [],
        cancelled: true,
        customText: "空间画布为非交互模式，请基于上下文自主决策或说明阻塞原因。",
      });
    }
  });

  try {
    const loop = new ReActLoop(scopedCfg, contextManager, input.provider, pipeline, localBus, () => [], () => 0);
    const abortSignal = input.abortSignal ?? new AbortController().signal;
    const turn = await loop.runTurn(sessionStore, input.prompt, abortSignal);
    let finalText = (turn.finalText ?? "").trim();
    if (!finalText && lastErrorNotice) {
      throw new Error(lastErrorNotice);
    }
    if (!finalText && toolSteps.length > 0) {
      const doneSummary = toolSteps
        .slice(-6)
        .map((s) => `${s.status === "error" ? "✗" : "✓"} ${s.toolName}${s.target ? `(${s.target})` : ""}`)
        .join("、");
      finalText = `已完成 ${toolSteps.length} 步工具操作（${doneSummary}），但模型未返回最终总结文本。`;
    }
    return {
      text: finalText,
      reasoning,
      sessionId,
      toolSteps,
      toolLogs: toolLogs.slice(-60),
      usage: turn.usage,
      steps: Math.max(1, turn.transitions.length),
      toolCalls: toolSteps.length,
      toolErrors,
      model: turn.usedFallbackModel || scopedCfg.model,
      provider: input.provider.name,
      ttftMs: firstDeltaAt !== undefined ? firstDeltaAt - startedAt : undefined,
    };
  } finally {
    unsubscribe();
    sandbox.dispose?.();
  }
}
