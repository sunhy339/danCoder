import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SubagentQueue } from "./subagentQueue.js";
import { execFileSync } from "node:child_process";
import { z } from "zod";
import type {
  ChatMessage,
  DanCoderConfig,
  LLMProvider,
  ProviderProfile,
  ReasoningEffort,
  SandboxBackend,
  ToolDefinition,
} from "../contracts/types.js";
import { AgentEventBus } from "../core/eventBus.js";
import { ContextManager } from "../core/contextManager.js";
import { ReActLoop } from "../core/reactLoop.js";
import { runLightweightVerifySensor } from "../core/verificationGates.js";
import { SessionStore } from "../core/sessionStore.js";
import { createBuiltinTools } from "../tools/builtinTools.js";
import { FileStateTracker } from "../tools/fileStateTracker.js";
import { listAllAgentRoles } from "./agentRoleStore.js";
import type { HookEngine } from "../tools/hookEngine.js";
import { PermissionGate } from "../tools/permissionGate.js";
import { ToolPipeline } from "../tools/toolPipeline.js";
import { initWorkspaceGitRepo } from "../workflow/integrationWorktree.js";
import { TeamCollaborationHub } from "./teamCollaboration.js";
import { buildTeammatePromptAddendum, TeamAutonomousCoordinator } from "./teamAutonomousCoordinator.js";
import { buildForkedContextSummary, createSubagentSkillTool, createSubagentWorktreeTool, formatAvailableModelCatalog, isSubagentWorktreeCleanAndMerged, resolveSubagentModelSpec, revivePersistedSubagent, switchSubagentModel } from "./subagentLifecycle.js";
import { HeadlessBrowserSession } from "./headlessBrowserSession.js";
import type { SkillLoader } from "./skillLoader.js";
import { createWebSmokeTool } from "./webSmokeVerifier.js";
import { recordUsageEntry } from "../core/usageLedger.js";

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
    info: { agentId: string; role: string; status: SubagentRecord["status"] },
  ) => void;
}

export interface SubagentRecord {
  id: string;
  role: string;
  task: string;
  readOnly: boolean;
  status: "running" | "done" | "error" | "aborted";
  worktreePath?: string;
  branchName?: string;
  worktreeMerged?: boolean;
  startedAt: number;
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

export interface SubagentWorktreeDiff {
  available: boolean;
  merged?: boolean;
  branchName?: string;
  worktreePath?: string;
  changedFiles: Array<{ path: string; status: string }>;
  diff: string;
  hasChanges: boolean;
  error?: string;
}

export interface SubagentWorktreeMergeResult {
  ok: boolean;
  commitHash?: string;
  mergedFiles?: string[];
  conflicts?: string[];
  cleaned?: boolean;
  message?: string;
  error?: string;
}

function extractFallbackAssistantText(session: SessionStore): string {
  const msgs = session.getActiveViewMessages();
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m?.role === "assistant" && typeof m.content === "string" && m.content.trim()) {
      return m.content.trim();
    }
  }
  return "";
}

type WaitOutcome = "settled" | "aborted" | "timeout";
async function waitWithAbort(promise: Promise<unknown>, signal?: AbortSignal, timeoutMs = 180_000): Promise<WaitOutcome> {
  if (signal?.aborted) return "aborted";
  return new Promise<WaitOutcome>(resolve => {
    const finish = (result: WaitOutcome) => { clearTimeout(timer); signal?.removeEventListener("abort", abort); resolve(result); };
    const abort = () => finish("aborted");
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    const settled = () => finish("settled");
    void promise.then(settled, settled);
  });
}

function runGitSync(args: string[], cwd: string): { ok: boolean; out: string } {
  try {
    const out = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    return { ok: true, out: out.trim() };
  } catch (err) {
    const stderr = (err as { stderr?: string }).stderr ?? (err as Error).message;
    return { ok: false, out: String(stderr).trim() };
  }
}

/**
 * Nodes: subagent_runner + subagent_async_mailbox + subagent_git_worktree
 * Supports synchronous & background async subagents, multi-turn mailbox follow-ups,
 * live human-readable trace inspection (/subagents), and optional git worktree isolation.
 */
export class SubagentRunner {
  private agents = new Map<string, SubagentRecord>();
  private runningCount = () => [...this.agents.values()].filter(a => a.status === "running").length;
  private limit = () => Math.max(1, Math.min(16, this.deps.config.maxConcurrentSubagents ?? 4));
  private queue = new SubagentQueue(() => this.runningCount() < this.limit());
  readonly teamHub = new TeamCollaborationHub();
  readonly autonomousCoordinator: TeamAutonomousCoordinator;
  constructor(private readonly deps: SubagentDependencies) {
    this.teamHub.setSessionDirProvider(deps.getParentSessionDir); this.autonomousCoordinator = new TeamAutonomousCoordinator({
      teamHub: this.teamHub, isTeamModeEnabled: () => (this.deps.isTeamModeEnabled ? this.deps.isTeamModeEnabled() : true),
      listActiveSummaries: () => [...this.agents.values()].map((a) => ({ id: a.id, role: a.role, status: a.status })),
      canWakeAgent: (id) => { const r = this.agents.get(id); return Boolean(r && !r.activePromise && r.status !== "running"); }, wakeAgent: (id, prompt) => this.sendFollowUp(id, prompt, { background: true }),
      spawnTeammate: async ({ name, role, task }) => { const t = this.createTools().find((x) => x.name === "delegate_subagent"); if (!t) return; const teamName = `session-${path.basename(this.deps.getParentSessionDir()) || "current"}`; const matched = listAllAgentRoles(this.deps.config.workspaceRoot).find((r) => r.id.toLowerCase() === role.toLowerCase() || r.name.toLowerCase() === role.toLowerCase()); const isReadOnly = role.toLowerCase() === "explore" || Boolean(matched?.readOnly); const useWorktree = !isReadOnly && this.teamHub.isTeamIsolatedCopy(teamName); await t.execute({ name, role, task, background: true, read_only: isReadOnly, use_worktree: useWorktree }, { workspaceRoot: this.deps.config.workspaceRoot, sessionId: "team-auto", abortSignal: new AbortController().signal, sandbox: undefined as never }); }, }); }

