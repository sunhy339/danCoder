import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DanCoderConfig, ImageAttachment, TokenUsage, ToolCall } from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import { setCachedSessionEngineTag } from "../core/sessionListing.js";
import type { SessionStore } from "../core/sessionStore.js";
import { evaluateAcpPermissionViaEventBus } from "../extensions/acpClientHelpers.js";
import type { AcpHarnessManager } from "../extensions/acpHarnessManager.js";
import type { AcpSessionUpdateEvent } from "../extensions/acpProtocol.js";

export interface AcpChatEngineRequest {
  agentId: string;
  model?: string;
  effort?: string;
  permissionMode?: string;
}

export function readPersistedSessionEngine(sessionDir: string): string | null {
  try {
    const p = path.join(sessionDir, "engine.txt");
    if (!fs.existsSync(p)) return null;
    const raw = fs.readFileSync(p, "utf8").trim().toLowerCase();
    return raw && raw !== "dancoder" ? raw : null;
  } catch {
    return null;
  }
}

export function resolveAcpRetryEngine(
  sessionDir: string,
  requested?: AcpChatEngineRequest | null,
  fallback?: AcpChatEngineRequest | null,
): AcpChatEngineRequest | null {
  if (requested?.agentId && requested.agentId !== "dancoder") return requested;
  const persisted = readPersistedSessionEngine(sessionDir);
  if (!persisted) return null;
  return {
    agentId: persisted,
    model: fallback?.agentId === persisted ? fallback.model : undefined,
    effort: fallback?.agentId === persisted ? fallback.effort : undefined,
    permissionMode: fallback?.agentId === persisted ? fallback.permissionMode : undefined,
  };
}

export function prepareAcpRetryPrompt(
  session: SessionStore,
  mode: "continue" | "regenerate",
): { text: string; images?: ImageAttachment[] } | null {
  const records = session.getRecords();
  let newCount = records.length;

  while (newCount > 1 && records[newCount - 1]?.type === "notice") {
    newCount -= 1;
  }

  if (mode === "regenerate") {
    while (newCount > 1) {
      const tail = records[newCount - 1];
      if (tail?.type === "notice") {
        newCount -= 1;
        continue;
      }
      if (tail?.type === "message" && (tail.message.role === "assistant" || tail.message.role === "tool")) {
        newCount -= 1;
        continue;
      }
      break;
    }
  }

  if (newCount < records.length) {
    session.truncateToRecordCount(newCount);
  }

  const activeMessages = session.getActiveViewMessages();
  if (activeMessages.length === 0) return null;

  const lastMsg = activeMessages[activeMessages.length - 1];
  if (lastMsg?.role === "user") {
    return {
      text: lastMsg.content || "Describe the attached image(s).",
      images: lastMsg.images,
    };
  }
  return { text: "请接着上面的进度继续完成。" };
}

export function handleEngineSlashCommand(
  trimmed: string,
  current: AcpChatEngineRequest | null,
): { nextEngine: AcpChatEngineRequest | null; message: string } {
  const parts = trimmed.replace(/^\/engine\b/i, "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0 || parts[0] === "status") {
    const label = current
      ? `${current.agentId}${current.model ? ` (model=${current.model})` : ""}${current.effort ? ` [effort=${current.effort}]` : ""}`
      : "dancoder (built-in harness)";
    return {
      nextEngine: current,
      message: `Current chat engine: ${label}\nUsage: /engine <dancoder | antigravity | codex | gemini> [model] [effort]`,
    };
  }
  const target = parts[0]!.toLowerCase();
  if (target === "dancoder" || target === "default" || target === "off" || target === "local") {
    return { nextEngine: null, message: "Switched active chat engine to DanCoder (built-in harness)." };
  }
  const next: AcpChatEngineRequest = {
    agentId: target,
    model: parts[1] || undefined,
    effort: parts[2] || undefined,
  };
  return {
    nextEngine: next,
    message: `Switched active chat engine to ACP "${next.agentId}"${next.model ? ` (model=${next.model})` : ""}${next.effort ? ` [effort=${next.effort}]` : ""}. Normal messages will stream natively via this engine.`,
  };
}

export interface AcpChatTurnHost {
  acpHarness: AcpHarnessManager;
  config: DanCoderConfig;
  eventBus: AgentEventBus;
  session: SessionStore;
  getCumulativeUsage: () => TokenUsage;
  getEstimatedContextTokens: () => number;
  beginTurnLifecycle: () => AbortController;
  endTurnLifecycle: () => void;
  onTurnFinished?: (sessionId: string, userText: string) => void;
}

interface RecordedAcpTool {
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
  startedAt: number;
  finished: boolean;
  isError: boolean;
  output: string;
  durationMs: number;
}

const sessionPermissionAllowLists = new Map<string, Set<string>>();

function getSessionAllowList(sessionId: string): Set<string> {
  let set = sessionPermissionAllowLists.get(sessionId);
  if (!set) {
    set = new Set<string>();
    sessionPermissionAllowLists.set(sessionId, set);
    if (sessionPermissionAllowLists.size > 100) {
      const oldest = sessionPermissionAllowLists.keys().next().value;
      if (oldest) sessionPermissionAllowLists.delete(oldest);
    }
  }
  return set;
}

