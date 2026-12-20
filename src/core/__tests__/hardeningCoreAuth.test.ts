import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DanCoderConfig, LLMProvider, StreamChunk } from "../../contracts/types.js";
import { AgentEventBus } from "../eventBus.js";
import { ContextManager, buildPostCompactFileRestoreSection } from "../contextManager.js";
import { ReActLoop, type ToolPipelineExecutor } from "../reactLoop.js";
import { SessionStore } from "../sessionStore.js";
import {
  OAuthCredentialStore,
  OAuthRefreshingProvider,
  getOfficialAuthMeta,
  resolveFreshOfficialToken,
} from "../auth/index.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeConfig(workspaceRoot: string, overrides?: Partial<DanCoderConfig>): DanCoderConfig {
  return {
    workspaceRoot,
    sessionsDir: path.join(workspaceRoot, ".dancoder", "sessions"),
    apiKey: "test-key",
    baseUrl: "http://127.0.0.1:1/v1",
    model: "test-model",
    reasoningEffort: "none",
    permissionMode: "default",
    sandboxMode: "local",
    dockerImage: "node:22-alpine",
    maxContextTokens: 64_000,
    compactThresholdRatio: 0.8,
    maxStepsPerTurn: 0, // Default unlimited steps
    toolOutputMaxLines: 100,
    toolOutputMaxBytes: 16_000,
    toolTimeoutMs: 5_000,
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], deny: [] },
    providers: [],
    ...overrides,
  };
}

function makeScriptedProvider(steps: StreamChunk[][]): LLMProvider {
  let idx = 0;
  return {
    name: "scripted-mock",
    async *stream() {
      const current = steps[Math.min(idx++, steps.length - 1)] ?? [{ type: "done", finishReason: "stop" }];
      for (const chunk of current) {
        yield chunk;
      }
    },
  };
}

