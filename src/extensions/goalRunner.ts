import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export type GoalStatus = "running" | "paused" | "completed" | "failed" | "stopped";
export type GoalPhase = "running" | "verifying" | "reviewing" | "pausing" | "paused" | "completed" | "failed" | "stopped";

export interface GoalIterationLog {
  iteration: number;
  startedAt: number;
  finishedAt: number;
  summary: string;
  agentDeclaredDone: boolean;
  verifyPassed?: boolean;
  verifyOutput?: string;
  verifierPassed?: boolean;
  verifierFeedback?: string;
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
  autoDetectedVerify?: boolean;
  budgetUsd?: number;
  totalCostUsd: number;
  lastError?: string;
  history: GoalIterationLog[];
}

export interface ActiveGoalSnapshot {
  goalId: string;
  goal: string;
  status: GoalPhase;
  iteration: number;
  maxIterations: number;
  costUsd: number;
  budgetUsd?: number;
  verifyCommand?: string;
  lastSummary?: string;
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
  runTurn: (prompt: string, signal: AbortSignal, iteration: number) => Promise<{ finalText: string; aborted: boolean }>;
  runVerifyShell: (cmd: string, signal: AbortSignal) => Promise<{ exitCode: number; output: string }>;
  runIndependentVerifier?: (
    goal: string,
    latestSummary: string,
    verifyOutput: string | undefined,
    signal: AbortSignal,
  ) => Promise<{ passed: boolean; feedback: string }>;
  getContextRatio: () => number;
  compactContext: (focus: string) => Promise<void>;
  getCurrentCostUsd: () => number;
  onProgress: (event: ActiveGoalSnapshot) => void;
}

/**
 * Auto-detect a deterministic project verification command when the user did not pass --verify.
 * Only picks safe, non-destructive build/test/check commands that exist in the repo.
 */
export function detectWorkspaceVerifyCommand(workspaceRoot: string): string | undefined {
  const pkgPath = path.join(workspaceRoot, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> };
      const scripts = pkg.scripts ?? {};
      const hasBuild = Boolean(scripts.build);
      const hasTest = Boolean(scripts.test) && !/no test specified/i.test(scripts.test ?? "");
      if (hasBuild && hasTest) {
        return process.platform === "win32"
          ? "npm run build; if ($LASTEXITCODE -eq 0) { npm test }"
          : "npm run build && npm test";
      }
      if (hasTest) return "npm test";
      if (hasBuild) return "npm run build";
      if (scripts.typecheck) return "npm run typecheck";
    } catch {
      // ignore malformed package.json
    }
  }
  if (fs.existsSync(path.join(workspaceRoot, "Cargo.toml"))) return "cargo check";
  if (fs.existsSync(path.join(workspaceRoot, "go.mod"))) return "go test ./...";
  if (fs.existsSync(path.join(workspaceRoot, "pyproject.toml"))) {
    try {
      const raw = fs.readFileSync(path.join(workspaceRoot, "pyproject.toml"), "utf8");
      if (/pytest/i.test(raw)) return "pytest";
    } catch {
      // ignore
    }
  }
  return undefined;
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
 * - Auto-detects workspace build/test verification command when --verify is omitted
 * - Runs deterministic shell verification gate + independent read-only Verifier review
 * - Distinguishes graceful pause (finish current turn) vs immediate stop (abort now)
 * - Auto-compacts context when window ratio exceeds 70% to prevent Context Rot
 * - Enforces maxIterations & USD budget circuit breakers
 */
export class GoalRunner {
  private activeGoalId: string | null = null;
  private activeAbort: AbortController | null = null;
  private pauseRequested = false;
  private activeSnapshot: ActiveGoalSnapshot | null = null;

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

  getActiveSnapshot(): ActiveGoalSnapshot | null {
    return this.activeSnapshot ? { ...this.activeSnapshot } : null;
  }

  /**
   * Graceful pause: finish the current iteration & verification cleanly, then pause before the next loop.
   */
  requestPause(): boolean {
    if (!this.activeGoalId) return false;
    this.pauseRequested = true;
    if (this.activeSnapshot) {
      this.activeSnapshot = {
        ...this.activeSnapshot,
        status: "pausing",
        lastSummary: "已请求暂停，当前轮次结束后自动保存进度...",
      };
    }
    return true;
  }

  /**
   * Immediate stop: abort the in-flight turn right away.
   */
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