function extractToolArgs(raw?: Record<string, unknown>): Record<string, unknown> {
  if (!raw) return {};
  if (raw.rawInput && typeof raw.rawInput === "object" && !Array.isArray(raw.rawInput)) {
    return raw.rawInput as Record<string, unknown>;
  }
  const out: Record<string, unknown> = {};
  if (typeof raw.title === "string" && raw.title) out.title = raw.title;
  if (typeof raw.kind === "string" && raw.kind) out.kind = raw.kind;
  if (Array.isArray(raw.locations) && raw.locations.length > 0) {
    const first = raw.locations[0] as Record<string, unknown> | undefined;
    if (first && typeof first.path === "string") out.path = first.path;
  }
  return out;
}

function extractToolOutputText(ev: AcpSessionUpdateEvent): string {
  const raw = ev.raw;
  if (raw?.rawOutput !== undefined) {
    if (typeof raw.rawOutput === "string") return raw.rawOutput;
    try {
      return JSON.stringify(raw.rawOutput, null, 2);
    } catch {
      return String(raw.rawOutput);
    }
  }
  return ev.text || "";
}

/**
 * Executes an external ACP engine (e.g. Antigravity `agy acp`) turn using DanCoder's
 * native AgentEventBus & SessionStore lifecycle:
 * - Clean user bubble with optional multimodal images (zero `/acp run ...` leak)
 * - Real-time `thinking_delta`, `tool_start`/`tool_end`, `text_delta`, & `ask_approval`
 * - Activity-resetting idle timeout & Stop/Abort via ACP `session/cancel`
 * - Full persistence of user message, tool calls/results, thinking, and assistant text in `session.jsonl`
 */
