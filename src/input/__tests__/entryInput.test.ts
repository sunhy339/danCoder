import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentEvent, DanCoderConfig, LLMProvider, StreamChunk } from "../../contracts/types.js";
import { expandFileMentions } from "../mentionExpander.js";
import { loadConfig } from "../configLoader.js";
import { AgentController } from "../agentController.js";
import { SessionStore } from "../../core/sessionStore.js";

function makeConfig(dir: string): DanCoderConfig {
  return {
    workspaceRoot: dir,
    apiKey: "test",
    baseUrl: "http://localhost",
    model: "test-model",
    reasoningEffort: "medium",
    permissionMode: "default",
    sandboxMode: "local",
    dockerImage: "node:22-alpine",
    maxContextTokens: 64000,
    compactThresholdRatio: 0.8,
    maxStepsPerTurn: 10,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 20480,
    toolTimeoutMs: 10000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [{ name: "deepseek", baseUrl: "https://api.deepseek.com/v1", defaultModel: "deepseek-chat" }],
    sessionsDir: path.join(dir, ".dancoder", "sessions"),
  };
}

class SimpleMockProvider implements LLMProvider {
  readonly name = "mock";
  async *stream(): AsyncIterable<StreamChunk> {
    yield { type: "text_delta", delta: "Mock response OK" };
    yield { type: "done", finishReason: "stop" };
  }
}

