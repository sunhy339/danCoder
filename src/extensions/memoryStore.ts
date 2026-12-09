import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import type { KnowledgeTelemetryStore } from "./knowledgeTelemetry.js";

export const MAX_MEMORY_INDEX_LINES = 200;
export const MAX_MEMORY_INDEX_BYTES = 25_000;
export const MAX_MEMORY_FILES = 200;

export type MemoryTopicType = "user" | "feedback" | "project" | "reference" | "procedural";

export const VALID_MEMORY_TYPES: readonly MemoryTopicType[] = [
  "user",
  "feedback",
  "project",
  "reference",
  "procedural",
];

export const PROACTIVE_MEMORY_POLICY =
  "Proactive Long-Term Memory Policy: When the user corrects you or states a durable preference/convention, proactively call `memory_write` (type: user|feedback|project|reference|procedural) in the same turn without waiting to be asked. Never store ephemeral diffs or secrets.";

export interface RelevantMemoryMatch {
  topic: string;
  score: number;
  content: string;
  freshnessNote: string;
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "have", "what", "when", "where",
  "which", "into", "about", "your", "there", "their", "would", "could", "should", "please",
  "help", "make", "code", "file", "files", "just", "also", "then", "than", "some", "only",
]);

/**
 * Formats a point-in-time freshness reminder for memories older than 1 day.
 * Memories written today or yesterday return an empty string to avoid noise.
 */
export function formatMemoryFreshnessNote(updatedAtMs: number, nowMs = Date.now()): string {
  const ageDays = Math.max(0, Math.floor((nowMs - updatedAtMs) / 86_400_000));
  if (ageDays <= 1) return "";
  return `<system-reminder>This memory is ${ageDays} days old. Memories are point-in-time observations, not live state — verify against current code before asserting as fact.</system-reminder>`;
}

function tokenizeMemoryQuery(query: string): string[] {
  const tokens = new Set<string>();
  const lower = (query || "").toLowerCase();
  const asciiMatches = lower.match(/[a-z0-9_./-]{2,}/g) ?? [];
  for (const raw of asciiMatches) {
    const clean = raw.replace(/^[_./-]+|[_./-]+$/g, "");
    if (clean.length >= 2 && !STOP_WORDS.has(clean)) {
      tokens.add(clean);
    }
    if (clean.includes("_") || clean.includes("-") || clean.includes("/")) {
      for (const part of clean.split(/[_./-]+/)) {
        if (part.length >= 2 && !STOP_WORDS.has(part)) {
          tokens.add(part);
        }
      }
    }
  }
  const cjkRuns = lower.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
  for (const run of cjkRuns) {
    tokens.add(run);
    for (let i = 0; i < run.length - 1 && tokens.size < 40; i++) {
      tokens.add(run.slice(i, i + 2));
    }
  }
  return Array.from(tokens).slice(0, 40);
}

export interface MemoryIndexTruncation {
  content: string;
  lineCount: number;
  byteCount: number;
  wasLineTruncated: boolean;
  wasByteTruncated: boolean;
}

/**
 * Dual-cap truncation (200 lines AND 25KB bytes) cutting cleanly at a newline boundary.
 */
export function truncateMemoryIndex(
  raw: string,
  maxLines = MAX_MEMORY_INDEX_LINES,
  maxBytes = MAX_MEMORY_INDEX_BYTES,
): MemoryIndexTruncation {
  const trimmed = (raw || "").trim();
  if (!trimmed) {
    return { content: "", lineCount: 0, byteCount: 0, wasLineTruncated: false, wasByteTruncated: false };
  }
  const lines = trimmed.split(/\r?\n/);
  const lineCount = lines.length;
  const byteCount = Buffer.byteLength(trimmed, "utf8");
  const wasLineTruncated = lineCount > maxLines;
  const wasByteTruncated = byteCount > maxBytes;
  if (!wasLineTruncated && !wasByteTruncated) {
    return { content: trimmed, lineCount, byteCount, wasLineTruncated: false, wasByteTruncated: false };
  }
  let out = wasLineTruncated ? lines.slice(0, maxLines).join("\n") : trimmed;
  while (Buffer.byteLength(out, "utf8") > maxBytes) {
    const nl = out.lastIndexOf("\n");
    if (nl > 0) {
      out = out.slice(0, nl);
    } else {
      out = out.slice(0, Math.max(1, Math.floor(out.length * 0.8)));
    }
  }
  const reasonParts: string[] = [];
  if (wasLineTruncated) reasonParts.push(`${lineCount} lines (limit ${maxLines})`);
  if (wasByteTruncated) reasonParts.push(`${byteCount} bytes (limit ${maxBytes})`);
  return {
    content: `${out}\n\n> WARNING: MEMORY.md exceeded ${reasonParts.join(" and ")}. Keep index entries concise (one line each) and place detail inside topic files.`,
    lineCount,
    byteCount,
    wasLineTruncated,
    wasByteTruncated,
  };
}

