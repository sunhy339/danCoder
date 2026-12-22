import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { SessionWriter, assertIdle, drain, enqueue } from "./sessionWrites.js";
import { sessionIndex } from './sessionIndex.js';
import { replaceSessionLines, sessionLineBatches, sessionLines } from "./sessionLines.js";
import type { ChatMessage, SessionRecord, TokenUsage, VerificationEvidence, VerificationState } from "../contracts/types.js";

function optionalFileStat(file: string): fs.Stats | undefined {
  try {
    return fs.statSync(file, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

export interface SessionSummaryInfo {
  sessionId: string;
  filePath: string;
  createdAt: number;
  messageCount: number;
  preview: string;
  engine?: string;
}

interface SessionSummaryCacheEntry {
  jsonlMtimeMs: number;
  jsonlSize: number;
  titleMtimeMs: number;
  titleSize: number;
  autoTitleMtimeMs: number;
  autoTitleSize: number;
  titleDirty?: boolean;
  resolvedTitle: string;
  manualTitle: boolean;
  terminated: boolean;
  messagePreview: string;
  info: SessionSummaryInfo;
}

const SESSION_SUMMARY_CACHE_MAX = 500;
const sessionSummaryCache = new Map<string, SessionSummaryCacheEntry>();

function setSessionSummaryCache(key: string, entry: SessionSummaryCacheEntry): void {
  if (sessionSummaryCache.size >= SESSION_SUMMARY_CACHE_MAX && !sessionSummaryCache.has(key)) {
    const oldestKey = sessionSummaryCache.keys().next().value;
    if (oldestKey !== undefined) sessionSummaryCache.delete(oldestKey);
  }
  sessionSummaryCache.set(key, entry);
}

/**
 * Append-only JSONL session persistence supporting /resume and immutable history.
 */
const deferredLoad = Symbol('deferredLoad');
export class SessionStore {
  static onListChange?: (root: string) => void;
  readonly sessionId: string;
  readonly sessionDir: string;
  readonly jsonlPath: string;
  readonly outputsDir: string;
  private records: SessionRecord[] = [];
  private stepCounter = 0;
  private messageCount = 0;
  private usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };
  private persisted = false;

  constructor(
    private readonly sessionsRoot: string,
    private readonly workspaceRoot: string,
    private readonly model: string,
    existingSessionId?: string,
    mode?: typeof deferredLoad,
  ) {
    this.sessionId = existingSessionId ?? this.generateId();
    this.sessionDir = path.join(this.sessionsRoot, this.sessionId);
    this.jsonlPath = path.join(this.sessionDir, "session.jsonl");
    this.outputsDir = path.join(this.sessionDir, "outputs");
    this.writer = new SessionWriter(this.jsonlPath);

    if (mode === deferredLoad) return;
    if (existingSessionId && fs.existsSync(this.jsonlPath)) {
      this.persisted = true;
      const size = fs.statSync(this.jsonlPath).size;
      if (this.loadExisting(sessionLines(this.jsonlPath, size))) this.writer.reset(size);
    } else {
      // Lazy persistence: keep meta in memory until the first real message/anchor is written
      const meta: SessionRecord = {
        type: "meta",
        sessionId: this.sessionId,
        workspaceRoot: this.workspaceRoot,
        model: this.model,
        createdAt: Date.now(),
      };
      this.records.push(meta);
    }
  }

  static async prepareLarge(root: string, workspace: string, model: string, id: string, signal: AbortSignal) {
    if (!SessionStore.hasSession(root, id)) return;
    const store = new SessionStore(root, workspace, model, id, deferredLoad);
    const before = optionalFileStat(store.jsonlPath);
    if (!before || before.size < 1024 * 1024) return;
    let terminated = false;
    for await (const lines of sessionLineBatches(store.jsonlPath, before.size, signal)) terminated = store.loadExisting(lines);
    if (signal.aborted) return;
    const after = optionalFileStat(store.jsonlPath);
    if (!after || after.ino !== before.ino || after.size !== before.size || after.mtimeMs !== before.mtimeMs) return;
    if (terminated) store.writer.reset(before.size);
    store.persisted = true;
    return store;
  }

  isPersisted(): boolean {
    return this.persisted;
  }

  private generateId(): string {
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const rand = crypto.randomBytes(3).toString("hex");
    return `${ts}_${rand}`;
  }

  private loadExisting(lines: Iterable<string>): boolean {
    let terminated = false;
    for (const line of lines) {
      terminated = line === "";
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as SessionRecord;
        this.records.push(parsed);
        this.trackMessage(parsed);
      } catch {
        // Skip corrupted trailing line from an unclean crash
      }
    }
    return terminated;
  }

  private appendRecord(...records: SessionRecord[]): void {
    if (records.length) this.commit(records, this.writer.sync(this.serialize(records), this.outputsDir, this.persisted));
  }

  private readonly writer: SessionWriter;
  flush(): Promise<void> { return drain(this.jsonlPath); }
  static flushAll(): Promise<void> { return drain(); }

  private serialize(records: SessionRecord[]): string {
    const batch = this.persisted ? records : [...this.records, ...records];
    return batch.map(record => JSON.stringify(record)).join("\n") + "\n";
  }

  private commit(records: SessionRecord[], { before, after }: { before?: fs.Stats; after?: fs.Stats }): void {
    const cached = sessionSummaryCache.get(this.jsonlPath);
    if (cached?.terminated && cached.messagePreview && before && after && after.ino === before.ino &&
        before.mtimeMs === cached.jsonlMtimeMs && before.size === cached.jsonlSize) {
      const added = records.reduce((n, r) => n + Number(r.type === "message"), 0);
      cached.info = { ...cached.info, messageCount: cached.info.messageCount + added };
      cached.jsonlSize = after.size;
      cached.jsonlMtimeMs = after.mtimeMs;
    }
    this.persisted = true;
    SessionStore.onListChange?.(this.sessionsRoot);
    this.records.push(...records);
    for (const record of records) this.trackMessage(record);
  }

  private appendAsync(create: () => SessionRecord[]): Promise<void> {
    return enqueue(this.jsonlPath, async () => {
      let records: SessionRecord[] = [];
      const stats = await this.writer.write(this.outputsDir, this.persisted, text => {
        this.resetRecords([]);
        this.loadExisting(text.split("\n"));
        this.persisted = true;
      }, () => this.serialize(records = create()));
      this.commit(records, stats);
    });
  }

  appendMessageAsync(message: ChatMessage, usage?: TokenUsage): Promise<void> {
    return this.appendAsync(() => [this.messageRecord(message, this.stepCounter + 1, usage)]);
  }

  appendToolResultsAsync(messages: readonly ChatMessage[]): Promise<void> {
    return messages.length ? this.appendAsync(() => messages.map((m, i) => this.messageRecord(m, this.stepCounter + i + 1))) : Promise.resolve();
  }

  appendSummaryAnchorAsync(summary: string): Promise<void> {
    return this.appendAsync(() => [{ type: "summary_anchor", summary, compactedUpToIndex: this.messageCount, timestamp: Date.now() }]);
  }

  appendNoticeAsync(text: string, isError = false): Promise<void> {
    return text.trim() ? this.appendAsync(() => [{ type: "notice", text: text.trim(), isError, timestamp: Date.now() }]) : Promise.resolve();
  }

  appendVerificationAsync(turnId: string, state: VerificationState, evidence: VerificationEvidence[], editEpoch?: number): Promise<void> {
    return this.appendAsync(() => [{ type: "verification", turnId, state, evidence, ...(typeof editEpoch === "number" ? { editEpoch } : {}), timestamp: Date.now() }]);
  }

  appendMessage(message: ChatMessage, usage?: TokenUsage): void {
    this.appendRecord(this.messageRecord(message, this.stepCounter + 1, usage));
  }

  appendToolResults(messages: readonly ChatMessage[]): void {
    this.appendRecord(...messages.map((message, i) => this.messageRecord(message, this.stepCounter + i + 1)));
  }

  private messageRecord(message: ChatMessage, step: number, usage?: TokenUsage): SessionRecord {
    const timestamp = Date.now();
    return { type: "message", step, message: { ...message, timestamp: message.timestamp ?? timestamp }, usage, timestamp };
  }

  appendSummaryAnchor(summary: string): void {
    this.appendRecord({ type: "summary_anchor", summary, compactedUpToIndex: this.messageCount, timestamp: Date.now() });
  }

  appendNotice(text: string, isError = false): void {
    const clean = text.trim();
    if (!clean) return;
    this.appendRecord({ type: "notice", text: clean, isError, timestamp: Date.now() });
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
  truncateToRecordCountAsync(count: number): Promise<void> {
    return enqueue(this.jsonlPath, () => this.truncate(count));
  }

  truncateToRecordCount(count: number): void {
    assertIdle(this.jsonlPath);
    this.truncate(count);
  }

  private refreshForSnapshot(): void {
    const size = this.writer.changedSize();
    if (size === undefined) return;
    const current = new SessionStore(this.sessionsRoot, this.workspaceRoot, this.model, this.sessionId);
    this.resetRecords(current.records);
    this.persisted = current.persisted;
  }

  private truncate(count: number): void {
    this.refreshForSnapshot();
    const safeCount = Math.max(1, Math.min(count, this.records.length));
    const retained = this.records.slice(0, safeCount);
    if (this.persisted) {
      const tmpPath = `${this.jsonlPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
      replaceSessionLines(this.jsonlPath, tmpPath, retained);
      sessionSummaryCache.delete(this.jsonlPath);
    }
    SessionStore.onListChange?.(this.sessionsRoot);
    this.writer.reset();
    this.resetRecords(retained);
  }

  private resetRecords(retained: SessionRecord[]): void {
    this.records = retained;
    this.stepCounter = 0;
    this.messageCount = 0;
    this.usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };
    for (const rec of retained) this.trackMessage(rec);
  }

  getAllMessages(): ChatMessage[] {
    const out: ChatMessage[] = [];
    for (const rec of this.records) {
      if (rec.type === "message") out.push(rec.message);
    }
    return out;
  }

  private trackMessage(record: SessionRecord): void {
    if (record.type !== "message") return;
    this.messageCount++;
    if (record.step > this.stepCounter) this.stepCounter = record.step;
    if (!record.usage) return;
    this.usage.promptTokens += record.usage.promptTokens ?? 0;
    this.usage.completionTokens += record.usage.completionTokens ?? 0;
    this.usage.totalTokens += record.usage.totalTokens ?? 0;
    this.usage.cachedTokens += record.usage.cachedTokens ?? 0;
  }

  getCumulativeUsage(): TokenUsage {
    return { ...this.usage };
  }

  /**
   * Non-destructive view: starts from the latest summary_anchor (if any) + subsequent messages.
   */
  getActiveViewMessages(): ChatMessage[] {
    const active: ChatMessage[] = [];
    for (let i = this.records.length - 1; i >= 0; i--) {
      const rec = this.records[i];
      if (rec.type === "summary_anchor") {
        active.push({
          role: "user",
          content: `[Session Summary Anchor — Earlier Conversation Compacted]\n${rec.summary}`,
        });
        break;
      }
      if (rec.type === "message") active.push(rec.message);
    }
    return active.reverse();
  }

  /**
   * Fork the current session into a brand-new sibling session preserving all history.
   * Used by /branch so users can explore alternative paths without losing the original track.
   */
  forkAsync(branchTitle?: string): Promise<SessionStore> {
    return enqueue(this.jsonlPath, () => this.createFork(branchTitle));
  }

  fork(branchTitle?: string): SessionStore {
    assertIdle(this.jsonlPath);
    return this.createFork(branchTitle);
  }

  private createFork(branchTitle?: string): SessionStore {
    this.refreshForSnapshot();
    const forked = new SessionStore(this.sessionsRoot, this.workspaceRoot, this.model);
    const now = Date.now();
    // Reloading the written branch below already gives it independent message objects.
    const records = this.records.map(rec => rec.type === "meta"
      ? { ...rec, sessionId: forked.sessionId, createdAt: now }
      : rec);
    fs.mkdirSync(forked.outputsDir, { recursive: true });
    replaceSessionLines(forked.jsonlPath, `${forked.jsonlPath}.tmp`, records);
    const reloaded = new SessionStore(this.sessionsRoot, this.workspaceRoot, this.model, forked.sessionId);
    const label = branchTitle?.trim() || `分支 · ${this.sessionId.slice(-6)}`;
    fs.writeFileSync(path.join(reloaded.sessionDir, "title.txt"), label, "utf8");
    SessionStore.onListChange?.(this.sessionsRoot);
    return reloaded;
  }

  static hasSession(sessionsRoot: string, sessionId: string): boolean {
    if (!sessionId || sessionId === "." || sessionId === ".." || /[\\/:\0]/.test(sessionId)) return false;
    const dir = path.join(sessionsRoot, sessionId);
    const file = path.join(dir, "session.jsonl");
    try {
      if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return false;
      // Match the exact directory entry even on case-insensitive filesystems.
      if (path.basename(fs.realpathSync.native(dir)) !== sessionId) return false;
      if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
      fs.accessSync(file, fs.constants.R_OK);
      return true;
    } catch {
      return false;
    }
  }

  static listSessions(sessionsRoot: string, includeEmpty = false): SessionSummaryInfo[] {
    if (!fs.existsSync(sessionsRoot)) return [];
    const entries = fs.readdirSync(sessionsRoot, { withFileTypes: true });
    const list: SessionSummaryInfo[] = [];
    // A miss must not evict the next hit during an oversized sequential scan.
    const scanCache = entries.length > SESSION_SUMMARY_CACHE_MAX ? new Map(sessionSummaryCache) : sessionSummaryCache;

    const index = entries.length >= 32 && entries.some(ent => ent.isDirectory() &&
      !scanCache.has(path.join(sessionsRoot, ent.name, 'session.jsonl')))
      ? sessionIndex(sessionsRoot) : undefined;
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const sessionDir = path.join(sessionsRoot, ent.name);
      const jsonlPath = path.join(sessionDir, "session.jsonl");
      let jsonlStat: fs.Stats;
      try {
        jsonlStat = fs.statSync(jsonlPath);
      } catch {
        continue;
      }

      const titlePath = path.join(sessionDir, "title.txt");
      const autoTitlePath = path.join(sessionDir, "auto-title.txt");
      const titleStat = optionalFileStat(titlePath);
      const cached = scanCache.get(jsonlPath);
      const titleMtimeMs = titleStat?.mtimeMs ?? -1;
      const titleSize = titleStat?.size ?? -1;
      const manualUnchanged = cached && !cached.titleDirty && cached.titleMtimeMs === titleMtimeMs && cached.titleSize === titleSize;
      const skipAuto = manualUnchanged && cached.manualTitle;
      const autoStat = skipAuto ? undefined : optionalFileStat(autoTitlePath);
      const autoTitleMtimeMs = autoStat?.mtimeMs ?? -1;
      const autoTitleSize = autoStat?.size ?? -1;

      const disk = index?.get(ent.name, jsonlStat);
      const history = cached && cached.jsonlMtimeMs === jsonlStat.mtimeMs && cached.jsonlSize === jsonlStat.size
        ? cached : disk;
      if (history && !disk) index?.put(ent.name, jsonlStat, history.info.createdAt, history.info.messageCount, history.messagePreview, history.terminated);
      const titlesUnchanged = manualUnchanged && (skipAuto || (
        cached.autoTitleMtimeMs === autoTitleMtimeMs && cached.autoTitleSize === autoTitleSize
      ));
      if (history === cached && titlesUnchanged) {
        if (includeEmpty || cached.info.messageCount > 0) {
          list.push(cached.info);
        }
        continue;
      }

      try {
        const lines = history ? [] : sessionLines(jsonlPath, jsonlStat.size);
        let createdAt = history?.info.createdAt ?? 0;
        let messageCount = history?.info.messageCount ?? 0;
        let preview = history?.messagePreview ?? "";
        let terminated = history?.terminated ?? false;
        for (const l of lines) {
          terminated = l === "";
          if (!l || l === "\r") continue;
          let rec: SessionRecord;
          try {
            rec = JSON.parse(l) as SessionRecord;
          } catch {
            // Skip corrupted/truncated JSONL line so the rest of the session stays visible
            continue;
          }
          if (rec.type === "meta") createdAt = rec.createdAt;
          if (rec.type === "message") {
            messageCount += 1;
            if (!preview && rec.message.role === "user") {
              const skillMatch = rec.message.content.match(
                /^Follow the instructions of skill "\/?([^"]+)" below:\s*<skill\s+name="[^"]+">[\s\S]*?<\/skill>\s*([\s\S]*)$/i,
              );
              const baseContent = skillMatch
                ? (() => {
                    const skillName = skillMatch[1].trim();
                    const reqMatch = skillMatch[2].trim().match(/^User request:\s*([\s\S]*)$/i);
                    const userReq = reqMatch ? reqMatch[1].trim() : "";
                    return userReq ? `/${skillName} ${userReq}` : `/${skillName}`;
                  })()
                : rec.message.content;
              const cleaned = baseContent
                .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
                .replace(/<relevant-memories>[\s\S]*?<\/relevant-memories>/gi, "")
                .replace(/<hook-context>[\s\S]*?<\/hook-context>/gi, "")
                .replace(/<agent_team_directive>[\s\S]*?<\/agent_team_directive>/gi, "")
                .replace(/<skill-activated\b[\s\S]*?<\/skill-activated>/gi, "")
                .replace(/<mcp_directive\b[\s\S]*?<\/mcp_directive>/gi, "")
                .replace(/<task-notification>[\s\S]*?<\/task-notification>/gi, "")
                .replace(/<attached_(?:directory|file)\b[\s\S]*$/i, "")
                .replace(/@(?:skill|mcp):([a-zA-Z0-9._-]+)/g, "@$1")
                .replace(/\s+/g, " ")
                .trim();
              preview = cleaned.slice(0, 60);
            }
          }
        }
        if (!history) index?.put(ent.name, jsonlStat, createdAt, messageCount, preview, terminated);
        let resolvedTitle = titlesUnchanged ? cached.resolvedTitle : "";
        let manualTitle = skipAuto ?? false;
        let titleDirty = false;
        if (!titlesUnchanged) {
          for (const file of [titleStat && titlePath, autoStat && autoTitlePath]) {
            if (!file) continue;
            try {
              resolvedTitle = fs.readFileSync(file, "utf8").trim();
              if (resolvedTitle) {
                manualTitle = file === titlePath;
                break;
              }
            } catch {
              titleDirty = true;
            }
          }
        }
        const info: SessionSummaryInfo = {
          sessionId: ent.name,
          filePath: jsonlPath,
          createdAt,
          messageCount,
          preview: resolvedTitle || preview || "(empty session)",
        };
        setSessionSummaryCache(jsonlPath, {
          titleDirty,
          manualTitle,
          resolvedTitle,
          jsonlMtimeMs: jsonlStat.mtimeMs,
          jsonlSize: jsonlStat.size,
          titleMtimeMs,
          titleSize,
          autoTitleMtimeMs,
          autoTitleSize,
          terminated,
          messagePreview: preview,
          info,
        });
        if (!includeEmpty && messageCount === 0) continue;
        list.push(info);
      } catch {
        // Ignore unreadable session dir
      }
    }
    index?.save();
    return list.sort((a, b) => b.createdAt - a.createdAt);
  }

  static renameSession(sessionsRoot: string, sessionId: string, title: string): boolean {
    const cleanId = path.basename(sessionId.trim());
    const cleanTitle = title.trim().slice(0, 80);
    if (!cleanId || !cleanTitle) return false;
    const dir = path.resolve(sessionsRoot, cleanId);
    const root = path.resolve(sessionsRoot);
    if (!dir.startsWith(root + path.sep) || !fs.existsSync(dir)) return false;
    fs.writeFileSync(path.join(dir, "title.txt"), cleanTitle, "utf8");
    const cached = sessionSummaryCache.get(path.join(dir, "session.jsonl"));
    if (cached) cached.titleDirty = true;
    SessionStore.onListChange?.(root);
    return true;
  }

  static hasManualTitle(sessionsRoot: string, sessionId: string): boolean {
    const cleanId = path.basename(sessionId.trim());
    if (!cleanId) return false;
    const dir = path.resolve(sessionsRoot, cleanId);
    const root = path.resolve(sessionsRoot);
    if (!dir.startsWith(root + path.sep)) return false;
    const titlePath = path.join(dir, "title.txt");
    try {
      return fs.existsSync(titlePath) && fs.readFileSync(titlePath, "utf8").trim().length > 0;
    } catch {
      return false;
    }
  }

  static readAutoTitle(sessionsRoot: string, sessionId: string): string {
    const cleanId = path.basename(sessionId.trim());
    if (!cleanId) return "";
    const dir = path.resolve(sessionsRoot, cleanId);
    const root = path.resolve(sessionsRoot);
    if (!dir.startsWith(root + path.sep)) return "";
    const autoPath = path.join(dir, "auto-title.txt");
    try {
      return fs.existsSync(autoPath) ? fs.readFileSync(autoPath, "utf8").trim() : "";
    } catch {
      return "";
    }
  }

  /**
   * Persist an AI-generated dynamic session title into `auto-title.txt`.
   * Strictly respects manual renames: if `title.txt` exists, does nothing and returns false.
   */
  static setAutoTitle(sessionsRoot: string, sessionId: string, title: string): boolean {
    const cleanId = path.basename(sessionId.trim());
    const cleanTitle = title.trim().slice(0, 60);
    if (!cleanId || !cleanTitle) return false;
    const dir = path.resolve(sessionsRoot, cleanId);
    const root = path.resolve(sessionsRoot);
    if (!dir.startsWith(root + path.sep) || !fs.existsSync(dir)) return false;
    if (SessionStore.hasManualTitle(sessionsRoot, cleanId)) return false;
    fs.writeFileSync(path.join(dir, "auto-title.txt"), cleanTitle, "utf8");
    const cached = sessionSummaryCache.get(path.join(dir, "session.jsonl"));
    if (cached) cached.titleDirty = true;
    SessionStore.onListChange?.(root);
    return true;
  }

  static deleteSessionAsync(root: string, id: string): Promise<boolean> {
    return enqueue(path.join(root, path.basename(id.trim()), "session.jsonl"), () => this.removeSession(root, id));
  }

  static deleteSession(sessionsRoot: string, sessionId: string): boolean {
    assertIdle(path.join(sessionsRoot, path.basename(sessionId.trim()), "session.jsonl"));
    return this.removeSession(sessionsRoot, sessionId);
  }

  private static removeSession(sessionsRoot: string, sessionId: string): boolean {
    const cleanId = path.basename(sessionId.trim());
    if (!cleanId) return false;
    const dir = path.resolve(sessionsRoot, cleanId);
    const root = path.resolve(sessionsRoot);
    if (!dir.startsWith(root + path.sep) || !fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    sessionSummaryCache.delete(path.join(dir, "session.jsonl"));
    SessionStore.onListChange?.(root);
    return true;
  }

  static getLatestSessionId(sessionsRoot: string): string | null {
    const list = SessionStore.listSessions(sessionsRoot, false);
    return list[0]?.sessionId ?? null;
  }
}
