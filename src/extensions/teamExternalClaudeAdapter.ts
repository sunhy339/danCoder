import fs from "node:fs";
import path from "node:path";
import {
  AGENT_TEAM_COLORS,
  type AgentTeamColor,
  type TeamMemberSnapshot,
  type TeamTaskStatus,
  type TeamWorkbenchMessage,
  type TeamWorkbenchSnapshot,
  type TeamWorkbenchStats,
  type TeamWorkbenchTask,
} from "../contracts/teamTypes.js";

const SNAPSHOT_VERSION = "1.0";

export function sanitizeTeamName(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "default-team";
}

export function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export function pickColor(key: string, idx: number, sequential = false): AgentTeamColor {
  if (sequential) {
    return AGENT_TEAM_COLORS[idx % AGENT_TEAM_COLORS.length]!;
  }
  return AGENT_TEAM_COLORS[(hashSeed(key) + idx) % AGENT_TEAM_COLORS.length]!;
}

const GENERIC_ROLES = new Set([
  "explore",
  "general-purpose",
  "general",
  "worker",
  "agent",
  "subagent",
  "default",
  "coder",
]);

const GENERIC_PATH_SEGMENTS = new Set([
  "c",
  "d",
  "e",
  "users",
  "admin",
  "desktop",
  "documents",
  "src",
  "web",
  "app",
  "lib",
  "dist",
  "test",
  "tests",
  "test-pro",
  "projects",
  "py",
  "java",
  "node_modules",
]);

/**
 * Derive a short, human-readable teammate name (like cc-haha's `scene`, `cardgame`, `taobaomall`)
 * from role + task text, avoiding opaque IDs like `sub_654cd9` or duplicate `Explore` labels.
 */