  private createWorktree(agentId: string): { worktreePath: string; branchName: string } | { error: string } {
    const root = this.deps.config.workspaceRoot;
    if (!runGitSync(["rev-parse", "HEAD"], root).ok) {
      const init = initWorkspaceGitRepo(root);
      if (!init.ok) return { error: init.error || "Current workspace is not a Git repository; cannot create git worktree." };
    }
    // Store worktrees outside the repository under ~/.dancoder/worktrees/<repoHash>/ to never pollute main git status
    const repoHash = crypto.createHash("sha1").update(path.resolve(root).toLowerCase()).digest("hex").slice(0, 10);
    const worktreesDir = path.join(os.homedir(), ".dancoder", "worktrees", repoHash);
    fs.mkdirSync(worktreesDir, { recursive: true });
    const worktreePath = path.join(worktreesDir, agentId);
    const branchName = `dancoder-sub-${agentId}`;

    const res = runGitSync(["worktree", "add", "-b", branchName, worktreePath], root);
    if (!res.ok) {
      return { error: `git worktree add failed: ${res.out}` };
    }
    return { worktreePath, branchName };
  }

  private safeRemoveWorktree(worktreePath: string, root: string): boolean {
    const rmRes = runGitSync(["worktree", "remove", "--force", worktreePath], root);
    if (!rmRes.ok && fs.existsSync(worktreePath)) {
      try {
        fs.rmSync(worktreePath, { recursive: true, force: true });
      } catch {
        // best-effort fallback on Windows file locks
      }
    }
    runGitSync(["worktree", "prune"], root);
    return !fs.existsSync(worktreePath);
  }

  cleanupWorktrees(): string {
    const removed: string[] = [];
    for (const rec of this.agents.values()) {
      if (rec.worktreePath && fs.existsSync(rec.worktreePath)) {
        const cleaned = this.safeRemoveWorktree(rec.worktreePath, this.deps.config.workspaceRoot);
        if (rec.branchName) {
          runGitSync(["branch", "-D", rec.branchName], this.deps.config.workspaceRoot);
        }
        if (cleaned) {
          removed.push(`${rec.id} (${rec.branchName ?? rec.worktreePath})`);
          rec.worktreePath = undefined;
        }
      }
    }
    if (removed.length > 0) this.persistIndex();
    return removed.length > 0
      ? `Cleaned up ${removed.length} subagent worktree(s): ${removed.join(", ")}`
      : "No active subagent git worktrees to clean up.";
  }

  private resolveWorktreeTarget(id: string): { rec?: SubagentRecord; worktreePath?: string; branchName?: string; merged?: boolean } {
    const rec = this.agents.get(id);
    if (rec) return { rec, worktreePath: rec.worktreePath, branchName: rec.branchName, merged: rec.worktreeMerged };
    const persisted = this.loadPersistedSummaries().find((s) => s.id === id);
    if (persisted?.branchName) {
      const repoHash = crypto.createHash("sha1").update(path.resolve(this.deps.config.workspaceRoot).toLowerCase()).digest("hex").slice(0, 10);
      const primary = path.join(os.homedir(), ".dancoder", "worktrees", repoHash, id);
      const legacy = path.join(this.deps.config.workspaceRoot, ".dancoder", "worktrees", id);
      const hit = fs.existsSync(primary) ? primary : fs.existsSync(legacy) ? legacy : undefined;
      return { worktreePath: hit, branchName: persisted.branchName };
    }
    return {};
  }

  getWorktreeDiff(id: string): SubagentWorktreeDiff {
    const target = this.resolveWorktreeTarget(id);
    const { worktreePath, branchName, merged } = target;
    if (!worktreePath || !fs.existsSync(worktreePath)) {
      return {
        available: false,
        merged,
        branchName,
        changedFiles: [],
        diff: "",
        hasChanges: false,
        error: merged
          ? "该子代理 Worktree 已合入主分支并清理。"
          : "该子代理没有活跃的 Git Worktree。",
      };
    }

    const root = this.deps.config.workspaceRoot;
    const fileMap = new Map<string, string>();
    const diffChunks: string[] = [];

    if (branchName) {
      const committedNames = runGitSync(["diff", "--name-status", `HEAD...${branchName}`], root);
      if (committedNames.ok && committedNames.out) {
        for (const line of committedNames.out.split(/\r?\n/)) {
          const m = line.match(/^([A-Z?]+)\t(.+)$/);
          if (m) fileMap.set(m[2]!.trim(), m[1]!.trim());
        }
      }
      const committedDiff = runGitSync(["diff", `HEAD...${branchName}`], root);
      if (committedDiff.ok && committedDiff.out) {
        diffChunks.push(committedDiff.out);
      }
    }

    const wtStatus = runGitSync(["status", "--porcelain"], worktreePath);
    const untrackedFiles: string[] = [];
    if (wtStatus.ok && wtStatus.out) {
      for (const line of wtStatus.out.split(/\r?\n/)) {
        if (line.length < 4) continue;
        const code = line.slice(0, 2).trim() || "M";
        const filePath = line.slice(3).trim().replace(/^"(.*)"$/, "$1");
        if (!filePath) continue;
        fileMap.set(filePath, code === "??" ? "A" : code);
        if (code === "??") untrackedFiles.push(filePath);
      }
    }

    const unstagedDiff = runGitSync(["diff", "HEAD"], worktreePath);
    if (unstagedDiff.ok && unstagedDiff.out) {
      diffChunks.push(unstagedDiff.out);
    }

    for (const relFile of untrackedFiles.slice(0, 20)) {
      const absFile = path.join(worktreePath, relFile);
      try {
        const stat = fs.statSync(absFile);
        if (!stat.isFile() || stat.size > 64 * 1024) continue;
        const raw = fs.readFileSync(absFile);
        if (raw.includes(0)) continue; // skip binary
        const text = raw.toString("utf8").slice(0, 4000);
        const addedLines = text
          .split(/\r?\n/)
          .map((l) => `+${l}`)
          .join("\n");
        diffChunks.push(`diff --git a/${relFile} b/${relFile}\nnew file\n--- /dev/null\n+++ b/${relFile}\n@@ -0,0 +1 @@\n${addedLines}`);
      } catch {
        // ignore unreadable untracked files
      }
    }

    const changedFiles = [...fileMap.entries()].map(([p, status]) => ({ path: p, status }));
    const combinedDiff = diffChunks.join("\n\n");
    const cappedDiff =
      combinedDiff.length > 64_000
        ? `${combinedDiff.slice(0, 64_000)}\n\n... (diff truncated at 64KB)`
        : combinedDiff;

    return {
      available: true,
      merged,
      branchName,
      worktreePath,
      changedFiles,
      diff: cappedDiff,
      hasChanges: changedFiles.length > 0 || cappedDiff.trim().length > 0,
    };
  }

