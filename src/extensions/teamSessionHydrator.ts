import fs from "node:fs";
import path from "node:path";
import type { AgentTeamColor, TeamWorkbenchMessage } from "../contracts/teamTypes.js";

export interface PersistedMailboxRecord {
  id: string;
  from: string;
  to: string;
  body: string;
  topic?: string;
  summary?: string;
  protocolType?: string;
  timestamp: number;
}

const MAILBOX_FILENAME = "team-mailbox.jsonl";

/**
 * Fast first-line read of `{"type":"meta","model":"..."}` from a DanCoder session.jsonl.
 * Reads at most 4 KiB to avoid scanning large transcripts.
 */
export function readSessionMetaModel(jsonlPath: string): string | undefined {
  try {
    if (!fs.existsSync(jsonlPath)) return undefined;
    const fd = fs.openSync(jsonlPath, "r");
    try {
      const buf = Buffer.alloc(4096);
      const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
      if (bytes <= 0) return undefined;
      const firstLine = buf.toString("utf8", 0, bytes).split(/\r?\n/)[0]?.trim();
      if (!firstLine) return undefined;
      const parsed = JSON.parse(firstLine) as { type?: string; model?: unknown };
      if (parsed.type === "meta" && typeof parsed.model === "string" && parsed.model.trim()) {
        return parsed.model.trim();
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // ignore malformed or unreadable session file
  }
  return undefined;
}

export function readSubagentMetaModel(parentSessionDir: string | undefined, sessionId: string | undefined): string | undefined {
  if (!parentSessionDir || !sessionId) return undefined;
  return readSessionMetaModel(path.join(parentSessionDir, "subagents", sessionId, "session.jsonl"));
}

/**
 * Appends a single mailbox message line into `<sessionDir>/team-mailbox.jsonl`
 * so CLI and background runs retain full peer-to-peer communication history on disk.
 */
export function appendMailboxRecord(sessionDir: string | undefined, record: PersistedMailboxRecord): void {
  if (!sessionDir) return;
  try {
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.appendFileSync(path.join(sessionDir, MAILBOX_FILENAME), `${JSON.stringify(record)}\n`, "utf8");
  } catch {
    // best-effort persistence must never interrupt live tool execution
  }
}

function readPersistedMailboxRecords(parentSessionDir: string): PersistedMailboxRecord[] {
  const filePath = path.join(parentSessionDir, MAILBOX_FILENAME);
  if (!fs.existsSync(filePath)) return [];
  const out: PersistedMailboxRecord[] = [];
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const item = JSON.parse(trimmed) as Partial<PersistedMailboxRecord>;
        if (typeof item.from === "string" && typeof item.to === "string" && typeof item.body === "string") {
          out.push({
            id: typeof item.id === "string" ? item.id : `msg-${out.length + 1}`,
            from: item.from,
            to: item.to,
            body: item.body,
            topic: typeof item.topic === "string" ? item.topic : undefined,
            summary: typeof item.summary === "string" ? item.summary : undefined,
            protocolType: typeof item.protocolType === "string" ? item.protocolType : undefined,
            timestamp: typeof item.timestamp === "number" && Number.isFinite(item.timestamp) ? item.timestamp : Date.now(),
          });
        }
      } catch {
        // skip malformed line
      }
    }
  } catch {
    return [];
  }
  return out;
}

