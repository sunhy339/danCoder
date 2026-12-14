import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { queryUsageSummary, recordUsageEntry } from "../usageLedger.js";
import { AcpHarnessManager } from "../../extensions/acpHarnessManager.js";

describe("Phase 3 Unified Token & Observability Ledger", () => {
  it("records multi-source usage entries and aggregates totals, cache hit, TTFT, and daily budget alerts", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-obs-"));
    const ledgerPath = path.join(tmp, "usage-ledger.jsonl");
    try {
      const now = Date.now();
      recordUsageEntry(
        {
          ts: now - 1000,
          source: "chat",
          provider: "openai",
          model: "gpt-4o",
          promptTokens: 10_000,
          completionTokens: 2_000,
          cachedTokens: 6_000,
          ttftMs: 420,
          durationMs: 3200,
          toolCalls: 4,
          toolErrors: 1,
          ok: true,
        },
        ledgerPath,
      );
      recordUsageEntry(
        {
          ts: now,
          source: "workflow",
          provider: "deepseek",
          model: "deepseek-chat",
          promptTokens: 20_000,
          completionTokens: 5_000,
          cachedTokens: 10_000,
          ttftMs: 980,
          durationMs: 8500,
          toolCalls: 6,
          toolErrors: 0,
          ok: true,
          nodeName: "Backend Impl",
        },
        ledgerPath,
      );
      // Allow fire-and-forget async writes to flush
      await new Promise((r) => setTimeout(r, 80));

      const summary = queryUsageSummary({ days: 7, dailyBudgetUsd: 0.01, ledgerPath });
      expect(summary.totals.calls).toBe(2);
      expect(summary.totals.totalTokens).toBe(37_000);
      expect(summary.totals.cachedTokens).toBe(16_000);
      expect(summary.totals.cacheHitRate).toBe(Math.round((16_000 / 30_000) * 100));
      expect(summary.totals.avgTtftMs).toBe(700);
      expect(summary.totals.toolSuccessRate).toBe(90);
      expect(summary.bySource.map((s) => s.source).sort()).toEqual(["chat", "workflow"]);
      expect(summary.byModel.length).toBe(2);
      expect(summary.today.calls).toBe(2);
      expect(summary.today.budgetExceeded).toBe(true);
      expect(summary.daily.length).toBe(7);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("propagates per-node token usage & cost and aggregates pipeline totalUsage/totalCostUsd", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-wf-obs-"));
    try {
      const mgr = new AcpHarnessManager(tmp, [], async (prompt) => ({
        text: `ok:${prompt.slice(0, 10)}`,
        usage: { promptTokens: 4000, completionTokens: 1000, totalTokens: 5000, cachedTokens: 2000 },
        steps: 3,
        toolCalls: 2,
        toolErrors: 0,
        model: "gpt-4o",
        provider: "openai",
        ttftMs: 350,
      }));
      const report = await mgr.runPipeline({
        workflowName: "ObsPipeline",
        goal: "measure tokens",
        nodes: [
          { id: "n1", name: "Node 1", agent: "dancoder", permissionMode: "chat", promptTemplate: "A" },
          { id: "n2", name: "Node 2", agent: "dancoder", permissionMode: "chat", promptTemplate: "B", dependsOn: ["n1"] },
        ],
      });
      expect(report.ok).toBe(true);
      expect(report.nodes[0].usage?.totalTokens).toBe(5000);
      expect(report.nodes[0].ttftMs).toBe(350);
      expect(report.nodes[0].costUsd).toBeGreaterThan(0);
      expect(report.totalUsage?.totalTokens).toBe(10_000);
      expect(report.totalUsage?.cachedTokens).toBe(4_000);
      expect(report.totalCostUsd).toBeGreaterThan(0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
