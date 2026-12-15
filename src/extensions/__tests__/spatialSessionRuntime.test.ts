import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DanCoderConfig, LLMProvider, LLMRequestPayload, StreamChunk } from "../../contracts/types.js";
import { buildWorkspaceProfilePrompt, runSpatialFullAgentTurn } from "../spatialSessionRuntime.js";

function makeBaseConfig(workspaceRoot: string): DanCoderConfig {
  return {
    workspaceRoot,
    sessionsDir: path.join(workspaceRoot, ".dancoder", "sessions"),
    model: "deepseek-chat",
    apiKey: "test-key",
    baseUrl: "http://localhost:9999",
    protocol: "openai",
    permissionMode: "bypass",
    maxContextTokens: 64_000,
    maxSteps: 6,
  } as unknown as DanCoderConfig;
}

describe("Spatial Full-Agent Persistent Session Runtime", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("auto-detects empty directory so Agent acts without asking user for PRD/stack", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-sp-prof-"));
    tempDirs.push(dir);
    const prompt = buildWorkspaceProfilePrompt(dir, dir);
    expect(prompt).toContain("全新的空项目目录");
    expect(prompt).toContain("不要反问用户");
  });

  it("persists multi-turn memory per window via SessionStore and streams thinking/tool/text deltas", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-sp-turn-"));
    tempDirs.push(dir);
    let callCount = 0;
    let secondTurnSawFirstMsg = false;

    const mockProvider: LLMProvider = {
      name: "mock",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        callCount += 1;
        if (callCount === 1) {
          yield { type: "thinking_delta", delta: "先思考一下文件创建" };
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "tc_1",
            name: "write_file",
            argumentsDelta: JSON.stringify({ path: "hello.txt", content: "hi" }),
          };
          yield { type: "tool_call_done", index: 0 };
          yield { type: "usage", usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        if (callCount === 2) {
          yield { type: "text_delta", delta: "已创建 hello.txt" };
          yield { type: "usage", usage: { promptTokens: 20, completionTokens: 8, totalTokens: 28 } };
          yield { type: "done", finishReason: "stop" };
          return;
        }
        // Turn 2 must receive turn 1 history persisted in SessionStore
        secondTurnSawFirstMsg = JSON.stringify(payload.messages).includes("hello.txt");
        yield { type: "text_delta", delta: "记住上一轮了" };
        yield { type: "usage", usage: { promptTokens: 30, completionTokens: 8, totalTokens: 38 } };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const events: string[] = [];
    const r1 = await runSpatialFullAgentTurn({
      baseConfig: makeBaseConfig(dir),
      provider: mockProvider,
      workspaceRoot: dir,
      effectiveCwd: dir,
      windowId: "win_be",
      prompt: "创建 hello.txt",
      isolateWorktree: true,
      onEvent: (ev) => events.push(ev.kind),
    });

    expect(r1.text).toContain("hello.txt");
    expect(r1.reasoning).toContain("先思考");
    expect(r1.toolSteps.length).toBe(1);
    expect(r1.toolSteps[0]?.toolName).toBe("write_file");
    expect(r1.toolSteps[0]?.status).toBe("done");
    expect(fs.readFileSync(path.join(dir, "hello.txt"), "utf8")).toBe("hi");
    expect(events).toContain("reasoning_delta");
    expect(events).toContain("tool_start");
    expect(events).toContain("tool_end");
    expect(events).toContain("text_delta");

    // Second turn on same windowId automatically loads turn 1 from SessionStore
    const r2 = await runSpatialFullAgentTurn({
      baseConfig: makeBaseConfig(dir),
      provider: mockProvider,
      workspaceRoot: dir,
      effectiveCwd: dir,
      windowId: "win_be",
      prompt: "你刚才创建了什么文件？",
      isolateWorktree: true,
    });
    expect(secondTurnSawFirstMsg).toBe(true);
    expect(r2.text).toContain("记住上一轮了");
  });
});
