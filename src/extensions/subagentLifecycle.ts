import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ChatMessage, DanCoderConfig } from "../contracts/types.js";
import { AgentEventBus } from "../core/eventBus.js";
import { ContextManager } from "../core/contextManager.js";
import { ReActLoop } from "../core/reactLoop.js";
import { SessionStore } from "../core/sessionStore.js";
import { runLightweightVerifySensor } from "../core/verificationGates.js";
import { createBuiltinTools } from "../tools/builtinTools.js";
import { FileStateTracker } from "../tools/fileStateTracker.js";
import { PermissionGate } from "../tools/permissionGate.js";
import { ToolPipeline } from "../tools/toolPipeline.js";
import { listAllAgentRoles } from "./agentRoleStore.js";
import type { SubagentDependencies, SubagentRecord } from "./subagentRunner.js";
import type { TeamCollaborationHub } from "./teamCollaboration.js";

/**
 * Returns true when a finished subagent worktree has zero uncommitted/untracked changes
 * AND every commit on its branch is already merged or cherry-picked into main HEAD.
 */
export function isSubagentWorktreeCleanAndMerged(
  worktreePath: string,
  branchName: string | undefined,
  mainRoot: string,
): boolean {
  if (!fs.existsSync(worktreePath)) return false;
  const runGit = (args: string[], cwd: string): { ok: boolean; out: string } => {
    try {
      const out = execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      return { ok: true, out: out.trim() };
    } catch {
      return { ok: false, out: "" };
    }
  };
  const st = runGit(["status", "--porcelain"], worktreePath);
  if (!st.ok || st.out.length > 0) return false;
  if (!branchName) return true;
  if (runGit(["merge-base", "--is-ancestor", branchName, "HEAD"], mainRoot).ok) return true;
  const cherry = runGit(["cherry", "HEAD", branchName], mainRoot);
  return cherry.ok && !cherry.out.split(/\r?\n/).some((line) => line.trim().startsWith("+"));
}

export interface PersistedSubagentSummary {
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
  branchName?: string;
  worktreePath?: string;
  worktreeMerged?: boolean;
}

/**
 * Hot-switches the active model of a live or waiting SubagentRecord in place so the very next
 * follow-up or reactive mailbox wakeup executes on the new model without losing history.
 */
export function switchSubagentModel(record: SubagentRecord, newModel: string): boolean {
  const clean = newModel.trim();
  if (!clean || !record.childConfig) return false;
  record.childConfig.model = clean;
  return true;
}

/**
 * Detects whether a subagent's terminal output signals a blocker, refusal, error, or incomplete
 * work so TeamAutonomousCoordinator does NOT blindly flip owned `in_progress` tasks to `done`.
 */
export function hasBlockingOrUnfinishedOutput(output?: string): boolean {
  const raw = (output ?? "").trim();
  if (!raw || raw === "(empty output)") return true;
  // Strip our own report header line before inspecting body
  const body = raw.replace(/^\[Subagent[^\]]*\]\s*/i, "").trim();
  if (!body || body === "(empty output)") return true;

  return /(?:^|\n)\s*(?:blocked\b|blocker\s*:|error\s*:|failed\s*:|subagent\s+(?:failed|follow-up failed)|⚠️|无法完成|未能完成|尚未完成|未完成|已阻塞|缺少权限|权限不足|需要人工|cannot complete|unable to complete|blocked by|not implemented|连续 2 次门禁后仍未观测到实测验证通过)/i.test(
    body,
  );
}

/**
 * Distills a compact, cache-friendly forked context brief from the coordinator's active session
 * so newly spawned teammates with `fork_context=true` avoid re-reading files the coordinator
 * already inspected.
 */
