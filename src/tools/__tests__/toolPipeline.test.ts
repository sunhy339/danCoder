import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { DanCoderConfig } from "../../contracts/types.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { createBuiltinTools } from "../builtinTools.js";
import { HookEngine } from "../hookEngine.js";
import { PermissionGate } from "../permissionGate.js";
import { LocalGuardedSandbox, resolveSafePath } from "../sandbox.js";
import { ToolPipeline } from "../toolPipeline.js";
import { guardToolOutput } from "../outputGuard.js";

function makeConfig(dir: string): DanCoderConfig {
  return {
    workspaceRoot: dir,
    apiKey: "test",
    baseUrl: "http://localhost",
    model: "mock",
    reasoningEffort: "medium",
    permissionMode: "default",
    sandboxMode: "local",
    dockerImage: "node:22-alpine",
    maxContextTokens: 8000,
    compactThresholdRatio: 0.8,
    maxStepsPerTurn: 10,
    toolOutputMaxLines: 20,
    toolOutputMaxBytes: 1024,
    toolTimeoutMs: 10000,
    hooks: [],
    mcpServers: [],
    sessionsDir: path.join(dir, ".dancoder", "sessions"),
  };
}

describe("tool_pipeline subsystem", () => {
  it("blocks workspace path traversal escapes", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-safe-"));
    expect(() => resolveSafePath(tmp, "../outside.txt")).toThrow(/Path escape blocked/);
    expect(resolveSafePath(tmp, "sub/a.txt")).toBe(path.join(tmp, "sub", "a.txt"));
  });

  it("validates schemas, runs Pre/Post hooks, enforces permissions, and executes tools", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-tools-"));
    fs.writeFileSync(path.join(tmp, "hello.txt"), "line1\nhello world\nline3\n", "utf8");

    const cfg = makeConfig(tmp);
    const bus = new AgentEventBus();
    const hooks = new HookEngine(tmp);
    const gate = new PermissionGate("default", bus);
    const sandbox = new LocalGuardedSandbox();
    const outputsDir = path.join(tmp, "outputs");

    // PreToolUse blocks any write to forbidden.txt
    hooks.registerPreTool(({ toolName, args }) => {
      if (toolName === "write_file" && args.path === "forbidden.txt") {
        return { action: "block", reason: "Policy forbids writing forbidden.txt" };
      }
      return { action: "allow" };
    });

    // PostToolUse appends a lint note after edit_file
    hooks.registerPostTool(({ toolName }) => {
      if (toolName === "edit_file") {
        return { extraNotes: ["[PostHook] lint passed"] };
      }
    });

    // Auto-approve edit_file via event bus
    bus.subscribe((ev) => {
      if (ev.type === "ask_approval") {
        ev.resolve({ callId: ev.request.callId, decision: "allow" });
      }
    });

    const pipeline = new ToolPipeline(
      cfg,
      createBuiltinTools(),
      hooks,
      gate,
      sandbox,
      bus,
      () => outputsDir,
      () => "sess_1",
    );

    const batch = await pipeline.executeBatch({
      turnId: "t1",
      step: 1,
      calls: [
        { id: "c1", name: "read_file", arguments: { path: "hello.txt" } },
        { id: "c2", name: "read_file", arguments: {} }, // schema error
        { id: "c3", name: "write_file", arguments: { path: "forbidden.txt", content: "x" } },
        {
          id: "c4",
          name: "edit_file",
          arguments: { path: "hello.txt", old_str: "hello world", new_str: "hi dancoder" },
        },
      ],
    });

    expect(batch.results).toHaveLength(4);
    expect(batch.results[0].isError).toBe(false);
    expect(batch.results[0].content).toContain("hello world");

    expect(batch.results[1].isError).toBe(true);
    expect(batch.results[1].content).toContain("Schema validation failed");

    expect(batch.results[2].isError).toBe(true);
    expect(batch.results[2].content).toContain("Blocked by PreToolUse hook");

    expect(batch.results[3].isError).toBe(false);
    expect(batch.results[3].content).toContain("[PostHook] lint passed");
    expect(fs.readFileSync(path.join(tmp, "hello.txt"), "utf8")).toContain("hi dancoder");
  });

  it("truncates oversized output keeping head+tail and spills full log to disk", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-trunc-"));
    const lines = Array.from({ length: 100 }, (_, i) => `log line ${i + 1}`);
    lines[99] = "FINAL ERROR: build failed at line 100";
    const guarded = guardToolOutput(lines.join("\n"), "call_big", tmp, {
      maxLines: 20,
      maxBytes: 10000,
    });

    expect(guarded.truncated).toBe(true);
    expect(guarded.truncatedRef).toBeDefined();
    expect(fs.existsSync(guarded.truncatedRef!)).toBe(true);
    expect(guarded.content).toContain("log line 1");
    expect(guarded.content).toContain("FINAL ERROR: build failed at line 100");
  });
});
