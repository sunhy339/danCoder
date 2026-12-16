import fs from "node:fs";
import path from "node:path";
import type { LLMProvider } from "../contracts/types.js";
import type { MemoryStore } from "./memoryStore.js";

export interface AutoDreamConfig {
  enabled?: boolean;
  /** Minimum hours since last consolidation (default 24). */
  minHours?: number;
  /** Minimum new sessions modified since last consolidation (default 5). */
  minSessions?: number;
  /** Minimum ms between directory scans when time-gate passes but session-gate doesn't (default 10m). */
  scanThrottleMs?: number;
  /** Lock expiry window in ms to protect against stale locks / PID reuse (default 1h). */
  lockStaleMs?: number;
}

export interface AutoDreamParams {
  memoryStore: MemoryStore;
  sessionsDir: string;
  currentSessionId: string;
  provider: LLMProvider;
  model: string;
  fastModel?: string;
  config?: AutoDreamConfig;
  nowMs?: number;
  force?: boolean;
  onCompleted?: (result: AutoDreamResult) => void;
}

export interface AutoDreamResult {
  ran: boolean;
  reason: string;
  sessionsReviewed: number;
  upsertedTopics: string[];
  removedTopics: string[];
  notes?: string;
}

interface DreamPlanJson {
  upsert?: Array<{
    topic?: string;
    summary?: string;
    content?: string;
  }>;
  remove?: string[];
  notes?: string;
}

const DEFAULT_MIN_HOURS = 24;
const DEFAULT_MIN_SESSIONS = 5;
const DEFAULT_SCAN_THROTTLE_MS = 10 * 60 * 1000;
const DEFAULT_LOCK_STALE_MS = 60 * 60 * 1000;

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    // EPERM means process exists but belongs to another user
    return code === "EPERM";
  }
}

/**
 * Process-level PID lock file (.consolidate-lock) whose mtime doubles as the
 * last-consolidation timestamp, with stale recovery and mtime rollback on failure.
 */
export class ConsolidationLock {
  readonly lockPath: string;
  private readonly staleMs: number;

  constructor(memoryDir: string, staleMs = DEFAULT_LOCK_STALE_MS) {
    this.lockPath = path.join(memoryDir, ".consolidate-lock");
    this.staleMs = staleMs;
  }

  readLastConsolidatedAt(): number {
    try {
      if (!fs.existsSync(this.lockPath)) return 0;
      return fs.statSync(this.lockPath).mtimeMs;
    } catch {
      return 0;
    }
  }

  tryAcquire(nowMs = Date.now()): { priorMtimeMs: number } | null {
    fs.mkdirSync(path.dirname(this.lockPath), { recursive: true });
    let priorMtimeMs = 0;

    if (fs.existsSync(this.lockPath)) {
      try {
        const stat = fs.statSync(this.lockPath);
        priorMtimeMs = stat.mtimeMs;
        const raw = fs.readFileSync(this.lockPath, "utf8").trim();
        const holderPid = Number.parseInt(raw, 10);
        const ageMs = nowMs - stat.mtimeMs;
        if (
          Number.isInteger(holderPid) &&
          holderPid > 0 &&
          holderPid !== process.pid &&
          ageMs < this.staleMs &&
          isPidAlive(holderPid)
        ) {
          return null;
        }
      } catch {
        // Unreadable lock; proceed to reclaim
      }
    }

    const token = String(process.pid);
    try {
      fs.writeFileSync(this.lockPath, token, "utf8");
      const verify = fs.readFileSync(this.lockPath, "utf8").trim();
      if (verify !== token) {
        return null;
      }
      return { priorMtimeMs };
    } catch {
      return null;
    }
  }

  recordConsolidation(nowMs = Date.now()): void {
    try {
      fs.mkdirSync(path.dirname(this.lockPath), { recursive: true });
      fs.writeFileSync(this.lockPath, "", "utf8");
      const sec = nowMs / 1000;
      fs.utimesSync(this.lockPath, sec, sec);
    } catch {
      // best-effort timestamp update
    }
  }

