import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface TaskRunRecord {
  ranAt: number;
  status: "ok" | "error";
  durationMs: number;
  summary: string;
}

export interface ScheduledTask {
  id: string;
  name: string;
  description?: string;
  prompt: string;
  workspaceRoot?: string;
  model?: string;
  timezone?: string;
  notifyOnComplete?: boolean;
  scheduleType: "interval" | "cron";
  intervalMinutes?: number;
  cronExpr?: string;
  enabled: boolean;
  createdAt: number;
  lastRunAt?: number;
  lastStatus?: "ok" | "error";
  lastOutput?: string;
  runHistory: TaskRunRecord[];
}

export interface AppNotification {
  id: string;
  title: string;
  body: string;
  level: "info" | "success" | "error";
  createdAt: number;
  read: boolean;
  taskId?: string;
}

export interface CreateScheduledTaskInput {
  name: string;
  description?: string;
  prompt: string;
  workspaceRoot?: string;
  model?: string;
  timezone?: string;
  notifyOnComplete?: boolean;
  scheduleType: "interval" | "cron";
  intervalMinutes?: number;
  cronExpr?: string;
  enabled?: boolean;
}

export type UpdateScheduledTaskInput = Partial<
  Pick<
    ScheduledTask,
    "name" | "description" | "prompt" | "workspaceRoot" | "model" | "timezone" | "notifyOnComplete" | "scheduleType" | "intervalMinutes" | "cronExpr" | "enabled"
  >
>;

export interface SchedulerEngineOptions {
  filePath?: string;
  runPrompt: (prompt: string, task?: ScheduledTask) => Promise<string>;
  onNotification?: (notification: AppNotification) => void;
  tickMs?: number;
}

function matchCronField(field: string, value: number, min: number, max: number): boolean {
  const trimmed = field.trim();
  if (!trimmed) return false;
  if (trimmed === "*") return true;

  const parts = trimmed.split(",");
  for (const part of parts) {
    const token = part.trim();
    if (!token) continue;

    if (token.startsWith("*/")) {
      const step = Number(token.slice(2));
      if (!Number.isInteger(step) || step <= 0) return false;
      if (value % step === 0) return true;
      continue;
    }

    if (token.includes("-")) {
      const [rangePart, stepPart] = token.split("/");
      const [startStr, endStr] = rangePart.split("-");
      const start = Number(startStr);
      const end = Number(endStr);
      const step = stepPart ? Number(stepPart) : 1;
      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        !Number.isInteger(step) ||
        step <= 0 ||
        start < min ||
        end > max ||
        start > end
      ) {
        return false;
      }
      if (value >= start && value <= end && (value - start) % step === 0) {
        return true;
      }
      continue;
    }

    const exact = Number(token);
    if (!Number.isInteger(exact) || exact < min || exact > max) return false;
    if (value === exact) return true;
  }

  return false;
}

function getDatePartsInTimezone(
  date: Date,
  timeZone?: string,
): { minute: number; hour: number; day: number; month: number; dow: number } {
  if (timeZone && timeZone.trim()) {
    try {
      const fmt = new Intl.DateTimeFormat("en-US", {
        timeZone: timeZone.trim(),
        hour12: false,
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        weekday: "short",
      });
      const map = new Map(fmt.formatToParts(date).map((p) => [p.type, p.value]));
      const dowMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
      const rawHour = Number(map.get("hour"));
      const minute = Number(map.get("minute"));
      const day = Number(map.get("day"));
      const month = Number(map.get("month"));
      const dow = dowMap[map.get("weekday") ?? ""];
      if (Number.isInteger(minute) && Number.isInteger(rawHour) && Number.isInteger(day) && Number.isInteger(month) && dow !== undefined) {
        return { minute, hour: rawHour === 24 ? 0 : rawHour, day, month, dow };
      }
    } catch {
      // fall back to local time for invalid timezone
    }
  }
  return {
    minute: date.getMinutes(),
    hour: date.getHours(),
    day: date.getDate(),
    month: date.getMonth() + 1,
    dow: date.getDay(),
  };
}

/**
 * Zero-dependency 5-field cron matcher:
 *   minute (0-59) hour (0-23) dayOfMonth (1-31) month (1-12) dayOfWeek (0-6, 0=Sun)
 * Supports `*`, `*\/N`, exact numbers, ranges (`1-5`), and comma lists (`0,15,30,45`).
 */
export function matchesCron(expr: string, date: Date, timeZone?: string): boolean {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [minF, hourF, domF, monF, dowF] = fields;
  const parts = getDatePartsInTimezone(date, timeZone);
  // Normalize Sunday=7 to 0 if user wrote 7
  const normalizedDowF = dowF.replace(/\b7\b/g, "0");
  return (
    matchCronField(minF, parts.minute, 0, 59) &&
    matchCronField(hourF, parts.hour, 0, 23) &&
    matchCronField(domF, parts.day, 1, 31) &&
    matchCronField(monF, parts.month, 1, 12) &&
    matchCronField(normalizedDowF, parts.dow, 0, 6)
  );
}