function sanitizeTopic(topic: string): string {
  const clean = topic
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_\-\u4e00-\u9fa5]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return clean || "general";
}

/**
 * Node: memory_store
 * Cross-session persistent memory modeled after Claude Code's MEMORY.md index + topic files.
 * Keeps a compact MEMORY.md index injected into stablePrefix (Cache-First) and exposes
 * memory_read / memory_write tools + /memory slash command support.
 */
export class MemoryStore {
  readonly memoryDir: string;
  readonly indexPath: string;
  private telemetry?: KnowledgeTelemetryStore;

  constructor(workspaceRoot: string) {
    this.memoryDir = path.join(workspaceRoot, ".dancoder", "memory");
    this.indexPath = path.join(this.memoryDir, "MEMORY.md");
  }

  setTelemetry(telemetry: KnowledgeTelemetryStore): void {
    this.telemetry = telemetry;
  }

  private ensureDir(): void {
    fs.mkdirSync(this.memoryDir, { recursive: true });
  }

  readIndex(): string {
    if (!fs.existsSync(this.indexPath)) return "";
    try {
      return fs.readFileSync(this.indexPath, "utf8").trim();
    } catch {
      return "";
    }
  }

  listTopics(): string[] {
    if (!fs.existsSync(this.memoryDir)) return [];
    try {
      return fs
        .readdirSync(this.memoryDir)
        .filter((f) => f.endsWith(".md") && f.toUpperCase() !== "MEMORY.MD")
        .map((f) => f.slice(0, -3))
        .sort();
    } catch {
      return [];
    }
  }

  readTopic(topic: string): string | null {
    const safe = sanitizeTopic(topic);
    const file = path.join(this.memoryDir, `${safe}.md`);
    if (!fs.existsSync(file)) return null;
    return fs.readFileSync(file, "utf8").trim();
  }

  readTopicWithFreshness(topic: string, nowMs = Date.now()): { content: string; freshnessNote: string } | null {
    const safe = sanitizeTopic(topic);
    const file = path.join(this.memoryDir, `${safe}.md`);
    if (!fs.existsSync(file)) return null;
    try {
      const stat = fs.statSync(file);
      const content = fs.readFileSync(file, "utf8").trim();
      if (!content) return null;
      return { content, freshnessNote: formatMemoryFreshnessNote(stat.mtimeMs, nowMs) };
    } catch {
      return null;
    }
  }

  writeTopic(
    topic: string,
    summary: string,
    content: string,
    append = false,
    type?: MemoryTopicType,
  ): string {
    this.ensureDir();
    const safe = sanitizeTopic(topic);
    const file = path.join(this.memoryDir, `${safe}.md`);
    const cleanSummary = summary.replace(/\s+/g, " ").trim().slice(0, 160);
    const frontmatter = type
      ? `---\ntype: ${type}\nsummary: ${cleanSummary.replace(/:/g, " -")}\nupdated_at: ${new Date().toISOString()}\n---\n\n`
      : "";

    const body = append && fs.existsSync(file)
      ? `${fs.readFileSync(file, "utf8").trimEnd()}\n\n${content.trim()}\n`
      : `${frontmatter}# ${safe}\n\n${content.trim()}\n`;

    fs.writeFileSync(file, body, "utf8");
    this.upsertIndexEntry(safe, cleanSummary, type);
    return file;
  }

  deleteTopic(topic: string): boolean {
    const safe = sanitizeTopic(topic);
    const file = path.join(this.memoryDir, `${safe}.md`);
    let removed = false;
    if (fs.existsSync(file)) {
      try {
        fs.unlinkSync(file);
        removed = true;
      } catch {
        // ignore
      }
    }
    if (fs.existsSync(this.indexPath)) {
      try {
        const lines = fs.readFileSync(this.indexPath, "utf8").split(/\r?\n/);
        const prefix = `- [${safe}](`;
        const nextLines = lines.filter((l) => !l.startsWith(prefix));
        if (nextLines.length !== lines.length) {
          fs.writeFileSync(this.indexPath, nextLines.join("\n").trimEnd() + "\n", "utf8");
          removed = true;
        }
      } catch {
        // ignore
      }
    }
    return removed;
  }

