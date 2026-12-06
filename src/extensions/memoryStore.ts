import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";

export const MAX_MEMORY_INDEX_LINES = 200;
export const MAX_MEMORY_INDEX_BYTES = 25_000;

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

  constructor(workspaceRoot: string) {
    this.memoryDir = path.join(workspaceRoot, ".dancoder", "memory");
    this.indexPath = path.join(this.memoryDir, "MEMORY.md");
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

  writeTopic(topic: string, summary: string, content: string, append = false): string {
    this.ensureDir();
    const safe = sanitizeTopic(topic);
    const file = path.join(this.memoryDir, `${safe}.md`);

    const body = append && fs.existsSync(file)
      ? `${fs.readFileSync(file, "utf8").trimEnd()}\n\n${content.trim()}\n`
      : `# ${safe}\n\n${content.trim()}\n`;

    fs.writeFileSync(file, body, "utf8");
    this.upsertIndexEntry(safe, summary);
    return file;
  }

  private upsertIndexEntry(topic: string, summary: string): void {
    const oneLine = summary.replace(/\s+/g, " ").trim().slice(0, 160);
    const entry = `- [${topic}](${topic}.md): ${oneLine}`;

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

  listTopicMetas(): Array<{ topic: string; updatedAtMs: number; ageDays: number; sizeBytes: number }> {
    if (!fs.existsSync(this.memoryDir)) return [];
    const now = Date.now();
    try {
      return fs
        .readdirSync(this.memoryDir)
        .filter((f) => f.endsWith(".md") && f.toUpperCase() !== "MEMORY.MD")
        .sort()
        .map((f) => {
          const full = path.join(this.memoryDir, f);
          const stat = fs.statSync(full);
          const ageDays = Math.max(0, Math.floor((now - stat.mtimeMs) / 86_400_000));
          return {
            topic: f.slice(0, -3),
            updatedAtMs: Math.floor(stat.mtimeMs),
            ageDays,
            sizeBytes: stat.size,
          };
        });
    } catch {
      return [];
    }
  }

  /**
   * Compact index section injected into ContextManager's stablePrefix at session start.
   * Enforces dual line (200) and byte (25KB, or caller maxBytes) caps cleanly on line boundaries.
   */
  buildPromptSection(maxBytes = MAX_MEMORY_INDEX_BYTES): string {
    const index = this.readIndex();
    if (!index) return "";
    const truncated = truncateMemoryIndex(index, MAX_MEMORY_INDEX_LINES, maxBytes);
    const staleTopics = this.listTopicMetas().filter((t) => t.ageDays >= 30);
    const staleNote =
      staleTopics.length > 0
        ? `\nNote: Some memory topics are 30+ days old (${staleTopics.map((t) => `${t.topic}:${t.ageDays}d`).join(", ")}); verify against current code before relying on them.`
        : "";
    return [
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
        const content = this.readTopic(args.topic);
        if (!content) {
          const topics = this.listTopics().join(", ");
          return {
            output: `Memory topic "${args.topic}" not found. Existing topics: ${topics || "(none)"}`,
            isError: true,
          };
        }
        return { output: content };
      },
    };

    const writeTool: ToolDefinition<{
      topic: string;
      summary: string;
      content: string;
      append?: boolean;
    }> = {
      name: "memory_write",
      description:
        "Save or update a durable cross-session memory topic (user preferences, project conventions, debugging lessons) and update MEMORY.md index.",
      readOnly: false,
      riskLevel: "moderate",
      schema: z.object({
        topic: z.string().min(1),
        summary: z.string().min(1),
        content: z.string().min(1),
        append: z.boolean().optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          topic: { type: "string", description: "Short topic identifier (e.g. 'project_conventions')" },
          summary: { type: "string", description: "One-line summary for MEMORY.md index" },
          content: { type: "string", description: "Detailed markdown memory content" },
          append: { type: "boolean", description: "Append to existing topic instead of overwriting" },
        },
        required: ["topic", "summary", "content"],
      },
      execute: async (args) => {
        const savedPath = this.writeTopic(args.topic, args.summary, args.content, args.append);
        return { output: `Saved memory topic "${args.topic}" to ${savedPath} and updated MEMORY.md.` };
      },
    };

    return [readTool, writeTool];
  }
}
