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

export function pickColor(key: string, idx: number): AgentTeamColor {
  return AGENT_TEAM_COLORS[(hashSeed(key) + idx) % AGENT_TEAM_COLORS.length]!;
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