  rollback(priorMtimeMs: number): void {
    try {
      if (priorMtimeMs > 0) {
        fs.writeFileSync(this.lockPath, "", "utf8");
        const sec = priorMtimeMs / 1000;
        fs.utimesSync(this.lockPath, sec, sec);
      } else if (fs.existsSync(this.lockPath)) {
        fs.unlinkSync(this.lockPath);
      }
    } catch {
      // best-effort rollback
    }
  }
}

function listRecentSessionFiles(
  sessionsDir: string,
  sinceMs: number,
  excludeSessionId: string,
): Array<{ sessionId: string; jsonlPath: string; mtimeMs: number }> {
  if (!sessionsDir || !fs.existsSync(sessionsDir)) return [];
  const found: Array<{ sessionId: string; jsonlPath: string; mtimeMs: number }> = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(sessionsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name === excludeSessionId) continue;
    const jsonlPath = path.join(sessionsDir, ent.name, "session.jsonl");
    try {
      if (!fs.existsSync(jsonlPath)) continue;
      const stat = fs.statSync(jsonlPath);
      if (stat.mtimeMs > sinceMs) {
        found.push({ sessionId: ent.name, jsonlPath, mtimeMs: stat.mtimeMs });
      }
    } catch {
      // ignore unreadable session
    }
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function extractSessionDigest(jsonlPath: string, maxChars = 1200): string {
  try {
    const raw = fs.readFileSync(jsonlPath, "utf8");
    const snippets: string[] = [];
    let chars = 0;
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line) as {
          type?: string;
          message?: { role?: string; content?: string };
        };
        if (rec.type !== "message" || !rec.message) continue;
        if (rec.message.role !== "user" && rec.message.role !== "assistant") continue;
        const clean = String(rec.message.content ?? "")
          .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
          .replace(/<relevant-memories>[\s\S]*?<\/relevant-memories>/gi, "")
          .replace(/<hook-context>[\s\S]*?<\/hook-context>/gi, "")
          .replace(/<attached_(?:directory|file)\b[\s\S]*$/i, "")
          .replace(/\s+/g, " ")
          .trim();
        if (!clean) continue;
        const piece = `[${rec.message.role}] ${clean.slice(0, 260)}`;
        snippets.push(piece);
        chars += piece.length;
        if (chars >= maxChars) break;
      } catch {
        // skip corrupt line
      }
    }
    return snippets.join("\n");
  } catch {
    return "";
  }
}

function parseDreamPlanJson(raw: string): DreamPlanJson | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as DreamPlanJson;
  } catch {
    return null;
  }
}

/**
 * Background memory consolidation engine ("AutoDream"):
 * Periodically reviews accumulated sessions and existing memory topic files via a 5-gate trigger
 * and 4-phase consolidation pass (Orient -> Gather Signal -> Consolidate -> Prune & Index).
 * Strictly scoped to MemoryStore (zero workspace/shell side effects).
 */
export class AutoDreamConsolidator {
  private lastScanAt = 0;
  private inFlight = false;

  isRunning(): boolean {
    return this.inFlight;
  }