function scanJsonlForTeamMessages(
  jsonlPath: string,
  senderId: string,
  fallbackStartMs: number,
  out: PersistedMailboxRecord[],
): void {
  if (!fs.existsSync(jsonlPath)) return;
  try {
    const raw = fs.readFileSync(jsonlPath, "utf8");
    let createdAt = fallbackStartMs;
    let seq = 0;
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (obj.type === "meta" && typeof obj.createdAt === "number") {
        createdAt = obj.createdAt;
        continue;
      }
      const msg = (obj.message ?? obj) as Record<string, unknown>;
      const tcs = Array.isArray(msg.toolCalls) ? (msg.toolCalls as Array<Record<string, unknown>>) : [];
      const stepNum = typeof obj.step === "number" ? obj.step : seq;
      const lineTs = typeof obj.timestamp === "number" ? obj.timestamp : createdAt + stepNum * 1000;
      for (const tc of tcs) {
        const name = typeof tc.name === "string" ? tc.name : "";
        const args = (tc.arguments && typeof tc.arguments === "object" ? tc.arguments : null) as Record<string, unknown> | null;
        if (!args) continue;
        if (name === "team_post_message" && typeof args.to === "string" && typeof args.body === "string") {
          seq += 1;
          out.push({
            id: typeof tc.id === "string" ? tc.id : `hist-${senderId}-${seq}`,
            from: senderId,
            to: args.to,
            body: args.body.trim(),
            topic: typeof args.topic === "string" ? args.topic.trim() : undefined,
            summary: typeof args.summary === "string" ? args.summary.trim() : undefined,
            protocolType: typeof args.protocol_type === "string" ? args.protocol_type : undefined,
            timestamp: lineTs + seq,
          });
        } else if (
          senderId === "coordinator" &&
          name === "delegate_subagent" &&
          typeof args.task === "string"
        ) {
          const target = typeof args.name === "string" && args.name.trim()
            ? args.name.trim()
            : typeof args.role === "string" && args.role.trim()
              ? args.role.trim()
              : "worker";
          seq += 1;
          out.push({
            id: typeof tc.id === "string" ? tc.id : `hist-dispatch-${seq}`,
            from: "coordinator",
            to: target,
            body: args.task.trim(),
            topic: "task-dispatch",
            summary: args.task.replace(/\s+/g, " ").trim().slice(0, 50),
            protocolType: "task_assignment",
            timestamp: lineTs + seq,
          });
        } else if (
          senderId === "coordinator" &&
          name === "send_subagent_message" &&
          typeof args.agent_id === "string" &&
          typeof args.message === "string"
        ) {
          seq += 1;
          out.push({
            id: typeof tc.id === "string" ? tc.id : `hist-follow-${seq}`,
            from: "coordinator",
            to: args.agent_id,
            body: args.message.trim(),
            topic: "follow-up",
            protocolType: "direct",
            timestamp: lineTs + seq,
          });
        }
      }
    }
  } catch {
    // ignore read errors
  }
}

/**
 * Hydrates persisted mailbox messages for historical or CLI-executed sessions.
 * Prefers `<sessionDir>/team-mailbox.jsonl`, falling back to reconstructing `team_post_message`
 * and `send_subagent_message` calls directly from parent + subagent `session.jsonl` transcripts.
 */
export function hydrateSessionMailboxMessages(params: {
  parentSessionDir?: string;
  members: Array<{ agentId: string; sessionId?: string; startedAt?: number }>;
  resolveName: (raw?: string) => string | undefined;
  colorMap: Map<string, AgentTeamColor>;
}): TeamWorkbenchMessage[] {
  const { parentSessionDir, members, resolveName, colorMap } = params;
  if (!parentSessionDir || !fs.existsSync(parentSessionDir)) return [];

  let records = readPersistedMailboxRecords(parentSessionDir);
  if (records.length === 0) {
    records = [];
    const baseTs = members.reduce((min, m) => (m.startedAt && m.startedAt < min ? m.startedAt : min), Date.now());
    scanJsonlForTeamMessages(path.join(parentSessionDir, "session.jsonl"), "coordinator", baseTs, records);
    for (const m of members) {
      if (!m.sessionId) continue;
      scanJsonlForTeamMessages(
        path.join(parentSessionDir, "subagents", m.sessionId, "session.jsonl"),
        m.agentId,
        m.startedAt ?? baseTs,
        records,
      );
    }
    records.sort((a, b) => a.timestamp - b.timestamp);
  }

  return records.map((m) => {
    const isBroadcast = m.to === "all" || m.to === "*" || m.protocolType === "broadcast";
    const isSystem =
      m.protocolType === "idle_notification" ||
      m.protocolType === "shutdown_request" ||
      m.protocolType === "shutdown_approved" ||
      m.protocolType === "shutdown_rejected";
    return {
      id: m.id,
      from: resolveName(m.from) ?? m.from,
      to: isBroadcast ? "*" : (resolveName(m.to) ?? m.to),
      kind: isSystem ? "system" : isBroadcast ? "broadcast" : "direct",
      topic: m.topic ?? (m.protocolType === "task_assignment" ? "task-dispatch" : undefined),
      summary: m.summary,
      text: m.body,
      timestamp: new Date(m.timestamp).toISOString(),
      color: colorMap.get(m.from) ?? "cyan",
    };
  });
}
