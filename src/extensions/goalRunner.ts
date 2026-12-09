import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export type GoalStatus = "running" | "paused" | "completed" | "failed" | "stopped";

export interface GoalIterationLog {
  iteration: number;
  startedAt: number;
  finishedAt: number;
  summary: string;
  agentDeclaredDone: boolean;
  verifyPassed?: boolean;
  verifyOutput?: string;
  costDeltaUsd: number;
}

export interface GoalRecord {
  id: string;
  goal: string;
  status: GoalStatus;
  createdAt: number;
  updatedAt: number;
  iteration: number;
  maxIterations: number;
  verifyCommand?: string;
  budgetUsd?: number;
  totalCostUsd: number;
  lastError?: string;
  history: GoalIterationLog[];
}

export interface ParsedGoalArgs {
  subcommand: "start" | "status" | "pause" | "stop" | "resume" | "list" | "help";
  goalText: string;
  targetId?: string;
  verifyCommand?: string;
  maxIterations: number;
  budgetUsd?: number;
}

export interface GoalRunnerDeps {
  workspaceRoot: string;
  runTurn: (prompt: string, signal: AbortSignal) => Promise<{ finalText: string; aborted: boolean }>;
  runVerifyShell: (cmd: string, signal: AbortSignal) => Promise<{ exitCode: number; output: string }>;
  getContextRatio: () => number;
  compactContext: (focus: string) => Promise<void>;
  getCurrentCostUsd: () => number;
  onProgress: (event: {
    goalId: string;
    goal: string;
    status: "running" | "verifying" | "paused" | "completed" | "failed" | "stopped";
    iteration: number;
    maxIterations: number;
    costUsd: number;
    budgetUsd?: number;
    verifyCommand?: string;
    lastSummary?: string;
  }) => void;
}

export function parseGoalCommandArgs(raw: string): ParsedGoalArgs {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { subcommand: "status", goalText: "", maxIterations: 10 };
  }

  const lower = trimmed.toLowerCase();
  if (lower === "status") return { subcommand: "status", goalText: "", maxIterations: 10 };
  if (lower === "pause") return { subcommand: "pause", goalText: "", maxIterations: 10 };
  if (lower === "stop" || lower === "cancel") return { subcommand: "stop", goalText: "", maxIterations: 10 };
  if (lower === "list" || lower === "ls") return { subcommand: "list", goalText: "", maxIterations: 10 };
  if (lower === "help" || lower === "-h" || lower === "--help") {
    return { subcommand: "help", goalText: "", maxIterations: 10 };
  }
  if (lower === "resume" || lower.startsWith("resume ")) {
    return {
      subcommand: "resume",
      goalText: "",
      targetId: trimmed.slice("resume".length).trim() || undefined,
      maxIterations: 10,
    };
  }

  // Parse flags: --verify "..." | --max-iter N | --budget N
  let remaining = trimmed;
  let verifyCommand: string | undefined;
  let maxIterations = 10;
  let budgetUsd: number | undefined;

  const verifyQuoted = /--verify\s+(?:"([^"]+)"|'([^']+)')/i.exec(remaining);
  if (verifyQuoted) {
    verifyCommand = (verifyQuoted[1] ?? verifyQuoted[2] ?? "").trim();
    remaining = remaining.replace(verifyQuoted[0], " ").trim();
  } else {
    const verifyBare = /--verify\s+(\S+)/i.exec(remaining);
    if (verifyBare) {
      verifyCommand = verifyBare[1].trim();
      remaining = remaining.replace(verifyBare[0], " ").trim();
    }
  }

  const maxIterMatch = /--max-iter(?:ations)?\s+(\d+)/i.exec(remaining);
  if (maxIterMatch) {
    maxIterations = Math.max(1, Math.min(50, Number(maxIterMatch[1]) || 10));
    remaining = remaining.replace(maxIterMatch[0], " ").trim();
  }

  const budgetMatch = /--budget\s+\$?(\d+(?:\.\d+)?)/i.exec(remaining);
  if (budgetMatch) {
    const parsed = Number(budgetMatch[1]);
    if (Number.isFinite(parsed) && parsed > 0) budgetUsd = parsed;
    remaining = remaining.replace(budgetMatch[0], " ").trim();
  }

  return {
    subcommand: "start",
    goalText: remaining.replace(/\s{2,}/g, " ").trim(),
    verifyCommand: verifyCommand || undefined,
    maxIterations,
    budgetUsd,
  };
}

