import fs from "node:fs";
import path from "node:path";
import type { SessionStore } from "../core/sessionStore.js";
import type { SubagentRecord } from "./subagentRunner.js";

export interface SubagentSummaryItem {
  id: string;
  sessionId?: string;
  role: string;
  task: string;
  status: string;
  startedAt: number;
  finishedAt?: number;
  tokens: number;
  readOnly: boolean;
  traceCount: number;
  lastStep?: string;
  branchName?: string;
  worktreePath?: string;
  model?: string;
  worktreeMerged?: boolean;
}

export interface SubagentDetailView {
  id: string;
  role: string;
  task: string;
  status: string;
  readOnly: boolean;
  worktreePath?: string;
  branchName?: string;
  worktreeMerged?: boolean;
  canFollowUp: boolean;
  startedAt: number;
  finishedAt?: number;
  tokens: number;
  trace: string[];
  lastOutput: string;
  messages: Array<{ role: string; content: string; toolName?: string }>;
}

export function extractFallbackAssistantText(session: SessionStore): string {
  const msgs = session.getActiveViewMessages();
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m?.role === "assistant" && typeof m.content === "string" && m.content.trim()) {
      return m.content.trim();
    }
  }
  return "";
}

export type WaitOutcome = "settled" | "aborted" | "timeout";

export async function waitWithAbort(
  promise: Promise<unknown>,
  signal?: AbortSignal,
  timeoutMs = 180_000,
): Promise<WaitOutcome> {
  if (signal?.aborted) return "aborted";
  return new Promise<WaitOutcome>((resolve) => {
    const finish = (result: WaitOutcome) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolve(result);
    };
    const abort = () => finish("aborted");
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    const settled = () => finish("settled");
    void promise.then(settled, settled);
  });
}

export function getSubagentIndexPath(parentSessionDir: string): string {
  return path.join(parentSessionDir, "subagents", "index.json");
}

