import fs from "node:fs";
import path from "node:path";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import { isCatastrophicCommand, resolveSafePath } from "../tools/sandbox.js";
import { buildSafeLocalShellEnv, getHardBlockedShellReason } from "../tools/securityPolicies.js";

export interface BackgroundTaskRecord {
  id: string;
  label: string;
  command: string;
  pid?: number;
  status: "running" | "exited";
  exitCode: number | null;
  startedAt: number;
  exitedAt?: number;
  previewUrl?: string;
  manualStopped?: boolean;
  logs: string[];
  child?: ChildProcess;
}

interface PersistedBackgroundTask {
  id: string;
  label: string;
  command: string;
  pid?: number;
  status: "running" | "exited";
  exitCode: number | null;
  startedAt: number;
  exitedAt?: number;
  previewUrl?: string;
}

const ANSI_ESCAPE_RE = /\x1B\[[0-9;]*[A-Za-z]/g;

/**
 * Extracts a local HTTP(S) preview URL from a background daemon log line
 * (e.g. Vite "Local: http://127.0.0.1:5180/", Next.js, Uvicorn, or Spring Boot Tomcat port logs).
 */
export function detectLocalPreviewUrl(rawLine: string): string | null {
  const line = rawLine.replace(ANSI_ESCAPE_RE, "").trim();
  if (!line) return null;

  const urlMatch = line.match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{2,5}(?:\/[^\s"'<>)]*)?/i);
  if (urlMatch) {
    return urlMatch[0]
      .replace(/\/\/(?:0\.0\.0\.0|\[::1\])/i, "//127.0.0.1")
      .replace(/[.,;:]+$/, "");
  }

  const tomcatMatch = line.match(/\b(?:Tomcat|Netty|Jetty|Undertow)\s+started\s+on\s+port(?:\(s\))?\s*:?\s*(\d{2,5})\b/i);
  if (tomcatMatch) {
    return `http://127.0.0.1:${tomcatMatch[1]}`;
  }

  return null;
}

const MAX_LOG_LINES = 500;
const MAX_PERSISTED_TASKS = 30;

function isPidAlive(pid?: number): boolean {
  if (!pid || !Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killProcessTree(child: ChildProcess, force = false): void {
  const pid = child.pid;
  const sig = force ? "SIGKILL" : "SIGTERM";
  if (!pid) {
    try { child.kill(sig); } catch { /* ignore */ }
    return;
  }
  if (process.platform === "win32") {
    try {
      execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => {}).unref();
    } catch {
      try { child.kill(sig); } catch { /* ignore */ }
    }
    return;
  }
  try {
    process.kill(-pid, sig);
  } catch {
    try { child.kill(sig); } catch { /* ignore */ }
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
  private onUnexpectedExit?: (rec: BackgroundTaskRecord) => void;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
    this.loadPersistedTasks();
  }

  setOnUnexpectedExit(cb: (rec: BackgroundTaskRecord) => void): void {
    this.onUnexpectedExit = cb;
  }

  setWorkspaceRoot(workspaceRoot: string): void {
    if (path.resolve(this.workspaceRoot) === path.resolve(workspaceRoot)) return;
    this.tasks.clear();
    this.workspaceRoot = workspaceRoot;
    this.loadPersistedTasks();
  }

  private getRegistryPath(): string {
    return path.join(this.workspaceRoot, ".dancoder", "bg-tasks.json");
  }

  private loadPersistedTasks(): void {
    try {
      const file = this.getRegistryPath();
      if (!fs.existsSync(file)) return;
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as PersistedBackgroundTask[];
      if (!Array.isArray(raw)) return;
      let dirty = false;
      for (const item of raw) {
        if (!item?.id || this.tasks.has(item.id)) continue;
        const alive = item.status === "running" && isPidAlive(item.pid);
        const status: "running" | "exited" = alive ? "running" : "exited";
        if (item.status === "running" && !alive) dirty = true;
        this.tasks.set(item.id, {
          id: item.id,
          label: item.label || item.id,
          command: item.command || "",
          pid: item.pid,
          status,
          exitCode: item.exitCode ?? (status === "exited" ? 0 : null),
          startedAt: item.startedAt || Date.now(),
          exitedAt: status === "exited" ? (item.exitedAt ?? Date.now()) : undefined,
          previewUrl: item.previewUrl,
          logs:
            status === "exited"
              ? ["[Process is no longer running (stopped before or during app restart)]"]
              : ["[Process still running from previous session; stdout stream not attached]"],
        });
      }
      if (dirty) this.savePersistedTasks();
    } catch {
      // ignore corrupted registry
    }
  }

  private savePersistedTasks(): void {
    try {
      const file = this.getRegistryPath();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const entries: PersistedBackgroundTask[] = [...this.tasks.values()]
        .slice(-MAX_PERSISTED_TASKS)
        .map((r) => ({
          id: r.id,
          label: r.label,
          command: r.command,
          pid: r.pid,
          status: r.status,
          exitCode: r.exitCode,
          startedAt: r.startedAt,
          exitedAt: r.exitedAt,
          previewUrl: r.previewUrl,
        }));
      fs.writeFileSync(file, JSON.stringify(entries, null, 2), "utf8");
    } catch {
      // ignore persistence errors on read-only workspaces
    }
  }

  private pushLogLine(rec: BackgroundTaskRecord, line: string): void {
    if (line === "") return;
    rec.logs.push(line);
    if (rec.logs.length > MAX_LOG_LINES) {
      rec.logs.shift();
    }
    if (!rec.previewUrl) {
      const detected = detectLocalPreviewUrl(line);
      if (detected) {
        rec.previewUrl = detected;
        this.savePersistedTasks();
      }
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

  startTask(command: string, label?: string, cwd?: string): BackgroundTaskRecord {
    if (isCatastrophicCommand(command)) {
      throw new Error("Blocked catastrophic shell command by security guard.");
    }
    const hardBlocked = getHardBlockedShellReason(command);
    if (hardBlocked) throw new Error(hardBlocked);

    let execCwd = this.workspaceRoot;
    if (cwd) {
      const resolved = resolveSafePath(this.workspaceRoot, cwd);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
        throw new Error(`Working directory does not exist: "${cwd}"`);
      }
      execCwd = resolved;
    }

    const id = this.allocateTaskId(label);
    const isWin = process.platform === "win32";
    const file = isWin ? "powershell.exe" : "/bin/sh";
    const args = isWin
      ? [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `$__dcUtf8 = New-Object System.Text.UTF8Encoding $false; [Console]::OutputEncoding = $__dcUtf8; $OutputEncoding = $__dcUtf8; $global:LASTEXITCODE = $null; $global:__dcOk = $true; & {\n${command}\n$global:__dcOk = $?\n}; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE } elseif (-not $global:__dcOk) { exit 1 }`,
        ]
      : ["-c", command];

    const child = spawn(file, args, {
      cwd: execCwd,
      env: buildSafeLocalShellEnv({ ...process.env, PYTHONUTF8: process.env.PYTHONUTF8 || "1", PYTHONIOENCODING: process.env.PYTHONIOENCODING || "utf-8" }),
      stdio: ["ignore", "pipe", "pipe"],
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

    let finalized = false;
    const finalizeExit = (code: number) => {
      if (finalized) return;
      finalized = true;
      this.flushLineBuffer(rec, stdoutCarry);
      this.flushLineBuffer(rec, stderrCarry);
      rec.child = undefined;
      rec.status = "exited";
      rec.exitCode = code;
      rec.exitedAt = Date.now();
      this.savePersistedTasks();
      if (!rec.manualStopped && code !== 0) this.onUnexpectedExit?.(rec);
    };

    child.stdout?.on("data", (d: Buffer) => this.appendChunkWithLineBuffer(rec, d.toString("utf8"), stdoutCarry));
    child.stderr?.on("data", (d: Buffer) => this.appendChunkWithLineBuffer(rec, d.toString("utf8"), stderrCarry));
    child.on("close", (code) => finalizeExit(code ?? 0));
    child.on("error", (err) => {
      this.pushLogLine(rec, `[process error] ${err.message}`);
      finalizeExit(1);
    });

    this.tasks.set(id, rec);
    this.savePersistedTasks();
    return rec;
  }

  async waitForReady(id: string, timeoutMs: number, readyPattern?: string): Promise<{ ready: boolean; exited: boolean; matchedLine?: string }> {
    const rec = this.tasks.get(id);
    const clamped = Math.max(0, Math.min(15000, Math.floor(timeoutMs)));
    if (!rec || clamped <= 0) return { ready: Boolean(rec?.previewUrl), exited: rec?.status === "exited" };
    let re: RegExp | null = null;
    if (readyPattern && readyPattern.length <= 200 && !/(?:\+|\*|\{\d+,\d*\})[^)]*\)(?:\+|\*|\{\d+)/.test(readyPattern)) {
      try { re = new RegExp(readyPattern, "i"); } catch { re = null; }
    }
    const deadline = Date.now() + clamped;
    while (true) {
      if (readyPattern) {
        const hit = rec.logs.find((line) => (re ? re.test(line) : line.toLowerCase().includes(readyPattern.toLowerCase())));
        if (hit !== undefined) return { ready: true, exited: rec.status === "exited", matchedLine: hit };
      } else if (rec.previewUrl) {
        return { ready: true, exited: rec.status === "exited", matchedLine: rec.previewUrl };
      }
      if (rec.status === "exited") return { ready: false, exited: true };
      const left = deadline - Date.now();
      if (left <= 0) return { ready: false, exited: false };
      await new Promise((r) => setTimeout(r, Math.min(50, left)));
    }
  }

  stopTask(id: string): boolean {
    const rec = this.tasks.get(id);
    if (!rec) return false;
    rec.manualStopped = true;
    if (rec.status === "running") {
      if (rec.child) {
        killProcessTree(rec.child, false);
        setTimeout(() => {
          if (rec.status === "running" && rec.child) {
            killProcessTree(rec.child, true);
          }
        }, 1000).unref();
      } else if (rec.pid && isPidAlive(rec.pid)) {
        try {
          if (process.platform === "win32") {
            execFile("taskkill", ["/PID", String(rec.pid), "/T", "/F"], { windowsHide: true }, () => {});
          } else {
            try {
              process.kill(-rec.pid, "SIGTERM");
            } catch {
              process.kill(rec.pid, "SIGTERM");
            }
          }
        } catch {
          // ignore
        }
        rec.status = "exited";
        rec.exitedAt = Date.now();
        this.savePersistedTasks();
      } else {
        rec.status = "exited";
        rec.exitedAt = Date.now();
        this.savePersistedTasks();
      }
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
    previewUrl?: string;
  }> {
    return [...this.tasks.values()].map((r) => ({
      id: r.id,
      label: r.label,
      command: r.command,
      status: r.status,
      startedAt: r.startedAt,
      exitedAt: r.exitedAt,
      exitCode: r.exitCode,
      previewUrl: r.previewUrl,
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
    if (removed > 0) this.savePersistedTasks();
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
    const startTool: ToolDefinition<{ command: string; cwd?: string; label?: string; wait_for_ready_ms?: number; ready_pattern?: string }> = {
      name: "start_background_task",
      description:
        "Start a long-running background shell process (e.g. dev server, watcher) and return its task_id/PID. Optionally wait up to 15000ms for a local preview URL or ready_pattern log line.",
      readOnly: false,
      riskLevel: "high",
      schema: z.object({
        command: z.string().min(1),
        cwd: z.string().min(1).optional(),
        label: z.string().optional(),
        wait_for_ready_ms: z.number().int().min(0).max(15000).optional(),
        ready_pattern: z.string().min(1).optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          command: { type: "string", description: "Shell command to run in background" },
          cwd: { type: "string", description: "Optional working directory relative to workspace root" },
          label: { type: "string", description: "Optional short label (e.g. 'Vite dev server')" },
          wait_for_ready_ms: { type: "integer", description: "Optional ms (0-15000) to wait for preview URL or ready_pattern before returning" },
          ready_pattern: { type: "string", description: "Optional regex/substring to wait for in stdout/stderr (implies wait_for_ready_ms=5000 if unset)" },
        },
        required: ["command"],
      },
      execute: async (args) => {
        const rec = this.startTask(args.command, args.label, args.cwd);
        const waitMs = args.wait_for_ready_ms ?? (args.ready_pattern ? 5000 : 0);
        const lines = [`Started background task ${rec.id} (pid=${rec.pid ?? "?"}): ${rec.label}.`];
        if (waitMs > 0) {
          const w = await this.waitForReady(rec.id, waitMs, args.ready_pattern);
          if (rec.previewUrl) lines.push(`Detected preview URL: ${rec.previewUrl}`);
          if (w.ready && w.matchedLine && w.matchedLine !== rec.previewUrl) lines.push(`Ready match: ${w.matchedLine}`);
          if (w.exited) lines.push(`Process exited early (exit=${rec.exitCode ?? 0}).`);
          else if (!w.ready) lines.push(`Not ready within ${waitMs}ms (still running).`);
          if (rec.logs.length > 0) lines.push(`--- Initial Output ---\n${rec.logs.slice(-10).join("\n")}`);
        }
        lines.push(`Use read_task_output("${rec.id}") to inspect logs or stop_background_task("${rec.id}") to stop it.`);
        return { output: lines.join("\n"), isError: rec.status === "exited" && (rec.exitCode ?? 0) !== 0 };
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
        const rec = this.tasks.get(args.task_id);
        if (!rec) {
          return {
            output: `Background task "${args.task_id}" is not running (no active process with this ID; it may have exited in an earlier session).`,
            isError: false,
          };
        }
        const wasRunning = rec.status === "running";
        this.stopTask(args.task_id);
        return {
          output: wasRunning
            ? `Stopped background task ${args.task_id}.`
            : `Background task ${args.task_id} is already stopped (exited).`,
        };
      },
    };

    return [startTool, readTool, stopTool];
  }
}
