import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgentTeamColor,
  TeamMemberActivity,
  TeamMemberLifecycleStatus,
  TeamMemberSnapshot,
  TeamMemberTranscriptResponse,
  TeamSummaryItem,
  TeamTimelineFrame,
  TeamWorkbenchMessage,
  TeamWorkbenchSnapshot,
  TeamWorkbenchTask,
  TeamWorkbenchTimelineResponse,
} from "../contracts/teamTypes.js";
import type { SubagentRunner } from "./subagentRunner.js";
import { estimateUsageCostUsd } from "../core/costEstimator.js";
import {
  hydrateSessionMailboxMessages,
  readSessionMetaModel,
  readSubagentMetaModel,
} from "./teamSessionHydrator.js";
import {
  computeTeamStats,
  deriveReadableAgentName,
  hashSeed,
  mapHubTaskStatus,
  pickColor,
  readAllExternalClaudeTeams,
  readExternalClaudeTeamByName,
  readJsonSafe,
  readJsonlSafe,
  sanitizeTeamName,
} from "./teamExternalClaudeAdapter.js";

export interface TeamWorkbenchServiceOptions {
  dancoderTeamsDir?: string;
  claudeTeamsDir?: string;
  claudeTasksDir?: string;
}

export interface LiveTeamContext {
  sessionId: string;
  sessionTitle?: string;
  parentSessionDir?: string;
  model?: string;
  provider?: string;
  subagentRunner: SubagentRunner;
}

function distillShortTaskTitle(raw: string, fallback: string): string {
  const clean = (raw || "").replace(/\s+/g, " ").trim();
  if (!clean) return fallback;
  const firstClause = clean
    .replace(/^(请|执行|只读)?\s*T\d+\s*[:：\-]?\s*/i, "")
    .split(/[。；;\n]/)[0]
    ?.trim() ?? clean;
  return firstClause.length > 30 ? `${firstClause.slice(0, 29)}…` : firstClause;
}

const SNAPSHOT_VERSION = "1.0";