  async maybeDream(params: AutoDreamParams): Promise<AutoDreamResult> {
    const cfg = params.config ?? {};
    const nowMs = params.nowMs ?? Date.now();
    const force = Boolean(params.force);

    // Gate 1: feature toggle + in-process guard
    if (!force && cfg.enabled === false) {
      return { ran: false, reason: "disabled", sessionsReviewed: 0, upsertedTopics: [], removedTopics: [] };
    }
    if (this.inFlight) {
      return { ran: false, reason: "already_running", sessionsReviewed: 0, upsertedTopics: [], removedTopics: [] };
    }

    const lock = new ConsolidationLock(params.memoryStore.memoryDir, cfg.lockStaleMs ?? DEFAULT_LOCK_STALE_MS);
    const lastAt = lock.readLastConsolidatedAt();
    const minHours = cfg.minHours ?? DEFAULT_MIN_HOURS;
    const minSessions = cfg.minSessions ?? DEFAULT_MIN_SESSIONS;
    const scanThrottleMs = cfg.scanThrottleMs ?? DEFAULT_SCAN_THROTTLE_MS;

    // Gate 2: time gate
    if (!force && lastAt > 0 && nowMs - lastAt < minHours * 3_600_000) {
      return { ran: false, reason: "time_gate", sessionsReviewed: 0, upsertedTopics: [], removedTopics: [] };
    }

    // Gate 3: scan throttle
    if (!force && this.lastScanAt > 0 && nowMs - this.lastScanAt < scanThrottleMs) {
      return { ran: false, reason: "scan_throttle", sessionsReviewed: 0, upsertedTopics: [], removedTopics: [] };
    }
    this.lastScanAt = nowMs;

    // Gate 4: session gate
    const recentSessions = listRecentSessionFiles(params.sessionsDir, force ? 0 : lastAt, params.currentSessionId);
    const existingTopics = params.memoryStore.listTopics();
    if (!force && recentSessions.length < minSessions) {
      return { ran: false, reason: "session_gate", sessionsReviewed: 0, upsertedTopics: [], removedTopics: [] };
    }
    if (existingTopics.length === 0 && recentSessions.length === 0) {
      return { ran: false, reason: "nothing_to_consolidate", sessionsReviewed: 0, upsertedTopics: [], removedTopics: [] };
    }

    // Gate 5: PID lock gate
    const acquired = lock.tryAcquire(nowMs);
    if (!acquired) {
      return { ran: false, reason: "lock_busy", sessionsReviewed: 0, upsertedTopics: [], removedTopics: [] };
    }

    this.inFlight = true;
    try {
      const todayStr = new Date(nowMs).toISOString().slice(0, 10);

      // Phase 1: Orient — read current MEMORY.md and existing topic files
      const currentIndex = params.memoryStore.readIndex() || "(empty MEMORY.md)";
      const topicBlocks = existingTopics.slice(0, 40).map((topic) => {
        const body = (params.memoryStore.readTopic(topic) ?? "").slice(0, 1500);
        return `### Topic: ${topic}\n${body}`;
      });

      // Phase 2: Gather recent signal from up to 8 recent sessions
      const sampledSessions = recentSessions.slice(0, 8);
      const sessionBlocks = sampledSessions
        .map((s) => {
          const digest = extractSessionDigest(s.jsonlPath, 1000);
          return digest ? `### Session ${s.sessionId} (${new Date(s.mtimeMs).toISOString().slice(0, 10)})\n${digest}` : "";
        })
        .filter(Boolean);

      const prompt = [
        `Today's date is ${todayStr}.`,
        "You are running a 4-phase background memory consolidation pass (Orient -> Gather Signal -> Consolidate -> Prune & Index).",
        "",
        "Rules:",
        "1. Merge duplicate or overlapping memory topics into a single well-named topic.",
        "2. Convert relative dates ('yesterday', 'last week', 'today') into absolute ISO dates (YYYY-MM-DD).",
        "3. Remove superseded, contradictory, or trivial one-off facts; list obsolete topic slugs in `remove`.",
        "4. Keep each topic concise, factual, and durable (architecture, conventions, user preferences, recurring pitfalls).",
        "5. If existing memories are already clean and no changes are needed, return `{ \"upsert\": [], \"remove\": [], \"notes\": \"No changes needed\" }`.",
        "",
        "Return ONLY valid JSON matching:",
        '{"upsert": [{"topic": "slug", "summary": "concise 1-line index summary <= 120 chars", "content": "full markdown body"}], "remove": ["obsolete_topic_slug"], "notes": "brief summary of consolidation"}',
        "",
        "=== Current MEMORY.md ===",
        currentIndex,
        "",
        "=== Existing Topic Files ===",
        topicBlocks.length > 0 ? topicBlocks.join("\n\n") : "(none)",
        "",
        "=== Recent Session Digests ===",
        sessionBlocks.length > 0 ? sessionBlocks.join("\n\n") : "(none)",
      ].join("\n");

      let rawResponse = "";
      for await (const chunk of params.provider.stream({
        model: params.fastModel || params.model,
        reasoningEffort: "low",
        stablePrefix: "You consolidate persistent developer memories into clean JSON.",
        messages: [{ role: "user", content: prompt }],
        tools: [],
        abortSignal: AbortSignal.timeout(60_000),
      })) {
        if (chunk.type === "text_delta") {
          rawResponse += chunk.delta;
        }
      }

      const plan = parseDreamPlanJson(rawResponse);
      if (!plan) {
        lock.rollback(acquired.priorMtimeMs);
        return {
          ran: false,
          reason: "invalid_llm_json",
          sessionsReviewed: sampledSessions.length,
          upsertedTopics: [],
          removedTopics: [],
        };
      }

      // Phase 3 & 4: Apply consolidated upserts (preserving existing type frontmatter) & safe trash-backed pruning
      const upsertedTopics: string[] = [];
      const removedTopics: string[] = [];

      for (const item of plan.upsert ?? []) {
        const topic = typeof item.topic === "string" ? item.topic.trim() : "";
        const content = typeof item.content === "string" ? item.content.trim() : "";
        if (!topic || !content) continue;
        const summary =
          typeof item.summary === "string" && item.summary.trim()
            ? item.summary.trim().slice(0, 140)
            : content.split(/\r?\n/)[0].slice(0, 120);
        // Preserve existing frontmatter `type:` (e.g. `procedural` / `feedback`) so /evolve promotion never breaks
        const existingRaw = params.memoryStore.readTopic(topic);
        const typeMatch = existingRaw ? /^type:\s*(user|feedback|project|reference|procedural)\b/m.exec(existingRaw) : null;
        const preservedType = typeMatch ? (typeMatch[1] as "user" | "feedback" | "project" | "reference" | "procedural") : undefined;
        params.memoryStore.writeTopic(topic, summary, content, false, preservedType);
        upsertedTopics.push(topic);
      }

      const upsertedLower = new Set(upsertedTopics.map((t) => t.toLowerCase()));
      const existingCount = Math.max(1, params.memoryStore.listTopics().length);
      // Guardrail: in auto mode, cap deletions at 30% of existing topics and always back up deleted files to .trash/
      const maxRemovals = force ? Number.MAX_SAFE_INTEGER : Math.max(1, Math.floor(existingCount * 0.3));
      const trashDir = path.join(params.memoryStore.memoryDir, ".trash", String(nowMs));

      for (const rawTopic of plan.remove ?? []) {
        if (removedTopics.length >= maxRemovals) break;
        const topic = typeof rawTopic === "string" ? rawTopic.trim() : "";
        if (!topic || upsertedLower.has(topic.toLowerCase())) continue;
        const backupContent = params.memoryStore.readTopic(topic);
        if (backupContent !== null) {
          try {
            fs.mkdirSync(trashDir, { recursive: true });
            const safeName = topic.toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 48) || "topic";
            fs.writeFileSync(path.join(trashDir, `${safeName}.md`), backupContent, "utf8");
          } catch {
            // best-effort trash backup
          }
        }
        if (params.memoryStore.deleteTopic(topic)) {
          removedTopics.push(topic);
        }
      }

      lock.recordConsolidation(nowMs);

      const result: AutoDreamResult = {
        ran: true,
        reason: force ? "manual" : "auto",
        sessionsReviewed: sampledSessions.length,
        upsertedTopics,
        removedTopics,
        notes: typeof plan.notes === "string" ? plan.notes.trim() : undefined,
      };
      params.onCompleted?.(result);
      return result;
    } catch {
      lock.rollback(acquired.priorMtimeMs);
      return {
        ran: false,
        reason: "error",
        sessionsReviewed: 0,
        upsertedTopics: [],
        removedTopics: [],
      };
    } finally {
      this.inFlight = false;
    }
  }
}
