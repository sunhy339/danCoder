import crypto from "node:crypto";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import { isCatastrophicCommand } from "../tools/sandbox.js";

export interface BackgroundTaskRecord {
  id: string;
  label: string;
  command: string;
  pid?: number;
  status: "running" | "exited";
  exitCode: number | null;
  startedAt: number;
  exitedAt?: number;
  logs: string[];
  child: ChildProcess;
}

const MAX_LOG_LINES = 500;

function killProcessTree(child: ChildProcess, force = false): void {
  const pid = child.pid;
  if (!pid) {
    try {
      child.kill(force ? "SIGKILL" : "SIGTERM");
    } catch {
      // ignore
    }
    return;
  }
  if (process.platform === "win32") {
    try {
      const args = ["/PID", String(pid), "/T", "/F"];
      const killer = execFile("taskkill", args, { windowsHide: true }, () => {
        // best-effort process tree termination
      });
      killer.unref();
    } catch {
      try {
        child.kill(force ? "SIGKILL" : "SIGTERM");
      } catch {
        // ignore
      }
    }
    return;
  }
  try {
    process.kill(-pid, force ? "SIGKILL" : "SIGTERM");
  } catch {
    try {
      child.kill(force ? "SIGKILL" : "SIGTERM");
    } catch {
      // ignore
    }
  }
}

/**
 * Node: background_pty_tasks
 * Manages long-running daemon/watcher processes (dev servers, tests, builds)
 * with a rolling 500-line log ring buffer and clean shutdown on exit.
 */