function mapSubagentStatus(raw: string): {
  status: TeamMemberLifecycleStatus;
  activity: TeamMemberActivity;
} {
  switch (raw) {
    case "running":
      return { status: "running", activity: "active" };
    case "done":
      return { status: "completed", activity: "idle" };
    case "error":
      return { status: "error", activity: "stopped" };
    case "aborted":
      return { status: "idle", activity: "stopped" };
    default:
      return { status: "idle", activity: "unknown" };
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.copyFileSync(tmp, filePath);
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

/**
 * Unified Multi-Agent Team Workbench Service.
 * - Projects live DanCoder SubagentRunner + TeamCollaborationHub into cc-haha-compatible snapshots.
 * - Persists archives under ~/.dancoder/teams/{teamName}/ using cc-haha's file layout.
 * - Discovers and reads external Claude Code / cc-haha teams from ~/.claude/teams/.
 */
export class TeamWorkbenchService {
  private readonly dancoderTeamsDir: string;
  private readonly claudeTeamsDir: string;
  private readonly claudeTasksDir: string;
  private readonly lastPersistedSig = new Map<string, string>();
  private readonly memberModelOverrides = new Map<string, string>();

  setMemberModelOverride(teamName: string, agentId: string, model: string): void {
    this.memberModelOverrides.set(`${sanitizeTeamName(teamName)}:${agentId}`, model.trim());
  }

  getMemberModelOverride(teamName: string, agentId: string): string | undefined {
    return this.memberModelOverrides.get(`${sanitizeTeamName(teamName)}:${agentId}`);
  }

  constructor(options?: TeamWorkbenchServiceOptions) {
    const home = os.homedir();
    this.dancoderTeamsDir =
      options?.dancoderTeamsDir ?? path.join(home, ".dancoder", "teams");
    this.claudeTeamsDir =
      options?.claudeTeamsDir ?? path.join(home, ".claude", "teams");
    this.claudeTasksDir =
      options?.claudeTasksDir ?? path.join(home, ".claude", "tasks");
  }

  getLiveTeamName(sessionId: string): string {
    return sanitizeTeamName(`session-${sessionId || "current"}`);
  }

  buildLiveSnapshot(ctx: LiveTeamContext): TeamWorkbenchSnapshot | null {
    const summaries = ctx.subagentRunner.listSummaries();
    const hubTasks = ctx.subagentRunner.teamHub.listTasks();
    const hubMsgs = ctx.subagentRunner.teamHub.listAllMessages();

    if (summaries.length === 0 && hubTasks.length === 0 && hubMsgs.length === 0) {
      return null;
    }

    const teamName = this.getLiveTeamName(ctx.sessionId);
    const existingArchive = this.readArchivedDanCoderTeam(teamName);
    const hasActiveMemoryMembers = summaries.some((s) => Boolean(ctx.subagentRunner.getDetail(s.id)));
    const sessionLeadModel = ctx.parentSessionDir ? readSessionMetaModel(path.join(ctx.parentSessionDir, "session.jsonl")) : undefined;
    const effectiveLeadModel = sessionLeadModel || ctx.model;

    const colorMap = new Map<string, AgentTeamColor>();
    colorMap.set("coordinator", "blue");
    const usedNames = new Set<string>(["coordinator", "team-lead"]);
    const idToName = new Map<string, string>();
    idToName.set("coordinator", "team-lead");

    const members: TeamMemberSnapshot[] = summaries.map((s, idx) => {
      const readableName = deriveReadableAgentName(s.role, s.task, usedNames, idx + 1, s.id);
      idToName.set(s.id, readableName);
      // Sequential high-contrast color assignment guarantees zero color collisions within a team
      const color = pickColor(readableName, idx, true);
      colorMap.set(s.id, color);
      colorMap.set(readableName, color);
      const { status, activity } = mapSubagentStatus(s.status);
      const detail = ctx.subagentRunner.getDetail(s.id);
      const archivedMember = existingArchive?.team.members.find((am) => am.agentId === s.id);
      const modelOverride = this.getMemberModelOverride(teamName, s.id);
      const isExited = Boolean(ctx.subagentRunner.autonomousCoordinator?.isAgentExited(s.id));
      const subMetaModel = readSubagentMetaModel(ctx.parentSessionDir, s.sessionId);
      const resolvedModel = modelOverride || s.model || subMetaModel || archivedMember?.model || effectiveLeadModel;
      const tokens = s.tokens ?? 0;
      const costUsd =
        tokens > 0 && resolvedModel
          ? estimateUsageCostUsd(resolvedModel, { promptTokens: Math.round(tokens * 0.75), completionTokens: Math.round(tokens * 0.25), totalTokens: tokens })
          : 0;
      return {
        agentId: s.id,
        name: readableName,
        role: s.role || "worker",
        status: isExited ? "completed" : status,
        activity: isExited ? "exited" : activity,
        currentTask: s.task,
        lastStep: s.lastStep,
        color,
        avatarSeed: idx % 8,
        sessionId: s.sessionId,
        model: resolvedModel,
        provider: archivedMember?.provider || ctx.provider,
        branchName: s.branchName,
        worktreePath: s.worktreePath,
        worktreeMerged: s.worktreeMerged,
        readOnly: s.readOnly,
        tokens,
        costUsd,
        traceCount: s.traceCount,
        startedAt: s.startedAt,
        finishedAt: s.finishedAt,
        canFollowUp: Boolean(detail?.canFollowUp || ctx.subagentRunner.canRevivePersisted?.(s.id)),
      };
    });

    const resolveDisplayName = (raw?: string): string | undefined => {
      if (!raw) return undefined;
      return idToName.get(raw) ?? raw;
    };

    const blocksMap = new Map<string, string[]>();
    for (const t of hubTasks) {
      for (const depId of t.dependsOn) {
        const list = blocksMap.get(depId) ?? [];
        list.push(t.id);
        blocksMap.set(depId, list);
      }
    }

    const useArchivedTasks =
      hubTasks.length === 0 &&
      !hasActiveMemoryMembers &&
      Boolean(existingArchive?.tasks && existingArchive.tasks.length > 0);

    const tasks: TeamWorkbenchTask[] =
      hubTasks.length > 0
        ? hubTasks.map((t) => ({
            id: t.id,
            subject: t.title,
            description: t.description,
            owner: resolveDisplayName(t.owner),
            status: mapHubTaskStatus(t.status),
            blocks: blocksMap.get(t.id) ?? [],
            blockedBy: t.blockedBy,
            note: t.note,
            createdAt: t.createdAt,
            updatedAt: t.updatedAt,
          }))
        : useArchivedTasks
          ? existingArchive!.tasks.map((t) => ({
              ...t,
              subject: distillShortTaskTitle(t.subject, t.subject),
              description: t.description ?? t.subject,
              owner: resolveDisplayName(t.owner),
            }))
          : members.map((m, i) => ({
              id: `M${i + 1}`,
              subject: distillShortTaskTitle(m.currentTask ?? "", `${m.name} 任务`),
              description: m.currentTask,
              owner: m.name,
              status:
                m.status === "completed"
                  ? "completed"
                  : m.status === "running"
                    ? "in_progress"
                    : m.status === "error"
                      ? "blocked"
                      : "pending",
              blocks: [],
              blockedBy: [],
              note: m.lastStep,
              createdAt: m.startedAt,
              updatedAt: m.finishedAt ?? m.startedAt,
            }));

    const useArchivedMessages =
      hubMsgs.length === 0 &&
      !hasActiveMemoryMembers &&
      Boolean(existingArchive?.messages && existingArchive.messages.length > 0);

    const hydratedMessages =
      hubMsgs.length === 0 && !useArchivedMessages && ctx.parentSessionDir
        ? hydrateSessionMailboxMessages({ parentSessionDir: ctx.parentSessionDir, members, resolveName: resolveDisplayName, colorMap })
        : [];
    const messages: TeamWorkbenchMessage[] = useArchivedMessages
      ? existingArchive!.messages.map((m) => ({
          ...m,
          from: resolveDisplayName(m.from) ?? m.from,
          to: m.to === "*" ? "*" : (resolveDisplayName(m.to) ?? m.to),
        }))
      : hydratedMessages.length > 0
        ? hydratedMessages
        : hubMsgs.map((m) => {
          const isBroadcast = m.to === "all" || m.to === "*" || m.protocolType === "broadcast";
          const isSystem =
            m.protocolType === "idle_notification" ||
            m.protocolType === "shutdown_request" ||
            m.protocolType === "shutdown_approved" ||
            m.protocolType === "shutdown_rejected";
          return {
            id: m.id,
            from: resolveDisplayName(m.from) ?? m.from,
            to: isBroadcast ? "*" : (resolveDisplayName(m.to) ?? m.to),
            kind: isSystem ? "system" : isBroadcast ? "broadcast" : "direct",
            topic: m.topic ?? (m.protocolType === "task_assignment" ? "task-dispatch" : undefined),
            summary: m.summary,
            text: m.body,
            timestamp: new Date(m.timestamp).toISOString(),
            color: colorMap.get(m.from) ?? "cyan",
          };
        });

    const earliest = members.reduce(
      (min, m) => (m.startedAt && m.startedAt < min ? m.startedAt : min),
      Date.now(),
    );
    const archivedTitle = existingArchive?.team.title?.trim();
    const isGenericArchivedTitle = !archivedTitle || /^当前会话团队\s*\(\d+\s*成员\)$/.test(archivedTitle);
    const readableTitle =
      ctx.sessionTitle?.trim() ||
      (!isGenericArchivedTitle ? archivedTitle : undefined) ||
      `当前会话团队 (${members.length} 成员)`;
    const snapshot: TeamWorkbenchSnapshot = {
      version: SNAPSHOT_VERSION,
      generatedAt: new Date().toISOString(),
      source: "live",
      team: {
        name: teamName,
        title: readableTitle,
        leadAgentId: "coordinator",
        leadSessionId: ctx.sessionId,
        leadModel: effectiveLeadModel,
        members,
        createdAt: new Date(earliest).toISOString(),
      },
      tasks,
      messages,
      stats: {
        ...computeTeamStats(members, tasks),
        totalCostUsd: members.reduce((sum, m) => sum + (m.costUsd ?? 0), 0),
      },
    };

    this.persistSnapshotIfChanged(snapshot);
    return snapshot;
  }

  persistSnapshotIfChanged(snapshot: TeamWorkbenchSnapshot): void {
    const sig = JSON.stringify({
      m: snapshot.team.members.map((m) => [m.agentId, m.status, m.activity, m.tokens, m.lastStep]),
      t: snapshot.tasks.map((t) => [t.id, t.status, t.owner, t.note]),
      msgCount: snapshot.messages.length,
    });
    if (this.lastPersistedSig.get(snapshot.team.name) === sig) return;
    this.lastPersistedSig.set(snapshot.team.name, sig);

    try {
      const teamDir = path.join(this.dancoderTeamsDir, sanitizeTeamName(snapshot.team.name));
      const inboxesDir = path.join(teamDir, "inboxes");
      fs.mkdirSync(inboxesDir, { recursive: true });

      writeJsonAtomic(path.join(teamDir, "config.json"), {
        name: snapshot.team.name,
        title: snapshot.team.title,
        leadAgentId: snapshot.team.leadAgentId,
        leadSessionId: snapshot.team.leadSessionId,
        createdAt: snapshot.team.createdAt,
        members: snapshot.team.members,
      });

      writeJsonAtomic(path.join(teamDir, "tasks.json"), snapshot.tasks);

      const historyLines = snapshot.messages.map((m) => JSON.stringify(m)).join("\n");
      if (historyLines) {
        fs.writeFileSync(
          path.join(inboxesDir, "team.history.jsonl"),
          `${historyLines}\n`,
          "utf8",
        );
      }

      writeJsonAtomic(path.join(teamDir, "archive.json"), {
        ...snapshot,
        source: "archive",
      });

      // Append frame to timeline.jsonl for Replay Scrubber (bounded to 120 frames when > 180 lines)
      const timelinePath = path.join(teamDir, "timeline.jsonl");
      const frameLine = JSON.stringify({ at: snapshot.generatedAt, snapshot: { ...snapshot, source: "archive" as const } });
      fs.appendFileSync(timelinePath, `${frameLine}\n`, "utf8");
      const tLines = fs.readFileSync(timelinePath, "utf8").split(/\r?\n/).filter(Boolean);
      if (tLines.length > 180) fs.writeFileSync(timelinePath, `${tLines.slice(-120).join("\n")}\n`, "utf8");
    } catch {
      /* persistence must never break runtime */
    }
  }

  getTimeline(teamName: string, liveCtx?: LiveTeamContext): TeamWorkbenchTimelineResponse | null {
    const latest = this.getWorkbench(teamName, liveCtx);
    if (!latest) return null;

    const safe = sanitizeTeamName(latest.team.name);
    const timelinePath = path.join(this.dancoderTeamsDir, safe, "timeline.jsonl");
    const rawFrames = readJsonlSafe<{ at?: string; snapshot?: TeamWorkbenchSnapshot }>(
      timelinePath,
    )
      .filter((f): f is { at: string; snapshot: TeamWorkbenchSnapshot } => Boolean(f?.snapshot))
      .slice(-120);

    const snapshots: TeamWorkbenchSnapshot[] = rawFrames.map((f) => f.snapshot);
    if (
      snapshots.length === 0 ||
      snapshots[snapshots.length - 1]!.generatedAt !== latest.generatedAt
    ) {
      snapshots.push(latest);
    }

    const t0 = Date.parse(snapshots[0]!.team.createdAt || snapshots[0]!.generatedAt) || Date.now();
    const frames: TeamTimelineFrame[] = snapshots.map((snap, idx) => {
      const ts = Date.parse(snap.generatedAt) || t0;
      return {
        index: idx,
        at: snap.generatedAt,
        elapsedSec: Math.max(0, Math.round((ts - t0) / 1000)),
        snapshot: snap,
      };
    });

    return {
      teamName: latest.team.name,
      source: latest.source,
      frames,
    };
  }

  listTeams(liveCtx?: LiveTeamContext): TeamSummaryItem[] {
    const byName = new Map<string, TeamSummaryItem>();

    for (const snap of this.readArchivedDanCoderTeams()) {
      byName.set(snap.team.name, this.toSummary(snap));
    }

    for (const snap of readAllExternalClaudeTeams(this.claudeTeamsDir, this.claudeTasksDir)) {
      const key = `claude:${snap.team.name}`;
      byName.set(key, this.toSummary({ ...snap, team: { ...snap.team, name: key } }));
    }

    if (liveCtx) {
      const live = this.buildLiveSnapshot(liveCtx);
      if (live) {
        byName.set(live.team.name, this.toSummary(live));
      }
    }

    return [...byName.values()].sort((a, b) => {
      if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }

  getWorkbench(teamName: string, liveCtx?: LiveTeamContext): TeamWorkbenchSnapshot | null {
    if (liveCtx) {
      const live = this.buildLiveSnapshot(liveCtx);
      if (live && (teamName === "current" || teamName === live.team.name)) {
        return live;
      }
    }
    if (teamName.startsWith("claude:")) {
      const extName = teamName.slice("claude:".length);
      const ext = readExternalClaudeTeamByName(this.claudeTeamsDir, this.claudeTasksDir, extName);
      return ext ? { ...ext, team: { ...ext.team, name: teamName } } : null;
    }
    const archived = this.readArchivedDanCoderTeam(teamName);
    if (archived) return archived;
    return readExternalClaudeTeamByName(this.claudeTeamsDir, this.claudeTasksDir, teamName);
  }

  getMemberTranscript(
    teamName: string,
    agentId: string,
    liveCtx?: LiveTeamContext,
  ): TeamMemberTranscriptResponse | null {
    if (liveCtx) {
      const liveName = this.getLiveTeamName(liveCtx.sessionId);
      if (teamName === "current" || teamName === liveName) {
        const detail = liveCtx.subagentRunner.getDetail(agentId);
        if (detail) {
          const { status, activity } = mapSubagentStatus(detail.status);
          return {
            teamName: liveName,
            agentId: detail.id,
            source: "live",
            canFollowUp: detail.canFollowUp,
            status,
            activity,
            branchName: detail.branchName,
            lastOutput: detail.lastOutput,
            trace: detail.trace,
            messages: detail.messages.map((m) => ({
              role:
                m.role === "user" || m.role === "assistant" || m.role === "tool"
                  ? m.role
                  : "system",
              content: m.content,
              toolName: m.toolName,
            })),
          };
        }
      }
    }

    const snap = this.getWorkbench(teamName, liveCtx);
    if (!snap) return null;
    const member = snap.team.members.find((m) => m.agentId === agentId || m.name === agentId);
    if (!member) return null;

    // Restore full persisted subagent conversation from disk `session.jsonl` after process restart
    if (liveCtx?.parentSessionDir) {
      const subDirCandidates = [member.sessionId, member.agentId].filter(
        (x): x is string => Boolean(x && x.trim()),
      );
      for (const dirName of subDirCandidates) {
        const jsonlPath = path.join(liveCtx.parentSessionDir, "subagents", dirName, "session.jsonl");
        if (!fs.existsSync(jsonlPath)) continue;
        const rawEntries = readJsonlSafe<{
          type?: string;
          role?: string;
          content?: unknown;
          toolName?: string;
          timestamp?: number | string;
          message?: { role?: string; content?: unknown; toolName?: string; timestamp?: number | string };
        }>(jsonlPath);
        const restoredMsgs = rawEntries
          .filter((e) => {
            const msg = e.message && typeof e.message === "object" ? e.message : e;
            return e.type === "message" || msg.role === "user" || msg.role === "assistant" || msg.role === "tool";
          })
          .map((e) => {
            const msg = e.message && typeof e.message === "object" ? e.message : e;
            const role: "user" | "assistant" | "tool" | "system" =
              msg.role === "user" || msg.role === "assistant" || msg.role === "tool" ? msg.role : "system";
            const content = typeof msg.content === "string" ? msg.content : "";
            const rawTs = e.timestamp ?? msg.timestamp;
            return {
              role,
              content,
              toolName: msg.toolName,
              timestamp: typeof rawTs === "number" ? new Date(rawTs).toISOString() : typeof rawTs === "string" ? rawTs : undefined,
            };
          })
          .filter((m) => m.content.trim().length > 0);
        if (restoredMsgs.length > 0) {
          return { teamName: snap.team.name, agentId: member.agentId, source: snap.source, canFollowUp: false, status: member.status, activity: member.activity, branchName: member.branchName, lastOutput: member.lastStep, trace: member.lastStep ? [member.lastStep] : [], messages: restoredMsgs };
        }
      }
    }

    const relatedMsgs = snap.messages.filter((m) => m.from === member.agentId || m.from === member.name || m.to === member.agentId || m.to === member.name || m.to === "*");
    return {
      teamName: snap.team.name, agentId: member.agentId, source: snap.source, canFollowUp: false,
      status: member.status, activity: member.activity, branchName: member.branchName, lastOutput: member.lastStep,
      trace: member.lastStep ? [member.lastStep] : [],
      messages: relatedMsgs.map((m) => ({ role: m.from === "coordinator" ? "user" : "assistant", content: `[${m.from} → ${m.to}] ${m.text}`, timestamp: m.timestamp })),
    };
  }

  private toSummary(snap: TeamWorkbenchSnapshot): TeamSummaryItem {
    return { name: snap.team.name, title: snap.team.title, source: snap.source, memberCount: snap.stats.totalMembers, activeCount: snap.stats.activeMembers, completedTasks: snap.stats.completedTasks, totalTasks: snap.stats.totalTasks, isRunning: snap.stats.isRunning, createdAt: snap.team.createdAt, updatedAt: snap.generatedAt };
  }

  private readArchivedDanCoderTeam(teamName: string): TeamWorkbenchSnapshot | null {
    const safe = sanitizeTeamName(teamName);
    const archivePath = path.join(this.dancoderTeamsDir, safe, "archive.json");
    const snap = readJsonSafe<TeamWorkbenchSnapshot>(archivePath);
    if (!snap?.team) return null;
    const members = snap.team.members.map((m) =>
      m.status === "running" || m.activity === "active"
        ? { ...m, status: "idle" as const, activity: "stopped" as const, canFollowUp: false }
        : { ...m, canFollowUp: false },
    );
    return {
      ...snap,
      source: "archive",
      team: { ...snap.team, members },
      stats: computeTeamStats(members, snap.tasks ?? []),
    };
  }

  private readArchivedDanCoderTeams(): TeamWorkbenchSnapshot[] {
    if (!fs.existsSync(this.dancoderTeamsDir)) return [];
    const out: TeamWorkbenchSnapshot[] = [];
    for (const entry of fs.readdirSync(this.dancoderTeamsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const snap = this.readArchivedDanCoderTeam(entry.name);
      if (snap) out.push(snap);
    }
    return out;
  }
}

export const defaultTeamWorkbenchService = new TeamWorkbenchService();