export function deriveReadableAgentName(
  role: string,
  task: string,
  usedNames: Set<string>,
  fallbackIndex: number,
): string {
  const cleanRole = (role || "worker").trim();
  const cleanTask = (task || "").trim();

  let candidate = "";

  // 1. Extract meaningful last segment from explicit file/directory paths in task (e.g. D:\java\test-pro\CardGame)
  const pathMatches = cleanTask.match(/[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)+/g);
  if (pathMatches) {
    for (const p of pathMatches) {
      const segs = p
        .split(/[\\/]/)
        .map((s) => s.replace(/\.[a-z0-9]+$/i, "").trim())
        .filter((s) => s.length >= 2 && !GENERIC_PATH_SEGMENTS.has(s.toLowerCase()));
      if (segs.length > 0) {
        candidate = segs[segs.length - 1]!;
        break;
      }
    }
  }

  // 2. Otherwise look for a CamelCase / kebab-case / PascalCase identifier in the task (e.g. CardGame, TaobaoMall, spatial-sync)
  if (!candidate) {
    const idMatch = cleanTask.match(
      /\b([A-Z][a-zA-Z0-9]{2,20}|[a-z][a-z0-9]*[-_][a-z0-9-]{2,20})\b/,
    );
    if (idMatch?.[1] && !GENERIC_PATH_SEGMENTS.has(idMatch[1].toLowerCase())) {
      candidate = idMatch[1];
    }
  }

  // 3. Otherwise use a specific non-generic role name (e.g. frontend, backend, reviewer)
  if (!candidate && cleanRole && !GENERIC_ROLES.has(cleanRole.toLowerCase())) {
    candidate = cleanRole;
  }

  // 4. Otherwise distill a short Chinese/alphanumeric slug from the task summary
  if (!candidate && cleanTask) {
    const stripped = cleanTask
      .replace(/^(请|执行|只读)?\s*T\d+\s*[:：\-]?\s*/i, "")
      .replace(/^(只读)?(调研|检查|分析|实现|修复|编写|完成|负责)\s*/i, "")
      .replace(/[「」『』"'()（）【】\[\]]/g, " ")
      .trim();
    const firstChunk = stripped.split(/[，。；,.;\n\r\s]/).find((c) => c.trim().length >= 2);
    if (firstChunk) {
      candidate = firstChunk.trim().slice(0, 12);
    }
  }

  // 5. Fallback to role + index
  if (!candidate) {
    candidate = `${cleanRole.toLowerCase()}-${fallbackIndex}`;
  }

  // Normalize ASCII CamelCase / spaces to clean readable slug (preserve Chinese cleanly)
  const normalized = /^[A-Za-z0-9._\-\s]+$/.test(candidate)
    ? candidate
        .trim()
        .toLowerCase()
        .replace(/[\s_]+/g, "-")
        .replace(/[^a-z0-9.-]/g, "")
        .slice(0, 22) || `agent-${fallbackIndex}`
    : candidate.trim().slice(0, 14);

  let finalName = normalized;
  let suffix = 2;
  while (usedNames.has(finalName.toLowerCase())) {
    finalName = `${normalized}-${suffix++}`;
  }
  usedNames.add(finalName.toLowerCase());
  return finalName;
}

export function mapHubTaskStatus(raw: string): TeamTaskStatus {
  if (raw === "done" || raw === "completed") return "completed";
  if (raw === "in_progress") return "in_progress";
  if (raw === "blocked") return "blocked";
  return "pending";
}

export function computeTeamStats(
  members: TeamMemberSnapshot[],
  tasks: TeamWorkbenchTask[],
): TeamWorkbenchStats {
  const activeMembers = members.filter(
    (m) => m.activity === "active" || m.status === "running",
  ).length;
  const failedMembers = members.filter((m) => m.status === "error").length;
  const totalTokens = members.reduce((sum, m) => sum + (m.tokens ?? 0), 0);

  const useExplicitTasks = tasks.length > 0;
  const totalTasks = useExplicitTasks ? tasks.length : members.length;
  const completedTasks = useExplicitTasks
    ? tasks.filter((t) => t.status === "completed").length
    : members.filter((m) => m.status === "completed").length;
  const inProgressTasks = useExplicitTasks
    ? tasks.filter((t) => t.status === "in_progress").length
    : activeMembers;

  return {
    totalMembers: members.length,
    activeMembers,
    totalTasks,
    completedTasks,
    inProgressTasks,
    failedMembers,
    totalTokens,
    isRunning: activeMembers > 0,
  };
}

export function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

export function readJsonlSafe<T>(filePath: string): T[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    const out: T[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        out.push(JSON.parse(trimmed) as T);
      } catch {
        /* skip malformed line */
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Read-only compatibility adapter for cc-haha / Claude Code native ~/.claude/teams/{name}/ layout.
 */
export function readExternalClaudeTeamByName(
  claudeTeamsDir: string,
  claudeTasksDir: string,
  rawName: string,
): TeamWorkbenchSnapshot | null {
  const safe = sanitizeTeamName(rawName);
  const teamDir = path.join(claudeTeamsDir, safe);
  if (!fs.existsSync(teamDir)) return null;

  const cfg = readJsonSafe<{
    name?: string;
    description?: string;
    leadAgentId?: string;
    leadSessionId?: string;
    createdAt?: string | number;
    members?: Array<{
      agentId?: string;
      name?: string;
      agentType?: string;
      role?: string;
      model?: string;
      color?: string;
      sessionId?: string;
    }>;
  }>(path.join(teamDir, "config.json"));

  const inboxesDir = path.join(teamDir, "inboxes");
  const messages: TeamWorkbenchMessage[] = [];
  const discoveredNames = new Set<string>();

  if (fs.existsSync(inboxesDir)) {
    for (const file of fs.readdirSync(inboxesDir)) {
      const full = path.join(inboxesDir, file);
      if (file.endsWith(".history.jsonl")) {
        const recipient = file.slice(0, -".history.jsonl".length);
        discoveredNames.add(recipient);
        const records = readJsonlSafe<{
          id?: string;
          from?: string;
          text?: string;
          summary?: string;
          timestamp?: string;
          color?: string;
        }>(full);
        records.forEach((r, i) => {
          if (!r.text) return;
          messages.push({
            id: r.id || `ext-h-${recipient}-${i}`,
            from: r.from || "unknown",
            to: recipient,
            kind: "direct",
            text: r.text,
            summary: r.summary,
            timestamp: r.timestamp || new Date().toISOString(),
            color: AGENT_TEAM_COLORS.includes(r.color as AgentTeamColor)
              ? (r.color as AgentTeamColor)
              : undefined,
          });
        });
      } else if (file.endsWith(".json")) {
        const recipient = file.slice(0, -".json".length);
        discoveredNames.add(recipient);
        const unread = readJsonSafe<
          Array<{ id?: string; from?: string; text?: string; summary?: string; timestamp?: string }>
        >(full);
        if (Array.isArray(unread)) {
          unread.forEach((r, i) => {
            if (!r.text) return;
            messages.push({
              id: r.id || `ext-u-${recipient}-${i}`,
              from: r.from || "unknown",
              to: recipient,
              kind: "direct",
              text: r.text,
              summary: r.summary,
              timestamp: r.timestamp || new Date().toISOString(),
            });
          });
        }
      }
    }
  }

  const memberMap = new Map<string, TeamMemberSnapshot>();
  (cfg?.members ?? []).forEach((m, idx) => {
    const id = m.agentId || m.name || `member-${idx + 1}`;
    const name = m.name || id;
    memberMap.set(name, {
      agentId: id,
      name,
      role: m.role || m.agentType || "teammate",
      status: "completed",
      activity: "exited",
      color: AGENT_TEAM_COLORS.includes(m.color as AgentTeamColor)
        ? (m.color as AgentTeamColor)
        : pickColor(name, idx),
      avatarSeed: hashSeed(name) % 8,
      model: m.model,
      sessionId: m.sessionId,
      canFollowUp: false,
    });
  });
  for (const dName of discoveredNames) {
    if (!memberMap.has(dName)) {
      memberMap.set(dName, {
        agentId: dName,
        name: dName,
        role: "teammate",
        status: "completed",
        activity: "exited",
        color: pickColor(dName, memberMap.size),
        avatarSeed: hashSeed(dName) % 8,
        canFollowUp: false,
      });
    }
  }

  const tasks: TeamWorkbenchTask[] = [];
  const extTaskDir = path.join(claudeTasksDir, safe);
  if (fs.existsSync(extTaskDir)) {
    for (const file of fs.readdirSync(extTaskDir)) {
      if (!file.endsWith(".json")) continue;
      const t = readJsonSafe<{
        id?: string;
        subject?: string;
        description?: string;
        owner?: string;
        status?: string;
        blocks?: string[];
        blockedBy?: string[];
      }>(path.join(extTaskDir, file));
      if (t?.subject) {
        tasks.push({
          id: String(t.id ?? file.replace(/\.json$/, "")),
          subject: t.subject,
          description: t.description,
          owner: t.owner,
          status: mapHubTaskStatus(t.status ?? "pending"),
          blocks: Array.isArray(t.blocks) ? t.blocks : [],
          blockedBy: Array.isArray(t.blockedBy) ? t.blockedBy : [],
        });
      }
    }
  }

  const members = [...memberMap.values()];
  if (members.length === 0 && tasks.length === 0 && messages.length === 0) return null;

  messages.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const mtimeIso = new Date(fs.statSync(teamDir).mtimeMs).toISOString();
  const createdIso = cfg?.createdAt ? new Date(cfg.createdAt).toISOString() : mtimeIso;

  return {
    version: SNAPSHOT_VERSION,
    generatedAt: mtimeIso,
    source: "external-claude",
    team: {
      name: cfg?.name || safe,
      title: `${cfg?.name || safe} (cc-haha / Claude)`,
      description: cfg?.description,
      leadAgentId: cfg?.leadAgentId,
      leadSessionId: cfg?.leadSessionId,
      members,
      createdAt: createdIso,
    },
    tasks,
    messages,
    stats: computeTeamStats(members, tasks),
  };
}

export function readAllExternalClaudeTeams(
  claudeTeamsDir: string,
  claudeTasksDir: string,
): TeamWorkbenchSnapshot[] {
  if (!fs.existsSync(claudeTeamsDir)) return [];
  const out: TeamWorkbenchSnapshot[] = [];
  for (const entry of fs.readdirSync(claudeTeamsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const snap = readExternalClaudeTeamByName(claudeTeamsDir, claudeTasksDir, entry.name);
    if (snap) out.push(snap);
  }
  return out;
}
