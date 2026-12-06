import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AgentEventBus } from "../../core/eventBus.js";
import { HookEngine } from "../../tools/hookEngine.js";
import { PermissionGate } from "../../tools/permissionGate.js";
import { createSandboxBackend } from "../../tools/sandbox.js";
import { SubagentRunner } from "../subagentRunner.js";
import { MemoryStore, truncateMemoryIndex } from "../memoryStore.js";
import { AutoMemoryExtractor, parseExtractedMemories } from "../autoMemoryExtractor.js";
import type { ChatMessage, DanCoderConfig, LLMProvider, LLMRequestPayload, StreamChunk } from "../../contracts/types.js";

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-b5-test-"));
}

function makeConfig(root: string): DanCoderConfig {
  return {
    workspaceRoot: root,
    sessionsDir: path.join(root, "sessions"),
    baseUrl: "http://127.0.0.1:0",
    apiKey: "test",
    model: "main-model",
    fastModel: "fast-mini",
    reasoningEffort: "none",
    permissionMode: "default",
    sandboxMode: "local",
    dockerImage: "node:20",
    maxContextTokens: 64000,
    compactThresholdRatio: 0.85,
    maxStepsPerTurn: 6,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 16384,
    toolTimeoutMs: 5000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
  };
}

describe("Block 5: Background Subagent Guard & Auto-Memory Extraction", () => {
  it("auto-denies unapproved high-risk tool calls inside background subagents instead of hanging", async () => {
    const root = makeTempDir();
    const sessionDir = path.join(root, "sessions", "parent_1");
    fs.mkdirSync(sessionDir, { recursive: true });
    const cfg = makeConfig(root);
    const parentBus = new AgentEventBus();
    let parentApprovalPromptCount = 0;
    parentBus.subscribe((ev) => {
      if (ev.type === "ask_approval") {
        parentApprovalPromptCount += 1;
      }
    });

    const parentGate = new PermissionGate("default", parentBus);
    let stepCalls = 0;
    const seenToolErrors: string[] = [];
    const provider: LLMProvider = {
      name: "mock-bg-sub",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        stepCalls += 1;
        const toolMsgs = payload.messages.filter((m) => m.role === "tool");
        if (toolMsgs.length === 0) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "bg_sh_1",
            name: "run_shell",
            argumentsDelta: JSON.stringify({ command: "echo dangerous" }),
          };
          yield { type: "done", finishReason: "tool_calls" };
        } else {
          seenToolErrors.push(toolMsgs[toolMsgs.length - 1].content);
          yield { type: "text_delta", delta: "Reported that shell command requires interactive approval." };
          yield { type: "done", finishReason: "stop" };
        }
      },
    };

    const runner = new SubagentRunner({
      config: cfg,
      getProvider: () => provider,
      getSandbox: () => createSandboxBackend(cfg),
      hookEngine: new HookEngine(root),
      parentPermissionGate: parentGate,
      parentEventBus: parentBus,
      getParentSessionDir: () => sessionDir,
    });

    const tools = runner.createTools();
    const delegate = tools.find((t) => t.name === "delegate_subagent")!;
    const check = tools.find((t) => t.name === "check_subagent")!;
    const ctx = {
      workspaceRoot: root,
      sessionId: "parent_1",
      sandbox: createSandboxBackend(cfg),
      abortSignal: new AbortController().signal,
    };

    const spawnRes = await delegate.execute(
      { role: "worker", task: "Try running shell", read_only: false, background: true },
      ctx,
    );
    const idMatch = spawnRes.output.match(/#(sub_[a-f0-9]+)/i);
    expect(idMatch).toBeTruthy();

    const waitRes = await check.execute({ agent_id: idMatch![1], wait: true }, ctx);
    expect(parentApprovalPromptCount).toBe(0);
    expect(stepCalls).toBe(2);
    expect(seenToolErrors[0]).toContain("Background subagent cannot prompt for interactive user approval");
    expect(waitRes.output).toContain("Reported that shell command requires interactive approval");
  });

  it("enforces dual 200-line and 25KB byte caps cleanly on MEMORY.md index", () => {
    const manyLines = Array.from({ length: 240 }, (_, i) => `- [topic_${i}](topic_${i}.md): summary ${i}`).join("\n");
    const lineRes = truncateMemoryIndex(manyLines);
    expect(lineRes.wasLineTruncated).toBe(true);
    expect(lineRes.wasByteTruncated).toBe(false);
    expect(lineRes.content).toContain("WARNING: MEMORY.md exceeded");
    expect(lineRes.content).toContain("topic_199");
    expect(lineRes.content).not.toContain("topic_200");

    const hugeBytes = Array.from({ length: 40 }, (_, i) => `- [b_${i}](b_${i}.md): ${"X".repeat(900)}`).join("\n");
    const byteRes = truncateMemoryIndex(hugeBytes);
    expect(byteRes.wasByteTruncated).toBe(true);
    expect(byteRes.content).toContain("WARNING: MEMORY.md exceeded");

    const dir = makeTempDir();
    const store = new MemoryStore(dir);
    store.writeTopic("build_notes", "Use npm run build", "Run npm run build before packaging.");
    const metas = store.listTopicMetas();
    expect(metas.length).toBe(1);
    expect(metas[0].topic).toBe("build_notes");
    expect(metas[0].ageDays).toBe(0);
  });

  it("extracts durable project memories with threshold throttling, manual-write mutex, and fastModel routing", async () => {
    const dir = makeTempDir();
    const store = new MemoryStore(dir);
    const extractor = new AutoMemoryExtractor();
    const cfg = { model: "main-model", fastModel: "fast-mini" };

    let seenModel = "";
    const provider: LLMProvider = {
      name: "mock-mem",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        seenModel = payload.model;
        yield {
          type: "text_delta",
          delta: '```json\n[{"topic":"dev_commands","summary":"Use vitest for tests","content":"Run `npm test` to execute all suites."}]\n```',
        };
        yield { type: "done", finishReason: "stop" };
      },
    };

    // 1. Below threshold -> skipped
    const shortMsgs: ChatMessage[] = [
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
    ];
    const r1 = await extractor.extractIfEligible({
      sessionId: "s1",
      messages: shortMsgs,
      memoryStore: store,
      provider,
      config: cfg,
    });
    expect(r1).toEqual({ ran: false, reason: "below_threshold", savedTopics: [] });

    // 2. Manual memory_write present -> mutually exclusive skip + cursor advance
    const withManual: ChatMessage[] = [
      { role: "user", content: "m1" },
      { role: "assistant", content: "a1", toolCalls: [{ id: "1", name: "memory_write", arguments: {} }] },
      { role: "user", content: "m2" },
      { role: "assistant", content: "a2" },
      { role: "user", content: "m3" },
      { role: "assistant", content: "a3" },
    ];
    const r2 = await extractor.extractIfEligible({
      sessionId: "s2",
      messages: withManual,
      memoryStore: store,
      provider,
      config: cfg,
    });
    expect(r2).toEqual({ ran: false, reason: "manual_write_present", savedTopics: [] });

    // 3. Eligible transcript -> runs on fastModel and persists topic + MEMORY.md
    const richMsgs: ChatMessage[] = Array.from({ length: 6 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Turn ${i}: remember we use npm test to run vitest`,
    }));
    const r3 = await extractor.extractIfEligible({
      sessionId: "s3",
      messages: richMsgs,
      memoryStore: store,
      provider,
      config: cfg,
    });
    expect(r3.ran).toBe(true);
    expect(r3.savedTopics).toEqual(["dev_commands"]);
    expect(seenModel).toBe("fast-mini");
    expect(store.readTopic("dev_commands")).toContain("npm test");
    expect(store.readIndex()).toContain("dev_commands");

    expect(parseExtractedMemories("[]")).toEqual([]);
  });
});
