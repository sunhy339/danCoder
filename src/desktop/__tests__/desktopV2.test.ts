import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PtyManager } from "../ptyManager.js";
import { matchesCron, SchedulerEngine, type AppNotification } from "../schedulerEngine.js";

const tempDirs: string[] = [];

function makeTempFile(filename: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-v2-test-"));
  tempDirs.push(dir);
  return path.join(dir, filename);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

describe("SchedulerEngine", () => {
  it("matches 5-field cron expressions accurately", () => {
    // 0 9 * * * -> 09:00 every day
    expect(matchesCron("0 9 * * *", new Date(2026, 3, 15, 9, 0, 0))).toBe(true);
    expect(matchesCron("0 9 * * *", new Date(2026, 3, 15, 9, 1, 0))).toBe(false);
    expect(matchesCron("0 9 * * *", new Date(2026, 3, 15, 10, 0, 0))).toBe(false);

    // */15 * * * * -> minutes 0, 15, 30, 45
    expect(matchesCron("*/15 * * * *", new Date(2026, 3, 15, 14, 0, 0))).toBe(true);
    expect(matchesCron("*/15 * * * *", new Date(2026, 3, 15, 14, 15, 0))).toBe(true);
    expect(matchesCron("*/15 * * * *", new Date(2026, 3, 15, 14, 30, 0))).toBe(true);
    expect(matchesCron("*/15 * * * *", new Date(2026, 3, 15, 14, 45, 0))).toBe(true);
    expect(matchesCron("*/15 * * * *", new Date(2026, 3, 15, 14, 7, 0))).toBe(false);

    // Comma list & range
    expect(matchesCron("5,35 8-10 * * *", new Date(2026, 3, 15, 9, 35, 0))).toBe(true);
    expect(matchesCron("5,35 8-10 * * *", new Date(2026, 3, 15, 11, 35, 0))).toBe(false);
    expect(matchesCron("invalid", new Date())).toBe(false);
  });

  it("supports CRUD, runNow, persistence, notifications, and markAllRead", async () => {
    const filePath = makeTempFile("schedules.json");
    const emitted: AppNotification[] = [];
    const executedPrompts: string[] = [];

    const engine = new SchedulerEngine({
      filePath,
      runPrompt: async (prompt) => {
        executedPrompts.push(prompt);
        return `Report for: ${prompt}\nAll checks passed.`;
      },
      onNotification: (n) => emitted.push(n),
    });

    const created = engine.createTask({
      name: "Daily Audit",
      prompt: "Summarize git status",
      scheduleType: "cron",
      cronExpr: "0 9 * * *",
    });

    expect(created.id).toMatch(/^sched_/);
    expect(engine.listTasks()).toHaveLength(1);
    expect(fs.existsSync(filePath)).toBe(true);

    const updated = engine.updateTask(created.id, { enabled: false, name: "Morning Audit" });
    expect(updated?.enabled).toBe(false);
    expect(updated?.name).toBe("Morning Audit");

    const runResult = await engine.runNow(created.id);
    expect(runResult).not.toBeNull();
    expect(executedPrompts).toEqual(["Summarize git status"]);
    expect(runResult?.task.lastStatus).toBe("ok");
    expect(runResult?.task.runHistory).toHaveLength(1);
    expect(runResult?.notification.read).toBe(false);
    expect(emitted).toHaveLength(1);

    // Verify persistence by reloading a fresh instance
    const reloaded = new SchedulerEngine({
      filePath,
      runPrompt: async () => "ok",
    });
    expect(reloaded.listTasks()).toHaveLength(1);
    expect(reloaded.listTasks()[0].name).toBe("Morning Audit");
    expect(reloaded.listTasks()[0].runHistory).toHaveLength(1);
    expect(reloaded.listNotifications()).toHaveLength(1);
    expect(reloaded.listNotifications()[0].read).toBe(false);

    reloaded.markAllRead();
    expect(reloaded.listNotifications().every((n) => n.read)).toBe(true);

    expect(reloaded.deleteTask(created.id)).toBe(true);
    expect(reloaded.listTasks()).toHaveLength(0);
    expect(reloaded.deleteTask("non-existent")).toBe(false);
  });

  it("persists description/model/timezone/notifyOnComplete on updateTask and blocks concurrent runNow re-entry (File #22)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-sched-f22-"));
    const storePath = path.join(tmpDir, "schedules.json");
    let releaseRun!: () => void;
    const engine = new SchedulerEngine({
      filePath: storePath,
      runPrompt: () =>
        new Promise<string>((resolve) => {
          releaseRun = () => resolve("ok");
        }),
    });

    const created = engine.createTask({
      name: "Nightly",
      prompt: "Run tests",
      scheduleType: "interval",
      intervalMinutes: 60,
    });
    const updated = engine.updateTask(created.id, {
      description: "Nightly CI sweep",
      model: "gpt-4o-mini",
      timezone: "UTC",
      notifyOnComplete: false,
    });
    expect(updated?.description).toBe("Nightly CI sweep");
    expect(updated?.model).toBe("gpt-4o-mini");
    expect(updated?.timezone).toBe("UTC");
    expect(updated?.notifyOnComplete).toBe(false);

    // Concurrent runNow must reject while first execution is in flight
    const p1 = engine.runNow(created.id);
    await expect(engine.runNow(created.id)).rejects.toThrow("already running");
    releaseRun();
    await p1;
  });
});

describe("PtyManager", () => {
  it("instantiates, writes, resizes, and disposes cleanly", async () => {
    const manager = new PtyManager({ cwd: process.cwd() });
    const chunks: string[] = [];

    const attached = manager.attach(
      "test-term",
      {
        onData: (data) => chunks.push(data),
      },
      80,
      24,
    );

    expect(["pty", "pipe"]).toContain(attached.mode);
    expect(manager.getMode("test-term")).toBe(attached.mode);

    manager.resize("test-term", 100, 30);
    manager.write("test-term", "echo DANCODER_PTY_OK\r");

    // Wait briefly for shell output or initial banner
    await new Promise((resolve) => setTimeout(resolve, 400));

    attached.unsubscribe();
    manager.dispose("test-term");
    expect(manager.getMode("test-term")).toBeNull();
    manager.disposeAll();
  });

  it("supports graceful pipe fallback adapter", () => {
    const manager = new PtyManager({ cwd: process.cwd(), forcePipe: true });
    expect(manager.isNativePtyAvailable()).toBe(false);

    const attached = manager.attach("pipe-term", { onData: () => {} }, 80, 24);
    expect(attached.mode).toBe("pipe");
    expect(attached.scrollback.length).toBeGreaterThan(0);

    manager.resize("pipe-term", 120, 40);
    attached.unsubscribe();
    manager.disposeAll();
    expect(manager.getMode("pipe-term")).toBeNull();
  });
});
