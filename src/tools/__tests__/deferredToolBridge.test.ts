import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type {
  DanCoderConfig,
  LLMProvider,
  LLMRequestPayload,
  StreamChunk,
  ToolDefinition,
} from "../../contracts/types.js";
import { ContextManager } from "../../core/contextManager.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { ReActLoop } from "../../core/reactLoop.js";
import { SessionStore } from "../../core/sessionStore.js";
import { CALL_DEFERRED_TOOL_NAME } from "../deferredToolBridge.js";
import { HookEngine } from "../hookEngine.js";
import { PermissionGate } from "../permissionGate.js";
import { LocalGuardedSandbox } from "../sandbox.js";
import { partitionToolCallBatch, ToolPipeline } from "../toolPipeline.js";

function makeConfig(ws: string, mode: DanCoderConfig["permissionMode"] = "bypass"): DanCoderConfig {
  return {
    workspaceRoot: ws,
    sessionsDir: path.join(ws, ".dancoder", "sessions"),
    apiKey: "test-key",
    baseUrl: "http://127.0.0.1:0/v1",
    model: "gpt-4o",
    protocol: "openai",
    reasoningEffort: "none",
    permissionMode: mode,
    sandboxMode: "local",
    dockerImage: "node:20-slim",
    maxContextTokens: 128000,
    compactThresholdRatio: 0.8,
    maxStepsPerTurn: 10,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 32000,
    toolTimeoutMs: 5000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
  };
}

function makeDeferredReadTool(): ToolDefinition<{ query: string }> {
  return {
    name: "mcp__docs__lookup",
    description: "Look up internal engineering docs",
    readOnly: true,
    riskLevel: "safe",
    deferred: true,
    schema: z.object({ query: z.string().min(1) }),
    jsonSchema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
    execute: async (args) => ({ output: `doc:${args.query}` }),
  };
}

function makeDeferredWriteTool(): ToolDefinition<{ ticket: string }> {
  return {
    name: "mcp__jira__close_ticket",
    description: "Close a Jira ticket permanently",
    readOnly: false,
    riskLevel: "moderate",
    deferred: true,
    schema: z.object({ ticket: z.string().min(1) }),
    jsonSchema: {
      type: "object",
      properties: { ticket: { type: "string" } },
      required: ["ticket"],
    },
    execute: async (args) => ({ output: `closed:${args.ticket}` }),
  };
}

