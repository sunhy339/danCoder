import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type {
  DanCoderConfig,
  LLMProvider,
  LLMRequestPayload,
  StreamChunk,
  ToolDefinition,
} from "../../contracts/types.js";
import { AgentEventBus } from "../eventBus.js";
import { ContextManager } from "../contextManager.js";
import { ReActLoop, formatDrainedSteerNotes } from "../reactLoop.js";
import { SessionStore } from "../sessionStore.js";
import { classifyUserInputIntent } from "../../input/inputIntent.js";
import { HookEngine } from "../../tools/hookEngine.js";
import { PermissionGate } from "../../tools/permissionGate.js";
import { NativeOsSandbox } from "../../tools/sandbox.js";
import { ToolPipeline } from "../../tools/toolPipeline.js";

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function makeConfig(workspaceRoot: string): DanCoderConfig {
  return {
    apiKey: "test-key",
    baseUrl: "http://127.0.0.1:0",
    model: "test-model",
    workspaceRoot,
    sessionsDir: path.join(workspaceRoot, "sessions"),
    reasoningEffort: "none",
    permissionMode: "bypass",
    sandboxMode: "local",
    dockerImage: "node:20",
    maxContextTokens: 64_000,
    compactThresholdRatio: 0.85,
    maxStepsPerTurn: 10,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 16_000,
    toolTimeoutMs: 10_000,
    hooks: [],
    permissions: { allow: [], deny: [] },
    providers: [],
    mcpServers: [],
    lspServers: [],
  };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    try {
      fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("Stage 5: Input intent preprocessing & Coordinator tool gating", () => {
  it("classifies continuation and frustration signals deterministically", () => {
    const cont = classifyUserInputIntent("继续", {
      incompletePlanSummary: "- s2 [in_progress]: Wire API routes",
      runningSubagentCount: 2,
    });
    expect(cont.kind).toBe("continuation");
    expect(cont.systemNote).toContain("Wire API routes");
    expect(cont.systemNote).toContain("2 background subagent(s)");

    const frust = classifyUserInputIntent("还是不行，又错了，换个思路");
    expect(frust.kind).toBe("frustration_recovery");
    expect(frust.systemNote).toContain("avoid repeating the previous approach");

    const normal = classifyUserInputIntent("Please add a unit test for parser.ts");
    expect(normal.kind).toBe("normal");
    expect(normal.systemNote).toBeUndefined();
  });

  it("physically restricts schemas and blocks direct write/shell calls in Coordinator mode", async () => {
    const ws = makeTempDir("dc-coord-");
    const bus = new AgentEventBus();
    const cfg = makeConfig(ws);
    const gate = new PermissionGate("bypass", bus);

    const makeTool = (name: string, readOnly: boolean): ToolDefinition<Record<string, unknown>> => ({
      name,
      description: name,
      readOnly,
      riskLevel: readOnly ? "safe" : "moderate",
      schema: z.object({}).passthrough(),
      jsonSchema: { type: "object", properties: {} },
      execute: async () => ({ output: `ran:${name}` }),
    });

    const pipeline = new ToolPipeline(
      cfg,
      [
        makeTool("read_file", true),
        makeTool("delegate_subagent", true),
        makeTool("write_file", false),
        makeTool("run_shell", false),
      ],
      new HookEngine(ws),
      gate,
      new NativeOsSandbox(),
      bus,
      () => ws,
      () => "s-coord",
    );

    expect(pipeline.getToolSchemas().map((t) => t.name)).toEqual(
      expect.arrayContaining(["read_file", "delegate_subagent", "write_file", "run_shell"]),
    );

    pipeline.setCoordinatorMode(true);
    const coordNames = pipeline.getToolSchemas().map((t) => t.name);
    expect(coordNames).toContain("read_file");
    expect(coordNames).toContain("delegate_subagent");
    expect(coordNames).not.toContain("write_file");
    expect(coordNames).not.toContain("run_shell");

    // Even if a weak model hallucinates a write_file call anyway, runtime blocks it cleanly
    const res = await pipeline.executeBatch({
      turnId: "t1",
      step: 1,
      calls: [{ id: "c1", name: "write_file", arguments: { path: "a.ts", content: "x" } }],
    });
    expect(res.results[0]!.isError).toBe(true);
    expect(res.results[0]!.content).toContain("CoordinatorModeGuard");
  });
});

describe("Stage 6 & 7: Task-notification coalescing & tool image hoisting", () => {
  it("coalesces multiple <task-notification> entries separately from user steer messages", () => {
    const formatted = formatDrainedSteerNotes([
      "<task-notification><task-id>sub_1</task-id><status>done</status></task-notification>",
      "Please also check edge cases",
      "<task-notification><task-id>sub_2</task-id><status>done</status></task-notification>",
    ]);
    expect(formatted).toContain("internal lifecycle updates, NOT new user requests");
    expect(formatted).toContain("sub_1");
    expect(formatted).toContain("sub_2");
    expect(formatted).toContain("User sent mid-turn steering update(s):");
    expect(formatted).toContain("Please also check edge cases");
  });

  it("hoists multimodal images returned by tools after all role='tool' results", async () => {
    const ws = makeTempDir("dc-img-hoist-");
    const bus = new AgentEventBus();
    const cfg = makeConfig(ws);
    const session = new SessionStore(cfg.sessionsDir, ws, cfg.model);
    const cm = new ContextManager(cfg);

    let stepNum = 0;
    const seenMessages: LLMRequestPayload["messages"][] = [];
    const provider: LLMProvider = {
      name: "mock-vision",
      async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
        stepNum += 1;
        seenMessages.push(payload.messages);
        if (stepNum === 1) {
          yield {
            type: "tool_call_delta",
            index: 0,
            id: "shot_1",
            name: "browser_screenshot",
            argumentsDelta: "{}",
          };
          yield { type: "done", finishReason: "tool_calls" };
          return;
        }
        yield { type: "text_delta", delta: "I see the screenshot clearly." };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const loop = new ReActLoop(
      cfg,
      cm,
      provider,
      {
        getToolSchemas: () => [],
        executeBatch: async (batch) => ({
          turnId: batch.turnId,
          step: batch.step,
          results: [
            {
              callId: "shot_1",
              toolName: "browser_screenshot",
              content: "Saved screenshot to /tmp/shot.png",
              isError: false,
              durationMs: 12,
              images: [
                {
                  path: "/tmp/shot.png",
                  mimeType: "image/png",
                  dataUrl: "data:image/png;base64,iVBORw0KGgo=",
                },
              ],
            },
          ],
        }),
      },
      bus,
      () => [],
      () => 0,
    );

    const res = await loop.runTurn(session, "Take a screenshot", new AbortController().signal);
    expect(res.finalText).toBe("I see the screenshot clearly.");

    // On step 2, message order must be: user -> assistant(toolCalls) -> tool(result) -> user(hoisted image)
    const step2Msgs = seenMessages[1]!;
    const roles = step2Msgs.map((m) => m.role);
    expect(roles).toEqual(["user", "assistant", "tool", "user"]);
    expect(step2Msgs[3]!.content).toContain("<tool-image-attachment>");
    expect(step2Msgs[3]!.images).toHaveLength(1);
    expect(step2Msgs[3]!.images![0]!.path).toBe("/tmp/shot.png");
  });
});
