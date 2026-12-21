import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LLMProvider, StreamChunk } from "../../contracts/types.js";
import { loadConfig } from "../../input/configLoader.js";
import { AgentController } from "../../input/agentController.js";
import { startDesktopBridgeServer, type DesktopBridgeHandle } from "../bridgeServer.js";

function openSseCollector(url: string) {
  const events: Array<Record<string, unknown>> = [];
  let req: http.ClientRequest | null = null;
  let closed = false;
  let buffer = "";

  const ready = new Promise<void>((resolve, reject) => {
    req = http.get(url, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`SSE HTTP ${res.statusCode}`));
        return;
      }
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buffer += chunk;
        let idx: number;
        while ((idx = buffer.indexOf("\n\n")) !== -1) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          for (const line of frame.split(/\r?\n/)) {
            if (!line.startsWith("data:")) continue;
            const raw = line.slice(5).trim();
            if (!raw) continue;
            try {
              const parsed = JSON.parse(raw) as Record<string, unknown>;
              events.push(parsed);
              if (parsed.type === "sync_state") resolve();
            } catch {
              // ignore non-JSON SSE frame
            }
          }
        }
      });
    });
    req.on("error", (err) => {
      if (!closed) reject(err);
    });
  });

  const waitFor = (
    predicate: (ev: Record<string, unknown>) => boolean,
    fromIndex = 0,
    timeoutMs = 5000,
  ): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const deadline = Date.now() + timeoutMs;
      const tick = () => {
        for (let i = fromIndex; i < events.length; i++) {
          if (predicate(events[i]!)) {
            resolve(events[i]!);
            return;
          }
        }
        if (Date.now() > deadline) {
          reject(new Error(`Timed out waiting for SSE event (seen: ${events.map((e) => e.type).join(",")})`));
          return;
        }
        setTimeout(tick, 15);
      };
      tick();
    });

  return {
    events,
    ready,
    waitFor,
    close: () => {
      closed = true;
      req?.destroy();
    },
  };
}