export function buildForkedContextSummary(
  parentMessages: ChatMessage[] | undefined,
  maxChars = 5000,
): string {
  if (!parentMessages || parentMessages.length === 0) return "";
  const touchedFiles = new Set<string>();
  const keySnippets: string[] = [];

  for (const m of parentMessages.slice(-28)) {
    if (m.role === "assistant" && m.toolCalls) {
      for (const tc of m.toolCalls) {
        const argPath =
          tc.arguments && typeof tc.arguments === "object"
            ? String((tc.arguments as Record<string, unknown>).path ?? "").trim()
            : "";
        if (argPath && (tc.name === "read_file" || tc.name === "edit_file" || tc.name === "write_file")) {
          touchedFiles.add(argPath);
        }
      }
    }
    if (m.role === "user" && m.content.trim() && !m.content.trim().startsWith("<system-reminder>")) {
      keySnippets.push(`[User] ${m.content.replace(/\s+/g, " ").trim().slice(0, 320)}`);
    } else if (m.role === "assistant" && m.content.trim()) {
      keySnippets.push(`[Coordinator] ${m.content.replace(/\s+/g, " ").trim().slice(0, 420)}`);
    }
  }

  if (keySnippets.length === 0 && touchedFiles.size === 0) return "";
  const lines = ["<forked-coordinator-context>"];
  if (touchedFiles.size > 0) {
    lines.push(`Files already inspected/edited by Coordinator: ${[...touchedFiles].slice(0, 20).join(", ")}`);
  }
  lines.push("Recent Coordinator conversation summary:");
  lines.push(...keySnippets.slice(-8));
  lines.push("</forked-coordinator-context>");
  const joined = lines.join("\n");
  return joined.length > maxChars ? `${joined.slice(0, maxChars)}\n... [forked context truncated]\n</forked-coordinator-context>` : joined;
}

/**
 * Revives a persisted subagent from disk (cross-restart continuity, matching cc-haha's stopped->revived):
 * reopens its existing JSONL SessionStore, restores its worktree path if still present, applies any
 * member model override, and wires the full ToolPipeline + ReActLoop verification gate.
 */
