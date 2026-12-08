import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface KnowledgeHitRecord {
  kind: "skill" | "memory";
  name: string;
  hits: number;
  lastHitAt: number;
  lastReason?: string;
}

interface TelemetryDiskFormat {
  version: 1;
  entries: Record<string, KnowledgeHitRecord>;
}

const STALE_THRESHOLD_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function makeKey(kind: "skill" | "memory", name: string): string {
  return `${kind}:${name.toLowerCase()}`;
}

/**
 * Persistent lightweight hit-rate telemetry for Skills and Memory topics.
 * Tracks which skills/memories are actually recalled vs. sitting unused in context.
 */
export class KnowledgeTelemetryStore {
  private entries = new Map<string, KnowledgeHitRecord>();
  private loaded = false;

  constructor(private readonly workspaceRoot: string) {}

  private getFilePath(): string {
    return path.join(this.workspaceRoot, ".dancoder", "knowledge-telemetry.json");
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    const file = this.getFilePath();
    if (!fs.existsSync(file)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<TelemetryDiskFormat>;
      if (parsed.version === 1 && parsed.entries && typeof parsed.entries === "object") {
        for (const [k, v] of Object.entries(parsed.entries)) {
          if (v && typeof v.name === "string" && typeof v.hits === "number") {
            this.entries.set(k, v);
          }
        }
      }
    } catch {
      // ignore corrupt telemetry file
    }
  }

  private save(): void {
    const file = this.getFilePath();
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const payload: TelemetryDiskFormat = {
        version: 1,
        entries: Object.fromEntries(this.entries.entries()),
      };
      const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
      fs.renameSync(tmp, file);
    } catch {
      // best-effort persistence
    }
  }

  recordHit(kind: "skill" | "memory", name: string, reason?: string, nowMs = Date.now()): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    this.ensureLoaded();
    const key = makeKey(kind, trimmed);
    const prev = this.entries.get(key);
    this.entries.set(key, {
      kind,
      name: trimmed,
      hits: (prev?.hits ?? 0) + 1,
      lastHitAt: nowMs,
      lastReason: reason ?? prev?.lastReason,
    });
    this.save();
  }

  getRecord(kind: "skill" | "memory", name: string): KnowledgeHitRecord | undefined {
    this.ensureLoaded();
    return this.entries.get(makeKey(kind, name));
  }

  summarize(
    knownSkills: string[],
    knownMemories: string[],
    nowMs = Date.now(),
  ): {
    skills: Array<{ name: string; hits: number; lastHitAt: number | null; lastReason?: string; stale: boolean }>;
    memories: Array<{ name: string; hits: number; lastHitAt: number | null; lastReason?: string; stale: boolean }>;
    totals: {
      totalSkills: number;
      activeSkills: number;
      staleSkills: number;
      totalMemories: number;
      activeMemories: number;
      staleMemories: number;
    };
  } {
    this.ensureLoaded();
    const buildList = (kind: "skill" | "memory", names: string[]) => {
      const seen = new Set<string>();
      const rows: Array<{ name: string; hits: number; lastHitAt: number | null; lastReason?: string; stale: boolean }> = [];
      for (const rawName of names) {
        const lower = rawName.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        const rec = this.entries.get(makeKey(kind, rawName));
        const hits = rec?.hits ?? 0;
        const lastHitAt = rec?.lastHitAt ?? null;
        const stale = hits === 0 || (lastHitAt !== null && nowMs - lastHitAt > STALE_THRESHOLD_MS);
        rows.push({ name: rawName, hits, lastHitAt, lastReason: rec?.lastReason, stale });
      }
      return rows.sort((a, b) => b.hits - a.hits || (b.lastHitAt ?? 0) - (a.lastHitAt ?? 0) || a.name.localeCompare(b.name));
    };

    const skills = buildList("skill", knownSkills);
    const memories = buildList("memory", knownMemories);
    return {
      skills,
      memories,
      totals: {
        totalSkills: skills.length,
        activeSkills: skills.filter((s) => !s.stale).length,
        staleSkills: skills.filter((s) => s.stale).length,
        totalMemories: memories.length,
        activeMemories: memories.filter((m) => !m.stale).length,
        staleMemories: memories.filter((m) => m.stale).length,
      },
    };
  }
}