  mergeWorktree(id: string, options?: { cleanup?: boolean }): SubagentWorktreeMergeResult {
    const target = this.resolveWorktreeTarget(id);
    const { rec, worktreePath, branchName } = target;
    if (rec?.status === "running") {
      return { ok: false, error: "子代理仍在运行中，请等待其完成后再合流。" };
    }
    if (!worktreePath || !branchName || !fs.existsSync(worktreePath)) {
      return { ok: false, error: "未找到可合流的活跃 Git Worktree。" };
    }

    const root = this.deps.config.workspaceRoot;
    const shouldCleanup = options?.cleanup !== false;

    // 1. Auto-commit any uncommitted/untracked changes inside the isolated worktree branch
    const wtStatus = runGitSync(["status", "--porcelain"], worktreePath);
    if (wtStatus.ok && wtStatus.out.trim().length > 0) {
      const addRes = runGitSync(["add", "-A"], worktreePath);
      if (!addRes.ok) {
        return { ok: false, error: `Worktree git add 失败: ${addRes.out}` };
      }
      const commitRes = runGitSync(
        [
          "-c",
          "user.name=DanCoder",
          "-c",
          "user.email=dancoder@local",
          "commit",
          "-m",
          `subagent(${id}): apply isolated worktree changes`,
        ],
        worktreePath,
      );
      if (!commitRes.ok && !/nothing to commit/i.test(commitRes.out)) {
        return { ok: false, error: `Worktree 自动提交失败: ${commitRes.out}` };
      }
    }

    // 2. Check if the subagent branch has any commits ahead of main HEAD
    const aheadRes = runGitSync(["rev-list", "--count", `HEAD..${branchName}`], root);
    const aheadCount = aheadRes.ok ? Number.parseInt(aheadRes.out.trim(), 10) || 0 : 0;
    if (aheadCount === 0) {
      let cleaned = false;
      if (shouldCleanup) {
        cleaned = this.safeRemoveWorktree(worktreePath, root);
        runGitSync(["branch", "-D", branchName], root);
        if (rec) {
          if (cleaned) rec.worktreePath = undefined;
          rec.worktreeMerged = true;
          this.persistIndex();
        }
      }
      return {
        ok: true,
        mergedFiles: [],
        cleaned,
        message: "子代理分支无新增文件改动，无需合并。",
      };
    }

    // 3. Collect file list & perform safe --no-ff merge into current workspace branch
    const filesRes = runGitSync(["diff", "--name-only", `HEAD...${branchName}`], root);
    const mergedFiles = filesRes.ok
      ? filesRes.out
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    const mergeRes = runGitSync(
      [
        "-c",
        "user.name=DanCoder",
        "-c",
        "user.email=dancoder@local",
        "merge",
        "--no-ff",
        "--no-edit",
        branchName,
      ],
      root,
    );

    if (!mergeRes.ok) {
      const conflictSet = new Set<string>();
      const unmerged = runGitSync(["diff", "--name-only", "--diff-filter=U"], root);
      if (unmerged.ok && unmerged.out) {
        for (const f of unmerged.out.split(/\r?\n/)) {
          if (f.trim()) conflictSet.add(f.trim());
        }
      }
      for (const line of mergeRes.out.split(/\r?\n/)) {
        const m = line.match(/CONFLICT\s*\([^)]+\):\s*Merge conflict in\s+(.+)$/i);
        if (m?.[1]) conflictSet.add(m[1].trim());
      }
      const conflicts = [...conflictSet];
      // Abort merge so main workspace is never left in a half-merged state
      runGitSync(["merge", "--abort"], root);
      return {
        ok: false,
        conflicts,
        error:
          conflicts.length > 0
            ? `合流存在冲突（已安全回滚，主工作区未受损），冲突文件：${conflicts.join(", ")}`
            : `合流失败（主工作区未受损）：${mergeRes.out}`,
      };
    }

    const headRes = runGitSync(["rev-parse", "--short", "HEAD"], root);
    const commitHash = headRes.ok ? headRes.out.trim() : undefined;

    let cleaned = false;
    if (shouldCleanup) {
      cleaned = this.safeRemoveWorktree(worktreePath, root);
      runGitSync(["branch", "-d", branchName], root);
      if (rec) {
        if (cleaned) rec.worktreePath = undefined;
        rec.worktreeMerged = true;
        this.persistIndex();
      }
    } else if (rec) {
      rec.worktreeMerged = true;
      this.persistIndex();
    }