describe("Desktop Bridge end-to-end smoke (HTTP + SSE + Multimodal + Retry + ACP engine lock)", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it("streams DanCoder multimodal turn, supports light state snapshots, retries in-place, and locks ACP sessions end-to-end", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dc-bridge-e2e-"));
    const wsDir = path.join(tmpRoot, "repo");
    const sessionsDir = path.join(tmpRoot, "sessions");
    const workspacesFile = path.join(tmpRoot, "workspaces.json");
    fs.mkdirSync(wsDir, { recursive: true });
    fs.mkdirSync(sessionsDir, { recursive: true });

    let llmCalls = 0;
    const seenImageMimes: string[] = [];
    const mockProvider: LLMProvider = {
      name: "e2e-mock",
      async *stream(params): AsyncGenerator<StreamChunk> {
        llmCalls += 1;
        for (const m of params.messages) {
          if (m.role === "user" && Array.isArray(m.images)) {
            for (const img of m.images) seenImageMimes.push(img.mimeType);
          }
        }
        const reply = llmCalls === 1 ? "初版多模态分析完成" : "重新生成的分析结果";
        yield { type: "text_delta", delta: reply };
        yield {
          type: "usage",
          usage: { promptTokens: 40, completionTokens: 12, totalTokens: 52 },
        };
        yield { type: "done", finishReason: "stop" };
      },
      async listModels() {
        return ["e2e-mock-model"];
      },
    };

    const cfg = loadConfig({
      workspaceRoot: wsDir,
      sessionsDir,
      model: "e2e-mock-model",
      apiKey: "test-key",
    });
    const controller = new AgentController(cfg, {
      provider: mockProvider,
      skipExternalMcp: true,
    });
    controller.setInteractiveSuggestionsEnabled(false);

    let bridge: DesktopBridgeHandle | null = null;
    const sse = { close: () => {} };
    cleanups.push(async () => {
      sse.close();
      if (bridge) await bridge.close();
      controller.dispose();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    });

    bridge = await startDesktopBridgeServer(controller, {
      host: "127.0.0.1",
      port: 0,
      workspacesFilePath: workspacesFile,
    });

    const collector = openSseCollector(`${bridge.url}/api/events?checkpoints=1`);
    sse.close = collector.close;
    await collector.ready;

    // 1. Full vs light state snapshot contract
    const fullState = (await (await fetch(`${bridge.url}/api/state`)).json()) as Record<string, unknown>;
    expect(Array.isArray(fullState.timeline)).toBe(true);
    expect(Array.isArray(fullState.recentMessages)).toBe(true);

    const lightState = (await (await fetch(`${bridge.url}/api/state?light=1`)).json()) as Record<string, unknown>;
    expect(lightState.timeline).toBeUndefined();
    expect(lightState.recentMessages).toBeUndefined();
    expect(lightState.sessionId).toBe(fullState.sessionId);

    // 2. DanCoder native multimodal chat turn over HTTP + SSE
    const beforeChatIdx = collector.events.length;
    const chatRes = await fetch(`${bridge.url}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "请帮我分析这张截图",
        images: [{ path: "shot.png", mimeType: "image/png", dataUrl: "data:image/png;base64,iVBORw0KGgo=" }],
      }),
    });
    expect(chatRes.status).toBe(200);
    await collector.waitFor((e) => e.type === "turn_end", beforeChatIdx);
    await collector.waitFor((e) => e.type === "agent_status" && e.state === "idle", beforeChatIdx);

    expect(seenImageMimes).toContain("image/png");
    const afterChatState = (await (await fetch(`${bridge.url}/api/state`)).json()) as {
      recentMessages: Array<{ role: string; content: string }>;
    };
    expect(afterChatState.recentMessages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(afterChatState.recentMessages[1]?.content).toContain("初版多模态分析完成");

    // 3. In-place regenerate retry without duplicating user message
    const beforeRetryIdx = collector.events.length;
    const retryRes = await fetch(`${bridge.url}/api/retry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "regenerate" }),
    });
    expect(retryRes.status).toBe(200);
    await collector.waitFor((e) => e.type === "turn_end", beforeRetryIdx);
    await collector.waitFor((e) => e.type === "agent_status" && e.state === "idle", beforeRetryIdx);

    const afterRetryState = (await (await fetch(`${bridge.url}/api/state`)).json()) as {
      recentMessages: Array<{ role: string; content: string }>;
    };
    expect(afterRetryState.recentMessages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(afterRetryState.recentMessages[1]?.content).toContain("重新生成的分析结果");

    // 4. Start a fresh session and run an Antigravity ACP turn + verify server-side engine lock & ACP retry
    const clearRes = await fetch(`${bridge.url}/api/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: "/clear" }),
    });
    expect(clearRes.status).toBe(200);

    const acpPrompts: string[] = [];
    const runAgentSpy = vi.spyOn(controller.acpHarness, "runAgent").mockImplementation(async (_id, prompt, opts) => {
      acpPrompts.push(prompt);
      opts?.onUpdate?.({ sessionId: "acp_sess_1", kind: "agent_thought_chunk", text: "正在分析仓库...", raw: {} });
      opts?.onUpdate?.({
        sessionId: "acp_sess_1",
        kind: "tool_call",
        toolName: "read_file",
        status: "in_progress",
        raw: { toolCallId: `acp_tc_${acpPrompts.length}`, title: "read_file", rawInput: { path: "README.md" } },
      });
      opts?.onUpdate?.({
        sessionId: "acp_sess_1",
        kind: "tool_call_update",
        toolName: "read_file",
        status: "completed",
        text: "README content",
        raw: { toolCallId: `acp_tc_${acpPrompts.length}`, title: "read_file", rawOutput: "README content" },
      });
      const text = `Antigravity 第 ${acpPrompts.length} 次回复`;
      opts?.onUpdate?.({ sessionId: "acp_sess_1", kind: "agent_message_chunk", text, raw: {} });
      return {
        agentId: "antigravity",
        sessionId: "acp_sess_1",
        stopReason: "end_turn",
        text,
        thoughts: "正在分析仓库...",
        toolEvents: [],
        eventsCount: 4,
        durationMs: 12,
      };
    });

    const beforeAcpIdx = collector.events.length;
    const acpRes = await fetch(`${bridge.url}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "你好 Antigravity",
        acpEngine: { agentId: "antigravity", model: "gemini-4-neon-high", effort: "high" },
      }),
    });
    expect(acpRes.status).toBe(200);
    await collector.waitFor((e) => e.type === "turn_end", beforeAcpIdx);
    await collector.waitFor((e) => e.type === "agent_status" && e.state === "idle", beforeAcpIdx);

    const acpSlice = collector.events.slice(beforeAcpIdx);
    expect(acpSlice.some((e) => e.type === "thinking_delta")).toBe(true);
    expect(acpSlice.some((e) => e.type === "tool_start")).toBe(true);
    expect(acpSlice.some((e) => e.type === "tool_end")).toBe(true);
    expect(acpSlice.some((e) => e.type === "text_delta")).toBe(true);

    // Follow-up WITHOUT acpEngine must stay locked to Antigravity (never fall back to DanCoder)
    const beforeLockedIdx = collector.events.length;
    const lockedRes = await fetch(`${bridge.url}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "继续优化" }),
    });
    expect(lockedRes.status).toBe(200);
    await collector.waitFor((e) => e.type === "turn_end", beforeLockedIdx);
    await collector.waitFor((e) => e.type === "agent_status" && e.state === "idle", beforeLockedIdx);
    expect(acpPrompts).toEqual(["你好 Antigravity", "继续优化"]);

    // Regenerate on the ACP session must replay via Antigravity without duplicating the user turn
    const beforeAcpRetryIdx = collector.events.length;
    const acpRetryRes = await fetch(`${bridge.url}/api/retry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "regenerate" }),
    });
    expect(acpRetryRes.status).toBe(200);
    await collector.waitFor((e) => e.type === "turn_end", beforeAcpRetryIdx);
    await collector.waitFor((e) => e.type === "agent_status" && e.state === "idle", beforeAcpRetryIdx);
    expect(runAgentSpy).toHaveBeenCalledTimes(3);
    expect(acpPrompts).toEqual(["你好 Antigravity", "继续优化", "继续优化"]);

    const finalAcpState = (await (await fetch(`${bridge.url}/api/state`)).json()) as {
      sessionId: string;
      sessions: Array<{ sessionId: string; engine?: string }>;
      recentMessages: Array<{ role: string; content: string }>;
    };
    const curMeta = finalAcpState.sessions.find((s) => s.sessionId === finalAcpState.sessionId);
    expect(curMeta?.engine).toBe("antigravity");
    expect(finalAcpState.recentMessages.filter((m) => m.role === "user").map((m) => m.content)).toEqual([
      "你好 Antigravity",
      "继续优化",
    ]);
  });
});