export function revivePersistedSubagent(params: {
  deps: SubagentDependencies;
  teamHub: TeamCollaborationHub;
  persisted: PersistedSubagentSummary;
  siblings: Array<{ id: string; role: string; status: string }>;
  onTraceEvent?: (agentId: string, tokens: number) => void;
}): SubagentRecord | null {
  const { deps, teamHub, persisted, siblings, onTraceEvent } = params;
  const subSessionsRoot = path.join(deps.getParentSessionDir(), "subagents");
  if (!persisted.sessionId) return null;
  const jsonlPath = path.join(subSessionsRoot, persisted.sessionId, "session.jsonl");
  if (!fs.existsSync(jsonlPath)) return null;

  const worktreeExists = Boolean(persisted.worktreePath && fs.existsSync(persisted.worktreePath));
  const effectiveWorkspace = worktreeExists ? persisted.worktreePath! : deps.config.workspaceRoot;
  const matchedRole = listAllAgentRoles(deps.config.workspaceRoot).find(
    (r) =>
      r.id.toLowerCase() === persisted.role.toLowerCase() ||
      r.name.toLowerCase() === persisted.role.toLowerCase(),
  );
  const readOnly = persisted.readOnly;
  const model =
    teamHub.getMemberModel(persisted.id) ||
    (matchedRole?.model && matchedRole.model !== "inherit" ? matchedRole.model : deps.config.model);

  const childConfig: DanCoderConfig = {
    ...deps.config,
    workspaceRoot: effectiveWorkspace,
    maxStepsPerTurn: readOnly ? 10 : 15,
    permissionMode: readOnly ? "plan" : deps.parentPermissionGate.getMode(),
    model,
  };

  const childBus = new AgentEventBus();
  const trace: string[] = [];
  const ac = new AbortController();
  childBus.subscribe((ev) => {
    if (ev.type === "tool_start") {
      trace.push(`[tool] ${ev.toolName}(${JSON.stringify(ev.args).slice(0, 70)})`);
    } else if (ev.type === "tool_end") {
      trace.push(`[${ev.isError ? "err" : "ok"} ${ev.durationMs}ms] ${ev.toolName}: ${ev.summary.slice(0, 70)}`);
    } else if (ev.type === "ask_approval") {
      void deps.parentEventBus
        .requestApproval({ ...ev.request, summary: `[subagent:${persisted.role}] ${ev.request.summary}` }, ac.signal)
        .then(ev.resolve);
    } else if (ev.type === "step_usage") {
      onTraceEvent?.(persisted.id, ev.cumulative.totalTokens);
    } else if (ev.type === "ask_continue") {
      ev.resolve({ continueRunning: false });
    }
  });

  const childSession = new SessionStore(subSessionsRoot, effectiveWorkspace, childConfig.model, persisted.sessionId);
  const childFileTracker = deps.fileStateTracker ? new FileStateTracker() : undefined;
  const allBuiltin = createBuiltinTools({ fileStateTracker: childFileTracker });
  const roleAllowedSet =
    matchedRole?.tools && matchedRole.tools.length > 0 && !matchedRole.tools.includes("*")
      ? new Set(matchedRole.tools.map((n) => n.toLowerCase()))
      : null;
  const roleDisallowedSet =
    matchedRole?.disallowedTools && matchedRole.disallowedTools.length > 0
      ? new Set(matchedRole.disallowedTools.map((n) => n.toLowerCase()))
      : null;
  const allowToolForRole = (name: string): boolean => {
    const lower = name.toLowerCase();
    if (roleAllowedSet && !roleAllowedSet.has(lower)) return false;
    if (roleDisallowedSet && roleDisallowedSet.has(lower)) return false;
    return true;
  };
  const childTools = [
    ...allBuiltin.filter((t) => (!readOnly || t.readOnly) && allowToolForRole(t.name)),
    ...(deps.getReadOnlyLspTools?.() ?? []).filter((t) => allowToolForRole(t.name)),
    ...teamHub.createTools(persisted.id),
  ];
  const parentMode = deps.parentPermissionGate.getMode();
  const childGate = new PermissionGate(
    readOnly ? "plan" : parentMode === "bypass" ? "bypass" : "dontAsk",
    childBus,
    childConfig.permissions,
  );
  const childPipeline = new ToolPipeline(
    childConfig,
    childTools,
    deps.hookEngine,
    childGate,
    deps.getSandbox(),
    childBus,
    () => childSession.outputsDir,
    () => childSession.sessionId,
  );

  const parentSessionId = path.basename(deps.getParentSessionDir()) || "default";
  const cacheKey = worktreeExists ? `${parentSessionId}:sub:${persisted.id}` : `${parentSessionId}:sub:${readOnly ? "ro" : "rw"}`;
  const childContext = new ContextManager(
    childConfig,
    [
      `Subagent Role: ${matchedRole?.name || persisted.role}${matchedRole?.systemPrompt ? `\nRole Instructions: ${matchedRole.systemPrompt}` : ""}\nYou are running in an isolated subagent context (${readOnly ? "READ-ONLY" : "READ-WRITE"}). Continue seamlessly from your prior conversation history.`,
    ],
    cacheKey,
  );

  const childLoop = new ReActLoop(
    childConfig,
    childContext,
    deps.getProvider(),
    childPipeline,
    childBus,
    () => [],
    () => 0,
    undefined,
    readOnly
      ? undefined
      : (_paths, sig) =>
          runLightweightVerifySensor(effectiveWorkspace, childConfig.verifyCommands, deps.getSandbox(), sig),
  );

  return {
    id: persisted.id,
    role: persisted.role,
    task: persisted.task,
    readOnly,
    status: "done",
    worktreePath: worktreeExists ? persisted.worktreePath : undefined,
    branchName: persisted.branchName,
    worktreeMerged: persisted.worktreeMerged,
    startedAt: persisted.startedAt,
    finishedAt: persisted.finishedAt,
    tokens: persisted.tokens,
    trace,
    lastOutput: persisted.lastStep ?? "",
    childConfig,
    session: childSession,
    loop: childLoop,
    abortController: ac,
    activePromise: null,
  };
}