/**
 * Autonomous Goal Loop Runner (inspired by Ralph Loop & Antigravity /goal).
 * - Persists goal state & iteration history to .dancoder/goals/<id>.json + .md
 * - Auto-compacts context when window ratio exceeds 70% to prevent Context Rot
 * - Intercepts premature agent completion with deterministic shell verification gate
 * - Enforces maxIterations & USD budget circuit breakers
 */
export class GoalRunner {
  private activeGoalId: string | null = null;
  private activeAbort: AbortController | null = null;
  private pauseRequested = false;

  constructor(private readonly workspaceRoot: string) {}

  private get goalsDir(): string {
    return path.join(this.workspaceRoot, ".dancoder", "goals");
  }

  private jsonPath(id: string): string {
    return path.join(this.goalsDir, `${id}.json`);
  }

  private mdPath(id: string): string {
    return path.join(this.goalsDir, `${id}.md`);
  }

  isRunning(): boolean {
    return this.activeGoalId !== null;
  }

  getActiveGoalId(): string | null {
    return this.activeGoalId;
  }

  requestPause(): boolean {
    if (!this.activeGoalId) return false;
    this.pauseRequested = true;
    this.activeAbort?.abort();
    return true;
  }

  requestStop(): boolean {
    if (!this.activeGoalId) return false;
    this.pauseRequested = false;
    this.activeAbort?.abort();
    return true;
  }

  saveRecord(record: GoalRecord): void {
    fs.mkdirSync(this.goalsDir, { recursive: true });
    record.updatedAt = Date.now();
    fs.writeFileSync(this.jsonPath(record.id), JSON.stringify(record, null, 2), "utf8");
    fs.writeFileSync(this.mdPath(record.id), this.renderGoalMarkdownFile(record), "utf8");
  }

  loadRecord(id: string): GoalRecord | null {
    const p = this.jsonPath(id);
    if (!fs.existsSync(p)) return null;
    try {
      return JSON.parse(fs.readFileSync(p, "utf8")) as GoalRecord;
    } catch {
      return null;
    }
  }

  listRecords(limit = 15): GoalRecord[] {
    if (!fs.existsSync(this.goalsDir)) return [];
    const files = fs.readdirSync(this.goalsDir).filter((f) => f.endsWith(".json"));
    const items: GoalRecord[] = [];
    for (const f of files) {
      try {
        const rec = JSON.parse(fs.readFileSync(path.join(this.goalsDir, f), "utf8")) as GoalRecord;
        if (rec && rec.id) items.push(rec);
      } catch {
        // skip corrupted file
      }
    }
    return items.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
  }

  getLatestRecord(): GoalRecord | null {
    return this.listRecords(1)[0] ?? null;
  }

  createRecord(parsed: ParsedGoalArgs): GoalRecord {
    const id = `goal_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`;
    const now = Date.now();
    const rec: GoalRecord = {
      id,
      goal: parsed.goalText,
      status: "running",
      createdAt: now,
      updatedAt: now,
      iteration: 0,
      maxIterations: parsed.maxIterations,
      verifyCommand: parsed.verifyCommand,
      budgetUsd: parsed.budgetUsd,
      totalCostUsd: 0,
      history: [],
    };
    this.saveRecord(rec);
    return rec;
  }

