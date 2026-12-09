import crypto from "node:crypto";

export interface SessionLoopJob {
  id: string;
  intervalMs: number;
  intervalLabel: string;
  command: string;
  createdAt: number;
  runCount: number;
  skippedCount: number;
  lastRunAt?: number;
  nextRunAt: number;
}

export interface ParsedLoopCommand {
  action: "start" | "list" | "stop" | "help";
  intervalMs?: number;
  intervalLabel?: string;
  command?: string;
  targetId?: string;
}

const MIN_INTERVAL_MS = 15_000;
const MAX_INTERVAL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;

export function parseIntervalToken(token: string): { ms: number; label: string } | null {
  const m = /^(\d+)(s|sec|m|min|h|hr)$/i.exec(token.trim());
  if (!m) return null;
  const value = Number(m[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = m[2].toLowerCase();
  let ms = value * 1000;
  let shortUnit = "s";
  if (unit.startsWith("m")) {
    ms = value * 60 * 1000;
    shortUnit = "m";
  } else if (unit.startsWith("h")) {
    ms = value * 60 * 60 * 1000;
    shortUnit = "h";
  }
  const clamped = Math.max(MIN_INTERVAL_MS, Math.min(MAX_INTERVAL_MS, ms));
  return { ms: clamped, label: `${value}${shortUnit}` };
}

export function parseLoopCommandArgs(raw: string): ParsedLoopCommand {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "list" || trimmed === "ls" || trimmed === "status") {
    return { action: "list" };
  }
  if (trimmed === "help" || trimmed === "-h" || trimmed === "--help") {
    return { action: "help" };
  }
  if (trimmed === "stop" || trimmed === "clear" || trimmed.startsWith("stop ")) {
    const rest = trimmed.startsWith("stop ") ? trimmed.slice(5).trim() : "all";
    return { action: "stop", targetId: rest || "all" };
  }

  const spaceIdx = trimmed.indexOf(" ");
  if (spaceIdx > 0) {
    const first = trimmed.slice(0, spaceIdx);
    const parsedInterval = parseIntervalToken(first);
    if (parsedInterval) {
      const cmd = trimmed.slice(spaceIdx + 1).trim();
      if (!cmd) return { action: "help" };
      return {
        action: "start",
        intervalMs: parsedInterval.ms,
        intervalLabel: parsedInterval.label,
        command: cmd,
      };
    }
  }

  return {
    action: "start",
    intervalMs: DEFAULT_INTERVAL_MS,
    intervalLabel: "5m",
    command: trimmed,
  };
}

/**
 * Session-scoped recurring command/prompt scheduler (/loop).
 * Skips ticks safely if the agent is currently busy to prevent overlapping turns.
 */
export class SessionLoopManager {
  private jobs = new Map<string, { info: SessionLoopJob; timer: ReturnType<typeof setInterval> }>();

  start(
    intervalMs: number,
    intervalLabel: string,
    command: string,
    onTick: (job: SessionLoopJob) => Promise<boolean> | boolean,
  ): SessionLoopJob {
    const id = `loop_${crypto.randomBytes(2).toString("hex")}`;
    const now = Date.now();
    const info: SessionLoopJob = {
      id,
      intervalMs,
      intervalLabel,
      command,
      createdAt: now,
      runCount: 0,
      skippedCount: 0,
      nextRunAt: now + intervalMs,
    };

    const timer = setInterval(() => {
      info.nextRunAt = Date.now() + intervalMs;
      void Promise.resolve(onTick(info))
        .then((executed) => {
          if (executed) {
            info.runCount += 1;
            info.lastRunAt = Date.now();
          } else {
            info.skippedCount += 1;
          }
        })
        .catch(() => {
          info.skippedCount += 1;
        });
    }, intervalMs);

    if (typeof timer.unref === "function") timer.unref();
    this.jobs.set(id, { info, timer });
    return info;
  }

  list(): SessionLoopJob[] {
    return Array.from(this.jobs.values()).map((j) => ({ ...j.info }));
  }

  stop(targetId?: string): number {
    if (!targetId || targetId === "all") {
      const count = this.jobs.size;
      for (const entry of this.jobs.values()) {
        clearInterval(entry.timer);
      }
      this.jobs.clear();
      return count;
    }
    const found = this.jobs.get(targetId);
    if (!found) return 0;
    clearInterval(found.timer);
    this.jobs.delete(targetId);
    return 1;
  }

  dispose(): void {
    this.stop("all");
  }

  formatStatusMarkdown(): string {
    const list = this.list();
    if (list.length === 0) {
      return [
        "### 🔁 会话定时轮询（/loop）",
        "当前会话没有运行中的 `/loop` 定时任务。",
        "",
        "用法示例：",
        "- `/loop 5m 检查构建和测试状态`",
        "- `/loop 15m /review`",
        "- `/loop list` · `/loop stop [id|all]`",
      ].join("\n");
    }
    return [
      `### 🔁 会话定时轮询（${list.length} 个运行中）`,
      ...list.map(
        (j) =>
          `- **${j.id}** · 每 \`${j.intervalLabel}\` · 已执行 ${j.runCount} 次${j.skippedCount > 0 ? `（跳过忙时 ${j.skippedCount} 次）` : ""} · \`${j.command}\``,
      ),
      "",
      "停止全部：`/loop stop all` · 停止单个：`/loop stop <id>`",
    ].join("\n");
  }
}