export class BackgroundTaskManager {
  private tasks = new Map<string, BackgroundTaskRecord>();
  private workspaceRoot: string;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
  }

  setWorkspaceRoot(workspaceRoot: string): void {
    this.workspaceRoot = workspaceRoot;
  }

  private pushLogLine(rec: BackgroundTaskRecord, line: string): void {
    if (line === "") return;
    rec.logs.push(line);
    if (rec.logs.length > MAX_LOG_LINES) {
      rec.logs.shift();
    }
  }

  private appendChunkWithLineBuffer(
    rec: BackgroundTaskRecord,
    chunk: string,
    carryRef: { value: string },
  ): void {
    const combined = carryRef.value + chunk;
    const parts = combined.split(/\r?\n/);
    carryRef.value = parts.pop() ?? "";
    for (const line of parts) {
      this.pushLogLine(rec, line);
    }
  }

  private flushLineBuffer(rec: BackgroundTaskRecord, carryRef: { value: string }): void {
    if (carryRef.value) {
      this.pushLogLine(rec, carryRef.value);
      carryRef.value = "";
    }
  }

  private nextTaskSeq = 1;

  private allocateTaskId(label?: string): string {
    const slug = (label || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 28);
    if (slug) {
      let candidate = slug;
      let suffix = 2;
      while (this.tasks.has(candidate)) {
        candidate = `${slug}-${suffix++}`;
      }
      return candidate;
    }
    let candidate = `task-${this.nextTaskSeq++}`;
    while (this.tasks.has(candidate)) {
      candidate = `task-${this.nextTaskSeq++}`;
    }
    return candidate;
  }

  startTask(command: string, label?: string): BackgroundTaskRecord {
    if (isCatastrophicCommand(command)) {
      throw new Error("Blocked catastrophic shell command by security guard.");
    }

    const id = this.allocateTaskId(label);
    const isWin = process.platform === "win32";
    const file = isWin ? "powershell.exe" : "/bin/sh";
    const args = isWin
      ? [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; $global:LASTEXITCODE = $null; & { ${command} }; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }`,
        ]
      : ["-c", command];

    const child = spawn(file, args, {
      cwd: this.workspaceRoot,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: !isWin,
    });

    const rec: BackgroundTaskRecord = {
      id,
      label: label?.trim() || command.slice(0, 48),
      command,
      pid: child.pid,
      status: "running",
      exitCode: null,
      startedAt: Date.now(),
      logs: [],
      child,
    };

    const stdoutCarry = { value: "" };
    const stderrCarry = { value: "" };

    child.stdout?.on("data", (d: Buffer) =>
      this.appendChunkWithLineBuffer(rec, d.toString("utf8"), stdoutCarry),
    );
    child.stderr?.on("data", (d: Buffer) =>
      this.appendChunkWithLineBuffer(rec, d.toString("utf8"), stderrCarry),
    );
    child.on("close", (code) => {
      this.flushLineBuffer(rec, stdoutCarry);
      this.flushLineBuffer(rec, stderrCarry);
      rec.status = "exited";
      rec.exitCode = code ?? 0;
      rec.exitedAt = Date.now();
    });
    child.on("error", (err) => {
      this.flushLineBuffer(rec, stdoutCarry);
      this.flushLineBuffer(rec, stderrCarry);
      this.pushLogLine(rec, `[process error] ${err.message}`);
      rec.status = "exited";
      rec.exitCode = 1;
      rec.exitedAt = Date.now();
    });

    this.tasks.set(id, rec);
    return rec;
  }

  stopTask(id: string): boolean {
    const rec = this.tasks.get(id);
    if (!rec) return false;
    if (rec.status === "running") {
      killProcessTree(rec.child, false);
      setTimeout(() => {
        if (rec.status === "running") {
          killProcessTree(rec.child, true);
        }
      }, 1000).unref();
    }
    return true;
  }

  stopAll(): void {
    for (const id of this.tasks.keys()) {
      this.stopTask(id);
    }
  }

  listSummaries(): Array<{
    id: string;
    label: string;
    command: string;
    status: string;
    startedAt: number;
    exitedAt?: number;
    exitCode: number | null;
  }> {
    return [...this.tasks.values()].map((r) => ({
      id: r.id,
      label: r.label,
      command: r.command,
      status: r.status,
      startedAt: r.startedAt,
      exitedAt: r.exitedAt,
      exitCode: r.exitCode,
    }));
  }

  clearCompleted(): number {
    let removed = 0;
    for (const [id, rec] of this.tasks.entries()) {
      if (rec.status !== "running") {
        this.tasks.delete(id);
        removed++;
      }
    }
    return removed;
  }

  getTaskOutput(
    id: string,
    tailLines = 80,
  ): {
    id: string;
    label: string;
    command: string;
    status: "running" | "exited";
    exitCode: number | null;
    startedAt: number;
    exitedAt?: number;
    output: string;
    totalLines: number;
  } | null {
    const rec = this.tasks.get(id);
    if (!rec) return null;
    const clamped = Math.max(1, Math.min(500, tailLines));
    return {
      id: rec.id,
      label: rec.label,
      command: rec.command,
      status: rec.status,
      exitCode: rec.exitCode,
      startedAt: rec.startedAt,
      exitedAt: rec.exitedAt,
      output: rec.logs.slice(-clamped).join("\n"),
      totalLines: rec.logs.length,
    };
  }

  getSummary(arg = ""): string {
    const parts = arg.trim().split(/\s+/).filter(Boolean);
    if (parts[0] === "stop" && parts[1]) {
      const ok = this.stopTask(parts[1]);
      return ok ? `Sent stop signal to background task ${parts[1]}.` : `Task "${parts[1]}" not found.`;
    }
    if (parts[0] && parts[0] !== "list") {
      const rec = this.tasks.get(parts[0]);
      if (!rec) return `Task "${parts[0]}" not found. Run /tasks to list all.`;
      const tail = rec.logs.slice(-40).join("\n") || "(no output yet)";
      return [
        `Task: ${rec.id} (${rec.label})`,
        `Status: ${rec.status}${rec.exitCode !== null ? ` (exit ${rec.exitCode})` : ""} | PID: ${rec.pid ?? "?"}`,
        `Command: ${rec.command}`,
        `--- Recent Output ---`,
        tail,
      ].join("\n");
    }

    if (this.tasks.size === 0) {
      return "No background tasks started in this session.";
    }
    const rows = [...this.tasks.values()].map((r) => {
      const dur = (((r.exitedAt ?? Date.now()) - r.startedAt) / 1000).toFixed(1);
      return `  ${r.id}  [${r.status.padEnd(7)}] pid=${r.pid ?? "?"} (${dur}s, ${r.logs.length} log lines) ${r.label}`;
    });
    return `Background Tasks (use /tasks <id> to view logs, /tasks stop <id> to kill):\n${rows.join("\n")}`;
  }

  createTools(): ToolDefinition<any>[] {
    const startTool: ToolDefinition<{ command: string; label?: string }> = {
      name: "start_background_task",
      description:
        "Start a long-running background shell process (e.g. dev server, watcher) and immediately return its task_id and PID.",
      readOnly: false,
      riskLevel: "high",
      schema: z.object({
        command: z.string().min(1),
        label: z.string().optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          command: { type: "string", description: "Shell command to run in background" },
          label: { type: "string", description: "Optional short label (e.g. 'Vite dev server')" },
        },
        required: ["command"],
      },
      execute: async (args) => {
        const rec = this.startTask(args.command, args.label);
        return {
          output: `Started background task ${rec.id} (pid=${rec.pid ?? "?"}): ${rec.label}. Use read_task_output("${rec.id}") to inspect logs or stop_background_task("${rec.id}") to stop it.`,
        };
      },
    };

    const readTool: ToolDefinition<{ task_id: string; tail_lines?: number }> = {
      name: "read_task_output",
      description: "Read the latest stdout/stderr log lines and status of a background task.",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        task_id: z.string().min(1),
        tail_lines: z.number().int().positive().max(200).optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          task_id: { type: "string", description: "Background task ID (e.g. bg_a1b2c3)" },
          tail_lines: { type: "integer", description: "Number of trailing log lines to return (default 50)" },
        },
        required: ["task_id"],
      },
      execute: async (args) => {
        const rec = this.tasks.get(args.task_id);
        if (!rec) return { output: `Background task "${args.task_id}" not found.`, isError: true };
        const n = args.tail_lines ?? 50;
        const tail = rec.logs.slice(-n).join("\n") || "(no output yet)";
        return {
          output: `Task ${rec.id} [${rec.status}${rec.exitCode !== null ? `, exit=${rec.exitCode}` : ""}]:\n${tail}`,
        };
      },
    };

    const stopTool: ToolDefinition<{ task_id: string }> = {
      name: "stop_background_task",
      description: "Stop a running background task by task_id.",
      readOnly: false,
      riskLevel: "moderate",
      schema: z.object({
        task_id: z.string().min(1),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          task_id: { type: "string", description: "Background task ID to terminate" },
        },
        required: ["task_id"],
      },
      execute: async (args) => {
        const ok = this.stopTask(args.task_id);
        return ok
          ? { output: `Stopped background task ${args.task_id}.` }
          : { output: `Background task "${args.task_id}" not found.`, isError: true };
      },
    };

    return [startTool, readTool, stopTool];
  }
}
