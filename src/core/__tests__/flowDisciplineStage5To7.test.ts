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
import { NativeOsSandbox, hasDangerousShellPrimitive, normalizePowerShellAltDashes } from "../../tools/sandbox.js";
import { formatZodValidationErrorForLLM } from "../../tools/toolCallAdapter.js";
import { ToolPipeline } from "../../tools/toolPipeline.js";
import { SkillLoader } from "../../extensions/skillLoader.js";
import { expandMcpEnvString, normalizeMcpToolName } from "../../extensions/mcpClient.js";
import { ImMessageBuffer } from "../../desktop/imBotManager.js";
import { isProxiedRequest } from "../../desktop/mobileGateway.js";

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

describe("Stage 8 & 9: LLM-friendly Zod errors & Skill session hooks (with once: true)", () => {
  it("formats Zod validation errors into missing, invalid, unexpected, and expected schema fields", () => {
    const schema = z
      .object({
        path: z.string().min(1),
        start_line: z.number().int().positive().optional(),
      })
      .strict();
    const parsed = schema.safeParse({ start_line: "bad", extra_key: 1 });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const msg = formatZodValidationErrorForLLM("read_file", parsed.error, {
        type: "object",
        properties: { path: { type: "string" }, start_line: { type: "integer" } },
        required: ["path"],
      });
      expect(msg).toContain("Missing required parameter(s): path");
      expect(msg).toContain("start_line (expected number, received string)");
      expect(msg).toContain("Unexpected parameter(s): extra_key");
      expect(msg).toContain("Expected schema fields: path (required), start_line");
    }
  });

  it("parses SKILL.md frontmatter hooks and executes one-shot (once: true) session hooks only once", async () => {
    const ws = makeTempDir("dc-skill-hooks-");
    const skillDir = path.join(ws, ".dancoder", "skills", "guard-shell");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      [
        "---",
        "name: guard-shell",
        "description: Adds a one-shot PreToolUse hook",
        "hooks:",
        "  - event: PostToolUse",
        "    matcher: read_file",
        "    command: echo skill-hook-fired",
        "    once: true",
        "---",
        "Skill body.",
      ].join("\n"),
      "utf8",
    );

    const loader = new SkillLoader(ws);
    const meta = loader.getSkill("guard-shell");
    expect(meta?.hooks).toHaveLength(1);
    expect(meta?.hooks?.[0]?.once).toBe(true);
    expect(meta?.hooks?.[0]?.event).toBe("PostToolUse");

    const engine = new HookEngine(ws);
    const loadTool = loader.createTool((m) => {
      for (const h of m.hooks ?? []) engine.addSessionCommandRule(h);
    });
    await loadTool.execute(
      { name: "guard-shell" },
      { workspaceRoot: ws, sessionId: "s-hook", sandbox: new NativeOsSandbox() },
    );
    expect(engine.getSessionCommandRules()).toHaveLength(1);

    // First PostToolUse fires the once:true hook and removes it
    const first = await engine.runPostToolUse("read_file", { path: "a.ts" }, "ok", false);
    expect(first.extraNotes?.some((n) => n.includes("skill-hook-fired"))).toBe(true);
    expect(engine.getSessionCommandRules()).toHaveLength(0);

    // Second PostToolUse does not fire again
    const second = await engine.runPostToolUse("read_file", { path: "a.ts" }, "ok", false);
    expect(second.extraNotes?.some((n) => n.includes("skill-hook-fired"))).toBeFalsy();
  });
});

describe("Stage 13: MCP env/name normalization, PS alt-dash security, IM debounce & proxy header detection", () => {
  it("expands ${VAR} and ${VAR:-default} and normalizes MCP tool names within 64 chars", () => {
    const res = expandMcpEnvString("Bearer ${MY_TOKEN} @ ${HOST:-localhost}:${MISSING_VAR}", {
      MY_TOKEN: "secret-123",
    });
    expect(res.expanded).toBe("Bearer secret-123 @ localhost:${MISSING_VAR}");
    expect(res.missingVars).toEqual(["MISSING_VAR"]);

    expect(normalizeMcpToolName("my.server name", "get/user")).toBe("mcp__my_server_name__get_user");
    const longName = normalizeMcpToolName("very_long_mcp_server_namespace_alpha", "extremely_verbose_operation_identifier_beta_gamma");
    expect(longName.length).toBeLessThanOrEqual(64);
    expect(longName).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
  });

  it("normalizes PowerShell alternative dashes & slash prefixes to catch privilege escalation bypasses", () => {
    expect(normalizePowerShellAltDashes("Start-Process cmd \u2013Verb RunAs")).toContain("-Verb RunAs");
    expect(normalizePowerShellAltDashes("Start-Process cmd /Verb RunAs")).toContain("-Verb RunAs");
    expect(hasDangerousShellPrimitive("Start-Process cmd \u2014Verb RunAs")).toBeTruthy();
    expect(hasDangerousShellPrimitive("New-Object \u2015ComObject WScript.Shell")).toBeTruthy();
  });

  it("coalesces rapid IM messages in ImMessageBuffer and detects reverse-proxy trace headers", async () => {
    const flushed: string[] = [];
    const buf = new ImMessageBuffer(40);
    buf.push("tg:1", "first line", (m) => flushed.push(m));
    buf.push("tg:1", "second line", (m) => flushed.push(m));
    await new Promise((r) => setTimeout(r, 90));
    expect(flushed).toEqual(["first line\nsecond line"]);
    buf.clear();

    expect(isProxiedRequest({ host: "127.0.0.1:3847" })).toBe(false);
    expect(isProxiedRequest({ "x-forwarded-for": "203.0.113.5" })).toBe(true);
    expect(isProxiedRequest({ forwarded: "for=203.0.113.5" })).toBe(true);
  });
});
