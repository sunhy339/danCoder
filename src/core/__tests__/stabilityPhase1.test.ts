import fs from "node:fs";
import { resumeFingerprint } from "../../workflow/resume.js";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ContextLengthExceededError,
  ProviderHTTPError,
  isFallbackEligibleError,
  isRetryableStreamError,
} from "../providerErrors.js";
import { ProviderLimitError } from "../providerFetch.js";
import { trimWorkflowMessages } from "../contextRecovery.js";
import { AcpHarnessManager } from "../../extensions/acpHarnessManager.js";
import { AcpTimeoutError } from "../../extensions/acpProtocol.js";
import { WorkflowStore } from "../../workflow/workflowStore.js";
import type { ChatMessage } from "../../contracts/types.js";

describe("Phase 1 Stability & Fault Tolerance", () => {
  it("classifies transient stream stalls, 429/5xx, and timeouts as retryable & fallback-eligible", () => {
    expect(isRetryableStreamError(new Error("LLM stream idle timeout after 90s without data"))).toBe(true);
    expect(isRetryableStreamError(new ProviderLimitError("模型连续 120 秒无响应，已自动释放请求槽位"))).toBe(true);
    expect(isRetryableStreamError(new Error("socket hang up"))).toBe(true);
    // HTTP errors are already retried by fetchWithProviderRetry; ReActLoop sends them straight to fallbackModel
    expect(isRetryableStreamError(new ProviderHTTPError(503, "unavailable"))).toBe(false);
    expect(isRetryableStreamError(new ContextLengthExceededError("too many tokens"))).toBe(false);
    expect(isRetryableStreamError(new Error("Aborted"))).toBe(false);

    expect(isFallbackEligibleError(new ProviderHTTPError(429, "quota"))).toBe(true);
    expect(isFallbackEligibleError(new ProviderHTTPError(500, "internal"))).toBe(true);
    expect(isFallbackEligibleError(new ProviderLimitError("timeout"))).toBe(true);
    expect(isFallbackEligibleError(new Error("LLM stream idle timeout after 90s"))).toBe(true);
    expect(isFallbackEligibleError(new ContextLengthExceededError("prompt too long"))).toBe(false);
  });

  it("trims oversized older tool outputs in workflow messages while preserving recent tool pairs", () => {
    const big = "x".repeat(50_000);
    const messages: ChatMessage[] = [
      { role: "user", content: "initial goal" },
      { role: "assistant", content: "step 1", toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "a.ts" } }] },
      { role: "tool", toolCallId: "c1", content: big },
      { role: "assistant", content: "step 2", toolCalls: [{ id: "c2", name: "read_file", arguments: { path: "b.ts" } }] },
      { role: "tool", toolCallId: "c2", content: big },
      { role: "assistant", content: "step 3", toolCalls: [{ id: "c3", name: "read_file", arguments: { path: "c.ts" } }] },
      { role: "tool", toolCallId: "c3", content: big },
    ];
    const trimmed = trimWorkflowMessages(messages, 110_000);
    expect(trimmed).toBe(true);
    expect(messages[0].content).toBe("initial goal");
    // Latest tool output remains intact
    expect(messages[messages.length - 1].content.length).toBe(50_000);
    // Older tool output was compacted in-place
    expect(messages[2].content).toContain("older tool output trimmed");
    // Pass 2 drops oldest middle turns when still over a tighter budget
    expect(trimWorkflowMessages(messages, 60_000)).toBe(true);
    expect(messages.length).toBeLessThan(7);
  });

  it("throws AcpTimeoutError with partialText when local DanCoder node times out instead of returning done", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-p1-"));
    try {
      const mgr = new AcpHarnessManager(tmp, [], async (_prompt, signal) => {
        await new Promise<void>((resolve) => {
          if (signal?.aborted) return resolve();
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return { text: "partial progress before timeout", aborted: true };
      });
      await expect(
        mgr.runAgent("dancoder", "do slow task", { timeoutMs: 40 }),
      ).rejects.toSatisfy((err: unknown) => {
        return err instanceof AcpTimeoutError && err.partialText === "partial progress before timeout";
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("persists workflow run reports atomically and builds resume pinned maps from completed nodes", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-store-"));
    try {
      const store = new WorkflowStore(tmp);
      const target = { goal: "Ship feature", nodes: ["plan", "code"].map(id => ({ id, name: id, agent: "dancoder", promptTemplate: id })) };
      const report = {
        resumeFingerprint: resumeFingerprint(target),
        runId: "run_resume_1",
        workflowName: "Demo",
        goal: "Ship feature",
        createdAt: Date.now(),
        durationMs: 1200,
        ok: false,
        inProgress: true,
        nodes: [
          {
            nodeId: "plan",
            name: "Plan",
            agent: "dancoder",
            status: "done" as const,
            output: "plan ok",
            outputs: { text: "plan ok", isSuccess: true },
            durationMs: 500,
          },
          {
            nodeId: "code",
            name: "Code",
            agent: "dancoder",
            status: "error" as const,
            output: "partial code",
            error: "timed out",
            durationMs: 700,
          },
        ],
      };
      store.persistRunReport(report);
      const loaded = store.getRunReport("run_resume_1");
      expect(loaded?.runId).toBe("run_resume_1");
      const resume = store.buildResumePinnedMaps(loaded!, target);
      expect(resume.completedNodeIds).toEqual(["plan"]);
      expect(resume.pinnedOutputs).toEqual({ plan: "plan ok" });
      expect(resume.pinnedStructuredOutputs.plan).toEqual({ text: "plan ok", isSuccess: true });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