describe("entry_input router, slash commands & mention expansion", () => {
  it("expands @file, @folder, and @image.png mentions safely and ignores path escapes", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-mention-"));
    fs.writeFileSync(path.join(tmp, "note.txt"), "secret note content", "utf8");
    fs.mkdirSync(path.join(tmp, "subdir"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "subdir", "child.ts"), "export const x = 1;", "utf8");
    fs.writeFileSync(path.join(tmp, "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const res = expandFileMentions("Please read @note.txt @subdir/ @shot.png and @../escape.txt", tmp);
    expect(res.attachments).toHaveLength(2);
    expect(res.attachments[0].path).toBe("note.txt");
    expect(res.attachments[1].path).toBe("subdir/");
    expect(res.images).toHaveLength(1);
    expect(res.images[0].mimeType).toBe("image/png");
    expect(res.images[0].dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(res.expandedText).toContain("secret note content");
    expect(res.expandedText).toContain("subdir/child.ts");
  });

  it("handles slash commands, custom templates, and !shell passthrough", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-input-"));
    fs.mkdirSync(path.join(tmp, ".dancoder", "commands"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, ".dancoder", "commands", "greet.md"),
      "Say hello to $ARGUMENTS",
      "utf8",
    );

    const controller = new AgentController(makeConfig(tmp), {
      provider: new SimpleMockProvider(),
    });

    const events: AgentEvent[] = [];
    controller.eventBus.subscribe((e) => events.push(e));

    await controller.submitInput("/help");
    expect(
      events.some((e) => e.type === "system_notice" && e.message.includes("/compact")),
    ).toBe(true);

    await controller.submitInput("/mode plan");
    expect(controller.permissionGate.getMode()).toBe("plan");

    await controller.submitInput("/effort high");
    expect(controller.config.reasoningEffort).toBe("high");

    await controller.submitInput("!echo hi_shell");
    expect(
      events.some((e) => e.type === "system_notice" && e.message.includes("hi_shell")),
    ).toBe(true);

    await controller.submitInput("/greet Dan");
    expect(
      events.some((e) => e.type === "turn_end" && e.finalText === "Mock response OK"),
    ).toBe(true);

    await controller.submitInput("/provider use deepseek");
    expect(controller.config.baseUrl).toBe("https://api.deepseek.com/v1");
    expect(controller.config.model).toBe("deepseek-chat");

    await controller.submitInput("/provider set https://custom.example/v1 sk-new-key custom-m");
    expect(controller.config.baseUrl).toBe("https://custom.example/v1");
    expect(controller.config.apiKey).toBe("sk-new-key");
    expect(controller.config.model).toBe("custom-m");
  });

  it("updates and persists runtime settings via /config and /context set", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-config-"));
    const controller = new AgentController(makeConfig(tmp), {
      provider: new SimpleMockProvider(),
    });

    await controller.submitInput("/config set maxContextTokens 128k --project");
    expect(controller.config.maxContextTokens).toBe(128000);

    await controller.submitInput("/config set compactThresholdRatio 85% --project");
    expect(controller.config.compactThresholdRatio).toBe(0.85);

    await controller.submitInput("/config set toolTimeoutMs 60s --session");
    expect(controller.config.toolTimeoutMs).toBe(60000);

    await controller.submitInput("/config set maxStepsPerTurn 40 --session");
    expect(controller.config.maxStepsPerTurn).toBe(40);

    await controller.submitInput("/context set 200k 75% --project");
    expect(controller.config.maxContextTokens).toBe(200000);
    expect(controller.config.compactThresholdRatio).toBe(0.75);

    // Verify project settings file was persisted cleanly
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, ".dancoder", "settings.json"), "utf8"));
    expect(saved.maxContextTokens).toBe(200000);
    expect(saved.compactThresholdRatio).toBe(0.75);
  });

  it("supports ask_user_question interactive tool, allow_always rule persistence, and /diff", async () => {
    const { execFileSync } = await import("node:child_process");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-ux-"));
    execFileSync("git", ["init"], { cwd: tmp });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: tmp });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: tmp });
    fs.writeFileSync(path.join(tmp, "demo.txt"), "line1\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: tmp });
    execFileSync("git", ["commit", "-m", "init"], { cwd: tmp });
    fs.writeFileSync(path.join(tmp, "demo.txt"), "line1\nline2\n", "utf8");

    let step = 0;
    const toolOutputs: string[] = [];
    const mockProvider: LLMProvider = {
      name: "mock",
      async *stream(payload): AsyncIterable<StreamChunk> {
        step += 1;
        if (step === 1) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "q1",
            name: "ask_user_question",
            argumentsDelta: JSON.stringify({
              question: "Which DB?",
              options: [{ label: "PostgreSQL" }, { label: "SQLite" }],
            }),
          };
          yield { type: "done", finishReason: "tool_calls" };
        } else if (step === 2) {
          const toolMsg = payload.messages.find((m) => m.role === "tool");
          if (toolMsg) toolOutputs.push(toolMsg.content);
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "w1",
            name: "write_file",
            argumentsDelta: JSON.stringify({ path: "choice.txt", content: "SQLite" }),
          };
          yield { type: "done", finishReason: "tool_calls" };
        } else {
          yield { type: "text_delta", delta: "Configured SQLite." };
          yield { type: "done", finishReason: "stop" };
        }
      },
    };

    const controller = new AgentController(makeConfig(tmp), { provider: mockProvider });
    const notices: string[] = [];
    controller.eventBus.subscribe((ev) => {
      if (ev.type === "ask_user_question") {
        ev.resolve({ selected: ["SQLite"], customText: "with WAL mode" });
      } else if (ev.type === "ask_approval") {
        ev.resolve({ callId: ev.request.callId, decision: "allow_always" });
      } else if (ev.type === "system_notice") {
        notices.push(ev.message);
      }
    });

    await controller.submitInput("Pick a DB and save choice");
    expect(toolOutputs[0]).toContain("Selected: SQLite");
    expect(toolOutputs[0]).toContain("Custom answer: with WAL mode");
    expect(fs.readFileSync(path.join(tmp, "choice.txt"), "utf8")).toBe("SQLite");

    // Verify allow_always persisted to .dancoder/settings.json
    const settings = JSON.parse(fs.readFileSync(path.join(tmp, ".dancoder", "settings.json"), "utf8"));
    expect(settings.permissions?.allow).toContain("write_file:./*");

    // Verify /permissions lists and revokes persisted rule
    await controller.submitInput("/permissions");
    expect(notices.some((n) => n.includes("write_file:./*"))).toBe(true);
    await controller.submitInput("/permissions remove write_file:./*");
    const settingsAfter = JSON.parse(fs.readFileSync(path.join(tmp, ".dancoder", "settings.json"), "utf8"));
    expect(settingsAfter.permissions?.allow).not.toContain("write_file:./*");

    // Verify /diff returns unified git diff
    await controller.submitInput("/diff");
    expect(notices.some((n) => n.includes("diff --git") && n.includes("+line2"))).toBe(true);
  });

  it("lazily persists sessions only on first message and supports /resume last", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-lazy-sess-"));
    const cfg = makeConfig(tmp);

    // 1. Opening a controller without sending a message must NOT create any session files on disk
    const emptyCtrl = new AgentController(cfg, { provider: new SimpleMockProvider() });
    await emptyCtrl.submitInput("/help");
    expect(fs.existsSync(cfg.sessionsDir)).toBe(false);
    expect(SessionStore.getLatestSessionId(cfg.sessionsDir)).toBeNull();

    // 2. Sending a real message lazily persists the session
    await emptyCtrl.submitInput("Remember my lucky number 777");
    expect(fs.existsSync(cfg.sessionsDir)).toBe(true);
    const firstId = emptyCtrl.getSessionId();
    expect(SessionStore.getLatestSessionId(cfg.sessionsDir)).toBe(firstId);

    // 3. A fresh controller can resume via `/resume last` and replay messages
    const freshCtrl = new AgentController(cfg, { provider: new SimpleMockProvider() });
    expect(freshCtrl.getSessionId()).not.toBe(firstId);
    await freshCtrl.submitInput("/resume last");
    expect(freshCtrl.getSessionId()).toBe(firstId);
    const recent = freshCtrl.getRecentSessionMessages(5);
    expect(recent.some((m) => m.content.includes("777"))).toBe(true);
  });

  it("blocks slash-command path traversal, skips binary @mentions, guards NaN timeout env, persists sandboxMode, and keeps browser tools across switchWorkspace (File #21)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-file21-"));
    const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-file21-ws2-"));

    // 1. Slash command traversal guard
    fs.writeFileSync(path.join(tmp, "secret.md"), "TOP_SECRET_DATA", "utf8");
    const cfg = makeConfig(tmp);
    const ctrl = new AgentController(cfg, { provider: new SimpleMockProvider() });
    const notices: string[] = [];
    ctrl.eventBus.subscribe((ev) => {
      if (ev.type === "system_notice") notices.push(ev.message);
    });
    await ctrl.submitInput("/../../secret");
    expect(notices.some((n) => n.includes("Unknown command"))).toBe(true);
    expect(notices.some((n) => n.includes("TOP_SECRET_DATA"))).toBe(false);

    // 2. Binary NUL file skipped & large text bounded in expandFileMentions
    fs.writeFileSync(path.join(tmp, "bin.dat"), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01]));
    fs.writeFileSync(path.join(tmp, "big.txt"), "A".repeat(200), "utf8");
    const mentionRes = expandFileMentions("check @bin.dat and @big.txt", tmp, 64);
    expect(mentionRes.attachments.some((a) => a.path === "bin.dat")).toBe(false);
    const bigAtt = mentionRes.attachments.find((a) => a.path === "big.txt");
    expect(bigAtt?.truncated).toBe(true);
    expect(bigAtt?.content).toContain("...[truncated]");

    // 3. Invalid DANCODER_STREAM_IDLE_TIMEOUT_MS must not become NaN
    const prevEnv = process.env.DANCODER_STREAM_IDLE_TIMEOUT_MS;
    process.env.DANCODER_STREAM_IDLE_TIMEOUT_MS = "not-a-number";
    try {
      const loaded = loadConfig({ workspaceRoot: tmp });
      expect(loaded.streamIdleTimeoutMs).toBe(90_000);
    } finally {
      if (prevEnv === undefined) delete process.env.DANCODER_STREAM_IDLE_TIMEOUT_MS;
      else process.env.DANCODER_STREAM_IDLE_TIMEOUT_MS = prevEnv;
    }

    // 4. /config set sandboxMode persists to .dancoder/settings.json
    await ctrl.submitInput("/config set sandboxMode os-sandbox --project");
    const savedProject = JSON.parse(fs.readFileSync(path.join(tmp, ".dancoder", "settings.json"), "utf8"));
    expect(savedProject.sandboxMode).toBe("os-sandbox");

    // 5. getSessionTimeline strips internal injected XML blocks & switchWorkspace preserves enabled browser tools
    await ctrl.browserController.setEnabled(true);
    ctrl.switchWorkspace(tmp2);
    await ctrl.submitInput("/tools");
    expect(notices.some((n) => n.includes("browser_open"))).toBe(true);

    // Verify timeline strips <relevant-memories>/<hook-context>/<agent_team_directive>
    await ctrl.submitInput("Hello <relevant-memories>secret mem</relevant-memories> <hook-context>h</hook-context> world");
    const timeline = ctrl.getSessionTimeline(20);
    const userEntry = timeline.find((x) => x.kind === "user");
    expect(String(userEntry?.text ?? "")).not.toContain("secret mem");
    expect(String(userEntry?.text ?? "")).toContain("Hello");
    expect(String(userEntry?.text ?? "")).toContain("world");

    ctrl.dispose();
  });
});