export async function executeAcpChatTurn(
  host: AcpChatTurnHost,
  rawUserText: string,
  engine: AcpChatEngineRequest,
  images?: ImageAttachment[],
  options?: { skipAppendUserMessage?: boolean },
): Promise<void> {
  const userText = rawUserText.trim();
  const hasImages = Boolean(images && images.length > 0);
  if (!userText && !hasImages) return;

  const effectiveUserText = userText || "Describe the attached image(s).";
  const turnId = `acp_${crypto.randomBytes(4).toString("hex")}`;
  const sid = host.session.sessionId;
  const ac = host.beginTurnLifecycle();
  const emptyUsage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

  let accText = "";
  let accThoughts = "";
  let stepCount = 1;
  const activeTools = new Map<string, RecordedAcpTool>();

  const emitStatus = (state: "idle" | "thinking" | "tool_running" | "waiting_approval") => {
    host.eventBus.emit({
      type: "status_update",
      state,
      step: stepCount,
      queueLength: 0,
      usage: host.getCumulativeUsage(),
      contextTokens: host.getEstimatedContextTokens(),
      maxContextTokens: host.config.maxContextTokens,
    });
  };

  const closeOpenTools = (isError: boolean, summarySuffix?: string) => {
    for (const [callId, rec] of activeTools.entries()) {
      if (rec.finished) continue;
      rec.finished = true;
      rec.isError = isError;
      rec.durationMs = Math.max(1, Date.now() - rec.startedAt);
      if (!rec.output) rec.output = summarySuffix || (isError ? "已中断" : "已完成");
      host.eventBus.emit({
        type: "tool_end",
        callId,
        toolName: rec.toolName,
        isError,
        summary: summarySuffix || (isError ? "已中断" : "已完成"),
        durationMs: rec.durationMs,
      });
    }
  };

  const persistRecordedTurn = async (finalText: string, finalThoughts: string): Promise<void> => {
    const tools = [...activeTools.values()];
    if (tools.length > 0) {
      const toolCalls: ToolCall[] = tools.map((t) => ({ id: t.callId, name: t.toolName, arguments: t.args }));
      await host.session.appendMessageAsync({
        role: "assistant",
        content: "",
        ...(finalThoughts ? { thinking: finalThoughts } : {}),
        toolCalls,
        timestamp: Date.now(),
      });
      await host.session.appendToolResultsAsync(
        tools.map((t) => ({
          role: "tool" as const,
          toolCallId: t.callId,
          toolName: t.toolName,
          content: t.output || (t.isError ? "执行失败" : "已完成"),
          isError: t.isError,
          durationMs: t.durationMs,
          timestamp: Date.now(),
        })),
      );
      if (finalText) {
        await host.session.appendMessageAsync({ role: "assistant", content: finalText, timestamp: Date.now() });
      }
      return;
    }
    if (finalText || finalThoughts) {
      await host.session.appendMessageAsync({
        role: "assistant",
        content: finalText,
        ...(finalThoughts ? { thinking: finalThoughts } : {}),
        timestamp: Date.now(),
      });
    }
  };

  try {
    if (!options?.skipAppendUserMessage) {
      await host.session.appendMessageAsync({
        role: "user",
        content: effectiveUserText,
        ...(hasImages ? { images } : {}),
        timestamp: Date.now(),
      });
    }
    try {
      fs.mkdirSync(host.session.sessionDir, { recursive: true });
      fs.writeFileSync(path.join(host.session.sessionDir, "engine.txt"), `${engine.agentId}\n`, "utf8");
      setCachedSessionEngineTag(path.dirname(host.session.sessionDir), host.session.sessionId, engine.agentId);
    } catch {
      /* non-fatal */
    }
    host.eventBus.emit({ type: "turn_start", turnId, userText: effectiveUserText });
    emitStatus("thinking");

    const onUpdate = (ev: AcpSessionUpdateEvent) => {
      if (ev.kind === "agent_thought_chunk" && ev.text) {
        accThoughts += ev.text;
        host.eventBus.emit({ type: "thinking_delta", delta: ev.text });
        return;
      }
      if (ev.kind === "agent_message_chunk" && ev.text) {
        accText += ev.text;
        host.eventBus.emit({ type: "text_delta", delta: ev.text });
        return;
      }
      if (ev.kind === "tool_call" || ev.kind === "tool_call_update") {
        const raw = ev.raw ?? {};
        const callId = String(raw.toolCallId ?? ev.toolName ?? `acp_tool_${activeTools.size + 1}`);
        const toolName = String(raw.title ?? ev.toolName ?? raw.kind ?? "tool").trim() || "tool";
        const status = (ev.status ?? String(raw.status ?? "")).toLowerCase();

        if (!activeTools.has(callId)) {
          stepCount += 1;
          const args = extractToolArgs(raw);
          activeTools.set(callId, {
            callId,
            toolName,
            args,
            startedAt: Date.now(),
            finished: false,
            isError: false,
            output: "",
            durationMs: 0,
          });
          host.eventBus.emit({ type: "tool_start", callId, toolName, args });
          emitStatus("tool_running");
        }

        const isDoneStatus =
          status === "completed" || status === "done" || status === "failed" || status === "error" || status === "cancelled";
        if (isDoneStatus) {
          const rec = activeTools.get(callId)!;
          if (!rec.finished) {
            rec.finished = true;
            rec.isError = status === "failed" || status === "error" || status === "cancelled";
            rec.durationMs = Math.max(1, Date.now() - rec.startedAt);
            const outText = extractToolOutputText(ev);
            rec.output = outText || (rec.isError ? "执行失败" : "已完成");
            host.eventBus.emit({
              type: "tool_end",
              callId,
              toolName: rec.toolName,
              isError: rec.isError,
              summary: outText ? outText.replace(/\s+/g, " ").slice(0, 140) : rec.isError ? "执行失败" : "已完成",
              output: outText || undefined,
              durationMs: rec.durationMs,
            });
            emitStatus("thinking");
          }
        }
      }
    };

    const res = await host.acpHarness.runAgent(engine.agentId, effectiveUserText, {
      model: engine.model,
      effort: engine.effort ?? (engine.agentId === "antigravity" ? host.config.reasoningEffort : undefined),
      permissionMode: engine.permissionMode ?? host.config.permissionMode,
      reuseSession: true,
      sessionKey: sid,
      images: hasImages ? images : undefined,
      idleTimeoutMs: host.config.streamIdleTimeoutMs ?? 180_000,
      mcpServers: host.config.mcpServers,
      abortSignal: ac.signal,
      onUpdate,
      onPermissionRequest: (req) =>
        evaluateAcpPermissionViaEventBus(req, {
          agentId: engine.agentId,
          permissionMode: host.config.permissionMode,
          eventBus: host.eventBus,
          sessionAllowList: getSessionAllowList(sid),
          abortSignal: ac.signal,
          onWaitingChange: (waiting) => emitStatus(waiting ? "waiting_approval" : "tool_running"),
        }),
    });

    closeOpenTools(false);

    const finalText = accText.trim() || res.text.trim();
    const finalThoughts = accThoughts.trim() || res.thoughts.trim();
    if (!accText && finalText) {
      host.eventBus.emit({ type: "text_delta", delta: finalText });
    }

    await persistRecordedTurn(finalText, finalThoughts);

    const usage = res.usage ?? emptyUsage;
    const aborted = ac.signal.aborted || res.stopReason === "cancelled";
    host.eventBus.emit({ type: "turn_end", turnId, finalText, usage, aborted });
    host.onTurnFinished?.(sid, effectiveUserText);
  } catch (err) {
    const aborted = ac.signal.aborted;
    closeOpenTools(true);
    const errMsg = err instanceof Error ? err.message : String(err);
    await persistRecordedTurn(accText.trim(), accThoughts.trim()).catch(() => {});
    if (!aborted) {
      host.eventBus.emit({
        type: "error",
        message: `${engine.agentId} 执行失败: ${errMsg}`,
        recoverable: true,
      });
    }
    host.eventBus.emit({ type: "turn_end", turnId, finalText: accText.trim(), usage: emptyUsage, aborted: true });
  } finally {
    host.endTurnLifecycle();
    emitStatus("idle");
  }
}
