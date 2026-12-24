import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import type {
  ChatMessage,
  DanCoderConfig,
  LLMProvider,
  ProviderProfile,
  SandboxBackend,
  ToolDefinition,
} from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import { resolveExecutionProfile } from "../core/executionProfile.js";
import type { ReActLoop } from "../core/reactLoop.js";
import type { SessionStore } from "../core/sessionStore.js";
import type { FileStateTracker } from "../tools/fileStateTracker.js";
import type { HookEngine } from "../tools/hookEngine.js";
import type { PermissionGate } from "../tools/permissionGate.js";
import { listAllAgentRoles } from "./agentRoleStore.js";
import { SubagentQueue } from "./subagentQueue.js";
import { revivePersistedSubagent, switchSubagentModel } from "./subagentLifecycle.js";
import { TeamCollaborationHub } from "./teamCollaboration.js";
import { TeamAutonomousCoordinator } from "./teamAutonomousCoordinator.js";
import type { SkillLoader } from "./skillLoader.js";
import {
  buildSubagentDetail,
  buildSubagentSummaryList,
  extractFallbackAssistantText,
  formatSubagentTextSummary,
  loadPersistedSubagentSummaries,
  persistSubagentIndex,
  type SubagentDetailView,
  type SubagentSummaryItem,
} from "./subagentPersistence.js";
import {
  cleanupAllSubagentWorktrees,
  cleanupSafeSubagentWorktrees,
  discardSubagentWorktree,
  getSubagentWorktreeDiff,
  markSubagentBranchMerged,
  mergeSubagentWorktree,
  pruneStaleOrphanWorktrees,
  type SubagentWorktreeDiff,
  type SubagentWorktreeMergeResult,
} from "./subagentWorktree.js";
import { buildSubagentToolSuite } from "./subagentTools.js";

export type { SubagentWorktreeDiff, SubagentWorktreeMergeResult, SubagentSummaryItem, SubagentDetailView };

export interface SubagentDependencies {
  config: DanCoderConfig;
  getProvider: () => LLMProvider;
  resolveProvider?: (profile: ProviderProfile) => LLMProvider;
  getSandbox: () => SandboxBackend;
  hookEngine: HookEngine;
  parentPermissionGate: PermissionGate;
  parentEventBus: AgentEventBus;
  getParentSessionDir: () => string;
  getParentMessages?: () => ChatMessage[];
  getReadOnlyLspTools?: () => ToolDefinition<any>[];
  fileStateTracker?: FileStateTracker;
  skillLoader?: SkillLoader;
  /** Returns true when Agent Team collaboration mode is explicitly enabled. */
  isTeamModeEnabled?: () => boolean;
  /** Optional callback invoked once when a background subagent reaches a terminal state (done/error/aborted). */
  onBackgroundComplete?: (
    notificationXml: string,
    info: { agentId: string; role: string; status: SubagentRecord["status"]; parentSessionId?: string },
  ) => void;
}

export interface SubagentRecord {
  id: string;
  role: string;
  task: string;
  readOnly: boolean;
  status: "running" | "done" | "error" | "aborted";
  parentSessionDir?: string;
  worktreePath?: string;
  branchName?: string;
  worktreeMerged?: boolean;
  dependsOn?: string[];
  startedAt: number;
  lastTraceAt?: number;
  finishedAt?: number;
  tokens: number;
  trace: string[];
  lastOutput: string;
  childConfig: DanCoderConfig;
  session: SessionStore;
  loop: ReActLoop;
  abortController: AbortController;
  activePromise: Promise<string> | null;
  notified?: boolean;
}

/**
 * Facade for subagent_runner + subagent_async_mailbox + subagent_git_worktree.
 * Delegates worktree git ops, index persistence/views, and tool builders to deep modules.
 */