  async runGoal(record: GoalRecord, deps: GoalRunnerDeps): Promise<GoalRecord> {
    if (this.activeGoalId) {
      throw new Error(`已有正在运行的 Goal (${this.activeGoalId})，请先 /goal pause 或 /goal stop。`);
    }

    this.activeGoalId = record.id;
    this.pauseRequested = false;
    this.activeAbort = new AbortController();
    record.status = "running";
    record.lastError = undefined;
    this.saveRecord(record);

    const emit = (
      status: "running" | "verifying" | "paused" | "completed" | "failed" | "stopped",
      lastSummary?: string,
    ) => {
      deps.onProgress({
        goalId: record.id,
        goal: record.goal,
        status,
        iteration: record.iteration,
        maxIterations: record.maxIterations,
        costUsd: record.totalCostUsd,
        budgetUsd: record.budgetUsd,
        verifyCommand: record.verifyCommand,
        lastSummary,
      });
    };

    try {
      while (record.iteration < record.maxIterations) {
        if (this.activeAbort.signal.aborted) break;

        // Budget fuse check before starting next iteration
        if (record.budgetUsd && record.totalCostUsd >= record.budgetUsd) {
          record.status = "paused";
          record.lastError = `已达到费用熔断上限 ($${record.totalCostUsd.toFixed(4)} / $${record.budgetUsd.toFixed(2)})`;
          this.saveRecord(record);
          emit("paused", record.lastError);
          return record;
        }

        // Context Rot prevention: auto-compact when context exceeds 70%
        if (record.iteration > 0 && deps.getContextRatio() >= 0.7) {
          try {
            await deps.compactContext(
              `保留长任务目标「${record.goal}」的当前进度、已修改文件、验收状态与未完成项，丢弃冗余过程细节。`,
            );
          } catch {
            // Best-effort compaction
          }
        }

        record.iteration += 1;
        this.saveRecord(record);
        emit("running", `正在执行第 ${record.iteration}/${record.maxIterations} 轮...`);

        const iterStart = Date.now();
        const costBefore = deps.getCurrentCostUsd();
        const iterPrompt = this.buildIterationPrompt(record);

        const turn = await deps.runTurn(iterPrompt, this.activeAbort.signal);
        const costAfter = deps.getCurrentCostUsd();
        const costDelta = Math.max(0, costAfter - costBefore);
        record.totalCostUsd = Number((record.totalCostUsd + costDelta).toFixed(6));

        if (turn.aborted || this.activeAbort.signal.aborted) {
          record.status = this.pauseRequested ? "paused" : "stopped";
          record.history.push({
            iteration: record.iteration,
            startedAt: iterStart,
            finishedAt: Date.now(),
            summary: this.pauseRequested ? "用户暂停本轮执行" : "用户中止执行",
            agentDeclaredDone: false,
            costDeltaUsd: costDelta,
          });
          this.saveRecord(record);
          emit(record.status, this.pauseRequested ? "已暂停，可随时 /goal resume 继续" : "已停止");
          return record;
        }

        const agentDeclaredDone = /<goal_complete\s*\/?>|\[GOAL_COMPLETE\]/i.test(turn.finalText);
        const cleanSummary = turn.finalText
          .replace(/<goal_complete\s*\/?>|\[GOAL_COMPLETE\]/gi, "")
          .trim()
          .slice(0, 600);

        let verifyPassed: boolean | undefined;
        let verifyOutput: string | undefined;

        if (record.verifyCommand) {
          emit("verifying", `正在运行验收命令：${record.verifyCommand}`);
          const vRes = await deps.runVerifyShell(record.verifyCommand, this.activeAbort.signal);
          verifyPassed = vRes.exitCode === 0;
          verifyOutput = vRes.output.slice(0, 2000);
        }

        record.history.push({
          iteration: record.iteration,
          startedAt: iterStart,
          finishedAt: Date.now(),
          summary: cleanSummary || "(本轮无文字摘要)",
          agentDeclaredDone,
          verifyPassed,
          verifyOutput,
          costDeltaUsd: costDelta,
        });

        // Stop-Gate verdict:
        // - If verifyCommand is set: MUST have verifyPassed === true AND agentDeclaredDone
        // - If no verifyCommand: agentDeclaredDone completes the goal
        const gatePassed = record.verifyCommand
          ? Boolean(agentDeclaredDone && verifyPassed)
          : agentDeclaredDone;

        if (gatePassed) {
          record.status = "completed";
          record.lastError = undefined;
          this.saveRecord(record);
          emit("completed", `第 ${record.iteration} 轮完成并通过全部验收`);
          return record;
        }

        if (record.verifyCommand && verifyPassed === false) {
          record.lastError = `第 ${record.iteration} 轮验收命令失败（${record.verifyCommand}），已将报错注入下一轮继续修复`;
        } else if (record.verifyCommand && verifyPassed === true && !agentDeclaredDone) {
          record.lastError = `第 ${record.iteration} 轮验收命令通过，但 Agent 尚未声明 <goal_complete>，继续推进`;
        } else {
          record.lastError = undefined;
        }
        this.saveRecord(record);
      }

      // Max iterations reached without completion
      if (record.status === "running") {
        record.status = "paused";
        record.lastError = `已达到最大迭代轮数 (${record.maxIterations})，如需继续可运行 /goal resume ${record.id}`;
        this.saveRecord(record);
        emit("paused", record.lastError);
      }
      return record;
    } catch (err) {
      record.status = "failed";
      record.lastError = err instanceof Error ? err.message : String(err);
      this.saveRecord(record);
      emit("failed", record.lastError);
      return record;
    } finally {
      this.activeGoalId = null;
      this.activeAbort = null;
      this.pauseRequested = false;
    }
  }

