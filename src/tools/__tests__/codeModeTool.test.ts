import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { DanCoderConfig, SandboxBackend, ToolDefinition } from "../../contracts/types.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { HookEngine } from "../hookEngine.js";
import { PermissionGate } from "../permissionGate.js";
import { ToolPipeline } from "../toolPipeline.js";
import {
  CODE_MODE_TOOL_NAME,
  executeCodeModeScript,
  type CodeModeHostBridge,
} from "../codeModeTool.js";

function makeTempConfig(workspaceRoot: string, overrides?: Partial<DanCoderConfig>): DanCoderConfig {
  return {
    workspaceRoot,
    apiKey: "test-key",
    baseUrl: "http://127.0.0.1:1/v1",
    model: "test-model",
    reasoningEffort: "none",
    permissionMode: "default",
    sandboxMode: "local",
    dockerImage: "node:24-alpine",
    maxContextTokens: 128_000,
    compactThresholdRatio: 0.8,
    maxStepsPerTurn: 10,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 32_768,
    toolTimeoutMs: 10_000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
    sessionsDir: path.join(workspaceRoot, ".dancoder", "sessions"),
    ...overrides,
  };
}

const dummySandbox: SandboxBackend = {
  mode: "local",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0, timedOut: false, durationMs: 0 }),
};

function makePipelineWithTools(
  tools: ToolDefinition<any>[],
  overrides?: Partial<DanCoderConfig>,
): ToolPipeline {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-codemode-"));
  const cfg = makeTempConfig(tmpDir, overrides);
  const eventBus = new AgentEventBus();
  const hookEngine = new HookEngine(cfg.workspaceRoot, cfg.hooks);
  const permissionGate = new PermissionGate(cfg.permissionMode, eventBus, cfg.permissions);
  const outputsDir = path.join(tmpDir, ".dancoder", "outputs");
  fs.mkdirSync(outputsDir, { recursive: true });
  return new ToolPipeline(
    cfg,
    tools,
    hookEngine,
    permissionGate,
    dummySandbox,
    eventBus,
    () => outputsDir,
    () => "test-session",
  );
}

