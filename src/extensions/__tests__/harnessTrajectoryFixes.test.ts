import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DanCoderConfig, LLMProvider, LLMRequestPayload, StreamChunk } from "../../contracts/types.js";
import { LocalGuardedSandbox } from "../../tools/sandbox.js";
import { SkillLoader } from "../skillLoader.js";
import { ReActLoop } from "../../core/reactLoop.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { ContextManager } from "../../core/contextManager.js";
import { SessionStore } from "../../core/sessionStore.js";
import { getDefaultUsageLedgerPath, type UsageLedgerEntry } from "../../core/usageLedger.js";

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
});

describe("Harness trajectory fixes (UTF-8 shell, skill dedup, tool-only TTFT)", () => {
  it("preserves UTF-8 Chinese stdout in LocalGuardedSandbox (including Python pipes on Windows)", async () => {
    const dir = makeTempDir("dc-utf8-shell-");
    const sandbox = new LocalGuardedSandbox();
    const expected = "架构锚点：节点已确认_UTF8_OK";

    const pyCheck = await sandbox.exec("python --version", { cwd: dir, timeoutMs: 10_000 });
    const cmd =
      pyCheck.exitCode === 0
        ? `python -c "print('${expected}')"`
        : `node -e "console.log('${expected}')"`;

    const res = await sandbox.exec(cmd, { cwd: dir, timeoutMs: 15_000 });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain(expected);
    expect(res.stdout).not.toContain("\uFFFD");
  });

  it("deduplicates load_skill after inline /skill injection or prior load, and re-enables after truncated compaction or session reset", async () => {
    const dir = makeTempDir("dc-skill-dedup-");
    const skillDir = path.join(dir, ".dancoder", "skills", "arch-demo");
    fs.mkdirSync(skillDir, { recursive: true });
    const longBody = "步骤一：先确认边界。\n" + "详细规范内容。".repeat(80);
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      `---\nname: arch-demo\ndescription: Demo skill\n---\n\n${longBody}\n`,
      "utf8",
    );

    const loader = new SkillLoader(dir);
    const tool = loader.createTool();
    const toolCtx = {
      workspaceRoot: dir,
      sessionId: "s1",
      abortSignal: new AbortController().signal,
      sandbox: new LocalGuardedSandbox(),
    };

    // 1. Simulate /arch-demo slash command inline injection
    loader.reload();
    expect(loader.readSkillBody("arch-demo")).toContain("步骤一：先确认边界");
    loader.recordSkillLoadedInContext("arch-demo");

    // Subsequent load_skill call in the same session should NOT dump the full body again
    const dupAfterInline = await tool.execute({ name: "arch-demo" }, toolCtx);
    expect(dupAfterInline.isError).toBeFalsy();
    expect(dupAfterInline.output).toContain("already loaded");
    expect(dupAfterInline.output).not.toContain("步骤一：先确认边界");

    // 2. Reloading disk skills keeps current session loaded state intact
    loader.reload();
    expect(loader.isSkillLoadedInContext("arch-demo")).toBe(true);

    // 3. Truncated post-compact restoration unlocks full reload via load_skill
    const restored = loader.buildPostCompactSkillsRestoration({ maxPerSkillChars: 220, maxTotalChars: 300 });
    expect(restored).toContain("truncated");
    expect(loader.isSkillLoadedInContext("arch-demo")).toBe(false);

    const reloaded = await tool.execute({ name: "arch-demo" }, toolCtx);
    expect(reloaded.output).toContain("步骤一：先确认边界");
    expect(loader.isSkillLoadedInContext("arch-demo")).toBe(true);

    // 4. New session reset allows fresh load_skill again
    loader.resetSessionActivations();
    expect(loader.isSkillLoadedInContext("arch-demo")).toBe(false);
  });

  it("records numeric ttftMs on pure tool_call steps with zero text or thinking deltas", async () => {
    const dir = makeTempDir("dc-ttft-tool-");
    const sessionId = `ttft_tool_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const cfg: DanCoderConfig = {
      workspaceRoot: dir,
      sessionsDir: path.join(dir, "sessions"),
      baseUrl: "http://127.0.0.1:0",
      apiKey: "test",
      model: "mock-model",
      reasoningEffort: "none",
      permissionMode: "bypass",
      sandboxMode: "local",
      dockerImage: "node:20",
      maxContextTokens: 64_000,
      compactThresholdRatio: 0.85,
      maxStepsPerTurn: 4,
      toolOutputMaxLines: 200,
      toolOutputMaxBytes: 16384,
      toolTimeoutMs: 5000,
      hooks: [],
      mcpServers: [],
      permissions: { allow: [], deny: [] },
      providers: [],
    };
    const bus = new AgentEventBus();
    const session = new SessionStore(cfg.sessionsDir, dir, sessionId);

    let callNum = 0;
    const provider: LLMProvider = {
      name: "mock-ttft",
      async *stream(_req: LLMRequestPayload): AsyncIterable<StreamChunk> {
        callNum += 1;
        if (callNum === 1) {
          await new Promise((r) => setTimeout(r, 5));
          // Pure tool_call turn: NO thinking_delta, NO text_delta!
          yield { type: "tool_call_delta", index: 0, id: "tc_1", name: "echo_test", argumentsDelta: '{"msg":"hi"}' };
          yield { type: "usage", usage: { promptTokens: 100, completionTokens: 12, totalTokens: 112 } };
          yield { type: "done", finishReason: "tool_calls" };
        } else {
          yield { type: "text_delta", delta: "Done." };
          yield { type: "usage", usage: { promptTokens: 140, completionTokens: 4, totalTokens: 144 } };
          yield { type: "done", finishReason: "stop" };
        }
      },
    };

    const mockPipeline = {
      getToolSchemas: () => [
        { name: "echo_test", description: "echo", parameters: { type: "object", properties: { msg: { type: "string" } } } },
      ],
      getDeferredToolNames: () => [],
      executeBatch: async (batch: { calls: Array<{ id: string; name: string }> }) => ({
        results: batch.calls.map((c) => ({
          toolCallId: c.id,
          toolName: c.name,
          content: "ok",
          isError: false,
          durationMs: 1,
        })),
      }),
    };

    const cm = new ContextManager(cfg, ["sys"]);
    const loop = new ReActLoop(cfg, cm, provider, mockPipeline as any, bus, () => [], () => 0);

    await loop.runTurn(session, "run echo", new AbortController().signal);
    await new Promise((r) => setTimeout(r, 120));

    const raw = fs.readFileSync(getDefaultUsageLedgerPath(), "utf8");
    const entries = raw
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l) as UsageLedgerEntry;
        } catch {
          return null;
        }
      })
      .filter((e): e is UsageLedgerEntry => e !== null && e.sessionId === session.sessionId);

    expect(entries.length).toBeGreaterThanOrEqual(2);
    expect(typeof entries[0].ttftMs).toBe("number");
    expect(entries[0].ttftMs!).toBeGreaterThanOrEqual(0);
  });
});