    return {
      ok: true,
      commitHash,
      mergedFiles,
      cleaned,
      message: `已将 ${branchName}（${mergedFiles.length} 个文件）合入当前分支${commitHash ? ` (${commitHash})` : ""}。`,
    };
  }

  discardWorktree(id: string): { ok: boolean; message?: string; error?: string } {
    const target = this.resolveWorktreeTarget(id);
    const { rec, worktreePath, branchName } = target;
    if (rec?.status === "running") {
      return { ok: false, error: "子代理仍在运行中，无法丢弃 Worktree。" };
    }
    if (!worktreePath || !fs.existsSync(worktreePath)) {
      return { ok: false, error: "未找到活跃的 Git Worktree。" };
    }
    const root = this.deps.config.workspaceRoot;
    const cleaned = this.safeRemoveWorktree(worktreePath, root);
    if (branchName) {
      runGitSync(["branch", "-D", branchName], root);
    }
    if (rec && cleaned) {
      rec.worktreePath = undefined;
      this.persistIndex();
    }
    return {
      ok: true,
      message: `已丢弃并清理子代理 Worktree (${branchName ?? id})。`,
    };
  }

  private readonly turn = new AsyncLocalStorage<SubagentRecord>();
  private readonly pendingFollowUps = new Set<string>();

  private isNested(source?: string): boolean {
    return this.turn.getStore()?.status === "running" || [...this.agents.values()].some(
      r => r.status === "running" && r.session.sessionId === source,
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
    return Boolean(p?.sessionId && fs.existsSync(path.join(this.deps.getParentSessionDir(), "subagents", p.sessionId, "session.jsonl")));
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
        const revived = revivePersistedSubagent({ deps: this.deps, teamHub: this.teamHub, persisted, siblings: this.listSummaries(), onTraceEvent: (id, tok) => { const r = this.agents.get(id); if (r) r.tokens = Math.max(r.tokens, tok); } });
        if (revived) { this.agents.set(agentId, revived); rec = revived; }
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
      const result = await this.queue.run(options?.abortSignal, () => this.startFollowUp(rec, message, options),
        { source, nested: this.isNested(source), ready });
      return { ...result, ok: !result.isError };
    } finally {
      this.pendingFollowUps.delete(agentId);
    }
  }

  private async startFollowUp(rec: SubagentRecord, message: string, options?: { background?: boolean; abortSignal?: AbortSignal }) {
    const agentId = rec.id;
    rec.status = "running";
    const ac = new AbortController();
    rec.abortController = ac;
    const onAbort = () => ac.abort();
    options?.abortSignal?.addEventListener("abort", onAbort, { once: true });

    let followUpIsError = false;
    const followUpPromise = this.turn.run(rec, () => Promise.resolve().then(async () => {
      try {
        const res = await rec.loop.runTurn(rec.session, message, ac.signal);
        rec.tokens += res.usage.totalTokens;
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
        this.persistIndex();
        void this.autonomousCoordinator.onTurnFinished({ agentId, role: rec.role, status: rec.status === "running" ? "done" : rec.status, lastOutput: rec.lastOutput });
      }
    }));
    rec.activePromise = followUpPromise;

    if (options?.background) {
      return { ok: true, output: `已向子代理 #${agentId} 发送追问，正在后台继续执行。` };
    }
    const output = await followUpPromise;
    return { ok: !followUpIsError, output, isError: followUpIsError };
  }

  cleanupSafeWorktrees(): number {
    let count = 0; const root = this.deps.config.workspaceRoot;
    for (const rec of this.agents.values()) {
      if (rec.status === "running" || !rec.worktreePath || !fs.existsSync(rec.worktreePath)) continue;
      if (rec.worktreeMerged || isSubagentWorktreeCleanAndMerged(rec.worktreePath, rec.branchName, root)) {
        if (this.safeRemoveWorktree(rec.worktreePath, root)) {
          if (rec.branchName) runGitSync(["branch", "-D", rec.branchName], root);
          rec.worktreePath = undefined; rec.worktreeMerged = true; count += 1;
        }
      }
    }
    if (count > 0) this.persistIndex();
    return count;
  }

  abortAll(): void {
    this.queue.cancelAll();
    for (const rec of this.agents.values()) { if (rec.status === "running") rec.abortController.abort(); }
    this.cleanupSafeWorktrees();
  }

  hasRunningSubagents(): boolean {
    for (const rec of this.agents.values()) {
      if (rec.status === "running") return true;
    }
    return false;
  }

  private getIndexPath(): string {
    return path.join(this.deps.getParentSessionDir(), "subagents", "index.json");
  }

  private persistIndex(): void {
    const idxPath = this.getIndexPath();
    const tmpPath = `${idxPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(idxPath), { recursive: true });
      fs.writeFileSync(tmpPath, JSON.stringify(this.listSummaries(), null, 2), "utf8");
      fs.renameSync(tmpPath, idxPath);
    } catch {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    }
  }

  private loadPersistedSummaries(): Array<{
    id: string;
    sessionId?: string;
    role: string;
    task: string;
    status: string;
    startedAt: number;
    finishedAt?: number;
    tokens: number;
    readOnly: boolean;
    traceCount: number;
    lastStep?: string;
    branchName?: string; worktreePath?: string; model?: string;
    worktreeMerged?: boolean;
  }> {
    try {
      const idxPath = this.getIndexPath();
      if (!fs.existsSync(idxPath)) return [];
      const parsed = JSON.parse(fs.readFileSync(idxPath, "utf8"));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  listSummaries(): Array<{
    id: string;
    sessionId?: string;
    role: string;
    task: string;
    status: string;
    startedAt: number;
    finishedAt?: number;
    tokens: number;
    readOnly: boolean;
    traceCount: number;
    lastStep?: string;
    branchName?: string; worktreePath?: string; model?: string;
    worktreeMerged?: boolean;
  }> {
    const map = new Map<string, ReturnType<SubagentRunner["listSummaries"]>[number]>();
    for (const item of this.loadPersistedSummaries()) {
      if (item && typeof item.id === "string") {
        // Any persisted "running" entry from a dead process is marked aborted (interrupted)
        map.set(item.id, item.status === "running" ? { ...item, status: "aborted" } : item);
      }
    }
    const parentDir = path.resolve(this.deps.getParentSessionDir());
    for (const r of this.agents.values()) {
      const recDir = path.resolve(path.dirname(r.session.sessionDir));
      if (!recDir.startsWith(parentDir)) continue;
      map.set(r.id, {
        id: r.id,
        sessionId: r.session.sessionId,
        role: r.role,
        task: r.task,
        status: r.status,
        startedAt: r.startedAt,
        finishedAt: r.finishedAt,
        tokens: r.tokens,
        readOnly: r.readOnly,
        traceCount: r.trace.length,
        lastStep: r.trace[r.trace.length - 1],
        branchName: r.branchName, worktreePath: r.worktreePath, model: r.childConfig.model,
        worktreeMerged: r.worktreeMerged,
      });
    }
    return [...map.values()].sort((a, b) => a.startedAt - b.startedAt);
  }

  getDetail(id: string): {
    id: string;
    role: string;
    task: string;
    status: string;
    readOnly: boolean;
    worktreePath?: string;
    branchName?: string;
    worktreeMerged?: boolean;
    canFollowUp: boolean;
    startedAt: number;
    finishedAt?: number;
    tokens: number;
    trace: string[];
    lastOutput: string;
    messages: Array<{ role: string; content: string; toolName?: string }>;
  } | null {
    const rec = this.agents.get(id.trim());
    if (!rec) return null;
    const rawMsgs = rec.session.getActiveViewMessages();
    const messages = rawMsgs
      .filter((m) => m.role === "user" || m.role === "assistant" || m.role === "tool")
      .map((m) => ({
        role: m.role,
        content: typeof m.content === "string" ? m.content : "",
        toolName: m.toolName,
      }))
      .filter((m) => m.content.trim().length > 0);
    return {
      id: rec.id,
      role: rec.role,
      task: rec.task,
      status: rec.status,
      readOnly: rec.readOnly,
      worktreePath: rec.worktreePath,
      branchName: rec.branchName,
      worktreeMerged: rec.worktreeMerged,
      canFollowUp: true,
      startedAt: rec.startedAt,
      finishedAt: rec.finishedAt,
      tokens: rec.tokens,
      trace: rec.trace.slice(-60),
      lastOutput: rec.lastOutput,
      messages: messages.slice(-40),
    };
  }

  getSummary(arg = ""): string {
    const trimmed = arg.trim();
    if (trimmed === "cleanup") {
      return this.cleanupWorktrees();
    }
    if (trimmed) {
      const rec = this.agents.get(trimmed);
      if (!rec) return `Subagent "${trimmed}" not found. Run /subagents to list all.`;
      const dur = ((rec.finishedAt ?? Date.now()) - rec.startedAt) / 1000;
      const lines = [
        `Subagent: ${rec.id} (${rec.role})`,
        `Status  : ${rec.status} | ${rec.readOnly ? "read-only" : "read-write"} | ${dur.toFixed(1)}s | tokens: ${rec.tokens}`,
        rec.worktreePath ? `Worktree: ${rec.worktreePath} (branch: ${rec.branchName})` : "",
        `Session : ${rec.session.jsonlPath}`,
        "",
        "Execution Trace:",
        ...(rec.trace.length > 0 ? rec.trace.slice(-20).map((t) => `  ${t}`) : ["  (no steps recorded yet)"]),
        "",
        "Latest Output Preview:",
        rec.lastOutput ? rec.lastOutput.slice(0, 6000) : "  (still running or empty)",
      ].filter((l) => l !== "");
      return lines.join("\n");
    }

    if (this.agents.size === 0) {
      return "No subagents spawned in this session yet.";
    }
    const rows = [...this.agents.values()].map((r) => {
      const dur = ((r.finishedAt ?? Date.now()) - r.startedAt) / 1000;
      const wt = r.branchName ? ` | wt:${r.branchName}` : "";
      return `  ${r.id}  [${r.status.padEnd(7)}] ${r.role} (${r.tokens} tok, ${dur.toFixed(1)}s, ${r.trace.length} events${wt})`;
    });
    return `Subagents (use /subagents <id> to inspect trace, /subagents cleanup to remove worktrees):\n${rows.join("\n")}`;
  }

  createTool(): ToolDefinition<any> {
    return this.createTools()[0];
  }

  createTools(): ToolDefinition<any>[] {
    const availableRoles = listAllAgentRoles(this.deps.config.workspaceRoot).filter(
      (r) => r.enabled !== false,
    );
    const roleCatalogLines = availableRoles
      .map((r) => {
        const modeTag = r.readOnly
          ? "read-only"
          : r.disallowedTools && r.disallowedTools.length > 0
            ? `no ${r.disallowedTools.join("/")}`
            : "read-write";
        return `- ${r.name} (${modeTag}): ${r.description}`;
      })
      .join("\n");
    const roleNamesList = availableRoles.map((r) => r.name).join(", ");
    const modelCatalog = formatAvailableModelCatalog(this.deps.config);

    const delegateTool: ToolDefinition<{
      name?: string; role: string; task: string; model?: string; reasoning_effort?: ReasoningEffort;
      read_only?: boolean; max_steps?: number; background?: boolean; use_worktree?: boolean; fork_context?: boolean;
    }> = {
      name: "delegate_subagent",
      description:
        `Delegate a self-contained subtask to an isolated subagent ONLY when it genuinely adds value. Direct-First rule: for single-stream coding slices, bug fixes, or targeted 1-5 file edits, do the work directly yourself to reuse the main prompt cache and avoid handoff overhead. Use delegate_subagent ONLY when: (1) 2+ independent workstreams can genuinely run in parallel, (2) broad noisy read-only exploration would bloat the main context (use Explore), or (3) independent adversarial Verification or an explicit user/team request calls for it. NEVER spawn a single subagent for a sequential coding task and immediately block waiting on check_subagent. Always pass a short readable \`name\` (e.g. 'core', 'frontend', 'tester', matching the task board owner). Pass optional \`model\` / \`reasoning_effort\` to run heterogeneous models in one session (or 'profile:model' for another provider profile). Set use_worktree=true (with read_only=false) to isolate parallel edits in a dedicated git worktree (merge via manage_subagent_worktree), and fork_context=true to pass recent codebase findings.\n\nAvailable agent roles (prefer exact role names so their specialized prompts, tool guardrails, and model overrides apply):\n${roleCatalogLines}`,
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        name: z.string().min(1).max(32).optional(), role: z.string().min(1).max(60), task: z.string().min(1),
        model: z.string().min(1).max(120).optional(), reasoning_effort: z.enum(["none", "low", "medium", "high", "xhigh", "max"]).optional(),
        read_only: z.boolean().optional(), max_steps: z.number().int().positive().max(80).optional(),
        background: z.boolean().optional(), use_worktree: z.boolean().optional(), fork_context: z.boolean().optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Short unique teammate name (e.g. 'core', 'frontend', 'tester'; letters/digits/hyphens/underscores)." },
          role: { type: "string", description: `Agent role name. Prefer a configured role (${roleNamesList}) or provide a concise custom title.` },
          task: { type: "string", description: "Self-contained task description" },
          model: { type: "string", description: `Optional model override for this subagent (configured: ${modelCatalog}; supports 'profile:model' syntax). Defaults to role/main model.` },
          reasoning_effort: { type: "string", enum: ["none", "low", "medium", "high", "xhigh", "max"], description: "Optional reasoning effort override" },
          read_only: { type: "boolean", description: "Optional override; defaults to the matched role's readOnly setting (or true for ad-hoc roles)" },
          max_steps: { type: "integer", description: "Max ReAct steps (default 20 read-only / 35 writable, max 80)" },
          background: { type: "boolean", description: "If true, returns agent_id once a slot opens and execution starts. Requests wait up to 60s when busy." },
          use_worktree: { type: "boolean", description: "If true (requires read_only=false), creates an isolated git worktree branch (merge via manage_subagent_worktree)" },
          fork_context: { type: "boolean", description: "If true, inherits a compact summary of the coordinator's inspected files & recent findings to skip redundant reads" },
        },
        required: ["role", "task"],
      },
      execute: (args, ctx) => this.queue.run(ctx.abortSignal, async () => {
        const matchedRole = listAllAgentRoles(this.deps.config.workspaceRoot).find(
          (r) =>
            r.id.toLowerCase() === args.role.trim().toLowerCase() ||
            r.name.toLowerCase() === args.role.trim().toLowerCase(),
        );
        if (matchedRole && matchedRole.enabled === false) {
          return {
            output: `Agent role "${matchedRole.name}" is currently disabled in settings.`,
            isError: true,
          };
        }
        const roleRequiresShellVerify = Boolean(matchedRole && matchedRole.readOnly === false && matchedRole.tools.some((t) => t.toLowerCase() === "run_shell") && matchedRole.disallowedTools?.some((t) => t.toLowerCase() === "write_file"));
        const readOnly = roleRequiresShellVerify ? false : (args.read_only ?? matchedRole?.readOnly ?? true);
        const maxSteps = Math.min(args.max_steps ?? (readOnly ? 20 : 35), 80);
        const rawSlug = (args.name ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24);
        let agentId = rawSlug && rawSlug !== "team-lead" && rawSlug !== "coordinator" ? rawSlug : `sub_${crypto.randomBytes(3).toString("hex")}`;
        if (rawSlug && this.agents.has(agentId)) { let n = 2; while (this.agents.has(`${agentId}-${n}`)) n++; agentId = `${agentId}-${n}`; }

        let effectiveWorkspace = this.deps.config.workspaceRoot;
        let worktreePath: string | undefined;
        let branchName: string | undefined;

        if (args.use_worktree) {
          if (readOnly) {
            return {
              output: "use_worktree=true requires read_only=false.",
              isError: true,
            };
          }
          const wt = this.createWorktree(agentId);
          if ("error" in wt) {
            return { output: wt.error, isError: true };
          }
          effectiveWorkspace = wt.worktreePath;
          worktreePath = wt.worktreePath;
          branchName = wt.branchName;
        }

        const modelSpec = resolveSubagentModelSpec({ requestedModel: args.model, requestedEffort: args.reasoning_effort, agentId, matchedRole, config: this.deps.config, teamHub: this.teamHub, readOnly });
        const childConfig: DanCoderConfig = { ...this.deps.config, workspaceRoot: effectiveWorkspace, maxStepsPerTurn: maxSteps, permissionMode: readOnly ? "plan" : this.deps.parentPermissionGate.getMode(), model: modelSpec.model, reasoningEffort: modelSpec.reasoningEffort };
        const childProvider = modelSpec.profile && this.deps.resolveProvider ? this.deps.resolveProvider(modelSpec.profile) : this.deps.getProvider();

        const childBus = new AgentEventBus();
        const trace: string[] = [];
        const isBackground = Boolean(args.background);

        childBus.subscribe((ev) => {
          if (ev.type === "tool_start") {
            trace.push(`[tool] ${ev.toolName}(${JSON.stringify(ev.args).slice(0, 70)})`);
          } else if (ev.type === "tool_end") {
            trace.push(`[${ev.isError ? "err" : "ok"} ${ev.durationMs}ms] ${ev.toolName}: ${ev.summary.slice(0, 70)}`);
          } else if (ev.type === "ask_approval") {
            const liveSignal = this.agents.get(agentId)?.abortController.signal ?? ac.signal;
            void this.deps.parentEventBus.requestApproval({ ...ev.request, summary: `[subagent:${args.role}] ${ev.request.summary}` }, args.background ? liveSignal : ctx.abortSignal).then(ev.resolve);
          } else if (ev.type === "step_usage") { const r = this.agents.get(agentId); if (r) r.tokens = Math.max(r.tokens, ev.cumulative.totalTokens);
          } else if (ev.type === "ask_continue") { ev.resolve({ continueRunning: false }); }
        });

        const subSessionsRoot = path.join(this.deps.getParentSessionDir(), "subagents");
        const childSession = new SessionStore(
          subSessionsRoot,
          childConfig.workspaceRoot,
          childConfig.model,
        );

        // Always isolate subagent FileStateTracker so child reads never poison parent read_file dedup or partial-read guards
        const childFileTracker = this.deps.fileStateTracker ? new FileStateTracker() : undefined;
        const headlessBrowser = new HeadlessBrowserSession();
        const skillTools = this.deps.skillLoader && this.deps.skillLoader.listSkills().length > 0 ? [createSubagentSkillTool(this.deps.skillLoader)] : [];
        const allBuiltin = [...createBuiltinTools({ fileStateTracker: childFileTracker }), createWebSmokeTool({ deferred: false }), ...headlessBrowser.createTools({ deferred: false }), ...skillTools];
        const roleTools = matchedRole?.tools;
        const allowAllTools = !roleTools || roleTools.length === 0 || roleTools.includes("*");
        const allowedSet = allowAllTools ? null : new Set(roleTools.map((t) => t.toLowerCase()));
        const disallowedSet =
          matchedRole?.disallowedTools && matchedRole.disallowedTools.length > 0
            ? new Set(matchedRole.disallowedTools.map((t) => t.toLowerCase()))
            : null;
        const childTools = [
          ...allBuiltin.filter((t) => {
            const lower = t.name.toLowerCase();
            if (disallowedSet && disallowedSet.has(lower)) return false;
            if (readOnly && !t.readOnly) return false;
            if (allowedSet && !allowedSet.has(lower)) return false;
            return true;
          }),
          ...(this.deps.getReadOnlyLspTools?.() ?? []),
          ...this.teamHub.createTools(agentId),
        ];
        const parentMode = this.deps.parentPermissionGate.getMode();
        const effectiveChildMode = readOnly
          ? "plan"
          : isBackground && parentMode !== "bypass"
            ? "dontAsk"
            : childConfig.permissionMode;
        const childGate = new PermissionGate(
          effectiveChildMode,
          childBus,
          childConfig.permissions,
        );

        const childPipeline = new ToolPipeline(
          childConfig,
          childTools,
          this.deps.hookEngine,
          childGate,
          this.deps.getSandbox(),
          childBus,
          () => childSession.outputsDir,
          () => childSession.sessionId,
        );

        const parentSessionId = path.basename(this.deps.getParentSessionDir()) || "default";
        const sharedCacheKey = worktreePath ? `${parentSessionId}:sub:${agentId}:${childConfig.model}` : `${parentSessionId}:sub:${readOnly ? "ro" : "rw"}:${childConfig.model}`;
        const skillCatalog = this.deps.skillLoader?.buildPromptSection() ?? "";
        const childContext = new ContextManager(
          childConfig,
          [
            `Subagent Role: ${matchedRole?.name || args.role}${matchedRole?.systemPrompt ? `\nRole Instructions: ${matchedRole.systemPrompt}` : ""}\nYou are running in an isolated subagent context (${readOnly ? "READ-ONLY" : "READ-WRITE"}). Only inspect local workspace files if the delegated task explicitly concerns the local codebase; for general industry/conceptual research, do NOT read unrelated local files. Focus strictly on the delegated task and return a concise, high-density structured summary with exact file paths, interface contracts, and verified command evidence.`,
            ...(skillCatalog ? [skillCatalog] : []),
          ],
          sharedCacheKey,
        );

        const childLoop = new ReActLoop(
          childConfig, childContext, childProvider, childPipeline, childBus, () => [], () => 0, undefined,
          readOnly ? undefined : (_paths, sig) => runLightweightVerifySensor(effectiveWorkspace, childConfig.verifyCommands, this.deps.getSandbox(), sig),
        );

        const ac = new AbortController();
        const record: SubagentRecord = {
          id: agentId,
          role: args.role,
          task: args.task,
          readOnly,
          status: "running",
          worktreePath,
          branchName,
          startedAt: Date.now(),
          tokens: 0,
          trace,
          lastOutput: "",
          childConfig,
          session: childSession,
          loop: childLoop,
          abortController: ac,
          activePromise: null,
        };
        this.agents.set(agentId, record);
        this.persistIndex();
        this.teamHub.bindDispatchedTask(agentId, args.task);
        const dispatchMsg = this.teamHub.postMessage({
          from: "coordinator",
          to: agentId,
          topic: "task-dispatch",
          summary: args.task.replace(/\s+/g, " ").trim().slice(0, 50),
          protocolType: "task_assignment",
          body: args.task,
        });
        dispatchMsg.readBy.add(agentId);

        const runWork = async (): Promise<string> => {
          const onParentAbort = () => ac.abort();
          try {
            if (!args.background) {
              if (ctx.abortSignal?.aborted) ac.abort();
              else ctx.abortSignal?.addEventListener("abort", onParentAbort, { once: true });
            }
            this.deps.parentEventBus.emit({
              type: "system_notice",
              level: "info",
              message: `[subagent:${args.role} #${agentId}] started (${readOnly ? "read-only" : "read-write"}${args.background ? ", background" : ""}${branchName ? `, wt:${branchName}` : ""})...`,
            });
            const startHookNotes = await this.deps.hookEngine.runSimpleEvent(
              "SubagentStart",
              {
                agent_id: agentId,
                role: args.role,
                read_only: readOnly,
                background: isBackground,
              },
              ac.signal,
            );
            const forkedBlock = args.fork_context ? buildForkedContextSummary(this.deps.getParentMessages?.()) : "";
            const teamBlock = buildTeammatePromptAddendum(agentId, this.listSummaries()).trim();
            const wtHint = worktreePath ? `[Isolated Git Worktree: ${worktreePath} (branch: ${branchName})]` : "";
            const effectiveTask = [args.task, wtHint, teamBlock, forkedBlock, startHookNotes.length > 0 ? `<subagent-hook-context>\n${startHookNotes.join("\n")}\n</subagent-hook-context>` : ""].filter(Boolean).join("\n\n");

            const result = await childLoop.runTurn(childSession, effectiveTask, ac.signal);
            record.tokens = Math.max(record.tokens, result.usage.totalTokens);
            record.finishedAt = Date.now();
            record.status = result.aborted ? "aborted" : "done";
            if (result.usage.totalTokens > 0) {
              recordUsageEntry({ source: "subagent", provider: this.deps.config.protocol || "default", model: childConfig.model, promptTokens: result.usage.promptTokens, completionTokens: result.usage.completionTokens, cachedTokens: result.usage.cachedTokens ?? 0, totalTokens: result.usage.totalTokens, durationMs: record.finishedAt - record.startedAt, ok: !result.aborted, sessionId: childSession.sessionId, nodeId: agentId, nodeName: args.role, workspace: this.deps.config.workspaceRoot });
            }

            let wtNote = "";
            if (worktreePath) {
              const st = runGitSync(["status", "--short"], worktreePath);
              wtNote = `\n[Worktree Branch: ${branchName} | Path: ${worktreePath}]\nChanged files:\n${st.out || "(no changes)"}`;
            }

            const effectiveText = result.finalText.trim() || extractFallbackAssistantText(childSession);
            const header = `[Subagent Report · ${args.role} (#${agentId}) | model: ${childConfig.model} | tokens: ${record.tokens} | session: ${childSession.sessionId}]`;
            record.lastOutput = `${header}\n\n${effectiveText || "(empty output)"}${wtNote}`;
            this.persistIndex();

            this.deps.parentEventBus.emit({
              type: "system_notice",
              level: "info",
              message: `[subagent:${args.role} #${agentId}] finished (${record.tokens} tokens${result.aborted ? ", aborted" : ""}).`,
            });
            return record.lastOutput;
          } catch (err) {
            record.status = "error";
            record.finishedAt = Date.now();
            const partial = extractFallbackAssistantText(childSession);
            record.lastOutput = partial
              ? `Subagent failed: ${(err as Error).message}\n\nPartial output before failure:\n${partial}`
              : `Subagent failed: ${(err as Error).message}`;
            this.persistIndex();
            this.deps.parentEventBus.emit({
              type: "system_notice",
              level: "error",
              message: `[subagent:${args.role} #${agentId}] error: ${(err as Error).message}`,
            });
            return record.lastOutput;
          } finally {
            void headlessBrowser.dispose();
            record.activePromise = null;
            queueMicrotask(() => this.queue.drain());
            if (!args.background) {
              ctx.abortSignal?.removeEventListener("abort", onParentAbort);
            } else if (!record.notified && this.deps.onBackgroundComplete) {
              record.notified = true;
              const preview = (record.lastOutput || "(no output)").trim().slice(0, 1200);
              const xml = [
                "<task-notification>",
                `  <task-id>${agentId}</task-id>`,
                `  <role>${args.role}</role>`,
                `  <status>${record.status}</status>`,
                `  <tokens>${record.tokens}</tokens>`,
                `  <summary>${preview}</summary>`,
                "</task-notification>",
              ].join("\n");
              try {
                this.deps.onBackgroundComplete(xml, { agentId, role: args.role, status: record.status });
                void this.autonomousCoordinator.onTurnFinished({ agentId, role: args.role, status: record.status === "running" ? "done" : record.status, lastOutput: record.lastOutput });
              } catch {
                // notification callback must not fail subagent cleanup
              }
            }
            void this.deps.hookEngine.runSimpleEvent("SubagentStop", {
              agent_id: agentId,
              role: args.role,
              status: record.status,
              tokens: record.tokens,
            });
          }
        };

        const promise = this.turn.run(record, () => Promise.resolve().then(runWork));
        record.activePromise = promise;

        if (args.background) {
          return {
            output: `Spawned background subagent #${agentId} (${args.role}, model: ${childConfig.model}${branchName ? `, worktree branch: ${branchName}` : ""}). Use check_subagent("${agentId}") or send_subagent_message("${agentId}", ...) to inspect or follow up.`,
          };
        }

        const report = await promise;
        return { output: report, isError: record.status === "error" };
      }, { source: ctx.sessionId, nested: this.isNested(ctx.sessionId) }),
    };

    const checkTool: ToolDefinition<{ agent_id: string; wait?: boolean; timeout_sec?: number }> = {
      name: "check_subagent",
      description: "Check status, trace, and output of a spawned subagent by agent_id. Set wait=true to wait until it finishes (default 180s, max 600s).",
      readOnly: true, riskLevel: "safe",
      schema: z.object({ agent_id: z.string().min(1), wait: z.boolean().optional(), timeout_sec: z.number().min(10).max(600).optional() }),
      jsonSchema: {
        type: "object",
        properties: {
          agent_id: { type: "string", description: "Subagent ID (e.g. sub_a1b2c3)" },
          wait: { type: "boolean", description: "If true, wait for the subagent to finish before returning" },
          timeout_sec: { type: "number", description: "Wait timeout in seconds (10-600, default 180)" },
        },
        required: ["agent_id"],
      },
      execute: async (args, ctx) => {
        const rec = this.agents.get(args.agent_id);
        if (!rec) {
          const persisted = this.loadPersistedSummaries().find((s) => s.id === args.agent_id);
          if (persisted) {
            let savedReply = "";
            try {
              const subSessionFile = path.join(
                this.deps.getParentSessionDir(),
                "subagents",
                persisted.sessionId ?? persisted.id,
                "session.jsonl",
              );
              if (fs.existsSync(subSessionFile)) {
                const lines = fs.readFileSync(subSessionFile, "utf8").trim().split(/\r?\n/);
                for (let i = lines.length - 1; i >= 0; i--) {
                  const row = JSON.parse(lines[i]) as { type?: string; message?: { role?: string; content?: string } };
                  if (row.type === "message" && row.message?.role === "assistant" && row.message.content?.trim()) {
                    savedReply = row.message.content.trim().slice(0, 3000);
                    break;
                  }
                }
              }
            } catch {
              // best-effort fallback
            }
            const statusText = persisted.status === "running" ? "interrupted (previous session restarted)" : persisted.status;
            const summaryLines = [
              `Subagent #${persisted.id} (${persisted.role}) [restored from disk]`,
              `Status: ${statusText} | Tokens: ${persisted.tokens} | Steps: ${persisted.traceCount}`,
              `Task: ${persisted.task}`,
            ];
            if (persisted.lastStep) summaryLines.push(`Last step: ${persisted.lastStep}`);
            if (savedReply) summaryLines.push(`\nLast assistant output:\n${savedReply}`);
            return { output: summaryLines.join("\n") };
          }
          return { output: `Subagent "${args.agent_id}" not found.`, isError: true };
        }
        if (args.wait && rec.activePromise) {
          if (this.isNested(ctx.sessionId)) return { isError: true, output: "Nested subagent cannot wait; check again with wait=false." };
          let lastTraceLen = rec.trace.length;
          ctx.onOutput?.(`正在等待子 Agent「${rec.role}」(#${rec.id}) 完成...\n`);
          const heartbeat = setInterval(() => {
            if (rec.status !== "running") return;
            const sec = Math.round((Date.now() - rec.startedAt) / 1000);
            if (rec.trace.length > lastTraceLen) {
              const latest = rec.trace[rec.trace.length - 1];
              lastTraceLen = rec.trace.length;
              ctx.onOutput?.(`[${sec}s] ${latest}\n`);
            } else {
              ctx.onOutput?.(`[${sec}s] 子 Agent「${rec.role}」仍在运行中 (${rec.trace.length} 步)...\n`);
            }
          }, 4000);
          try {
            const waitSec = Math.max(10, Math.min(600, Math.round(args.timeout_sec ?? 180)));
            const outcome = await waitWithAbort(rec.activePromise, ctx.abortSignal, waitSec * 1000);
            if (outcome === "timeout") return { isError: true, output: `Wait timeout after ${waitSec}s.\n${this.getSummary(args.agent_id)}` };
            if (outcome === "aborted") {
              return {
                output: `Wait interrupted by parent abort signal. Current subagent snapshot:\n${this.getSummary(args.agent_id)}`,
              };
            }
          } finally {
            clearInterval(heartbeat);
          }
        }
        return { output: this.getSummary(args.agent_id) };
      },
    };

    const sendTool: ToolDefinition<{ agent_id: string; message: string }> = {
      name: "send_subagent_message",
      description:
        "Send a follow-up message to an existing subagent (reusing its full conversation context) and return its reply.",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        agent_id: z.string().min(1),
        message: z.string().min(1),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          agent_id: { type: "string", description: "Existing subagent ID" },
          message: { type: "string", description: "Follow-up question or instruction" },
        },
        required: ["agent_id", "message"],
      },
      execute: async (args, ctx) => {
        const res = await this.sendFollowUp(args.agent_id, args.message, {
          background: false,
          source: ctx.sessionId,
          abortSignal: ctx.abortSignal,
        });
        return { output: res.output, isError: res.isError };
      },
    };

    return [delegateTool, checkTool, sendTool, createSubagentWorktreeTool(this), ...this.teamHub.createTools("coordinator")];
  }
}