interface PersistedPayload {
  tasks: ScheduledTask[];
  notifications?: AppNotification[];
}

const MAX_NOTIFICATIONS = 50;
const MAX_HISTORY_PER_TASK = 20;

/**
 * Node: scheduled_tasks_notifications
 * Zero-dependency scheduled task runner & notification center persisted to ~/.dancoder/schedules.json.
 */
export class SchedulerEngine {
  private readonly filePath: string;
  private readonly runPrompt: (prompt: string, task?: ScheduledTask) => Promise<string>;
  private readonly onNotification?: (n: AppNotification) => void;
  private readonly tickMs: number;

  private tasks: ScheduledTask[] = [];
  private notifications: AppNotification[] = [];
  private runningTaskIds = new Set<string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(options: SchedulerEngineOptions) {
    this.filePath = options.filePath ?? path.join(os.homedir(), ".dancoder", "schedules.json");
    this.runPrompt = options.runPrompt;
    this.onNotification = options.onNotification;
    this.tickMs = options.tickMs ?? 30_000;
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as PersistedPayload | ScheduledTask[];
      if (Array.isArray(parsed)) {
        this.tasks = parsed;
      } else if (parsed && Array.isArray(parsed.tasks)) {
        this.tasks = parsed.tasks;
        if (Array.isArray(parsed.notifications)) {
          this.notifications = parsed.notifications.slice(0, MAX_NOTIFICATIONS);
        }
      }
    } catch {
      this.tasks = [];
      this.notifications = [];
    }
  }

  private save(): void {
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      const payload: PersistedPayload = {
        tasks: this.tasks,
        notifications: this.notifications.slice(0, MAX_NOTIFICATIONS),
      };
      const tmpPath = `${this.filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf8");
      fs.renameSync(tmpPath, this.filePath);
    } catch {
      // ignore persistence errors on read-only paths
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick(new Date());
    }, this.tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  listTasks(): ScheduledTask[] {
    return this.tasks.map((t) => ({ ...t, runHistory: [...t.runHistory] }));
  }

  createTask(input: CreateScheduledTaskInput): ScheduledTask {
    const name = input.name.trim() || "未命名定时任务";
    const prompt = input.prompt.trim();
    if (!prompt) {
      throw new Error("Task prompt is required");
    }
    const scheduleType = input.scheduleType === "cron" ? "cron" : "interval";
    const intervalMinutes =
      scheduleType === "interval" ? Math.max(1, Math.floor(Number(input.intervalMinutes) || 60)) : undefined;
    const cronExpr = scheduleType === "cron" ? (input.cronExpr?.trim() || "0 9 * * *") : undefined;

    const task: ScheduledTask = {
      id: `sched_${crypto.randomBytes(4).toString("hex")}`,
      name,
      description: input.description?.trim() || undefined,
      prompt,
      workspaceRoot: input.workspaceRoot?.trim() || undefined,
      model: input.model?.trim() || undefined,
      timezone: input.timezone?.trim() || "Asia/Shanghai",
      notifyOnComplete: input.notifyOnComplete ?? true,
      scheduleType,
      intervalMinutes,
      cronExpr,
      enabled: input.enabled ?? true,
      createdAt: Date.now(),
      runHistory: [],
    };
    this.tasks.unshift(task);
    this.save();
    return { ...task, runHistory: [] };
  }

  updateTask(id: string, patch: UpdateScheduledTaskInput): ScheduledTask | null {
    const idx = this.tasks.findIndex((t) => t.id === id);
    if (idx < 0) return null;
    const cur = this.tasks[idx];
    const nextType = patch.scheduleType ?? cur.scheduleType;
    const updated: ScheduledTask = {
      ...cur,
      name: patch.name !== undefined ? patch.name.trim() || cur.name : cur.name,
      description:
        patch.description !== undefined ? patch.description.trim() || undefined : cur.description,
      prompt: patch.prompt !== undefined ? patch.prompt.trim() || cur.prompt : cur.prompt,
      workspaceRoot: patch.workspaceRoot !== undefined ? patch.workspaceRoot.trim() || undefined : cur.workspaceRoot,
      model: patch.model !== undefined ? patch.model.trim() || undefined : cur.model,
      timezone: patch.timezone !== undefined ? patch.timezone.trim() || cur.timezone : cur.timezone,
      notifyOnComplete:
        patch.notifyOnComplete !== undefined ? Boolean(patch.notifyOnComplete) : cur.notifyOnComplete,
      scheduleType: nextType,
      intervalMinutes:
        nextType === "interval"
          ? Math.max(1, Math.floor(Number(patch.intervalMinutes ?? cur.intervalMinutes) || 60))
          : undefined,
      cronExpr:
        nextType === "cron" ? (patch.cronExpr ?? cur.cronExpr ?? "0 9 * * *").trim() : undefined,
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
    };
    this.tasks[idx] = updated;
    this.save();
    return { ...updated, runHistory: [...updated.runHistory] };
  }

  deleteTask(id: string): boolean {
    const prevLen = this.tasks.length;
    this.tasks = this.tasks.filter((t) => t.id !== id);
    if (this.tasks.length !== prevLen) {
      this.save();
      return true;
    }
    return false;
  }

  listNotifications(): AppNotification[] {
    return this.notifications.map((n) => ({ ...n }));
  }

  markAllRead(): void {
    let changed = false;
    for (const n of this.notifications) {
      if (!n.read) {
        n.read = true;
        changed = true;
      }
    }
    if (changed) this.save();
  }

  private pushNotification(
    title: string,
    body: string,
    level: AppNotification["level"],
    taskId?: string,
  ): AppNotification {
    const notif: AppNotification = {
      id: `notif_${crypto.randomBytes(4).toString("hex")}`,
      title,
      body,
      level,
      createdAt: Date.now(),
      read: false,
      taskId,
    };
    this.notifications.unshift(notif);
    if (this.notifications.length > MAX_NOTIFICATIONS) {
      this.notifications.length = MAX_NOTIFICATIONS;
    }
    this.save();
    this.onNotification?.({ ...notif });
    return { ...notif };
  }

  private async executeTask(task: ScheduledTask): Promise<{ task: ScheduledTask; notification: AppNotification }> {
    const startedAt = Date.now();
    this.runningTaskIds.add(task.id);
    try {
      const output = await this.runPrompt(task.prompt, task);
      const durationMs = Date.now() - startedAt;
      const trimmedOutput = String(output ?? "").trim();
      const summary = (trimmedOutput.split(/\r?\n/).find((l) => l.trim()) || "执行完成").slice(0, 160);

      task.lastRunAt = Date.now();
      task.lastStatus = "ok";
      task.lastOutput = trimmedOutput.slice(0, 4000);
      task.runHistory.unshift({
        ranAt: task.lastRunAt,
        status: "ok",
        durationMs,
        summary,
      });
      if (task.runHistory.length > MAX_HISTORY_PER_TASK) {
        task.runHistory.length = MAX_HISTORY_PER_TASK;
      }
      const stillPresent = this.tasks.some((t) => t.id === task.id);
      if (stillPresent) {
        this.save();
      }

      const notification =
        stillPresent && task.notifyOnComplete !== false
          ? this.pushNotification(`定时任务完成: ${task.name}`, summary, "success", task.id)
          : {
              id: `notif_${crypto.randomBytes(4).toString("hex")}`,
              title: `定时任务完成: ${task.name}`,
              body: summary,
              level: "success" as const,
              createdAt: Date.now(),
              read: true,
              taskId: task.id,
            };
      return { task: { ...task, runHistory: [...task.runHistory] }, notification };
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      const errMsg = (err as Error)?.message || String(err);

      task.lastRunAt = Date.now();
      task.lastStatus = "error";
      task.lastOutput = errMsg.slice(0, 4000);
      task.runHistory.unshift({
        ranAt: task.lastRunAt,
        status: "error",
        durationMs,
        summary: errMsg.slice(0, 160),
      });
      if (task.runHistory.length > MAX_HISTORY_PER_TASK) {
        task.runHistory.length = MAX_HISTORY_PER_TASK;
      }
      const stillPresent = this.tasks.some((t) => t.id === task.id);
      if (stillPresent) {
        this.save();
      }

      const notification = stillPresent
        ? this.pushNotification(
            `定时任务失败: ${task.name}`,
            errMsg.slice(0, 200),
            "error",
            task.id,
          )
        : {
            id: `notif_${crypto.randomBytes(4).toString("hex")}`,
            title: `定时任务失败: ${task.name}`,
            body: errMsg.slice(0, 200),
            level: "error" as const,
            createdAt: Date.now(),
            read: true,
            taskId: task.id,
          };
      return { task: { ...task, runHistory: [...task.runHistory] }, notification };
    } finally {
      this.runningTaskIds.delete(task.id);
    }
  }

  async runNow(id: string): Promise<{ task: ScheduledTask; notification: AppNotification } | null> {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) return null;
    if (this.runningTaskIds.has(id)) {
      throw new Error(`Scheduled task "${task.name}" is already running.`);
    }
    return this.executeTask(task);
  }

  async tick(now: Date = new Date()): Promise<void> {
    const nowMs = now.getTime();
    const nowMinuteBucket = Math.floor(nowMs / 60_000);

    for (const task of this.tasks) {
      if (!task.enabled || this.runningTaskIds.has(task.id)) continue;

      let due = false;
      if (task.scheduleType === "interval") {
        const intervalMs = Math.max(1, task.intervalMinutes ?? 60) * 60_000;
        const baseline = task.lastRunAt ?? task.createdAt;
        if (nowMs - baseline >= intervalMs) {
          due = true;
        }
      } else if (task.scheduleType === "cron" && task.cronExpr) {
        const lastMinuteBucket = task.lastRunAt ? Math.floor(task.lastRunAt / 60_000) : -1;
        if (lastMinuteBucket !== nowMinuteBucket && matchesCron(task.cronExpr, now, task.timezone)) {
          due = true;
        }
      }

      if (due) {
        void this.executeTask(task);
      }
    }
  }
}