export class SubagentRunner {
  private agents = new Map<string, SubagentRecord>();
  private runningCount = () => [...this.agents.values()].filter((a) => a.status === "running").length;
  private limit = () =>
    resolveExecutionProfile(this.deps.config, { teamMode: Boolean(this.deps.isTeamModeEnabled?.()) })
      .subagentConcurrencyLimit;
  private queue = new SubagentQueue(() => this.runningCount() < this.limit());
  private readonly turn = new AsyncLocalStorage<SubagentRecord>();
  private readonly pendingFollowUps = new Set<string>();
  readonly teamHub = new TeamCollaborationHub();
  readonly autonomousCoordinator: TeamAutonomousCoordinator;

  constructor(private readonly deps: SubagentDependencies) {
    this.teamHub.setSessionDirProvider(deps.getParentSessionDir);
    this.autonomousCoordinator = new TeamAutonomousCoordinator({
      teamHub: this.teamHub,
      isTeamModeEnabled: () => (this.deps.isTeamModeEnabled ? this.deps.isTeamModeEnabled() : true),
      listActiveSummaries: () => [...this.agents.values()].map((a) => ({ id: a.id, role: a.role, status: a.status })),
      canWakeAgent: (id) => {
        const r = this.agents.get(id);
        return Boolean(r && !r.activePromise && r.status !== "running");
      },
      wakeAgent: (id, prompt) => this.sendFollowUp(id, prompt, { background: true }),
      spawnTeammate: async ({ name, role, task }) => {
        const t = this.createTools().find((x) => x.name === "delegate_subagent");
        if (!t) return;
        const teamName = `session-${path.basename(this.deps.getParentSessionDir()) || "current"}`;
        const matched = listAllAgentRoles(this.deps.config.workspaceRoot).find(
          (r) => r.id.toLowerCase() === role.toLowerCase() || r.name.toLowerCase() === role.toLowerCase(),
        );
        const isReadOnly = role.toLowerCase() === "explore" || Boolean(matched?.readOnly);
        const useWorktree = !isReadOnly && this.teamHub.isTeamIsolatedCopy(teamName);
        await t.execute(
          { name, role, task, background: true, read_only: isReadOnly, use_worktree: useWorktree },
          {
            workspaceRoot: this.deps.config.workspaceRoot,
            sessionId: "team-auto",
            abortSignal: new AbortController().signal,
            sandbox: undefined as never,
          },
        );
      },
    });
  }

  cleanupWorktrees(): string {
    return cleanupAllSubagentWorktrees(this.agents, this.deps.config.workspaceRoot, () => this.persistIndex());
  }

  getWorktreeDiff(id: string): SubagentWorktreeDiff {
    return getSubagentWorktreeDiff({
      id,
      workspaceRoot: this.deps.config.workspaceRoot,
      agents: this.agents,
      loadPersistedSummaries: () => this.loadPersistedSummaries(),
    });
  }

  mergeWorktree(id: string, options?: { cleanup?: boolean }): SubagentWorktreeMergeResult {
    return mergeSubagentWorktree({
      id,
      workspaceRoot: this.deps.config.workspaceRoot,
      agents: this.agents,
      loadPersistedSummaries: () => this.loadPersistedSummaries(),
      persistIndex: (dir?: string) => this.persistIndex(dir),
      options,
    });
  }

  discardWorktree(id: string): { ok: boolean; message?: string; error?: string } {
    return discardSubagentWorktree({
      id,
      workspaceRoot: this.deps.config.workspaceRoot,
      agents: this.agents,
      loadPersistedSummaries: () => this.loadPersistedSummaries(),
      persistIndex: (dir?: string) => this.persistIndex(dir),
    });
  }

  cleanupSafeWorktrees(): number {
    const cleaned = cleanupSafeSubagentWorktrees(this.agents, this.deps.config.workspaceRoot, () => this.persistIndex());
    const activePaths = new Set<string>();
    for (const rec of this.agents.values()) {
      if (rec.worktreePath) activePaths.add(rec.worktreePath);
    }
    return cleaned + pruneStaleOrphanWorktrees(this.deps.config.workspaceRoot, { activePaths });
  }

  markBranchMerged(branchName: string, cleanup = true): { marked: number; cleaned: number } {
    return markSubagentBranchMerged(
      this.agents,
      this.deps.config.workspaceRoot,
      branchName,
      (dir?: string) => this.persistIndex(dir),
      cleanup,
    );
  }

