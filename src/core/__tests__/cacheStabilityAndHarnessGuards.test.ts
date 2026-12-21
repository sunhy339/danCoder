import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { DanCoderConfig, LLMProvider, LLMRequestPayload, StreamChunk } from "../../contracts/types.js";
import { ContextManager } from "../contextManager.js";
import { AgentEventBus } from "../eventBus.js";
import { ReActLoop } from "../reactLoop.js";
import { serializeToolCallArgumentsForHistory } from "../llmProvider.js";
import { SessionStore } from "../sessionStore.js";
import { isSubagentWorktreeCleanAndMerged } from "../../extensions/subagentLifecycle.js";
import type { ToolPipeline } from "../../tools/toolPipeline.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("Prompt-cache stability & Harness live-test fixes", () => {
  it("keeps microCompact frozen cutoff stable across consecutive steps above 65% to protect KV-cache", async () => {
    const dir = makeTempDir("dc-cache-hyst-");
    try {
      const cfg = {
        workspaceRoot: dir,
        sessionsDir: dir,
        apiKey: "k",
        baseUrl: "http://localhost",
        model: "test-model",
        reasoningEffort: "medium",
        permissionMode: "bypass",
        sandboxMode: "local",
        maxContextTokens: 8_000,
        compactThresholdRatio: 0.85,
        maxStepsPerTurn: 10,
        toolTimeoutMs: 5000,
        providers: [],
      } as unknown as DanCoderConfig;
      const cm = new ContextManager(cfg);
      const sess = new SessionStore(dir, dir, "test-model");
      await sess.appendMessageAsync({ role: "user", content: "Inspect files", timestamp: Date.now() });
      for (let i = 0; i < 6; i++) {
        await sess.appendMessageAsync({
          role: "assistant",
          content: "",
          toolCalls: [{ id: `c${i}`, name: "read_file", arguments: { path: `f${i}.ts` } }],
          timestamp: Date.now(),
        });
        await sess.appendToolResultsAsync([
          { role: "tool", toolCallId: `c${i}`, toolName: "read_file", content: `x${i}`.repeat(1600), timestamp: Date.now() },
        ]);
      }

      const first = cm.buildPayload(sess, []);
      const cutoff1 = cm.getFrozenMaskCutoff(sess.sessionId);
      expect(cutoff1).toBeGreaterThan(0);

      // Append 1 more step (2 messages) while still between 65% and 76%: cutoff MUST NOT slide!
      await sess.appendMessageAsync({
        role: "assistant",
        content: "",
        toolCalls: [{ id: "c_next", name: "read_file", arguments: { path: "next.ts" } }],
        timestamp: Date.now(),
      });
      await sess.appendToolResultsAsync([
        { role: "tool", toolCallId: "c_next", toolName: "read_file", content: "short", timestamp: Date.now() },
      ]);
      const second = cm.buildPayload(sess, []);
      expect(cm.getFrozenMaskCutoff(sess.sessionId)).toBe(cutoff1);
      expect(second.payload.messages.slice(0, first.payload.messages.length)).toEqual(first.payload.messages);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("serializeToolCallArgumentsForHistory preserves exact rawArguments byte-for-byte", () => {
    const raw = '{  "b": 2, "a": 1 }';
    expect(
      serializeToolCallArgumentsForHistory({ id: "t1", name: "read_file", arguments: { a: 1, b: 2 }, rawArguments: raw }),
    ).toBe(raw);
  });

  it("injects a one-time [STEP-BUDGET] soft warning 2 steps before maxStepsPerTurn", async () => {
    const dir = makeTempDir("dc-step-budget-");
    try {
      const cfg = {
        workspaceRoot: dir,
        sessionsDir: dir,
        apiKey: "k",
        baseUrl: "http://localhost",
        model: "test-model",
        reasoningEffort: "low",
        permissionMode: "bypass",
        sandboxMode: "local",
        maxContextTokens: 64_000,
        compactThresholdRatio: 0.85,
        maxStepsPerTurn: 5,
        toolTimeoutMs: 5000,
        providers: [],
      } as unknown as DanCoderConfig;
      const seenPayloads: LLMRequestPayload[] = [];
      let callNum = 0;
      const provider: LLMProvider = {
        name: "mock",
        async *stream(payload: LLMRequestPayload): AsyncIterable<StreamChunk> {
          seenPayloads.push(payload);
          callNum += 1;
          if (callNum <= 3) {
            yield { type: "tool_call_delta", index: 0, id: `tc_${callNum}`, name: "noop_tool", argumentsDelta: "{}" };
            yield { type: "tool_call_done", index: 0 };
            yield { type: "done", finishReason: "tool_calls" };
          } else {
            yield { type: "text_delta", delta: "Final summary verified." };
            yield { type: "done", finishReason: "stop" };
          }
        },
        async listModels() { return ["test-model"]; },
      };

      const bus = new AgentEventBus();
      const pipeline = {
        getToolSchemas: () => [{ name: "noop_tool", description: "noop", parameters: { type: "object", properties: {} } }],
        executeBatch: async (b: { turnId: string; step: number; calls: Array<{ id: string; name: string }> }) => ({
          turnId: b.turnId,
          step: b.step,
          results: b.calls.map((c) => ({ callId: c.id, toolName: c.name, content: "ok", isError: false, durationMs: 1 })),
        }),
      } as unknown as ToolPipeline;
      const loop = new ReActLoop(cfg, new ContextManager(cfg), provider, pipeline, bus, () => [], () => 0);
      const sess = new SessionStore(dir, dir, "test-model");
      const res = await loop.runTurn(sess, "Do work", new AbortController().signal);
      expect(res.finalText).toContain("Final summary verified.");

      // Step 3 (stepLimit - 2 = 3) should have received the [STEP-BUDGET] reminder exactly once
      const budgetCount = seenPayloads[2]!.messages.filter((m) => m.content.includes("[STEP-BUDGET]")).length;
      expect(budgetCount).toBe(1);
      const budgetCountStep4 = seenPayloads[3]!.messages.filter((m) => m.content.includes("[STEP-BUDGET]")).length;
      expect(budgetCountStep4).toBe(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("isSubagentWorktreeCleanAndMerged returns false for dirty/unmerged worktrees and true after cherry-pick", () => {
    const dir = makeTempDir("dc-wt-clean-");
    const wtDir = path.join(dir, "wt-sub");
    const repoDir = path.join(dir, "repo");
    fs.mkdirSync(repoDir, { recursive: true });
    const git = (args: string[], cwd = repoDir) =>
      execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
    try {
      git(["init", "-q"]);
      git(["config", "user.name", "Test"]);
      git(["config", "user.email", "t@t.local"]);
      fs.writeFileSync(path.join(repoDir, "a.txt"), "base\n");
      git(["add", "a.txt"]);
      git(["commit", "-q", "-m", "init"]);

      git(["worktree", "add", "-q", "-b", "dancoder-sub-t1", wtDir]);
      fs.writeFileSync(path.join(wtDir, "b.txt"), "feature\n");
      // Uncommitted file -> NOT clean
      expect(isSubagentWorktreeCleanAndMerged(wtDir, "dancoder-sub-t1", repoDir)).toBe(false);

      git(["add", "b.txt"], wtDir);
      git(["commit", "-q", "-m", "feat"], wtDir);
      // Committed on branch but NOT merged into main HEAD -> NOT safe to delete
      expect(isSubagentWorktreeCleanAndMerged(wtDir, "dancoder-sub-t1", repoDir)).toBe(false);

      // Cherry-pick onto main -> NOW clean AND already in HEAD
      const sha = git(["rev-parse", "dancoder-sub-t1"]);
      git(["cherry-pick", sha]);
      expect(isSubagentWorktreeCleanAndMerged(wtDir, "dancoder-sub-t1", repoDir)).toBe(true);
    } finally {
      try { git(["worktree", "remove", "--force", wtDir]); } catch {}
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
