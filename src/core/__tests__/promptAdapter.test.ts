import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DanCoderConfig } from "../../contracts/types.js";
import { ContextManager } from "../contextManager.js";
import { buildAdaptedBasePrompt, detectModelFamily } from "../promptAdapter.js";

const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    try {
      fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("Stage 2: Model-Aware Layered Prompt Adaptation", () => {
  it("classifies frontier, reasoning-open, and compact-local models accurately", () => {
    expect(detectModelFamily("claude-sonnet-4-5")).toBe("frontier-anthropic");
    expect(detectModelFamily("gpt-5.2")).toBe("frontier-openai");
    expect(detectModelFamily("gpt-6.2-sol")).toBe("frontier-openai");
    expect(detectModelFamily("gpt-6.3-astra")).toBe("frontier-openai");
    expect(detectModelFamily("o3-mini")).toBe("frontier-openai");
    expect(detectModelFamily("gemini-2.5-pro")).toBe("frontier-gemini");
    expect(detectModelFamily("deepseek-chat")).toBe("reasoning-open");
    expect(detectModelFamily("qwen3-coder-plus")).toBe("reasoning-open");
    expect(detectModelFamily("qwen2.5-coder-7b")).toBe("compact-local");
    expect(detectModelFamily("ollama/llama3-8b")).toBe("compact-local");
    expect(detectModelFamily("unknown-custom-model")).toBe("generic");
  });

  it("adapts shell rules to OS platform and tailors guardrails per model family", () => {
    const winPrompt = buildAdaptedBasePrompt({ model: "claude-opus-4", platform: "win32" });
    const linuxPrompt = buildAdaptedBasePrompt({ model: "claude-opus-4", platform: "linux" });
    expect(winPrompt).toContain("Windows PowerShell 5.1");
    expect(winPrompt).toContain("Get-Content/Set-Content");
    expect(winPrompt).toContain("web_browser_*");
    expect(winPrompt).toContain("web_smoke_check");
    expect(winPrompt).toContain("unwired CLI flags/subcommands");
    expect(winPrompt).toContain("out-of-the-box runnable");
    expect(winPrompt).toContain("ask_user_question");
    expect(winPrompt).toContain("do NOT immediately block on check_subagent(wait=true)");
    expect(winPrompt).not.toContain("background=true, then check_subagent wait=true");
    expect(linuxPrompt).not.toContain("Windows PowerShell 5.1");
    expect(linuxPrompt).not.toContain("Get-Content/Set-Content");
    expect(linuxPrompt).toContain("Shell Discipline");

    const compactPrompt = buildAdaptedBasePrompt({ model: "qwen2.5-7b", platform: "linux" });
    expect(compactPrompt).toContain("Strict Step Discipline (compact-local)");
    expect(compactPrompt).toContain("Read before editing");

    const reasoningPrompt = buildAdaptedBasePrompt({ model: "deepseek-chat", platform: "linux" });
    expect(reasoningPrompt).toContain("Execution Guardrails (reasoning-open)");
    expect(reasoningPrompt).toContain("never print fake XML/JSON tool invocations");
  });

  it("caches stablePrefix per model in ContextManager and switches cleanly on modelOverride", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "dc-prompt-adapt-"));
    tmpDirs.push(ws);
    const config: DanCoderConfig = {
      apiKey: "k",
      baseUrl: "http://127.0.0.1:0",
      model: "claude-sonnet-4-5",
      workspaceRoot: ws,
      sessionsDir: path.join(ws, "sessions"),
      reasoningEffort: "none",
      permissionMode: "default",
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
    const cm = new ContextManager(config);
    const primary1 = cm.getStablePrefix();
    const primary2 = cm.getStablePrefix("claude-sonnet-4-5");
    const fallback = cm.getStablePrefix("qwen2.5-coder-7b");

    expect(primary1).toBe(primary2);
    expect(primary1).toContain("frontier-anthropic");
    expect(fallback).toContain("compact-local");
    expect(fallback).not.toBe(primary1);
  });
});