  private isNested(source?: string): boolean {
    return (
      this.turn.getStore()?.status === "running" ||
      [...this.agents.values()].some((r) => r.status === "running" && r.session.sessionId === source)
    );
  }

  switchModel(agentId: string, model: string): { ok: boolean; liveUpdated: boolean } {
    this.teamHub.setMemberModel(agentId, model);
    const rec = this.agents.get(agentId);
    const liveUpdated = rec ? switchSubagentModel(rec, model) : false;
    return { ok: true, liveUpdated };
  }

  canRevivePersisted(agentId: string): boolean {
    if (this.agents.has(agentId)) return true;
    const p = this.loadPersistedSummaries().find((s) => s.id === agentId);
    return Boolean(
      p?.sessionId &&
        fs.existsSync(path.join(this.deps.getParentSessionDir(), "subagents", p.sessionId, "session.jsonl")),
    );
  }

  async sendFollowUp(
    agentId: string,
    message: string,
    options?: { background?: boolean; abortSignal?: AbortSignal; source?: string },
  ): Promise<{ ok: boolean; output: string; isError?: boolean }> {
    let rec = this.agents.get(agentId);
    if (!rec) {
      const persisted = this.loadPersistedSummaries().find((s) => s.id === agentId);
      if (persisted) {
        const revived = revivePersistedSubagent({
          deps: this.deps,
          teamHub: this.teamHub,
          persisted,
          siblings: this.listSummaries(),
          onTraceEvent: (id, tok) => {
            const r = this.agents.get(id);
            if (r) r.tokens = Math.max(r.tokens, tok);
          },
        });
        if (revived) {
          this.agents.set(agentId, revived);
          rec = revived;
        }
      }
      if (!rec) return { ok: false, isError: true, output: `Subagent "${agentId}" not found.` };
    }
    const ready = () => !rec.activePromise && rec.status !== "running";
    if (this.pendingFollowUps.has(agentId) || (options?.background && !ready())) {
      return { ok: false, isError: true, output: "该子代理仍在运行或已有追问，请等待当前回合完成后再追问。" };
    }
    this.pendingFollowUps.add(agentId);
    try {
      const source = options?.source ?? path.basename(this.deps.getParentSessionDir());
      const result = await this.queue.run(options?.abortSignal, () => this.startFollowUp(rec, message, options), {
        source,
        nested: this.isNested(source),
        ready,
      });
      return { ...result, ok: !result.isError };
    } finally {
      this.pendingFollowUps.delete(agentId);
    }
  }

