import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildVerifierPrompt, parseVerifierVerdict, VerifierGate } from "../verifierGate.js";
import { ReActLoop } from "../../core/reactLoop.js";
import { ContextManager } from "../../core/contextManager.js";
import { SessionStore } from "../../core/sessionStore.js";
import { AgentEventBus } from "../../core/eventBus.js";
import type { DanCoderConfig, LLMProvider, StreamChunk, ToolCallBatch } from "../../contracts/types.js";

function makeConfig(root: string, overrides?: Partial<DanCoderConfig>): DanCoderConfig {
  return {
    workspaceRoot: root,
    sessionsDir: path.join(root, "sessions"),
    baseUrl: "http://127.0.0.1:0",
    apiKey: "test-key",
    model: "main-model",
    fastModel: "fast-verifier-model",
    autoVerify: true,
    reasoningEffort: "none",
    permissionMode: "bypass",
    sandboxMode: "local",
    dockerImage: "node:20",
    maxContextTokens: 64000,
    compactThresholdRatio: 0.85,
    maxStepsPerTurn: 10,
    toolOutputMaxLines: 200,
    toolOutputMaxBytes: 16384,
    toolTimeoutMs: 10000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
    ...overrides,
  };
}

describe("Block 10: Independent Read-Only Verifier Gate", () => {
  it("parses raw JSON, fenced JSON, invariant mismatches, and prose fallback cleanly", () => {
    const clean = parseVerifierVerdict(
      '{"passed":true,"summary":"All criteria met","blockingIssues":[],"suggestions":["Add JSDoc"]}',
    );
    expect(clean.passed).toBe(true);
    expect(clean.suggestions).toEqual(["Add JSDoc"]);

    // Invariant: non-empty blockingIssues forces passed=false even if model mistakenly wrote passed=true
    const mismatch = parseVerifierVerdict(
      '```json\n{"passed":true,"summary":"Looks okay","blockingIssues":["Missing error handling in save()"]}\n```',
    );
    expect(mismatch.passed).toBe(false);
    expect(mismatch.blockingIssues).toEqual(["Missing error handling in save()"]);

    const proseFail = parseVerifierVerdict("FAILED:\n- Forgot to export helper function\n- Missing null check");
    expect(proseFail.passed).toBe(false);
    expect(proseFail.blockingIssues.length).toBeGreaterThanOrEqual(1);
  });

  it("builds structured audit prompts and executes verify_work via fastModel", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-verifier-"));
    try {
      fs.writeFileSync(path.join(tmpDir, "a.ts"), "export const x = 1;\n", "utf8");
      const cfg = makeConfig(tmpDir);
      let seenModel = "";
      let seenPrompt = "";

      const mockProvider: LLMProvider = {
        name: "mock-verifier",
        async *stream(payload): AsyncIterable<StreamChunk> {
          seenModel = payload.model;
          seenPrompt = payload.messages[0]?.content ?? "";
          yield {
            type: "text_delta",
            delta: JSON.stringify({
              passed: false,
              summary: "Missing export y",
              blockingIssues: ["a.ts does not export y"],
              suggestions: [],
            }),
          };
          yield { type: "done", finishReason: "stop" };
        },
      };

      const gate = new VerifierGate();
      const tool = gate.createTool({
        config: cfg,
        getProvider: () => mockProvider,
        getPlanSnapshot: () => "- [x] 1. Add x and y exports",
      });
      const res = await tool.execute(
        { goal: "Export both x and y in a.ts", modified_files: ["a.ts"] },
        { workspaceRoot: tmpDir, sessionId: "s1", sandbox: {} as any },
      );

      expect(seenModel).toBe("fast-verifier-model");
      expect(seenPrompt).toContain("Export both x and y");
      expect(seenPrompt).toContain("Add x and y exports");
      expect(seenPrompt).toContain("export const x = 1;");
      expect(res.isError).toBe(true);
      expect(res.output).toContain("a.ts does not export y");

      const promptCheck = buildVerifierPrompt(
        { workspaceRoot: tmpDir, userGoal: "Goal", modifiedPaths: ["a.ts", "b.ts"] },
        "+line",
      );
      expect(promptCheck).toContain("Modified Files (2)");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("blocks premature completion in ReActLoop when independent verifier fails, then completes after fix", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-vgate-loop-"));
    try {
      const cfg = makeConfig(tmpDir, { autoVerify: true });
      const eventBus = new AgentEventBus();
      const session = new SessionStore(cfg.sessionsDir, "sess_vg", cfg.model);
      const ctxMgr = new ContextManager(cfg, []);

      let turnStep = 0;
      const provider: LLMProvider = {
        name: "mock-main",
        async *stream(): AsyncIterable<StreamChunk> {
          turnStep++;
          if (turnStep === 1) {
            // Modify 2 code files + run tests so auto-verification sensor is satisfied
            yield { type: "tool_call_delta", index: 0, id: "e1", name: "edit_file", argumentsDelta: '{"path":"a.ts"}' };
            yield { type: "tool_call_done", index: 0 };
            yield { type: "tool_call_delta", index: 1, id: "e2", name: "edit_file", argumentsDelta: '{"path":"b.ts"}' };
            yield { type: "tool_call_done", index: 1 };
            yield { type: "tool_call_delta", index: 2, id: "sh1", name: "run_shell", argumentsDelta: '{"command":"npm test"}' };
            yield { type: "tool_call_done", index: 2 };
            yield { type: "done", finishReason: "tool_calls" };
            return;
          }
          if (turnStep === 2) {
            // Main agent tries to finish -> Verifier Gate should block this!
            yield { type: "text_delta", delta: "All done!" };
            yield { type: "done", finishReason: "stop" };
            return;
          }
          // Step 3: after receiving verifier blocking issue, main agent fixes & concludes
          yield { type: "text_delta", delta: "Fixed missing edge case and verified." };
          yield { type: "done", finishReason: "stop" };
        },
      };

      const fakePipeline = {
        getToolSchemas: () => [],
        executeBatch: async (batch: ToolCallBatch) => ({
          turnId: batch.turnId,
          step: batch.step,
          results: batch.calls.map((c) => ({
            callId: c.id,
            toolName: c.name,
            content: "ok",
            isError: false,
            durationMs: 5,
          })),
        }),
      };

      let verifierCalls = 0;
      const loop = new ReActLoop(
        cfg,
        ctxMgr,
        provider,
        fakePipeline,
        eventBus,
        () => [],
        () => 0,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async (_goal, paths) => {
          verifierCalls++;
          expect(paths).toEqual(["a.ts", "b.ts"]);
          return {
            passed: false,
            summary: "Edge case unhandled in b.ts",
            blockingIssues: ["b.ts throws on empty input"],
          };
        },
      );

      const res = await loop.runTurn(session, "Implement feature across a.ts and b.ts", new AbortController().signal);
      // Single-fire guard ensures verifier ran exactly once and blocked once
      expect(verifierCalls).toBe(1);
      expect(res.transitions).toContain("independent_verifier_gate");
      expect(res.finalText).toBe("Fixed missing edge case and verified.");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