describe("Track 1 Hardening: Core Loop, ContextManager & OAuth", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fires ReActLoop recovery, verification, plan, stop-hook, and token-budget gates when maxStepsPerTurn === 0", async () => {
    const dir = makeTempDir("dancoder-react-unlimited-");
    const cfg = makeConfig(dir, { maxStepsPerTurn: 0, turnTokenBudget: 1000 });
    const bus = new AgentEventBus();
    const ctxMgr = new ContextManager(cfg);
    const session = new SessionStore(cfg.sessionsDir, dir, "unlimited-test");

    let stopHookCalls = 0;
    let streamStep = 0;
    const rawProvider = makeScriptedProvider([
      // Step 1: emits edit_file tool call to trigger verification gate later
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "tc1",
          name: "edit_file",
          argumentsDelta: JSON.stringify({ path: "src/app.ts", old_str: "a", new_str: "b" }),
        },
        { type: "tool_call_done", index: 0 },
        { type: "done", finishReason: "tool_calls" },
      ],
      // Step 2: cut off by max_output_tokens -> must fire max_output_tokens_recovery even with maxStepsPerTurn=0
      [
        { type: "text_delta", delta: "partial answer" },
        { type: "done", finishReason: "length" },
      ],
      // Step 3: tries to finish without verifying modified code -> must fire verification_gate
      [
        { type: "text_delta", delta: "Done editing." },
        { type: "done", finishReason: "stop" },
      ],
      // Step 4: executes real verification command after Verification Gate block
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "tc2",
          name: "run_shell",
          argumentsDelta: JSON.stringify({ command: "npm test" }),
        },
        { type: "tool_call_done", index: 0 },
        { type: "done", finishReason: "tool_calls" },
      ],
      // Step 5: tries to finish while plan still incomplete -> must fire plan_completion_gate
      [
        { type: "text_delta", delta: "Verified." },
        { type: "done", finishReason: "stop" },
      ],
      // Step 6: plan now complete, stop hook blocks once -> must fire stop_hook_blocking
      [
        { type: "text_delta", delta: "All tasks done." },
        { type: "usage", usage: { promptTokens: 100, completionTokens: 100, totalTokens: 200 } },
        { type: "done", finishReason: "stop" },
      ],
      // Step 7: stop hook passed, token budget continues once (used=200 < 90% of 1000) -> fires token_budget_continuation
      [
        { type: "text_delta", delta: "More detail." },
        { type: "usage", usage: { promptTokens: 100, completionTokens: 100, totalTokens: 200 } },
        { type: "done", finishReason: "stop" },
      ],
      // Step 8: budget reached (used=1150 >= 1000) -> clean finish
      [
        { type: "text_delta", delta: "Final complete answer." },
        { type: "usage", usage: { promptTokens: 100, completionTokens: 950, totalTokens: 1050 } },
        { type: "done", finishReason: "stop" },
      ],
    ]);
    const provider: LLMProvider = {
      name: rawProvider.name,
      async *stream(payload) {
        streamStep += 1;
        yield* rawProvider.stream(payload);
      },
    };

    const pipeline: ToolPipelineExecutor = {
      getToolSchemas: () => [],
      executeBatch: async (batch) => ({
        turnId: batch.turnId,
        step: batch.step,
        results: batch.calls.map((c) => ({
          callId: c.id,
          toolName: c.name,
          content: "ok",
          isError: false,
          durationMs: 1,
        })),
      }),
    };

    const loop = new ReActLoop(
      cfg,
      ctxMgr,
      provider,
      pipeline,
      bus,
      () => [],
      () => 0,
      undefined,
      undefined,
      undefined,
      undefined,
      () => {
        const count = streamStep <= 5 ? 1 : 0;
        return {
          incompleteCount: count,
          snapshot: "",
          incompleteSummary: count > 0 ? "- finish task 1" : "",
        };
      },
      async () => {
        stopHookCalls += 1;
        if (stopHookCalls === 1) {
          return { block: true, reason: "Add final checklist" };
        }
        return { block: false };
      },
    );

    const res = await loop.runTurn(session, "Implement and verify", new AbortController().signal);
    expect(res.aborted).toBe(false);
    expect(res.finalText).toBe("Final complete answer.");
    expect(res.transitions).toContain("max_output_tokens_recovery");
    expect(res.transitions).toContain("verification_gate");
    expect(res.transitions).toContain("plan_completion_gate");
    expect(res.transitions).toContain("stop_hook_blocking");
    expect(res.transitions).toContain("token_budget_continuation");
  });

  it("aborts empty-response retry sleep immediately when abortSignal fires", async () => {
    const dir = makeTempDir("dancoder-react-abort-sleep-");
    const cfg = makeConfig(dir, { maxStepsPerTurn: 0 });
    const bus = new AgentEventBus();
    const ctxMgr = new ContextManager(cfg);
    const session = new SessionStore(cfg.sessionsDir, dir, "abort-sleep");
    const ac = new AbortController();

    const provider: LLMProvider = {
      name: "empty-mock",
      async *stream() {
        setTimeout(() => ac.abort(), 40);
        yield { type: "done", finishReason: "stop" };
      },
    };
    const pipeline: ToolPipelineExecutor = {
      getToolSchemas: () => [],
      executeBatch: async (b) => ({ turnId: b.turnId, step: b.step, results: [] }),
    };

    const loop = new ReActLoop(cfg, ctxMgr, provider, pipeline, bus, () => [], () => 0);
    const t0 = Date.now();
    const res = await loop.runTurn(session, "hello", ac.signal);
    const elapsed = Date.now() - t0;
    expect(res.aborted).toBe(true);
    expect(elapsed).toBeLessThan(600);
  });

  it("ContextManager preserves images on merged user messages, loads DANCODER.md, and excludes secrets from post-compact restore", () => {
    const dir = makeTempDir("dancoder-ctx-hardening-");
    fs.writeFileSync(path.join(dir, "DANCODER.md"), "# Project Custom Rules\nAlways use strict mode.\n", "utf8");
    fs.writeFileSync(path.join(dir, ".env"), "SECRET_KEY=topsecret\n", "utf8");
    fs.writeFileSync(path.join(dir, ".env.local"), "API_TOKEN=secret2\n", "utf8");
    fs.writeFileSync(path.join(dir, "server.key"), "PRIVATE KEY DATA\n", "utf8");
    fs.writeFileSync(path.join(dir, "cert.pem"), "PEM DATA\n", "utf8");
    fs.writeFileSync(path.join(dir, "aws_credentials.json"), '{"key":"secret"}\n', "utf8");
    fs.writeFileSync(path.join(dir, "id_rsa"), "SSH PRIVATE KEY\n", "utf8");
    fs.writeFileSync(path.join(dir, "id_ed25519"), "SSH ED25519 KEY\n", "utf8");
    fs.writeFileSync(path.join(dir, "safe.ts"), "export const ok = true;\n", "utf8");

    const cfg = makeConfig(dir);
    const ctxMgr = new ContextManager(cfg);

    // 1. DANCODER.md loaded into stable prefix
    expect(ctxMgr.getStablePrefix()).toContain("Project Rules (DANCODER.md):");
    expect(ctxMgr.getStablePrefix()).toContain("Always use strict mode.");

    // 2. normalizeMessages preserves and concatenates images on consecutive user messages
    const img1 = { path: "a.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAA" };
    const img2 = { path: "b.png", mimeType: "image/png", dataUrl: "data:image/png;base64,BBB" };
    const normalized = ctxMgr.normalizeMessages([
      { role: "user", content: "first", images: [img1] },
      { role: "user", content: "second", images: [img2] },
    ]);
    expect(normalized).toHaveLength(1);
    expect(normalized[0].content).toBe("first\n\nsecond");
    expect(normalized[0].images).toEqual([img1, img2]);

    // 3. buildPostCompactFileRestoreSection skips all sensitive secret files
    const restored = buildPostCompactFileRestoreSection(
      [".env", ".env.local", "server.key", "cert.pem", "aws_credentials.json", "id_rsa", "id_ed25519", "safe.ts"],
      dir,
    );
    expect(restored).toContain("safe.ts");
    expect(restored).not.toContain("topsecret");
    expect(restored).not.toContain("secret2");
    expect(restored).not.toContain("PRIVATE KEY");
    expect(restored).not.toContain("PEM DATA");
    expect(restored).not.toContain("aws_credentials");
    expect(restored).not.toContain("ED25519");
  });

  it("single-flights concurrent OAuth token refreshes and respects OAuthRefreshingProvider baseUrl precedence", async () => {
    const dir = makeTempDir("dancoder-oauth-lock-");
    const store = new OAuthCredentialStore(path.join(dir, "oauth.json"));
    store.save({
      providerId: "chatgpt",
      accessToken: "expired-token",
      refreshToken: "rt-1",
      expiresAt: Date.now() - 10_000,
      obtainedAt: Date.now() - 60_000,
    });

    let fetchCalls = 0;
    const origFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      fetchCalls += 1;
      await new Promise((r) => setTimeout(r, 40));
      return new Response(
        JSON.stringify({ access_token: "fresh-token", refresh_token: "rt-2", expires_in: 3600 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    try {
      const [r1, r2, r3] = await Promise.all([
        resolveFreshOfficialToken("chatgpt", store),
        resolveFreshOfficialToken("chatgpt", store),
        resolveFreshOfficialToken("chatgpt", store),
      ]);
      expect(fetchCalls).toBe(1);
      expect(r1.token).toBe("fresh-token");
      expect(r2.token).toBe("fresh-token");
      expect(r3.token).toBe("fresh-token");

      // Legacy qwen meta does not throw
      expect(getOfficialAuthMeta("qwen").id).toBe("qwen");

      // OAuthRefreshingProvider uses fresh.baseUrl when present
      let capturedBase = "";
      const adapter = new OAuthRefreshingProvider(
        "chatgpt",
        "https://fallback.example/v1",
        ({ baseUrl }) => {
          capturedBase = baseUrl;
          return {
            name: "mock",
            async *stream() {
              yield { type: "done", finishReason: "stop" };
            },
            async listModels() {
              return ["gpt-5"];
            },
          };
        },
        undefined,
        store,
      );
      await adapter.listModels();
      expect(capturedBase).toBe("https://chatgpt.com/backend-api/codex");
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
