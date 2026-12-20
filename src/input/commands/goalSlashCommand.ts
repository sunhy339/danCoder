/**
 * Goal Slash Command Handler (`/goal ...`).
 *
 * Extracted from AgentController to keep long-running goal orchestration
 * modular and independently readable.
 */

import type { DanCoderConfig, LLMProvider, SandboxBackend, TokenUsage } from "../../contracts/types.js";
import type { AgentEventBus } from "../../core/eventBus.js";
import { getEffectiveMaxContextTokens, type ContextManager } from "../../core/contextManager.js";
import { estimateUsageCostUsd } from "../../core/costEstimator.js";
import { collectAssistantStep } from "../../core/llmProvider.js";
import type { SessionStore } from "../../core/sessionStore.js";
import type { ToolPipeline } from "../../tools/toolPipeline.js";
import type { FileStateTracker } from "../../tools/fileStateTracker.js";
import { GoalRunner, parseGoalCommandArgs } from "../../extensions/goalRunner.js";

export interface GoalSlashCommandHost {
  config: DanCoderConfig;
  goalRunner: GoalRunner;
  eventBus: AgentEventBus;
  sandbox: SandboxBackend;
  provider: LLMProvider;
  contextManager: ContextManager;
  session: SessionStore;
  toolPipeline: ToolPipeline;
  fileStateTracker: FileStateTracker;
  runGoalTurn: (
    prompt: string,
    signal: AbortSignal,
    iteration: number,
    goalPreview: string,
  ) => Promise<{ finalText: string; aborted: boolean }>;
  buildDurableProgressAnchor: () => string | null;
  getCumulativeUsage: () => TokenUsage;
}

