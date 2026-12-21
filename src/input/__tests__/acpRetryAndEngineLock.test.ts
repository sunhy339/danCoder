import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AgentEventBus } from "../../core/eventBus.js";
import { SessionStore } from "../../core/sessionStore.js";
import {
  executeAcpChatTurn,
  prepareAcpRetryPrompt,
  readPersistedSessionEngine,
  resolveAcpRetryEngine,
} from "../acpChatTurn.js";

function makeTempSessionsDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-acp-retry-"));
}

describe("ACP session engine lock & retry helpers", () => {
  it("reads persisted engine.txt and ignores dancoder or missing files", () => {
    const dir = makeTempSessionsDir();
    try {
      expect(readPersistedSessionEngine(dir)).toBeNull();

      fs.writeFileSync(path.join(dir, "engine.txt"), "dancoder\n", "utf8");
      expect(readPersistedSessionEngine(dir)).toBeNull();

      fs.writeFileSync(path.join(dir, "engine.txt"), "Antigravity \n", "utf8");
      expect(readPersistedSessionEngine(dir)).toBe("antigravity");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves ACP retry engine from explicit request or persisted engine.txt", () => {
    const dir = makeTempSessionsDir();
    try {
      expect(resolveAcpRetryEngine(dir, null, null)).toBeNull();

      fs.writeFileSync(path.join(dir, "engine.txt"), "antigravity\n", "utf8");
      expect(
        resolveAcpRetryEngine(dir, null, { agentId: "antigravity", model: "gemini-4-neon-high", effort: "high" }),
      ).toEqual({
        agentId: "antigravity",
        model: "gemini-4-neon-high",
        effort: "high",
        permissionMode: undefined,
      });

      expect(
        resolveAcpRetryEngine(dir, { agentId: "codex", model: "o4-mini" }, null),
      ).toEqual({ agentId: "codex", model: "o4-mini" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prepareAcpRetryPrompt strips trailing assistant/tool/notice records on regenerate and preserves user images", async () => {
    const dir = makeTempSessionsDir();
    try {
      const session = new SessionStore(dir, dir, "test-model");
      const img = { path: "shot.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" };
      await session.appendMessageAsync({ role: "user", content: "检查这张图", images: [img], timestamp: 1 });
      await session.appendMessageAsync({
        role: "assistant",
        content: "",
        toolCalls: [{ id: "tc1", name: "read_file", arguments: { path: "a.ts" } }],
        timestamp: 2,
      });
      await session.appendToolResultsAsync([
        { role: "tool", toolCallId: "tc1", toolName: "read_file", content: "ok", timestamp: 3 },
      ]);
      await session.appendMessageAsync({ role: "assistant", content: "旧回答", timestamp: 4 });
      await session.appendNoticeAsync("已停止", false);

      const regen = prepareAcpRetryPrompt(session, "regenerate");
      expect(regen).toEqual({ text: "检查这张图", images: [img] });
      expect(session.getActiveViewMessages().map((m) => m.role)).toEqual(["user"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prepareAcpRetryPrompt continues partial assistant output without dropping it", async () => {
    const dir = makeTempSessionsDir();
    try {
      const session = new SessionStore(dir, dir, "test-model");
      await session.appendMessageAsync({ role: "user", content: "实现模块", timestamp: 1 });
      await session.appendMessageAsync({ role: "assistant", content: "已完成第一步", timestamp: 2 });
      await session.appendNoticeAsync("超时中断", true);

      const cont = prepareAcpRetryPrompt(session, "continue");
      expect(cont).toEqual({ text: "请接着上面的进度继续完成。" });
      expect(session.getActiveViewMessages().map((m) => m.role)).toEqual(["user", "assistant"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("executeAcpChatTurn honors skipAppendUserMessage to prevent duplicate user bubbles on retry", async () => {
    const dir = makeTempSessionsDir();
    try {
      const session = new SessionStore(dir, dir, "test-model");
      await session.appendMessageAsync({ role: "user", content: "你好 Antigravity", timestamp: 1 });

      const eventBus = new AgentEventBus();
      const runAgent = vi.fn(async () => ({
        text: "这是重新生成的回答",
        thoughts: "",
        stopReason: "end_turn",
      }));

      await executeAcpChatTurn(
        {
          acpHarness: { runAgent } as unknown as Parameters<typeof executeAcpChatTurn>[0]["acpHarness"],
          config: { maxContextTokens: 100_000, permissionMode: "default" } as Parameters<
            typeof executeAcpChatTurn
          >[0]["config"],
          eventBus,
          session,
          getCumulativeUsage: () => ({ promptTokens: 0, completionTokens: 0, totalTokens: 0 }),
          getEstimatedContextTokens: () => 0,
          beginTurnLifecycle: () => new AbortController(),
          endTurnLifecycle: () => {},
        },
        "你好 Antigravity",
        { agentId: "antigravity", model: "gemini-4-neon-high", effort: "high" },
        undefined,
        { skipAppendUserMessage: true },
      );

      expect(runAgent).toHaveBeenCalledTimes(1);
      const msgs = session.getActiveViewMessages();
      expect(msgs.map((m) => ({ role: m.role, content: m.content }))).toEqual([
        { role: "user", content: "你好 Antigravity" },
        { role: "assistant", content: "这是重新生成的回答" },
      ]);
      expect(readPersistedSessionEngine(session.sessionDir)).toBe("antigravity");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