  private async startFollowUp(
    rec: SubagentRecord,
    message: string,
    options?: { background?: boolean; abortSignal?: AbortSignal },
  ) {
    const agentId = rec.id;
    rec.status = "running";
    const ac = new AbortController();
    rec.abortController = ac;
    const onAbort = () => ac.abort();
    options?.abortSignal?.addEventListener("abort", onAbort, { once: true });

    let followUpIsError = false;
    const followUpPromise = this.turn.run(rec, () =>
      Promise.resolve().then(async () => {
        try {
          const res = await rec.loop.runTurn(rec.session, message, ac.signal, undefined, {
            disableExitVerificationGates: Boolean(rec.worktreePath),
          });
          rec.tokens = Math.max(rec.tokens, res.usage.totalTokens);
          rec.finishedAt = Date.now();
          rec.status = res.aborted ? "aborted" : "done";
          const text = res.finalText.trim() || extractFallbackAssistantText(rec.session);
          rec.lastOutput = `[Subagent Follow-up · ${rec.role} (#${rec.id}) | tokens: ${rec.tokens}]\n\n${text || "(empty output)"}`;
          return rec.lastOutput;
        } catch (err) {
          followUpIsError = true;
          rec.status = "error";
          rec.finishedAt = Date.now();
          rec.lastOutput = `Subagent follow-up failed: ${(err as Error).message}`;
          return rec.lastOutput;
        } finally {
          rec.activePromise = null;
          queueMicrotask(() => this.queue.drain());
          options?.abortSignal?.removeEventListener("abort", onAbort);
          this.persistIndex(rec.parentSessionDir);
          const terminalStatus = rec.status === "running" ? "done" : rec.status;
          const terminalOutput = rec.lastOutput;
          const parentSessionId = rec.parentSessionDir ? path.basename(rec.parentSessionDir) || undefined : undefined;
          try {
            await Promise.race([
              this.autonomousCoordinator.onTurnFinished({
                agentId,
                role: rec.role,
                status: terminalStatus,
                lastOutput: terminalOutput,
              }),
              new Promise<void>((resolve) => setTimeout(resolve, 50)),
            ]);
          } catch {
            // autonomous coordinator errors must not break follow-up completion
          }
          if (options?.background && this.deps.onBackgroundComplete) {
            const preview = (terminalOutput || "(no output)").trim().slice(0, 1200);
            const xml = [
              "<task-notification>",
              `  <task-id>${agentId}</task-id>`,
              `  <role>${rec.role}</role>`,
              `  <status>${terminalStatus}</status>`,
              `  <tokens>${rec.tokens}</tokens>`,
              `  <summary>${preview}</summary>`,
              "</task-notification>",
            ].join("\n");
            try {
              this.deps.onBackgroundComplete(xml, {
                agentId,
                role: rec.role,
                status: terminalStatus,
                parentSessionId,
              });
            } catch {
              // notification callback must not fail subagent cleanup
            }
          }
        }
      }),
    );
    rec.activePromise = followUpPromise;

    if (options?.background) {
      return { ok: true, output: `已向子代理 #${agentId} 发送追问，正在后台继续执行。` };
    }
    const output = await followUpPromise;
    return { ok: !followUpIsError, output, isError: followUpIsError };
  }

  abortAll(): void {
    this.queue.cancelAll();
    const dirtyDirs = new Set<string>();
    for (const rec of this.agents.values()) {
      if (rec.status === "running") {
        rec.status = "aborted";
        rec.finishedAt = Date.now();
        rec.abortController.abort();
        dirtyDirs.add(rec.parentSessionDir || this.deps.getParentSessionDir());
      }
    }
    for (const dir of dirtyDirs) this.persistIndex(dir);
    this.cleanupSafeWorktrees();
  }

  hasRunningSubagents(): boolean {
    if (this.autonomousCoordinator.hasPendingActivity()) return true;
    for (const rec of this.agents.values()) {
      if (rec.status === "running") return true;
    }
    return false;
  }

  private persistIndex(targetSessionDir?: string): void {
    const dir = targetSessionDir || this.deps.getParentSessionDir();
    persistSubagentIndex(dir, buildSubagentSummaryList(dir, this.agents));
  }

  private loadPersistedSummaries(): SubagentSummaryItem[] {
    return loadPersistedSubagentSummaries(this.deps.getParentSessionDir());
  }

  listSummaries(): SubagentSummaryItem[] {
    return buildSubagentSummaryList(this.deps.getParentSessionDir(), this.agents);
  }

  getDetail(id: string): SubagentDetailView | null {
    return buildSubagentDetail(this.agents, id, this.deps.getParentSessionDir());
  }

  getSummary(arg = ""): string {
    return formatSubagentTextSummary(this.agents, arg, () => this.cleanupWorktrees());
  }

  createTool(): ToolDefinition<any> {
    return this.createTools()[0];
  }

  createTools(): ToolDefinition<any>[] {
    return buildSubagentToolSuite({
      runner: this,
      deps: this.deps,
      agents: this.agents,
      queue: this.queue,
      turn: this.turn,
      teamHub: this.teamHub,
      autonomousCoordinator: this.autonomousCoordinator,
      isNested: (source) => this.isNested(source),
      persistIndex: (dir?: string) => this.persistIndex(dir),
      listSummaries: () => this.listSummaries(),
      loadPersistedSummaries: () => this.loadPersistedSummaries(),
      getSummary: (arg) => this.getSummary(arg),
      sendFollowUp: (agentId, message, options) => this.sendFollowUp(agentId, message, options),
    });
  }
}