export async function executeGoalSlashCommand(
  host: GoalSlashCommandHost,
  arg: string,
): Promise<string> {
  const parsed = parseGoalCommandArgs(arg);
  if (parsed.subcommand === "help") {
    return host.goalRunner.formatStatusMarkdown(null);
  }
  if (parsed.subcommand === "status") {
    const activeId = host.goalRunner.getActiveGoalId();
    const rec = activeId ? host.goalRunner.loadRecord(activeId) : host.goalRunner.getLatestRecord();
    return host.goalRunner.formatStatusMarkdown(rec);
  }
  if (parsed.subcommand === "list") {
    const list = host.goalRunner.listRecords(12);
    if (list.length === 0) return host.goalRunner.formatStatusMarkdown(null);
    const icons: Record<string, string> = {
      running: "🟢",
      paused: "🟡",
      completed: "✅",
      failed: "❌",
      stopped: "⏹️",
    };
    return [
      "### 🎯 历史 Goal 长任务列表",
      ...list.map(
        (r) =>
          `- ${icons[r.status] ?? "•"} **${r.id}**（${r.iteration}/${r.maxIterations} 轮 · $${r.totalCostUsd.toFixed(4)}）· ${r.goal.slice(0, 80)}`,
      ),
      "",
      "恢复执行：`/goal resume <id>` · 查看详情：`/goal status`",
    ].join("\n");
  }
  if (parsed.subcommand === "pause") {
    const ok = host.goalRunner.requestPause();
    if (ok) {
      const snap = host.goalRunner.getActiveSnapshot();
      if (snap) host.eventBus.emit({ type: "goal_progress", ...snap });
      return "已请求优雅暂停：当前轮次与验收完成后会自动保存进度并暂停（随时可 `/goal resume` 继续）。";
    }
    return "当前没有正在运行的 `/goal` 长任务。";
  }
  if (parsed.subcommand === "stop") {
    return host.goalRunner.requestStop()
      ? "已发送立即停止信号，正在中止当前 `/goal` 长任务。"
      : "当前没有正在运行的 `/goal` 长任务。";
  }

  let targetRecord =
    parsed.subcommand === "resume"
      ? parsed.targetId
        ? host.goalRunner.loadRecord(parsed.targetId)
        : host.goalRunner.getLatestRecord()
      : null;

  if (parsed.subcommand === "resume") {
    if (!targetRecord) {
      return "未找到可恢复的历史 Goal，请先运行 `/goal <目标>` 启动一个新任务。";
    }
    if (targetRecord.status === "completed") {
      return `Goal \`${targetRecord.id}\` 已完成，无需恢复。`;
    }
    if (targetRecord.iteration >= targetRecord.maxIterations) {
      targetRecord.maxIterations += 5;
      host.goalRunner.saveRecord(targetRecord);
    }
  } else {
    if (!parsed.goalText) {
      return host.goalRunner.formatStatusMarkdown(host.goalRunner.getLatestRecord());
    }
    targetRecord = host.goalRunner.createRecord(parsed, true, host.config.verifyCommands);
  }

  const finalRec = await host.goalRunner.runGoal(targetRecord, {
    workspaceRoot: host.config.workspaceRoot,
    runTurn: async (prompt, signal, iteration) =>
      host.runGoalTurn(prompt, signal, iteration, targetRecord!.goal.slice(0, 80)),
    runVerifyShell: async (cmd, signal) => {
      const res = await host.sandbox.exec(cmd, {
        cwd: host.config.workspaceRoot,
        timeoutMs: Math.max(host.config.toolTimeoutMs, 120_000),
        abortSignal: signal,
      });
      const out = [res.stdout.trimEnd(), res.stderr.trimEnd()].filter(Boolean).join("\n");
      return { exitCode: res.exitCode, output: out || "(no output)" };
    },
    runIndependentVerifier: async (goalText, latestSummary, verifyOutput, signal) => {
      let gitStat = "";
      try {
        const gitCmd =
          process.platform === "win32"
            ? "git status --short; git diff --stat"
            : "git status --short && git diff --stat";
        const gRes = await host.sandbox.exec(gitCmd, {
          cwd: host.config.workspaceRoot,
          timeoutMs: 8000,
          abortSignal: signal,
        });
        if (gRes.exitCode === 0) {
          gitStat = gRes.stdout.trim().slice(0, 1500);
        }
      } catch {
        // non-git workspace is fine
      }
      const step = await collectAssistantStep(
        host.provider.stream({
          model: host.config.fastModel || host.config.model,
          reasoningEffort: "low",
          stablePrefix:
            "你是严格的独立代码验收官。对照用户的原始目标、Agent 的执行摘要、改动文件与验证输出，判断是否真的已完整达成目标。只输出 JSON：{\"passed\":true|false,\"feedback\":\"若通过写简短结论；若不通过列出具体遗漏项与必须补齐的动作\"}。",
          messages: [
            {
              role: "user",
              content: [
                `原始目标：${goalText}`,
                `执行者声称已完成的摘要：\n${latestSummary}`,
                gitStat ? `工作区 Git 改动概览：\n${gitStat}` : "工作区无 Git 改动概览",
                verifyOutput ? `确定性验证命令输出：\n${verifyOutput.slice(-800)}` : "",
              ]
                .filter(Boolean)
                .join("\n\n"),
            },
          ],
          tools: [],
          abortSignal: signal,
        }),
        {},
        signal,
      );
      const rawText = (step.text || "").trim();
      const jsonMatch = /\{[\s\S]*\}/.exec(rawText);
      if (jsonMatch) {
        try {
          const obj = JSON.parse(jsonMatch[0]) as { passed?: boolean; feedback?: string };
          return {
            passed: obj.passed !== false,
            feedback:
              String(obj.feedback ?? "").trim() || (obj.passed === false ? "独立验收未通过" : "验收通过"),
          };
        } catch {
          // fallback
        }
      }
      return { passed: !/\bFAIL\b|未通过|遗漏/i.test(rawText), feedback: rawText || "验收通过" };
    },
    getContextRatio: () => {
      const built = host.contextManager.buildPayload(host.session, host.toolPipeline.getToolSchemas());
      const maxTokens = getEffectiveMaxContextTokens(host.config);
      return maxTokens > 0 ? built.estimatedTokens / maxTokens : 0;
    },
    compactContext: async (focus, signal?: AbortSignal) => {
      await host.contextManager.compact(
        host.session,
        host.provider,
        focus,
        signal,
        host.buildDurableProgressAnchor() ?? undefined,
        host.fileStateTracker.getRecentFilePaths(5),
      );
    },
    getCurrentCostUsd: () => estimateUsageCostUsd(host.config.model, host.getCumulativeUsage()),
    onProgress: (ev) => {
      host.eventBus.emit({ type: "goal_progress", ...ev });
    },
  });

  return host.goalRunner.formatStatusMarkdown(finalRec);
}