describe("Cache-safe deferred tool bridge (zero KV-cache bust)", () => {
  it("keeps top-level payload.tools 100% byte-identical across ReActLoop tool_search -> call_deferred_tool turns", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-kv-freeze-"));
    try {
      const cfg = makeConfig(tmp, "bypass");
      const bus = new AgentEventBus();
      const gate = new PermissionGate("bypass", bus);
      const pipeline = new ToolPipeline(
        cfg,
        [makeDeferredReadTool(), makeDeferredWriteTool()],
        new HookEngine(tmp),
        gate,
        new LocalGuardedSandbox(),
        bus,
        () => path.join(tmp, "out"),
        () => "s_kv",
      );

      const capturedToolsByTurn: string[] = [];
      const capturedSystemByTurn: string[] = [];
      let turnIdx = 0;

      const provider: LLMProvider = {
        name: "mock-kv",
        async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
          turnIdx += 1;
          capturedToolsByTurn.push(JSON.stringify(payload.tools));
          capturedSystemByTurn.push(payload.stablePrefix);

          if (turnIdx === 1) {
            yield {
              type: "tool_call_delta",
              index: 0,
              id: "c1",
              name: "tool_search",
              argumentsDelta: JSON.stringify({ query: "docs" }),
            };
            yield { type: "done", finishReason: "tool_calls" };
            return;
          }
          if (turnIdx === 2) {
            yield {
              type: "tool_call_delta",
              index: 0,
              id: "c2",
              name: CALL_DEFERRED_TOOL_NAME,
              argumentsDelta: JSON.stringify({
                name: "mcp__docs__lookup",
                arguments: { query: "prefix-caching" },
              }),
            };
            yield { type: "done", finishReason: "tool_calls" };
            return;
          }
          const lastTool = [...payload.messages].reverse().find((m) => m.role === "tool");
          yield { type: "text_delta", delta: `Result=${lastTool?.content ?? "missing"}` };
          yield { type: "done", finishReason: "stop" };
        },
      };

      const ctxMgr = new ContextManager(cfg);
      const session = new SessionStore(cfg.sessionsDir, tmp, cfg.model, "s_kv");
      const loop = new ReActLoop(
        cfg,
        ctxMgr,
        provider,
        pipeline,
        bus,
        () => [],
        () => 0,
      );

      const out = await loop.runTurn(session, "Find docs on prefix caching", new AbortController().signal);
      expect(out.finalText).toBe("Result=doc:prefix-caching");
      expect(capturedToolsByTurn.length).toBe(3);

      // Core invariant: top-level tools & system prefix NEVER mutate after tool_search!
      expect(capturedToolsByTurn[1]).toBe(capturedToolsByTurn[0]);
      expect(capturedToolsByTurn[2]).toBe(capturedToolsByTurn[0]);
      expect(capturedSystemByTurn[1]).toBe(capturedSystemByTurn[0]);
      expect(capturedSystemByTurn[2]).toBe(capturedSystemByTurn[0]);
      expect(capturedToolsByTurn[0]).not.toContain("mcp__docs__lookup");
      expect(capturedToolsByTurn[0]).toContain(CALL_DEFERRED_TOOL_NAME);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("enforces PlanMode, CoordinatorMode, and PermissionGate deny rules through call_deferred_tool", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-defer-sec-"));
    try {
      const cfg = makeConfig(tmp, "plan");
      const bus = new AgentEventBus();
      const gate = new PermissionGate("plan", bus, { allow: [], deny: ["mcp__docs__lookup"] });
      const pipeline = new ToolPipeline(
        cfg,
        [makeDeferredReadTool(), makeDeferredWriteTool()],
        new HookEngine(tmp),
        gate,
        new LocalGuardedSandbox(),
        bus,
        () => path.join(tmp, "out"),
        () => "s_sec",
      );

      // 1. In plan mode, tool_search only surfaces read-only deferred tools (hides mutating write tool)
      const searchPlan = await pipeline.executeBatch({
        turnId: "t1",
        step: 1,
        calls: [{ id: "c1", name: "tool_search", arguments: { query: "*" } }],
      });
      expect(searchPlan.results[0]!.content).toContain("mcp__docs__lookup");
      expect(searchPlan.results[0]!.content).not.toContain("mcp__jira__close_ticket");

      // 2. Plan mode physically blocks mutating deferred tool even if invoked via call_deferred_tool
      const blockedPlan = await pipeline.executeBatch({
        turnId: "t1",
        step: 2,
        calls: [
          {
            id: "c2",
            name: CALL_DEFERRED_TOOL_NAME,
            arguments: { name: "mcp__jira__close_ticket", arguments: { ticket: "PROJ-1" } },
          },
        ],
      });
      expect(blockedPlan.results[0]!.isError).toBe(true);
      expect(blockedPlan.results[0]!.content).toMatch(/Permission denied|Plan Mode/i);

      // 3. Static deny rule still blocks read-only deferred tool invoked via call_deferred_tool
      const blockedDeny = await pipeline.executeBatch({
        turnId: "t1",
        step: 3,
        calls: [
          {
            id: "c3",
            name: CALL_DEFERRED_TOOL_NAME,
            arguments: { name: "mcp__docs__lookup", arguments: { query: "secret" } },
          },
        ],
      });
      expect(blockedDeny.results[0]!.isError).toBe(true);
      expect(blockedDeny.results[0]!.content).toMatch(/Permission denied/i);

      // 4. Coordinator mode blocks mutating deferred tools via CoordinatorModeGuard
      gate.setMode("bypass");
      pipeline.setCoordinatorMode(true);
      const blockedCoord = await pipeline.executeBatch({
        turnId: "t1",
        step: 4,
        calls: [
          {
            id: "c4",
            name: CALL_DEFERRED_TOOL_NAME,
            arguments: { name: "mcp__jira__close_ticket", arguments: { ticket: "PROJ-2" } },
          },
        ],
      });
      expect(blockedCoord.results[0]!.isError).toBe(true);
      expect(blockedCoord.results[0]!.content).toContain("CoordinatorModeGuard");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("handles JSON-string arguments, blocks self-recursion, and preserves parallel-read / serial-write scheduling", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-defer-sched-"));
    try {
      const cfg = makeConfig(tmp, "bypass");
      const bus = new AgentEventBus();
      const gate = new PermissionGate("bypass", bus);
      const readTool = makeDeferredReadTool();
      const writeTool = makeDeferredWriteTool();
      const pipeline = new ToolPipeline(
        cfg,
        [readTool, writeTool],
        new HookEngine(tmp),
        gate,
        new LocalGuardedSandbox(),
        bus,
        () => path.join(tmp, "out"),
        () => "s_sched",
      );

      // JSON-string arguments tolerance (helpful for compact/open models)
      const strRes = await pipeline.executeBatch({
        turnId: "t1",
        step: 1,
        calls: [
          {
            id: "c1",
            name: CALL_DEFERRED_TOOL_NAME,
            arguments: { name: "mcp__docs__lookup", arguments: '{"query":"kv"}' },
          },
        ],
      });
      expect(strRes.results[0]!.isError).toBe(false);
      expect(strRes.results[0]!.content).toBe("doc:kv");

      // Self-recursion guard
      const recRes = await pipeline.executeBatch({
        turnId: "t1",
        step: 2,
        calls: [
          {
            id: "c2",
            name: CALL_DEFERRED_TOOL_NAME,
            arguments: { name: CALL_DEFERRED_TOOL_NAME, arguments: {} },
          },
        ],
      });
      expect(recRes.results[0]!.isError).toBe(true);
      expect(recRes.results[0]!.content).toContain("recursively");

      // Batch partitioning: consecutive read-only deferred calls parallelize; mutating deferred call stays serial
      const registry = new Map<string, Pick<ToolDefinition<any>, "readOnly">>([
        [readTool.name, { readOnly: true }],
        [writeTool.name, { readOnly: false }],
      ]);
      const parts = partitionToolCallBatch(
        [
          { id: "p1", name: CALL_DEFERRED_TOOL_NAME, arguments: { name: "mcp__docs__lookup", arguments: { query: "a" } } },
          { id: "p2", name: CALL_DEFERRED_TOOL_NAME, arguments: { name: "mcp__docs__lookup", arguments: { query: "b" } } },
          { id: "p3", name: CALL_DEFERRED_TOOL_NAME, arguments: { name: "mcp__jira__close_ticket", arguments: { ticket: "1" } } },
        ],
        registry,
        "bypass",
        tmp,
      );
      expect(parts).toHaveLength(2);
      expect(parts[0]!.mode).toBe("parallel");
      expect(parts[0]!.calls).toHaveLength(2);
      expect(parts[1]!.mode).toBe("serial");
      expect(parts[1]!.calls).toHaveLength(1);

      // Speculative streaming: read-only safe deferred call is allowed, mutating deferred call raises write barrier
      expect(
        pipeline.canRunSpeculatively({
          id: "s1",
          name: CALL_DEFERRED_TOOL_NAME,
          arguments: { name: "mcp__docs__lookup", arguments: { query: "fast" } },
        }),
      ).toBe(true);
      expect(
        pipeline.canRunSpeculatively({
          id: "s2",
          name: CALL_DEFERRED_TOOL_NAME,
          arguments: { name: "mcp__jira__close_ticket", arguments: { ticket: "1" } },
        }),
      ).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
