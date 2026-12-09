import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { LLMProvider, LLMRequestPayload, StreamChunk } from "../../contracts/types.js";
import { SessionStore } from "../../core/sessionStore.js";
import { generateSessionTitle, sanitizeGeneratedTitle } from "../sessionTitleGenerator.js";

describe("Dynamic session auto-titling", () => {
  it("sanitizes LLM title outputs (strips think tags, quotes, prefixes, and trailing punctuation)", () => {
    expect(sanitizeGeneratedTitle("<think>thinking...</think>标题：《修复登录接口超时》。")).toBe("修复登录接口超时");
    expect(sanitizeGeneratedTitle('  "Refactor OAuth PKCE flow!"  ')).toBe("Refactor OAuth PKCE flow");
    expect(sanitizeGeneratedTitle("a")).toBeNull();
    expect(sanitizeGeneratedTitle("   ")).toBeNull();
  });

  it("generates a concise title via side-channel LLM call without mutating conversation", async () => {
    let capturedPayload: LLMRequestPayload | null = null;
    const provider: LLMProvider = {
      name: "mock",
      async *stream(req: LLMRequestPayload): AsyncIterable<StreamChunk> {
        capturedPayload = req;
        yield { type: "text_delta", delta: "《重构连接器与OAuth授权》。" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const title = await generateSessionTitle({
      provider,
      model: "fast-mini",
      currentTitle: "你好",
      messages: [
        { role: "user", content: "你好<system-reminder>hidden</system-reminder>" },
        { role: "assistant", content: "你好，有什么可以帮你的？" },
        { role: "user", content: "帮我把连接器升级成支持 OAuth 2.0 PKCE 授权" },
        { role: "assistant", content: "好的，我来实现 ConnectorService 和 PKCE 流程。" },
      ],
    });

    expect(title).toBe("重构连接器与OAuth授权");
    expect(capturedPayload).not.toBeNull();
    expect(capturedPayload!.model).toBe("fast-mini");
    expect(capturedPayload!.messages[0]!.content).not.toContain("<system-reminder>");
  });

  it("respects title precedence (manual title.txt > auto-title.txt > first-message preview) and refreshes summary cache", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-autotitle-"));
    const sessionsDir = path.join(root, "sessions");
    const store = new SessionStore(sessionsDir, root, "test-model", "s_title_1");
    store.appendMessage({ role: "user", content: "你好" });
    store.appendMessage({ role: "assistant", content: "你好！" });

    // 1. Initial fallback is first user message
    expect(SessionStore.listSessions(sessionsDir)[0]!.preview).toBe("你好");

    // 2. Auto-title updates preview immediately (cache invalidated)
    expect(SessionStore.setAutoTitle(sessionsDir, "s_title_1", "排查登录超时问题")).toBe(true);
    expect(SessionStore.listSessions(sessionsDir)[0]!.preview).toBe("排查登录超时问题");

    // 3. Subsequent topic shift updates auto-title again
    expect(SessionStore.setAutoTitle(sessionsDir, "s_title_1", "实现 OAuth 2.0 登录")).toBe(true);
    expect(SessionStore.listSessions(sessionsDir)[0]!.preview).toBe("实现 OAuth 2.0 登录");

    // 4. Manual rename locks title permanently — setAutoTitle must refuse to overwrite
    expect(SessionStore.renameSession(sessionsDir, "s_title_1", "我的自定义标题")).toBe(true);
    expect(SessionStore.hasManualTitle(sessionsDir, "s_title_1")).toBe(true);
    expect(SessionStore.listSessions(sessionsDir)[0]!.preview).toBe("我的自定义标题");

    expect(SessionStore.setAutoTitle(sessionsDir, "s_title_1", "不应该覆盖")).toBe(false);
    expect(SessionStore.listSessions(sessionsDir)[0]!.preview).toBe("我的自定义标题");
  });
});
