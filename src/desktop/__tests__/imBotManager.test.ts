import crypto from "node:crypto";
import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import type { DanCoderConfig, LLMProvider, SandboxBackend, ToolDefinition } from "../../contracts/types.js";
import { runOnlineAssistantChat, selectSafeOnlineTools } from "../../input/onlineAssistantChat.js";
import {
  buildFeishuApprovalCard,
  buildFeishuHelpCard,
  buildFeishuProgressCard,
  buildFeishuReplyCardForCommand,
  buildFeishuWorkspacesCard,
} from "../feishuCardBuilder.js";
import {
  bufferOrStreamToImageAttachment,
  buildTelegramApprovalKeyboard,
  buildTelegramWorkspacesKeyboard,
  ImChatMemory,
  shouldHandleImGroupMessage,
} from "../imBotHelpers.js";
import {
  generateShortApprovalCode,
  ImBotManager,
  ImMessageBuffer,
  parseImApprovalReply,
} from "../imBotManager.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe("ImBotManager (Webhooks HMAC Signing, Approval Relay & Burst Debounce)", () => {
  it("verifies real HTTP Feishu, DingTalk (with HMAC-SHA256 signing), and WeCom webhook deliveries", async () => {
    const received: Array<{ url: string; body: Record<string, unknown> }> = [];
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => {
        raw += c;
      });
      req.on("end", () => {
        const body = JSON.parse(raw || "{}") as Record<string, unknown>;
        received.push({ url: req.url ?? "/", body });
        if ((req.url ?? "").startsWith("/feishu")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ code: 0, msg: "success" }));
        } else {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ errcode: 0, errmsg: "ok" }));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const port = (server.address() as { port: number }).port;

    const resolvedCalls: Array<{ callId: string; decision: "allow" | "deny" }> = [];
    const bot = new ImBotManager({
      getStatusText: () => "ok",
      interruptCurrent: () => {},
      startNewSession: () => "sess_new",
      runPromptAndGetReply: async (p) => `echo:${p}`,
      resolvePendingApproval: (callId, decision) => {
        resolvedCalls.push({ callId, decision });
        return true;
      },
    });
    cleanups.push(() => bot.dispose());

    // Set loopback webhook endpoints directly in memory without mutating user disk config
    const cfg = (bot as unknown as { config: Record<string, Record<string, unknown>> }).config;
    cfg.feishu = { enabled: true, webhookUrl: `http://127.0.0.1:${port}/feishu`, secret: "fs_sec_123" };
    cfg.dingtalk = { enabled: true, webhookUrl: `http://127.0.0.1:${port}/dingtalk`, secret: "dt_sec_456" };
    cfg.wecom = { enabled: true, webhookUrl: `http://127.0.0.1:${port}/wecom` };

    const r1 = await bot.sendFeishu("构建完成", "全部通过");
    expect(r1.ok).toBe(true);
    const fsReq = received[0]!;
    const expectedFsSign = crypto
      .createHmac("sha256", `${fsReq.body.timestamp}\nfs_sec_123`)
      .update("")
      .digest("base64");
    expect(fsReq.body.sign).toBe(expectedFsSign);

    const r2 = await bot.sendDingTalk("构建完成", "全部通过");
    expect(r2.ok).toBe(true);
    const dtUrl = new URL(`http://127.0.0.1:${port}${received[1]!.url}`);
    const dtTs = dtUrl.searchParams.get("timestamp")!;
    const expectedDtSign = crypto
      .createHmac("sha256", "dt_sec_456")
      .update(`${dtTs}\ndt_sec_456`)
      .digest("base64");
    expect(dtUrl.searchParams.get("sign")).toBe(expectedDtSign);

    const r3 = await bot.sendWeCom("构建完成", "全部通过");
    expect(r3.ok).toBe(true);
    expect(received[2]!.body.msgtype).toBe("markdown");

    // Approval relay short-code parsing & race claim
    const code = bot.relayApprovalRequest({ callId: "call_99", toolName: "run_shell", summary: "npm test" });
    expect(code).toMatch(/^[a-km-z]{5}$/);
    expect(parseImApprovalReply("hello world")).toBeNull();
    expect(parseImApprovalReply(`允许 ${code}`)).toEqual({ behavior: "allow", code });

    const claimed = bot.tryHandleApprovalReply(`yes ${code}`, "feishu");
    expect(claimed.matched).toBe(true);
    expect(resolvedCalls).toEqual([{ callId: "call_99", decision: "allow" }]);

    // Second claim must notice it's already consumed
    const duplicate = bot.tryHandleApprovalReply(`no ${code}`, "telegram");
    expect(duplicate.matched).toBe(true);
    if (duplicate.matched) expect(duplicate.reply).toContain("不存在或已被其他终端处理");
  });

  it("coalesces rapid burst IM messages within debounce window", async () => {
    const buf = new ImMessageBuffer(40);
    cleanups.push(() => buf.clear());
    const merged: string[] = [];
    buf.push("chat1", "第一句", (m) => merged.push(m));
    buf.push("chat1", "第二句", (m) => merged.push(m));
    await new Promise((r) => setTimeout(r, 90));
    expect(merged).toEqual(["第一句\n第二句"]);
    expect(generateShortApprovalCode("seed_a")).toBe(generateShortApprovalCode("seed_a"));
  });

  it("handles unified /help, /ws, /ws <target>, and /agent commands consistently across IM channels", async () => {
    let activeProject = "QuickClipV2";
    const replies: string[] = [];
    const bot = new ImBotManager({
      getStatusText: () => `当前项目: ${activeProject}`,
      listWorkspacesText: () => `可用项目列表：\n1. QuickClipV2${activeProject === "QuickClipV2" ? " (当前)" : ""}\n2. DanCoder`,
      switchWorkspace: (target) => {
        activeProject = target === "2" ? "DanCoder" : target;
        return `已切换当前项目至「${activeProject}」`;
      },
      interruptCurrent: () => {},
      startNewSession: () => "sess_2",
      runPromptAndGetReply: async (p) => `chat:${p}`,
      runAgentSessionPrompt: async (p) => `agent(${activeProject}):${p}`,
    });
    cleanups.push(() => bot.dispose());

    const pushReply = async (msg: string) => { replies.push(msg); };
    expect(await bot.handleCommonImCommand("/help", "feishu", pushReply)).toBe(true);
    expect(replies[0]).toContain("/ws");
    expect(replies[0]).toContain("/agent");

    expect(await bot.handleCommonImCommand("/ws", "telegram", pushReply)).toBe(true);
    expect(replies[1]).toContain("QuickClipV2 (当前)");

    expect(await bot.handleCommonImCommand("/ws 2", "feishu", pushReply)).toBe(true);
    expect(replies[2]).toContain("DanCoder");

    expect(await bot.handleCommonImCommand("/agent 检查构建", "telegram", pushReply)).toBe(true);
    expect(replies[3]).toBe("agent(DanCoder):检查构建");

    expect(await bot.handleCommonImCommand("普通聊天消息", "feishu", pushReply)).toBe(false);

    // Verify Feishu interactive card builders
    const helpCard = buildFeishuHelpCard();
    expect(helpCard.header.template).toBe("indigo");
    expect(helpCard.elements[0]?.tag).toBe("markdown");
    const statusCard = buildFeishuReplyCardForCommand("/status", "当前项目: QuickClipV2\n当前模型: gpt-6-luna");
    expect(statusCard.header.template).toBe("green");
    const approvalCard = buildFeishuApprovalCard({ toolName: "run_shell", summary: "npm test", code: "abcde" });
    expect(approvalCard.header.template).toBe("orange");
    expect(JSON.stringify(approvalCard)).toContain("yes abcde");
    expect(JSON.stringify(approvalCard)).toContain('"kind":"approval"');

    const progressCard = buildFeishuProgressCard({ stage: "正在执行工具：run_shell", elapsedSec: 4, isAgent: true });
    expect(progressCard.header.title.content).toContain("正在执行任务");
    expect(JSON.stringify(progressCard)).toContain("run_shell");

    const wsCard = buildFeishuWorkspacesCard("", [{ name: "QuickClipV2", active: true }, { name: "DanCoder", active: false }]);
    expect(JSON.stringify(wsCard)).toContain('"kind":"switch_ws"');

    // Per-chat rolling memory
    const mem = new ImChatMemory(4);
    mem.recordTurn("feishu:c1", "q1", "a1");
    mem.recordTurn("feishu:c1", "q2", "a2");
    mem.recordTurn("feishu:c1", "q3", "a3");
    expect(mem.getHistory("feishu:c1").map((m) => m.content)).toEqual(["q2", "a2", "q3", "a3"]);
    mem.clear("feishu:c1");
    expect(mem.getHistory("feishu:c1")).toEqual([]);

    // Group chat noise filter
    expect(shouldHandleImGroupMessage({ isGroup: false, text: "随便聊聊", mentionedBot: false })).toBe(true);
    expect(shouldHandleImGroupMessage({ isGroup: true, text: "同事们中午吃啥", mentionedBot: false })).toBe(false);
    expect(shouldHandleImGroupMessage({ isGroup: true, text: "帮我看看这个报错", mentionedBot: true })).toBe(true);
    expect(shouldHandleImGroupMessage({ isGroup: true, text: "/status", mentionedBot: false })).toBe(true);
    expect(shouldHandleImGroupMessage({ isGroup: true, text: "yes abcde", mentionedBot: false })).toBe(true);

    // Telegram keyboards & image attachment decoding
    expect(buildTelegramApprovalKeyboard("abcde").inline_keyboard[0]?.[0]?.callback_data).toBe("approval:allow:abcde");
    expect(buildTelegramWorkspacesKeyboard([{ name: "QuickClipV2", active: true }]).inline_keyboard[0]?.[0]?.callback_data).toBe("ws:1");
    const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const img = await bufferOrStreamToImageAttachment(pngBuf, "shot.png");
    expect(img?.mimeType).toBe("image/png");
    expect(img?.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("allows only safe online tools (web_search/web_fetch/MCP) in IM general mode and executes live tool progress", async () => {
    const mkTool = (name: string, readOnly = true, output = "ok"): ToolDefinition<any> => ({
      name,
      description: name,
      readOnly,
      riskLevel: readOnly ? "safe" : "moderate",
      schema: { safeParse: (v: unknown) => ({ success: true, data: v }) } as any,
      jsonSchema: { type: "object", properties: {} },
      execute: async () => ({ output, isError: false }),
    });
    const allTools = [
      mkTool("read_file", true),
      mkTool("edit_file", false),
      mkTool("run_shell", false),
      mkTool("desktop_click", false),
      mkTool("web_search", true, "Found: React 19 released"),
      mkTool("web_fetch", true),
      mkTool("mcp__conn_context7__query-docs", true, "useActionState docs"),
    ];
    const safe = selectSafeOnlineTools(allTools).map((t) => t.name);
    expect(safe).toEqual(["web_search", "web_fetch", "mcp__conn_context7__query-docs"]);

    let turn = 0;
    const provider: LLMProvider = {
      name: "mock-online",
      async *stream() {
        turn++;
        if (turn === 1) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "tc1",
            name: "web_search",
            argumentsDelta: JSON.stringify({ query: "React 19" }),
          };
          yield { type: "tool_call_done", index: 0 };
          yield { type: "done", finishReason: "tool_calls" };
        } else {
          yield { type: "text_delta", delta: "React 19 已发布。" };
          yield { type: "done", finishReason: "stop" };
        }
      },
    };
    const stages: string[] = [];
    const reply = await runOnlineAssistantChat({
      config: { model: "test-model" } as DanCoderConfig,
      provider,
      sandbox: { mode: "local", exec: async () => ({ stdout: "", stderr: "", exitCode: 0, timedOut: false }) } as SandboxBackend,
      allTools,
      messages: [{ role: "user", content: "查一下 React 19" }],
      systemPrompt: "general assistant",
      onProgress: (s) => stages.push(s),
    });
    expect(stages).toContain("正在联网搜索资料...");
    expect(reply).toBe("React 19 已发布。");
  });
});