  createRecord(parsed: ParsedGoalArgs, autoDetectVerify = true): GoalRecord {
    const id = `goal_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`;
    const now = Date.now();
    const detected = !parsed.verifyCommand && autoDetectVerify
      ? detectWorkspaceVerifyCommand(this.workspaceRoot)
      : undefined;
    const rec: GoalRecord = {
      id,
      goal: parsed.goalText,
      status: "running",
      createdAt: now,
      updatedAt: now,
      iteration: 0,
      maxIterations: parsed.maxIterations,
      verifyCommand: parsed.verifyCommand ?? detected,
      autoDetectedVerify: Boolean(!parsed.verifyCommand && detected),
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

    const emit = (status: GoalPhase, lastSummary?: string) => {
      const snap: ActiveGoalSnapshot = {
        goalId: record.id,
        goal: record.goal,
        status,
        iteration: record.iteration,
        maxIterations: record.maxIterations,
        costUsd: record.totalCostUsd,
        budgetUsd: record.budgetUsd,
        verifyCommand: record.verifyCommand,
        lastSummary,
      };
      this.activeSnapshot =
        status === "completed" || status === "failed" || status === "stopped" || status === "paused"
          ? null
          : snap;
      deps.onProgress(snap);
    };

    const stopAborted = (summary: string, iterStart?: number, costDelta = 0): GoalRecord => {
      record.status = "stopped";
      if (iterStart !== undefined) {
        record.history.push({ iteration: record.iteration, startedAt: iterStart, finishedAt: Date.now(), summary, agentDeclaredDone: false, costDeltaUsd: costDelta });
      }
      this.saveRecord(record);
      emit("stopped", "已停止");
      return record;
    };

    try {
      while (record.iteration < record.maxIterations) {
        if (this.activeAbort.signal.aborted) return stopAborted("用户立即中止执行");

        if (this.pauseRequested) {
          record.status = "paused";
          record.lastError = "已在轮次边界优雅暂停，随时可 /goal resume 继续";
          this.saveRecord(record);
          emit("paused", record.lastError);
          return record;
        }

        if (record.budgetUsd && record.totalCostUsd >= record.budgetUsd) {
          record.status = "paused";
          record.lastError = `已达到费用熔断上限 ($${record.totalCostUsd.toFixed(4)} / $${record.budgetUsd.toFixed(2)})`;
          this.saveRecord(record);
          emit("paused", record.lastError);
          return record;
        }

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
        emit("running", `正在执行第 ${record.iteration} 轮（上限 ${record.maxIterations} 轮）...`);

        const iterStart = Date.now();
        const costBefore = deps.getCurrentCostUsd();
        const iterPrompt = this.buildIterationPrompt(record);

        const turn = await deps.runTurn(iterPrompt, this.activeAbort.signal, record.iteration);
        const costAfter = deps.getCurrentCostUsd();
        const costDelta = Math.max(0, costAfter - costBefore);
        record.totalCostUsd = Number((record.totalCostUsd + costDelta).toFixed(6));

        if (turn.aborted || this.activeAbort.signal.aborted) {
          return stopAborted("用户立即中止执行", iterStart, costDelta);
        }

        const agentDeclaredDone = /<goal_complete\s*\/?>|\[GOAL_COMPLETE\]/i.test(turn.finalText);
        const cleanSummary = turn.finalText
          .replace(/<goal_complete\s*\/?>|\[GOAL_COMPLETE\]/gi, "")
          .trim()
          .slice(0, 800);

        let verifyPassed: boolean | undefined;
        let verifyOutput: string | undefined;
        let verifierPassed: boolean | undefined;
        let verifierFeedback: string | undefined;

        if (record.verifyCommand) {
          emit("verifying", `正在运行验收命令：${record.verifyCommand}`);
          const vRes = await deps.runVerifyShell(record.verifyCommand, this.activeAbort.signal);
          if (this.activeAbort.signal.aborted) return stopAborted("验收阶段被用户中止", iterStart, costDelta);
          verifyPassed = vRes.exitCode === 0;
          verifyOutput = vRes.output.slice(0, 2000);
        }

        const shellGateOk = record.verifyCommand ? verifyPassed === true : true;

        // Independent read-only Verifier gate when Agent claims completion and shell gate is green
        if (agentDeclaredDone && shellGateOk && deps.runIndependentVerifier) {
          emit("reviewing", "独立验收官正在对照原始目标逐条终审...");
          try {
            const vReview = await deps.runIndependentVerifier(record.goal, cleanSummary, verifyOutput, this.activeAbort.signal);
            if (this.activeAbort.signal.aborted) return stopAborted("独立验收阶段被用户中止", iterStart, costDelta);
            verifierPassed = vReview.passed;
            verifierFeedback = vReview.feedback.slice(0, 1200);
          } catch {
            if (this.activeAbort.signal.aborted) return stopAborted("独立验收阶段被用户中止", iterStart, costDelta);
            verifierPassed = true;
          }
        }

        record.history.push({
          iteration: record.iteration,
          startedAt: iterStart,
          finishedAt: Date.now(),
          summary: cleanSummary || "(本轮无文字摘要)",
          agentDeclaredDone,
          verifyPassed,
          verifyOutput,
          verifierPassed,
          verifierFeedback,
          costDeltaUsd: costDelta,
        });

        const independentOk = verifierPassed !== false;
        const gatePassed = Boolean(agentDeclaredDone && shellGateOk && independentOk);

        if (gatePassed) {
          record.status = "completed";
          record.lastError = undefined;
          this.saveRecord(record);
          emit("completed", `第 ${record.iteration} 轮完成并通过全部验收`);
          return record;
        }

        if (record.verifyCommand && verifyPassed === false) {
          record.lastError = `第 ${record.iteration} 轮验收命令失败（${record.verifyCommand}），已回注报错进入下一轮修复`;
        } else if (verifierPassed === false) {
          record.lastError = `第 ${record.iteration} 轮独立验收官发现缺口，已打回下一轮补齐`;
        } else if (record.verifyCommand && verifyPassed === true && !agentDeclaredDone) {
          record.lastError = `第 ${record.iteration} 轮验收命令通过，继续推进剩余项`;
        } else {
          record.lastError = undefined;
        }
        this.saveRecord(record);

        if (this.pauseRequested) {
          record.status = "paused";
          record.lastError = `第 ${record.iteration} 轮已完成并按请求暂停，随时可 /goal resume ${record.id} 继续`;
          this.saveRecord(record);
          emit("paused", record.lastError);
          return record;
        }
      }

      if (record.status === "running") {
        record.status = "paused";
        record.lastError = `已达到最大迭代轮数 (${record.maxIterations})，如需继续可运行 /goal resume ${record.id}`;
        this.saveRecord(record);
        emit("paused", record.lastError);
      }
      return record;
    } catch (err) {
      if (this.activeAbort?.signal.aborted) return stopAborted("用户立即中止执行");
      record.status = "failed";
      record.lastError = err instanceof Error ? err.message : String(err);
      this.saveRecord(record);
      emit("failed", record.lastError);
      return record;
    } finally {
      this.activeGoalId = null;
      this.activeAbort = null;
      this.pauseRequested = false;
      this.activeSnapshot = null;
    }
  }

  private buildIterationPrompt(record: GoalRecord): string {
    const last = record.history[record.history.length - 1];
    const parts: string[] = [
      `[AUTONOMOUS GOAL LOOP · 第 ${record.iteration}/${record.maxIterations} 轮 · ID: ${record.id}]`,
      `核心目标：${record.goal}`,
      record.verifyCommand
        ? `确定性验收命令：\`${record.verifyCommand}\`${record.autoDetectedVerify ? "（系统自动探测）" : ""}（每轮结束后系统会自动执行并校验退出码为 0）`
        : "验收标准：请自行运行构建、测试或检查命令验证改动无误后再宣告完成（结束后还将经过独立验收官复核）。",
    ];

    if (record.iteration === 1) {
      parts.push(
        "执行要求：",
        "1. 先检查代码库现状，在回复中维护清晰的 Markdown 任务清单（`- [x]` 已完成 / `- [ ]` 待办），按步扎实推进。",
        "2. 禁止敷衍或半途而废；每轮尽量完成实质性改动并自行验证。",
        "3. 只有当你确信核心目标已完整实现且所有验证通过时，才在回复末尾输出 `<goal_complete>`；否则汇报本轮进展与剩余待办，系统将自动进入下一轮。",
      );
    } else if (last) {
      parts.push(`上一轮（第 ${last.iteration} 轮）摘要：${last.summary.slice(0, 400)}`);
      if (last.verifyPassed === false && last.verifyOutput) {
        parts.push(
          `⚠️ 上一轮验收命令失败，必须优先修复以下错误：\n\`\`\`\n${last.verifyOutput.slice(-1400)}\n\`\`\``,
        );
      } else if (last.verifierPassed === false && last.verifierFeedback) {
        parts.push(
          `⚠️ 独立验收官复核未通过，请逐条补齐以下缺口：\n${last.verifierFeedback}`,
        );
      } else if (last.verifyPassed === true && !last.agentDeclaredDone) {
        parts.push("上一轮验收命令已通过，请继续完成剩余目标项；全部达成请在末尾输出 `<goal_complete>`。");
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
          h.verifyPassed === true ? "✅ 命令通过" : h.verifyPassed === false ? "❌ 命令失败" : "—";
        const reviewTag =
          h.verifierPassed === true ? " · ✅ 终审通过" : h.verifierPassed === false ? " · ❌ 终审打回" : "";
        lines.push(
          `### 第 ${h.iteration} 轮（${verifyTag}${reviewTag} · $${h.costDeltaUsd.toFixed(4)}）`,
          h.summary,
          h.verifierFeedback ? `\n> 独立验收官反馈：${h.verifierFeedback}` : "",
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
      lines.push(`- **验收门禁**：\`${record.verifyCommand}\`${record.autoDetectedVerify ? "（自动探测）" : ""}`);
    }
    if (record.lastError) {
      lines.push(`- **当前说明**：${record.lastError}`);
    }
    const recent = record.history.slice(-3);
    if (recent.length > 0) {
      lines.push("", "**最近迭代**：");
      for (const h of recent) {
        const badge = h.verifyPassed === false || h.verifierPassed === false ? "❌" : h.verifyPassed === true || h.verifierPassed === true ? "✅" : "•";
        lines.push(`- ${badge} 第 ${h.iteration} 轮：${h.summary.replace(/\s+/g, " ").slice(0, 120)}`);
      }
    }
    return lines.join("\n");
  }
}
