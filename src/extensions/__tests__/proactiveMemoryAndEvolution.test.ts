import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ChatMessage, LLMProvider, StreamChunk } from "../../contracts/types.js";
import { AgentEventBus } from "../../core/eventBus.js";
import { PermissionGate } from "../../tools/permissionGate.js";
import {
  AutoMemoryExtractor,
  hasProceduralResolutionTrajectory,
  hasUserCorrectionOrPreferenceSignal,
} from "../autoMemoryExtractor.js";
import { KnowledgeTelemetryStore } from "../knowledgeTelemetry.js";
import { MemoryStore, PROACTIVE_MEMORY_POLICY } from "../memoryStore.js";
import { SelfEvolver } from "../selfEvolver.js";
import { SkillLoader } from "../skillLoader.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMockProvider(responseText: string): LLMProvider {
  return {
    name: "mock",
    async *stream(): AsyncGenerator<StreamChunk> {
      yield { type: "text_delta", delta: responseText };
      yield { type: "done", finishReason: "stop" };
    },
  };
}

describe("Stage 3: Proactive Auto-Memory, Procedural Distillation & Telemetry-Driven Evolution", () => {
  it("always injects proactive memory policy on cold start and writes typed YAML frontmatter", () => {
    const dir = makeTempDir("dancoder-mem-cold-");
    try {
      const store = new MemoryStore(dir);
      // Cold start: MEMORY.md does not exist yet, but policy must still be injected
      const coldPrompt = store.buildPromptSection();
      expect(coldPrompt).toContain("Proactive Long-Term Memory Policy");
      expect(coldPrompt).toBe(PROACTIVE_MEMORY_POLICY);

      const savedPath = store.writeTopic(
        "feedback_novel_preferences",
        "一章一口气写完 2000-4000 字，不再逐拍停顿",
        "用户反馈逐拍提问太慢，后续每章直接一口气写完 2000-4000 字。",
        false,
        "feedback",
      );
      const raw = fs.readFileSync(savedPath, "utf8");
      expect(raw).toContain("---\ntype: feedback\n");
      expect(store.readIndex()).toContain("[feedback]");
      expect(store.buildPromptSection()).toContain("feedback_novel_preferences");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("auto-allows memory_write without prompting while still enforcing static deny rules", async () => {
    const dir = makeTempDir("dancoder-mem-perm-");
    try {
      const store = new MemoryStore(dir);
      const writeTool = store.createTools().find((t) => t.name === "memory_write")!;
      expect(writeTool.riskLevel).toBe("safe");

      const bus = new AgentEventBus();
      const gateDefault = new PermissionGate("default", bus);
      expect(gateDefault.wouldAutoAllow(writeTool, { topic: "feedback_a", summary: "s", content: "c" })).toBe(true);
      const resDefault = await gateDefault.authorize(
        { id: "c1", name: "memory_write", arguments: { topic: "feedback_a", summary: "s", content: "c" } },
        writeTool,
        { topic: "feedback_a", summary: "s", content: "c" },
      );
      expect(resDefault.decision).toBe("allow");

      // Static deny rule must STILL block memory_write
      const gateDenied = new PermissionGate("default", bus, { allow: [], deny: ["memory_write"] });
      expect(gateDenied.wouldAutoAllow(writeTool, { topic: "feedback_a", summary: "s", content: "c" })).toBe(false);
      const resDenied = await gateDenied.authorize(
        { id: "c2", name: "memory_write", arguments: { topic: "feedback_a", summary: "s", content: "c" } },
        writeTool,
        { topic: "feedback_a", summary: "s", content: "c" },
      );
      expect(resDenied.decision).toBe("deny");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fast-triggers AutoMemoryExtractor on user correction (2 msgs) and distills procedural trajectories", async () => {
    const dir = makeTempDir("dancoder-mem-extract-");
    try {
      const store = new MemoryStore(dir);
      const extractor = new AutoMemoryExtractor();

      const correctionMsgs: ChatMessage[] = [
        { role: "user", content: "一章大概2000-4000字，这样写太慢了" },
        { role: "assistant", content: "明白，改成一章一口气写完 2000-4000 字。" },
      ];
      expect(hasUserCorrectionOrPreferenceSignal(correctionMsgs)).toBe(true);

      const provider1 = makeMockProvider(
        JSON.stringify([
          {
            type: "feedback",
            topic: "feedback_novel_pacing",
            summary: "每章一口气写完 2000-4000 字",
            content: "不要逐拍停顿提问，每章直接完整输出 2000-4000 字。",
          },
        ]),
      );

      const res1 = await extractor.extractIfEligible({
        sessionId: "s-corr",
        messages: correctionMsgs,
        memoryStore: store,
        provider: provider1,
        config: { model: "test-model" },
      });
      expect(res1.ran).toBe(true);
      expect(res1.savedTopics).toEqual(["feedback_novel_pacing"]);
      expect(store.readTopic("feedback_novel_pacing")).toContain("type: feedback");

      // Multi-step error -> fix procedural trajectory
      const procMsgs: ChatMessage[] = [
        { role: "user", content: "修一下 Windows 打包失败" },
        { role: "assistant", content: "排查构建报错" },
        { role: "tool", toolName: "run_shell", content: "EXIT_CODE: 1\nError: EBUSY file locked", toolCallId: "t1" },
        { role: "tool", toolName: "run_shell", content: "Stopped locked DanCoder.exe", toolCallId: "t2" },
        { role: "tool", toolName: "run_shell", content: "Build succeeded", toolCallId: "t3" },
      ];
      expect(hasProceduralResolutionTrajectory(procMsgs)).toBe(true);

      const provider2 = makeMockProvider(
        JSON.stringify([
          {
            type: "procedural",
            topic: "procedural_win_pack_ebusy",
            summary: "Windows 打包 EBUSY 排查与恢复步骤",
            content: "## Trigger\nEBUSY on electron-builder\n## Steps\nStop running release/DanCoder.exe before rebuild.",
          },
        ]),
      );

      const res2 = await extractor.extractIfEligible({
        sessionId: "s-proc",
        messages: procMsgs,
        memoryStore: store,
        provider: provider2,
        config: { model: "test-model" },
      });
      expect(res2.ran).toBe(true);
      expect(res2.savedTopics).toEqual(["procedural_win_pack_ebusy"]);
      expect(store.readTopic("procedural_win_pack_ebusy")).toContain("type: procedural");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("promotes high-hit procedural memories to SkillProposals and surfaces stale telemetry prune suggestions", async () => {
    const dir = makeTempDir("dancoder-evolve-telemetry-");
    try {
      const sessionsDir = path.join(dir, ".dancoder", "sessions");
      fs.mkdirSync(sessionsDir, { recursive: true });
      const memoryStore = new MemoryStore(dir);
      const telemetry = new KnowledgeTelemetryStore(dir);
      const skillLoader = new SkillLoader(dir);

      memoryStore.writeTopic(
        "procedural_win_ebusy_fix",
        "Windows 打包锁文件修复流程",
        "先停止 release 目录下的 DanCoder.exe 进程，再执行 electron-builder 打包。",
        false,
        "procedural",
      );
      memoryStore.writeTopic(
        "project_unused_note",
        "一条从未命中的旧记忆",
        "旧笔记内容",
        false,
        "project",
      );

      // Simulate 4 hits on the procedural memory, 0 hits on the unused memory
      for (let i = 0; i < 4; i++) {
        telemetry.recordHit("memory", "procedural_win_ebusy_fix", "relevant_recall");
      }

      const evolver = new SelfEvolver(dir);
      const report = await evolver.runEvolutionCycle({
        workspaceRoot: dir,
        sessionsDir,
        skillLoader,
        knowledgeTelemetry: telemetry,
        memoryStore,
      });

      const promoted = report.skillProposals.find((p) => p.slug === "win-ebusy-fix");
      expect(promoted).toBeDefined();
      expect(promoted!.title).toContain("procedural_win_ebusy_fix");
      expect(promoted!.skillMarkdown).toContain("name: win-ebusy-fix");

      expect(report.pruneSuggestions.some((s) => s.includes("project_unused_note"))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