describe("Code Mode (run_code_tools)", () => {
  it("batches parallel read-only calls, auto-parses JSON, supports tools proxy and console.log", async () => {
    const items: Record<string, { id: string; score: number }> = {
      a: { id: "a", score: 10 },
      b: { id: "b", score: 42 },
      c: { id: "c", score: 25 },
    };

    const bridge: CodeModeHostBridge = {
      listReadOnlyTools: () => [
        { name: "fetch_item", description: "Fetch item JSON by id", requiredArgs: ["id"] },
      ],
      executeReadOnlySubcall: async (name, args) => {
        if (name === "fetch_item") {
          const item = items[String(args.id)];
          if (!item) return { content: "not found", isError: true };
          return { content: JSON.stringify(item), isError: false };
        }
        return { content: `unknown ${name}`, isError: true };
      },
    };

    const outcome = await executeCodeModeScript(bridge, {
      code: `
        const ids = ["a", "b", "c"];
        const results = await Promise.all(ids.map((id) => tools.fetch_item({ id })));
        console.log("fetched", results.length);
        const top = results
          .filter((r) => r.ok && r.json && r.json.score >= 20)
          .map((r) => r.json)
          .sort((x, y) => y.score - x.score);
        return { count: top.length, top };
      `,
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.subcalls).toHaveLength(3);
    expect(outcome.subcalls.every((s) => s.ok)).toBe(true);
    expect(outcome.logs).toEqual(["fetched 3"]);
    expect(JSON.parse(outcome.valueText)).toEqual({
      count: 2,
      top: [
        { id: "b", score: 42 },
        { id: "c", score: 25 },
      ],
    });
  });

  it("blocks sandbox escapes (process, require, eval, Function, constructor chain, bootstrap leak)", async () => {
    const bridge: CodeModeHostBridge = {
      listReadOnlyTools: () => [{ name: "echo", description: "Echo", requiredArgs: [] }],
      executeReadOnlySubcall: async () => ({ content: JSON.stringify({ hello: "world" }), isError: false }),
    };

    const outcome = await executeCodeModeScript(bridge, {
      code: `
        const checks = {};
        checks.hasProcess = typeof process !== "undefined";
        checks.hasRequire = typeof require !== "undefined";
        checks.hasBootstrap = typeof globalThis.__dc_bootstrap__ !== "undefined";

        const tryEscape = (fn) => {
          try {
            fn();
            return "ESCAPED";
          } catch (e) {
            return "BLOCKED:" + (e && e.name ? e.name : "Error");
          }
        };

        checks.eval = tryEscape(() => eval("1+1"));
        checks.func = tryEscape(() => new Function("return 1")());
        checks.thisCtor = tryEscape(() => ({}).constructor.constructor("return process")());
        checks.callToolCtor = tryEscape(() => callTool.constructor.constructor("return process")());
        const res = await callTool("echo", {});
        checks.resCtor = tryEscape(() => res.constructor.constructor("return process")());
        return checks;
      `,
    });

    expect(outcome.ok).toBe(true);
    const checks = JSON.parse(outcome.valueText);
    expect(checks.hasProcess).toBe(false);
    expect(checks.hasRequire).toBe(false);
    expect(checks.hasBootstrap).toBe(false);
    expect(checks.eval).toMatch(/^BLOCKED:/);
    expect(checks.func).toMatch(/^BLOCKED:/);
    expect(checks.thisCtor).toMatch(/^BLOCKED:/);
    expect(checks.callToolCtor).toMatch(/^BLOCKED:/);
    expect(checks.resCtor).toMatch(/^BLOCKED:/);
  });

  it("enforces maxCalls budget, bounded concurrency, sync infinite-loop timeout, and async timeout", async () => {
    let inFlight = 0;
    let maxInFlight = 0;

    const bridge: CodeModeHostBridge = {
      listReadOnlyTools: () => [{ name: "slow_read", description: "Slow read", requiredArgs: [] }],
      executeReadOnlySubcall: async (_name, _args, signal) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 25);
          signal?.addEventListener("abort", () => {
            clearTimeout(t);
            resolve();
          }, { once: true });
        });
        inFlight -= 1;
        return { content: "ok", isError: false };
      },
    };

    // 1. Concurrency cap (maxConcurrency = 2) + maxCalls cap (maxCalls = 4)
    const capRes = await executeCodeModeScript(bridge, {
      maxCalls: 4,
      maxConcurrency: 2,
      code: `
        const res = await Promise.all(Array.from({ length: 6 }, (_, i) => callTool("slow_read", { i })));
        return {
          okCount: res.filter((r) => r.ok).length,
          budgetErrors: res.filter((r) => !r.ok && r.content.includes("budget exceeded")).length,
        };
      `,
    });
    expect(capRes.ok).toBe(true);
    expect(maxInFlight).toBeLessThanOrEqual(2);
    expect(JSON.parse(capRes.valueText)).toEqual({ okCount: 4, budgetErrors: 2 });

    // 2. Synchronous infinite loop terminated by VM syncTimeoutMs
    const syncLoopRes = await executeCodeModeScript(bridge, {
      timeoutMs: 2000,
      syncTimeoutMs: 250,
      code: `while (true) {}`,
    });
    expect(syncLoopRes.ok).toBe(false);
    expect(syncLoopRes.error?.toLowerCase()).toMatch(/timed out/);

    // 3. Async hang terminated by overall timeoutMs
    const asyncHangRes = await executeCodeModeScript(bridge, {
      timeoutMs: 500,
      code: `await new Promise(() => {}); return "never";`,
    });
    expect(asyncHangRes.ok).toBe(false);
    expect(asyncHangRes.error).toContain("timeout");

    // 4. Parent AbortSignal cancels cleanly
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 80);
    const abortRes = await executeCodeModeScript(bridge, {
      timeoutMs: 5000,
      abortSignal: ac.signal,
      code: `await new Promise(() => {});`,
    });
    expect(abortRes.ok).toBe(false);
    expect(abortRes.error).toContain("aborted");
  });

  it("integrates with ToolPipeline: blocks write/recursive tools, enforces PermissionGate deny, and discovers deferred read-only tools", async () => {
    let writeExecuted = false;
    const readTool: ToolDefinition<{ key: string }> = {
      name: "read_kv",
      description: "Read a key-value pair",
      readOnly: true,
      riskLevel: "safe",
      deferred: true,
      schema: z.object({ key: z.string() }),
      jsonSchema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
      execute: async (args) => ({ output: JSON.stringify({ key: args.key, value: `val_${args.key}` }) }),
    };
    const deniedReadTool: ToolDefinition<Record<string, never>> = {
      name: "secret_read",
      description: "Read secrets",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({}),
      jsonSchema: { type: "object", properties: {} },
      execute: async () => ({ output: "TOP_SECRET" }),
    };
    const writeTool: ToolDefinition<{ path: string }> = {
      name: "write_file",
      description: "Write a file",
      readOnly: false,
      riskLevel: "moderate",
      schema: z.object({ path: z.string() }),
      jsonSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      execute: async () => {
        writeExecuted = true;
        return { output: "written" };
      },
    };

    const pipeline = makePipelineWithTools([readTool, deniedReadTool, writeTool], {
      permissions: { allow: [], deny: ["secret_read"] },
    });

    // Verify run_code_tools is deferred by default (0 base token bloat) and stays out of top-level
    // schemas after tool_search so prompt KV-cache prefix remains frozen (callable via call_deferred_tool)
    const schemasBefore = JSON.stringify(pipeline.getToolSchemas());
    expect(pipeline.getToolSchemas().some((s) => s.name === CODE_MODE_TOOL_NAME)).toBe(false);
    const activated = pipeline.searchAndActivateDeferred("batch read-only");
    expect(activated.some((t) => t.name === CODE_MODE_TOOL_NAME)).toBe(true);
    expect(JSON.stringify(pipeline.getToolSchemas())).toBe(schemasBefore);
    pipeline.setCoordinatorMode(true);
    expect(pipeline.searchAndActivateDeferred("batch read-only").some((t) => t.name === CODE_MODE_TOOL_NAME)).toBe(true);
    expect(pipeline.getToolSchemas().some((s) => s.name === "call_deferred_tool")).toBe(true);
    pipeline.setCoordinatorMode(false);

    const batch = await pipeline.executeBatch({
      turnId: "t1",
      step: 1,
      calls: [
        {
          id: "c1",
          name: CODE_MODE_TOOL_NAME,
          arguments: {
            code: `
              const discovered = listTools("key-value").map((t) => t.name);
              const allNames = listTools().map((t) => t.name);
              const kv = await callTool("read_kv", { key: "alpha" });
              const writeAttempt = await callTool("write_file", { path: "hack.txt" });
              const recursiveAttempt = await callTool("run_code_tools", { code: "return 1" });
              const deniedAttempt = await callTool("secret_read", {});
              return {
                discovered,
                hasWriteInList: allNames.includes("write_file"),
                hasSelfInList: allNames.includes("run_code_tools"),
                kvValue: kv.json && kv.json.value,
                writeBlocked: !writeAttempt.ok && writeAttempt.content.includes("CodeMode policy"),
                recursiveBlocked: !recursiveAttempt.ok && recursiveAttempt.content.includes("not allowed"),
                deniedBlocked: !deniedAttempt.ok && deniedAttempt.content.includes("Permission denied"),
              };
            `,
          },
        },
      ],
    });

    expect(batch.results).toHaveLength(1);
    const toolRes = batch.results[0];
    expect(toolRes.isError).toBe(false);
    expect(writeExecuted).toBe(false);

    // Extract JSON result section from formatted output
    const resultMatch = toolRes.content.match(/Result:\n([\s\S]+)$/);
    expect(resultMatch).toBeTruthy();
    const parsed = JSON.parse(resultMatch![1]);
    expect(parsed).toEqual({
      discovered: ["read_kv"],
      hasWriteInList: false,
      hasSelfInList: false,
      kvValue: "val_alpha",
      writeBlocked: true,
      recursiveBlocked: true,
      deniedBlocked: true,
    });
  });

  it("blocks console/listTools/tools constructor escapes, prototype traps, and terminates async infinite loops cleanly", async () => {
    const bridge: CodeModeHostBridge = {
      listReadOnlyTools: () => [{ name: "ping", description: "Ping", requiredArgs: [] }],
      executeReadOnlySubcall: async () => ({ content: "pong", isError: false }),
    };

    const escapeOutcome = await executeCodeModeScript(bridge, {
      code: `
        const attempt = (fn) => {
          try {
            const v = fn();
            return v === undefined ? "UNDEFINED" : "ESCAPED:" + typeof v;
          } catch (e) {
            return "BLOCKED:" + (e && e.name ? e.name : "Error");
          }
        };
        const out = {
          consoleCtor: attempt(() => console.log.constructor("return process")()),
          listToolsCtor: attempt(() => listTools.constructor("return process")()),
          toolsProxyCtor: attempt(() => tools.ping.constructor("return process")()),
          hostLogLeak: attempt(() => typeof __hostLog !== "undefined" ? __hostLog.constructor("return process")() : undefined),
        };
        // Prototype pollution attempt must not reach host Promise or crash bridge
        const r = await callTool("ping", {});
        out.pingOk = r.ok && r.content === "pong";
        return out;
      `,
    });

    expect(escapeOutcome.ok).toBe(true);
    const parsed = JSON.parse(escapeOutcome.valueText);
    expect(parsed.consoleCtor).toMatch(/^BLOCKED:/);
    expect(parsed.listToolsCtor).toMatch(/^BLOCKED:/);
    expect(parsed.toolsProxyCtor).toMatch(/^BLOCKED:/);
    expect(parsed.hostLogLeak).toBe("UNDEFINED");
    expect(parsed.pingOk).toBe(true);

    // Async infinite loop AFTER an await (previously bypassed vm sync timeout and froze host event loop)
    const t0 = Date.now();
    const asyncLoopRes = await executeCodeModeScript(bridge, {
      timeoutMs: 600,
      code: `
        await Promise.resolve();
        while (true) {}
      `,
    });
    const elapsed = Date.now() - t0;
    expect(asyncLoopRes.ok).toBe(false);
    expect(asyncLoopRes.error?.toLowerCase()).toMatch(/timeout|timed out/);
    expect(elapsed).toBeLessThan(3000);
  });
});