export function loadPersistedSubagentSummaries(parentSessionDir: string): SubagentSummaryItem[] {
  try {
    const idxPath = getSubagentIndexPath(parentSessionDir);
    if (!fs.existsSync(idxPath)) return [];
    const parsed = JSON.parse(fs.readFileSync(idxPath, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function persistSubagentIndex(parentSessionDir: string, summaries: SubagentSummaryItem[]): void {
  const idxPath = getSubagentIndexPath(parentSessionDir);
  const tmpPath = `${idxPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(idxPath), { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(summaries, null, 2), "utf8");
    fs.renameSync(tmpPath, idxPath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  }
}

export function buildSubagentSummaryList(
  parentSessionDir: string,
  agents: ReadonlyMap<string, SubagentRecord>,
): SubagentSummaryItem[] {
  const map = new Map<string, SubagentSummaryItem>();
  for (const item of loadPersistedSubagentSummaries(parentSessionDir)) {
    if (item && typeof item.id === "string") {
      map.set(item.id, item.status === "running" ? { ...item, status: "aborted" } : item);
    }
  }
  const parentDir = path.resolve(parentSessionDir);
  for (const r of agents.values()) {
    const recDir = path.resolve(path.dirname(r.session.sessionDir));
    if (!recDir.startsWith(parentDir)) continue;
    map.set(r.id, {
      id: r.id,
      sessionId: r.session.sessionId,
      role: r.role,
      task: r.task,
      status: r.status,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      tokens: r.tokens,
      readOnly: r.readOnly,
      traceCount: r.trace.length,
      lastStep: r.trace[r.trace.length - 1],
      branchName: r.branchName,
      worktreePath: r.worktreePath,
      model: r.childConfig.model,
      worktreeMerged: r.worktreeMerged,
    });
  }
  return [...map.values()].sort((a, b) => a.startedAt - b.startedAt);
}

export function buildSubagentDetail(
  agents: ReadonlyMap<string, SubagentRecord>,
  id: string,
  parentSessionDir?: string,
): SubagentDetailView | null {
  const trimmed = id.trim();
  const rec = agents.get(trimmed);
  if (rec) {
    const rawMsgs = rec.session.getActiveViewMessages();
    const messages = rawMsgs
      .filter((m) => m.role === "user" || m.role === "assistant" || m.role === "tool")
      .map((m) => ({
        role: m.role,
        content: typeof m.content === "string" ? m.content : "",
        toolName: m.toolName,
      }))
      .filter((m) => m.content.trim().length > 0);
    return {
      id: rec.id,
      role: rec.role,
      task: rec.task,
      status: rec.status,
      readOnly: rec.readOnly,
      worktreePath: rec.worktreePath,
      branchName: rec.branchName,
      worktreeMerged: rec.worktreeMerged,
      canFollowUp: true,
      startedAt: rec.startedAt,
      finishedAt: rec.finishedAt,
      tokens: rec.tokens,
      trace: rec.trace.slice(-60),
      lastOutput: rec.lastOutput,
      messages: messages.slice(-40),
    };
  }

  // Fallback: hydrate historical / post-restart subagent detail directly from disk snapshot
  if (!parentSessionDir) return null;
  const persisted = loadPersistedSubagentSummaries(parentSessionDir).find(
    (s) => s.id === trimmed || s.sessionId === trimmed,
  );
  if (!persisted) return null;

  const messages: Array<{ role: string; content: string; toolName?: string }> = [];
  const trace: string[] = [];
  let lastAssistant = "";
  const jsonlPath = persisted.sessionId
    ? path.join(parentSessionDir, "subagents", persisted.sessionId, "session.jsonl")
    : "";
  const hasJsonl = Boolean(jsonlPath && fs.existsSync(jsonlPath));

  if (hasJsonl) {
    try {
      const lines = fs.readFileSync(jsonlPath, "utf8").split(/\r?\n/).filter((l) => l.trim().length > 0);
      for (const line of lines) {
        let entry: Record<string, unknown>;
        try {
          entry = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        const msg = (entry.message ?? entry) as Record<string, unknown>;
        const role = typeof msg.role === "string" ? msg.role : "";
        const content = typeof msg.content === "string" ? msg.content : "";
        const toolName = typeof msg.toolName === "string" ? msg.toolName : undefined;
        if ((role === "user" || role === "assistant" || role === "tool") && content.trim()) {
          messages.push({ role, content, toolName });
        }
        if (role === "assistant" && content.trim()) {
          lastAssistant = content.trim();
        }
        if (role === "tool" && toolName) {
          const firstLine = content
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find((l) => l.length > 0 && !/^(?:STDOUT|STDERR):?$/i.test(l));
          trace.push(`${toolName}: ${(firstLine || "completed").slice(0, 120)}`);
        }
      }
    } catch {
      // keep metadata-only fallback
    }
  }
  if (trace.length === 0 && persisted.lastStep) {
    trace.push(persisted.lastStep);
  }

  return {
    id: persisted.id,
    role: persisted.role,
    task: persisted.task,
    status: persisted.status === "running" ? "aborted" : persisted.status,
    readOnly: persisted.readOnly,
    worktreePath: persisted.worktreePath,
    branchName: persisted.branchName,
    worktreeMerged: persisted.worktreeMerged,
    canFollowUp: hasJsonl,
    startedAt: persisted.startedAt,
    finishedAt: persisted.finishedAt,
    tokens: persisted.tokens,
    trace: trace.slice(-60),
    lastOutput: lastAssistant || persisted.lastStep || "",
    messages: messages.slice(-40),
  };
}

export function formatSubagentTextSummary(
  agents: ReadonlyMap<string, SubagentRecord>,
  arg: string,
  cleanupWorktrees: () => string,
): string {
  const trimmed = arg.trim();
  if (trimmed === "cleanup") return cleanupWorktrees();
  if (trimmed) {
    const rec = agents.get(trimmed);
    if (!rec) return `Subagent "${trimmed}" not found. Run /subagents to list all.`;
    const dur = ((rec.finishedAt ?? Date.now()) - rec.startedAt) / 1000;
    const lines = [
      `Subagent: ${rec.id} (${rec.role})`,
      `Status  : ${rec.status} | ${rec.readOnly ? "read-only" : "read-write"} | ${dur.toFixed(1)}s | tokens: ${rec.tokens}`,
      rec.worktreePath ? `Worktree: ${rec.worktreePath} (branch: ${rec.branchName})` : "",
      `Session : ${rec.session.jsonlPath}`,
      "",
      "Execution Trace:",
      ...(rec.trace.length > 0 ? rec.trace.slice(-20).map((t) => `  ${t}`) : ["  (no steps recorded yet)"]),
      "",
      "Latest Output Preview:",
      rec.lastOutput ? rec.lastOutput.slice(0, 6000) : "  (still running or empty)",
    ].filter((l) => l !== "");
    return lines.join("\n");
  }

  if (agents.size === 0) return "No subagents spawned in this session yet.";
  const rows = [...agents.values()].map((r) => {
    const dur = ((r.finishedAt ?? Date.now()) - r.startedAt) / 1000;
    const wt = r.branchName ? ` | wt:${r.branchName}` : "";
    return `  ${r.id}  [${r.status.padEnd(7)}] ${r.role} (${r.tokens} tok, ${dur.toFixed(1)}s, ${r.trace.length} events${wt})`;
  });
  return `Subagents (use /subagents <id> to inspect trace, /subagents cleanup to remove worktrees):\n${rows.join("\n")}`;
}