  private upsertIndexEntry(topic: string, summary: string, type?: MemoryTopicType): void {
    const oneLine = summary.replace(/\s+/g, " ").trim().slice(0, 160);
    const tag = type ? `[${type}] ` : "";
    const entry = `- [${topic}](${topic}.md): ${tag}${oneLine}`;

    let lines: string[] = [];
    if (fs.existsSync(this.indexPath)) {
      lines = fs.readFileSync(this.indexPath, "utf8").split(/\r?\n/);
    } else {
      lines = ["# DanCoder Long-Term Memory Index", ""];
    }

    const prefix = `- [${topic}](`;
    const idx = lines.findIndex((l) => l.startsWith(prefix));
    if (idx >= 0) {
      lines[idx] = entry;
    } else {
      lines.push(entry);
    }
    fs.writeFileSync(this.indexPath, lines.join("\n").trimEnd() + "\n", "utf8");
  }

  listTopicMetas(maxFiles = MAX_MEMORY_FILES): Array<{ topic: string; updatedAtMs: number; ageDays: number; sizeBytes: number }> {
    if (!fs.existsSync(this.memoryDir)) return [];
    const now = Date.now();
    try {
      const items: Array<{ topic: string; updatedAtMs: number; ageDays: number; sizeBytes: number }> = [];
      for (const f of fs.readdirSync(this.memoryDir)) {
        if (!f.endsWith(".md") || f.toUpperCase() === "MEMORY.MD") continue;
        try {
          const full = path.join(this.memoryDir, f);
          const stat = fs.statSync(full);
          const ageDays = Math.max(0, Math.floor((now - stat.mtimeMs) / 86_400_000));
          items.push({
            topic: f.slice(0, -3),
            updatedAtMs: Math.floor(stat.mtimeMs),
            ageDays,
            sizeBytes: stat.size,
          });
        } catch {
          // Ignore unreadable or concurrently removed files
        }
      }
      // Newest first so stale topics never crowd out recent project facts when capped
      items.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.topic.localeCompare(b.topic));
      return items.slice(0, Math.max(1, maxFiles));
    } catch {
      return [];
    }
  }

  private readIndexSummaries(): Map<string, string> {
    const map = new Map<string, string>();
    const raw = this.readIndex();
    if (!raw) return map;
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^- \[([^\]]+)\]\([^)]+\):\s*(.+)$/);
      if (m) {
        map.set(m[1].trim().toLowerCase(), m[2].trim().toLowerCase());
      }
    }
    return map;
  }

  /**
   * Finds up to `limit` stored memory topics relevant to `query` using local keyword/CJK overlap,
   * skipping topics already surfaced in the current session.
   */
  findRelevantTopics(
    query: string,
    limit = 3,
    alreadySurfaced?: ReadonlySet<string>,
    nowMs = Date.now(),
  ): RelevantMemoryMatch[] {
    const tokens = tokenizeMemoryQuery(query);
    if (tokens.length === 0 || limit <= 0) return [];
    const metas = this.listTopicMetas();
    if (metas.length === 0) return [];
    const indexSummaries = this.readIndexSummaries();
    const candidates: Array<RelevantMemoryMatch & { updatedAtMs: number }> = [];

    for (const meta of metas) {
      if (alreadySurfaced?.has(meta.topic)) continue;
      const topicLower = meta.topic.toLowerCase();
      const summaryLower = indexSummaries.get(topicLower) ?? "";
      const content = this.readTopic(meta.topic);
      if (!content) continue;
      const bodyLower = content.slice(0, 4096).toLowerCase();

      let score = 0;
      let matchedTokens = 0;
      for (const tok of tokens) {
        let hit = false;
        if (topicLower.includes(tok)) {
          score += 4;
          hit = true;
        }
        if (summaryLower.includes(tok)) {
          score += 3;
          hit = true;
        }
        if (bodyLower.includes(tok)) {
          score += 1;
          hit = true;
        }
        if (hit) matchedTokens += 1;
      }

      // Require meaningful overlap (either a strong topic/summary hit or >=2 distinct token hits)
      if (score >= 4 || matchedTokens >= 2) {
        candidates.push({
          topic: meta.topic,
          score,
          content,
          freshnessNote: formatMemoryFreshnessNote(meta.updatedAtMs, nowMs),
          updatedAtMs: meta.updatedAtMs,
        });
      }
    }

    candidates.sort((a, b) => b.score - a.score || b.updatedAtMs - a.updatedAtMs);
    return candidates.slice(0, limit).map(({ updatedAtMs: _u, ...rest }) => rest);
  }

  /**
   * Builds a compact per-turn relevant-memories block and marks returned topics in `alreadySurfaced`
   * so each memory topic is surfaced at most once per session.
   */
  buildRelevantMemoriesBlock(
    query: string,
    alreadySurfaced: Set<string>,
    limit = 3,
    nowMs = Date.now(),
  ): string {
    const matches = this.findRelevantTopics(query, limit, alreadySurfaced, nowMs);
    if (matches.length === 0) return "";
    const parts: string[] = [];
    for (const m of matches) {
      alreadySurfaced.add(m.topic);
      this.telemetry?.recordHit("memory", m.topic, "relevant_recall", nowMs);
      const snippet = m.content.length > 1500 ? `${m.content.slice(0, 1500)}\n...(truncated; use memory_read for full topic)` : m.content;
      const header = m.freshnessNote ? `${m.freshnessNote}\n` : "";
      parts.push(`### Memory: ${m.topic}\n${header}${snippet}`);
    }
    return `<relevant-memories>\n${parts.join("\n\n")}\n</relevant-memories>`;
  }

  /**
   * Compact proactive memory policy + MEMORY.md index injected into ContextManager's stablePrefix.
   * Always includes the concise proactive memory policy even when MEMORY.md is empty so new projects
   * immediately record user corrections and durable preferences.
   */
  buildPromptSection(maxBytes = MAX_MEMORY_INDEX_BYTES): string {
    const index = this.readIndex();
    if (!index) {
      return PROACTIVE_MEMORY_POLICY;
    }
    const truncated = truncateMemoryIndex(index, MAX_MEMORY_INDEX_LINES, maxBytes);
    const staleTopics = this.listTopicMetas().filter((t) => t.ageDays >= 30);
    const staleNote =
      staleTopics.length > 0
        ? `\nNote: Some memory topics are 30+ days old (${staleTopics.map((t) => `${t.topic}:${t.ageDays}d`).join(", ")}); verify against current code before relying on them.`
        : "";
    return [
      PROACTIVE_MEMORY_POLICY,
      "",
      "Persistent Cross-Session Memory (MEMORY.md — use memory_read for details, memory_write to record durable preferences/facts):",
      truncated.content + staleNote,
    ].join("\n");
  }

  createTools(): ToolDefinition<any>[] {
    const readTool: ToolDefinition<{ topic?: string }> = {
      name: "memory_read",
      description:
        "Read the persistent MEMORY.md index (omit topic) or a specific memory topic file.",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        topic: z.string().optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          topic: {
            type: "string",
            description: "Optional topic name (e.g. 'user_preferences'). Omit to read MEMORY.md index.",
          },
        },
      },
      execute: async (args) => {
        if (!args.topic) {
          const idx = this.readIndex();
          return { output: idx || "(No persistent memories saved yet.)" };
        }
        const loaded = this.readTopicWithFreshness(args.topic);
        if (!loaded) {
          const topics = this.listTopics().join(", ");
          return {
            output: `Memory topic "${args.topic}" not found. Existing topics: ${topics || "(none)"}`,
            isError: true,
          };
        }
        this.telemetry?.recordHit("memory", args.topic, "memory_read");
        return {
          output: loaded.freshnessNote ? `${loaded.freshnessNote}\n\n${loaded.content}` : loaded.content,
        };
      },
    };

    const writeTool: ToolDefinition<{
      topic: string;
      summary: string;
      content: string;
      type?: MemoryTopicType;
      append?: boolean;
    }> = {
      name: "memory_write",
      description: "Proactively save a durable cross-session memory (user/feedback/project/reference/procedural).",
      readOnly: false,
      riskLevel: "safe",
      schema: z.object({
        topic: z.string().min(1),
        summary: z.string().min(1),
        content: z.string().min(1),
        type: z.enum(["user", "feedback", "project", "reference", "procedural"]).optional(),
        append: z.boolean().optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          topic: { type: "string" },
          summary: { type: "string" },
          content: { type: "string" },
          type: { type: "string", enum: ["user", "feedback", "project", "reference", "procedural"] },
          append: { type: "boolean" },
        },
        required: ["topic", "summary", "content"],
      },
      execute: async (args) => {
        const savedPath = this.writeTopic(args.topic, args.summary, args.content, args.append, args.type);
        return { output: `Saved memory topic "${args.topic}" (${args.type ?? "project"}) to ${savedPath} and updated MEMORY.md.` };
      },
    };

    return [readTool, writeTool];
  }
}
