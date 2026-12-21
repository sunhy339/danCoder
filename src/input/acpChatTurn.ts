import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DanCoderConfig, TokenUsage } from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import type { SessionStore } from "../core/sessionStore.js";
import type { AcpHarnessManager } from "../extensions/acpHarnessManager.js";
import type { AcpSessionUpdateEvent } from "../extensions/acpProtocol.js";

export interface AcpChatEngineRequest {
  agentId: string;
  model?: string;
  effort?: string;
  permissionMode?: string;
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
 * exact native AgentEventBus & SessionStore lifecycle:
 * - Clean user bubble (no `/acp run ...` command leak)
 * - Real-time `thinking_delta`, `tool_start`/`tool_end`, `text_delta` streaming
 * - Full Stop/Abort support via AbortSignal -> ACP `session/cancel`
 * - Persisted `user` + `assistant` messages in `session.jsonl`
 */
export async function executeAcpChatTurn(
  host: AcpChatTurnHost,
  rawUserText: string,
  engine: AcpChatEngineRequest,
): Promise<void> {
  const userText = rawUserText.trim();
  if (!userText) return;

  const turnId = `acp_${crypto.randomBytes(4).toString("hex")}`;
  const sid = host.session.sessionId;
  const ac = host.beginTurnLifecycle();
  const emptyUsage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

  let accText = "";
  let accThoughts = "";
  let stepCount = 1;
  const activeTools = new Map<string, { toolName: string; startedAt: number; finished: boolean }>();

  const emitStatus = (state: "idle" | "thinking" | "tool_running") => {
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
      host.eventBus.emit({
        type: "tool_end",
        callId,
        toolName: rec.toolName,
        isError,
        summary: summarySuffix || (isError ? "已中断" : "已完成"),
        durationMs: Math.max(1, Date.now() - rec.startedAt),
      });
    }
  };

  try {
    await host.session.appendMessageAsync({
      role: "user",
      content: userText,
      timestamp: Date.now(),
    });
    try { fs.mkdirSync(host.session.sessionDir, { recursive: true }); fs.writeFileSync(path.join(host.session.sessionDir, "engine.txt"), `${engine.agentId}\n`, "utf8"); } catch { /* non-fatal */ }
    host.eventBus.emit({ type: "turn_start", turnId, userText });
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
          activeTools.set(callId, { toolName, startedAt: Date.now(), finished: false });
          host.eventBus.emit({
            type: "tool_start",
            callId,
            toolName,
            args: extractToolArgs(raw),
          });
          emitStatus("tool_running");
        }

        const isDoneStatus =
          status === "completed" || status === "done" || status === "failed" || status === "error" || status === "cancelled";
        if (isDoneStatus) {
          const rec = activeTools.get(callId)!;
          if (!rec.finished) {
            rec.finished = true;
            const isError = status === "failed" || status === "error" || status === "cancelled";
            const outText = extractToolOutputText(ev);
            host.eventBus.emit({
              type: "tool_end",
              callId,
              toolName: rec.toolName,
              isError,
              summary: outText ? outText.replace(/\s+/g, " ").slice(0, 140) : isError ? "执行失败" : "已完成",
              output: outText || undefined,
              durationMs: Math.max(1, Date.now() - rec.startedAt),
            });
            emitStatus("thinking");
          }
        }
      }
    };

    const res = await host.acpHarness.runAgent(engine.agentId, userText, {
      model: engine.model,
      effort: engine.effort ?? (engine.agentId === "antigravity" ? host.config.reasoningEffort : undefined),
      permissionMode: engine.permissionMode ?? host.config.permissionMode,
      reuseSession: true,
      sessionKey: sid,
      abortSignal: ac.signal,
      onUpdate,
    });

    closeOpenTools(false);

    const finalText = accText.trim() || res.text.trim();
    const finalThoughts = accThoughts.trim() || res.thoughts.trim();
    if (!accText && finalText) {
      host.eventBus.emit({ type: "text_delta", delta: finalText });
    }

    if (finalText || finalThoughts) {
      await host.session.appendMessageAsync({
        role: "assistant",
        content: finalText,
        ...(finalThoughts ? { thinking: finalThoughts } : {}),
        timestamp: Date.now(),
      });
    }

    const usage = res.usage ?? emptyUsage;
    const aborted = ac.signal.aborted || res.stopReason === "cancelled";
    host.eventBus.emit({ type: "turn_end", turnId, finalText, usage, aborted });
    host.onTurnFinished?.(sid, userText);
  } catch (err) {
    const aborted = ac.signal.aborted;
    closeOpenTools(true);
    const errMsg = err instanceof Error ? err.message : String(err);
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