  private buildIterationPrompt(record: GoalRecord): string {
    const last = record.history[record.history.length - 1];
    const parts: string[] = [
      `[AUTONOMOUS GOAL LOOP · 第 ${record.iteration}/${record.maxIterations} 轮 · ID: ${record.id}]`,
      `核心目标：${record.goal}`,
      record.verifyCommand
        ? `确定性验收命令：\`${record.verifyCommand}\`（每轮结束后系统会自动执行并校验退出码为 0）`
        : "验收标准：请自行运行构建、测试或检查命令验证改动无误后再宣告完成。",
    ];

    if (record.iteration === 1) {
      parts.push(
        "执行要求：",
        "1. 先检查代码库现状，拆分清晰的执行清单并按步扎实推进。",
        "2. 禁止敷衍或半途而废；每轮尽量完成一个可验证的实质里程碑。",
        "3. 只有当你确信核心目标已完整实现且所有验证通过时，才在回复末尾输出 `<goal_complete>`；否则汇报本轮进展与下一步计划，系统将自动进入下一轮。",
      );
    } else if (last) {
      parts.push(`上一轮（第 ${last.iteration} 轮）摘要：${last.summary.slice(0, 350)}`);
      if (last.verifyPassed === false && last.verifyOutput) {
        parts.push(
          `⚠️ 上一轮验收命令失败，必须优先修复以下错误：\n\`\`\`\n${last.verifyOutput.slice(-1200)}\n\`\`\``,
        );
      } else if (last.verifyPassed === true && !last.agentDeclaredDone) {
        parts.push("上一轮验收命令已通过，请继续完成剩余目标项；若全部达成请在末尾输出 `<goal_complete>`。");
      } else {
        parts.push("请基于当前工作区最新状态继续推进未完成部分；全部达成且验证无误后在末尾输出 `<goal_complete>`。");
      }
    }

    return parts.join("\n\n");
  }

  private renderGoalMarkdownFile(record: GoalRecord): string {
    const lines: string[] = [
      `# Goal ${record.id}`,
      "",
      `- **目标**：${record.goal}`,
      `- **状态**：${record.status}`,
      `- **进度**：${record.iteration} / ${record.maxIterations} 轮`,
      `- **累计花费**：$${record.totalCostUsd.toFixed(4)}${record.budgetUsd ? ` / 预算 $${record.budgetUsd.toFixed(2)}` : ""}`,
    ];
    if (record.verifyCommand) {
      lines.push(`- **验收命令**：\`${record.verifyCommand}\``);
    }
    if (record.lastError) {
      lines.push(`- **最近备注**：${record.lastError}`);
    }
    if (record.history.length > 0) {
      lines.push("", "## 迭代记录");
      for (const h of record.history) {
        const verifyTag =
          h.verifyPassed === true ? "✅ 验收通过" : h.verifyPassed === false ? "❌ 验收失败" : "—";
        lines.push(
          `### 第 ${h.iteration} 轮（${verifyTag} · $${h.costDeltaUsd.toFixed(4)}）`,
          h.summary,
          "",
        );
      }
    }
    return lines.join("\n");
  }

  formatStatusMarkdown(record: GoalRecord | null): string {
    if (!record) {
      return [
        "### 🎯 长任务自主模式（/goal）",
        "当前工作区还没有运行过 `/goal` 任务。",
        "",
        "用法示例：",
        "- `/goal 重构登录模块并补齐单测 --verify \"npm test\" --max-iter 8 --budget 1.5`",
        "- `/goal status` · `/goal pause` · `/goal resume` · `/goal stop` · `/goal list`",
      ].join("\n");
    }
    const statusLabel: Record<GoalStatus, string> = {
      running: "🟢 运行中",
      paused: "🟡 已暂停",
      completed: "✅ 已完成",
      failed: "❌ 失败",
      stopped: "⏹️ 已停止",
    };
    const lines = [
      `### 🎯 Goal 状态 · \`${record.id}\``,
      `- **目标**：${record.goal}`,
      `- **状态**：${statusLabel[record.status]} · 第 **${record.iteration}/${record.maxIterations}** 轮`,
      `- **累计花费**：$${record.totalCostUsd.toFixed(4)}${record.budgetUsd ? `（预算上限 $${record.budgetUsd.toFixed(2)}）` : ""}`,
    ];
    if (record.verifyCommand) {
      lines.push(`- **验收门禁**：\`${record.verifyCommand}\``);
    }
    if (record.lastError) {
      lines.push(`- **当前说明**：${record.lastError}`);
    }
    const recent = record.history.slice(-3);
    if (recent.length > 0) {
      lines.push("", "**最近迭代**：");
      for (const h of recent) {
        const badge = h.verifyPassed === true ? "✅" : h.verifyPassed === false ? "❌" : "•";
        lines.push(`- ${badge} 第 ${h.iteration} 轮：${h.summary.replace(/\s+/g, " ").slice(0, 120)}`);
      }
    }
    return lines.join("\n");
  }
}
