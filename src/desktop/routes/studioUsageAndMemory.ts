import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function getGlobalMemoryDir(): string {
  return path.join(os.homedir(), ".dancoder", "memory");
}

export function getProjectMemoryDir(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".dancoder", "memory");
}

export function listMemories(workspaceRoot: string) {
  const results: Array<{
    id: string;
    scope: "project" | "global";
    name: string;
    filePath: string;
    sizeBytes: number;
    updatedAt: number;
    content: string;
  }> = [];

  const scanDir = (dir: string, scope: "project" | "global") => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      const full = path.join(dir, entry.name);
      try {
        const stat = fs.statSync(full);
        const content = fs.readFileSync(full, "utf8");
        results.push({
          id: `${scope}:${entry.name}`,
          scope,
          name: entry.name,
          filePath: full,
          sizeBytes: stat.size,
          updatedAt: stat.mtimeMs,
          content,
        });
      } catch {
        // ignore unreadable file
      }
    }
  };

  scanDir(getProjectMemoryDir(workspaceRoot), "project");
  scanDir(getGlobalMemoryDir(), "global");
  // Also include legacy MEMORY.md if present in workspace/.dancoder
  const legacyFile = path.join(workspaceRoot, ".dancoder", "MEMORY.md");
  if (fs.existsSync(legacyFile)) {
    try {
      const stat = fs.statSync(legacyFile);
      results.unshift({
        id: "project:MEMORY.md",
        scope: "project",
        name: "MEMORY.md",
        filePath: legacyFile,
        sizeBytes: stat.size,
        updatedAt: stat.mtimeMs,
        content: fs.readFileSync(legacyFile, "utf8"),
      });
    } catch {
      // ignore
    }
  }

  results.sort((a, b) => b.updatedAt - a.updatedAt);
  return results;
}

export function collectSessionJsonlFiles(extraDirs: string[]): string[] {
  const dirs = new Set<string>([
    ...extraDirs,
    path.join(os.homedir(), ".dancoder", "sessions"),
  ]);
  const files: string[] = [];
  const seen = new Set<string>();

  const walk = (dir: string, depth: number) => {
    if (depth > 3 || !fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else if (e.isFile() && e.name.endsWith(".jsonl")) {
        const norm = full.toLowerCase();
        if (!seen.has(norm)) {
          seen.add(norm);
          files.push(full);
        }
      }
    }
  };

  for (const d of dirs) walk(d, 0);
  return files;
}

export function aggregateUsageHistory(extraDirs: string[]) {
  const files = collectSessionJsonlFiles(extraDirs);
  let totalTokens = 0;
  let totalPromptTokens = 0;
  let totalCachedTokens = 0;
  let totalMessages = 0;
  const dailyMap = new Map<string, { date: string; totalTokens: number; cachedTokens: number; sessions: number }>();
  const activeDates = new Set<string>();

  const toDayKey = (ts: number) => {
    const d = new Date(ts);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  };

  for (const file of files) {
    let raw = "";
    try {
      const stat = fs.statSync(file);
      if (stat.size > 12 * 1024 * 1024) continue; // skip huge outlier
      raw = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const sessionDays = new Set<string>();
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line) as {
          type?: string;
          timestamp?: number;
          usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number; cachedTokens?: number };
        };
        if (rec.type === "message") {
          totalMessages += 1;
        }
        if (rec.usage && (rec.usage.totalTokens || rec.usage.promptTokens)) {
          const ts = typeof rec.timestamp === "number" && rec.timestamp > 0 ? rec.timestamp : Date.now();
          const day = toDayKey(ts);
          activeDates.add(day);
          sessionDays.add(day);
          const tok = Number(rec.usage.totalTokens ?? 0);
          const prompt = Number(rec.usage.promptTokens ?? 0);
          const cached = Number(rec.usage.cachedTokens ?? 0);
          totalTokens += tok;
          totalPromptTokens += prompt;
          totalCachedTokens += cached;
          const cur = dailyMap.get(day) ?? { date: day, totalTokens: 0, cachedTokens: 0, sessions: 0 };
          cur.totalTokens += tok;
          cur.cachedTokens += cached;
          dailyMap.set(day, cur);
        }
      } catch {
        // ignore malformed line
      }
    }
    for (const day of sessionDays) {
      const cur = dailyMap.get(day);
      if (cur) cur.sessions += 1;
    }
  }

  // Build continuous last 14 days array
  const daily14: Array<{ date: string; label: string; totalTokens: number; cachedTokens: number; sessions: number }> = [];
  const today = new Date();
  for (let i = 13; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const key = toDayKey(d.getTime());
    const entry = dailyMap.get(key);
    daily14.push({
      date: key,
      label: `${d.getMonth() + 1}/${d.getDate()}`,
      totalTokens: entry?.totalTokens ?? 0,
      cachedTokens: entry?.cachedTokens ?? 0,
      sessions: entry?.sessions ?? 0,
    });
  }

  // Compute current streak ending today or yesterday
  let streakDays = 0;
  for (let i = 0; i < 365; i++) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const key = toDayKey(d.getTime());
    if (activeDates.has(key)) {
      streakDays += 1;
    } else if (i === 0) {
      continue;
    } else {
      break;
    }
  }

  const cacheHitRate = totalPromptTokens > 0 ? Math.min(100, Math.round((totalCachedTokens / totalPromptTokens) * 100)) : 0;

  return {
    totalTokens,
    totalPromptTokens,
    totalCachedTokens,
    cacheHitRate,
    totalSessions: files.length,
    totalMessages,
    activeDays: activeDates.size,
    streakDays,
    daily14,
  };
}

