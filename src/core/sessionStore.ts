import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { ChatMessage, SessionRecord, TokenUsage } from "../contracts/types.js";

export interface SessionSummaryInfo {
  sessionId: string;
  filePath: string;
  createdAt: number;
  messageCount: number;
  preview: string;
}

/**
 * Append-only JSONL session persistence supporting /resume and immutable history.
 */
export class SessionStore {
  readonly sessionId: string;
  readonly sessionDir: string;
  readonly jsonlPath: string;
  readonly outputsDir: string;
  private records: SessionRecord[] = [];
  private stepCounter = 0;

  constructor(
    private readonly sessionsRoot: string,
    private readonly workspaceRoot: string,
    private readonly model: string,
    existingSessionId?: string,
  ) {
    this.sessionId = existingSessionId ?? this.generateId();
    this.sessionDir = path.join(this.sessionsRoot, this.sessionId);
    this.jsonlPath = path.join(this.sessionDir, "session.jsonl");
    this.outputsDir = path.join(this.sessionDir, "outputs");
    fs.mkdirSync(this.outputsDir, { recursive: true });

    if (existingSessionId && fs.existsSync(this.jsonlPath)) {
      this.loadExisting();
    } else {
      const meta: SessionRecord = {
        type: "meta",
        sessionId: this.sessionId,
        workspaceRoot: this.workspaceRoot,
        model: this.model,
        createdAt: Date.now(),
      };
      this.appendRecord(meta);
    }
  }

  private generateId(): string {
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const rand = crypto.randomBytes(3).toString("hex");
    return `${ts}_${rand}`;
  }

  private loadExisting(): void {
    const raw = fs.readFileSync(this.jsonlPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as SessionRecord;
        this.records.push(parsed);
        if (parsed.type === "message" && parsed.step > this.stepCounter) {
          this.stepCounter = parsed.step;
        }
      } catch {
        // Skip corrupted trailing line from an unclean crash
      }
    }
  }

  private appendRecord(record: SessionRecord): void {
    this.records.push(record);
    fs.appendFileSync(this.jsonlPath, JSON.stringify(record) + "\n", "utf8");
  }

  appendMessage(message: ChatMessage, usage?: TokenUsage): void {
    this.stepCounter += 1;
    this.appendRecord({
      type: "message",
      step: this.stepCounter,
      message: { ...message, timestamp: message.timestamp ?? Date.now() },
      usage,
      timestamp: Date.now(),
    });
  }

  appendSummaryAnchor(summary: string): void {
    const msgCount = this.getAllMessages().length;
    this.appendRecord({
      type: "summary_anchor",
      summary,
      compactedUpToIndex: msgCount,
      timestamp: Date.now(),
    });
  }

  getRecords(): readonly SessionRecord[] {
    return this.records;
  }

  getRecordCount(): number {
    return this.records.length;
  }

  /**
   * Truncates session.jsonl cleanly to the first `count` records (used by /rewind).
   */
  truncateToRecordCount(count: number): void {
    const safeCount = Math.max(1, Math.min(count, this.records.length));
    this.records = this.records.slice(0, safeCount);
    this.stepCounter = 0;
    for (const rec of this.records) {
      if (rec.type === "message" && rec.step > this.stepCounter) {
        this.stepCounter = rec.step;
      }
    }
    const content = this.records.map((r) => JSON.stringify(r)).join("\n") + "\n";
    fs.writeFileSync(this.jsonlPath, content, "utf8");
  }

  getAllMessages(): ChatMessage[] {
    const out: ChatMessage[] = [];
    for (const rec of this.records) {
      if (rec.type === "message") out.push(rec.message);
    }
    return out;
  }

  /**
   * Non-destructive view: starts from the latest summary_anchor (if any) + subsequent messages.
   */
  getActiveViewMessages(): ChatMessage[] {
    let lastAnchorIdx = -1;
    let lastAnchorSummary = "";
    for (let i = 0; i < this.records.length; i++) {
      const rec = this.records[i];
      if (rec.type === "summary_anchor") {
        lastAnchorIdx = i;
        lastAnchorSummary = rec.summary;
      }
    }

    const active: ChatMessage[] = [];
    if (lastAnchorIdx >= 0) {
      active.push({
        role: "user",
        content: `[Session Summary Anchor — Earlier Conversation Compacted]\n${lastAnchorSummary}`,
      });
    }

    for (let i = lastAnchorIdx + 1; i < this.records.length; i++) {
      const rec = this.records[i];
      if (rec.type === "message") {
        active.push(rec.message);
      }
    }
    return active;
  }

  static listSessions(sessionsRoot: string): SessionSummaryInfo[] {
    if (!fs.existsSync(sessionsRoot)) return [];
    const entries = fs.readdirSync(sessionsRoot, { withFileTypes: true });
    const list: SessionSummaryInfo[] = [];

    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const jsonlPath = path.join(sessionsRoot, ent.name, "session.jsonl");
      if (!fs.existsSync(jsonlPath)) continue;
      try {
        const lines = fs.readFileSync(jsonlPath, "utf8").split(/\r?\n/).filter(Boolean);
        let createdAt = 0;
        let messageCount = 0;
        let preview = "";
        for (const l of lines) {
          const rec = JSON.parse(l) as SessionRecord;
          if (rec.type === "meta") createdAt = rec.createdAt;
          if (rec.type === "message") {
            messageCount += 1;
            if (!preview && rec.message.role === "user") {
              preview = rec.message.content.replace(/\s+/g, " ").slice(0, 60);
            }
          }
        }
        list.push({
          sessionId: ent.name,
          filePath: jsonlPath,
          createdAt,
          messageCount,
          preview: preview || "(empty session)",
        });
      } catch {
        // Ignore unreadable session dir
      }
    }
    return list.sort((a, b) => b.createdAt - a.createdAt);
  }
}
