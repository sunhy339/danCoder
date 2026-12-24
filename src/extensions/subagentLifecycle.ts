import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ChatMessage, DanCoderConfig, ProviderProfile, ReasoningEffort, ToolDefinition } from "../contracts/types.js";
import { AgentEventBus } from "../core/eventBus.js";
import { ContextManager } from "../core/contextManager.js";
import { ReActLoop } from "../core/reactLoop.js";
import { SessionStore } from "../core/sessionStore.js";
import { runLightweightVerifySensor } from "../core/verificationGates.js";
import { createBuiltinTools } from "../tools/builtinTools.js";
import { FileStateTracker } from "../tools/fileStateTracker.js";
import { PermissionGate } from "../tools/permissionGate.js";
import { ToolPipeline } from "../tools/toolPipeline.js";
import { listAllAgentRoles, type AgentRoleDef } from "./agentRoleStore.js";
import type { SkillLoader } from "./skillLoader.js";
import { HeadlessBrowserSession } from "./headlessBrowserSession.js";
import { createWebSmokeTool } from "./webSmokeVerifier.js";
import type { SubagentDependencies, SubagentRecord, SubagentWorktreeDiff, SubagentWorktreeMergeResult } from "./subagentRunner.js";
import type { TeamCollaborationHub } from "./teamCollaboration.js";

const VALID_EFFORTS = new Set<ReasoningEffort>(["none", "low", "medium", "high", "xhigh", "max"]);

/**
 * Resolves the effective model, optional cross-profile ProviderProfile (via "profile:model" syntax),
 * and reasoningEffort for a spawned subagent.
 * Priority: explicit tool arg > teamHub member override > role override > verifierModel (Verification/Code-Reviewer) > fastModel (readOnly) > main model.
 */
export function resolveSubagentModelSpec(params: {
  requestedModel?: string;
  requestedEffort?: string;
  agentId: string;
  matchedRole?: AgentRoleDef;
  config: DanCoderConfig;
  teamHub: TeamCollaborationHub;
  readOnly: boolean;
}): { model: string; reasoningEffort: ReasoningEffort; profile?: ProviderProfile } {
  const { requestedModel, requestedEffort, agentId, matchedRole, config, teamHub, readOnly } = params;
  const roleKey = `${matchedRole?.id ?? ""} ${matchedRole?.name ?? ""}`.toLowerCase();
  const isVerifierRole = /\b(?:verification|code-reviewer)\b/.test(roleKey);
  const configuredVerifierSpec =
    isVerifierRole && config.verifierModel?.trim()
      ? config.verifierProvider?.trim()
        ? `${config.verifierProvider.trim()}:${config.verifierModel.trim()}`
        : config.verifierModel.trim()
      : "";
  const useFastModel = !configuredVerifierSpec && readOnly && Boolean(config.fastModel);
  const reqModel = requestedModel?.trim();
  const rawSpec =
    (reqModel && reqModel.toLowerCase() !== "inherit" ? reqModel : "") ||
    teamHub.getMemberModel(agentId) ||
    (matchedRole?.model && matchedRole.model !== "inherit" ? matchedRole.model : "") ||
    configuredVerifierSpec ||
    (useFastModel ? config.fastModel! : config.model);

  let model = rawSpec;
  let profile: ProviderProfile | undefined;
  const colonIdx = rawSpec.indexOf(":");
  if (colonIdx > 0 && colonIdx < rawSpec.length - 1 && Array.isArray(config.providers)) {
    const profName = rawSpec.slice(0, colonIdx).trim().toLowerCase();
    const matchedProf = config.providers.find((p) => p.name.trim().toLowerCase() === profName);
    if (matchedProf) {
      profile = matchedProf;
      model = rawSpec.slice(colonIdx + 1).trim();
    }
  }

  const reqEffort = requestedEffort?.trim().toLowerCase() as ReasoningEffort | undefined;
  const reasoningEffort: ReasoningEffort =
    reqEffort && VALID_EFFORTS.has(reqEffort)
      ? reqEffort
      : matchedRole?.reasoningEffort && matchedRole.reasoningEffort !== "inherit"
        ? matchedRole.reasoningEffort
        : useFastModel
          ? "low"
          : config.reasoningEffort;

  return { model, reasoningEffort, profile };
}

/**
 * Formats the user's actually configured main model, optional fastModel, and named ProviderProfiles
 * for dynamic `delegate_subagent` tool discovery (zero hardcoded model identifiers).
 */
export function formatAvailableModelCatalog(config: DanCoderConfig): string {
  const parts: string[] = [`main=${config.model}`];
  if (config.fastModel && config.fastModel !== config.model) {
    parts.push(`fast=${config.fastModel}`);
  }
  if (config.verifierModel && config.verifierModel !== config.model) {
    const vLabel = config.verifierProvider ? `${config.verifierProvider}:${config.verifierModel}` : config.verifierModel;
    parts.push(`verifier=${vLabel}`);
  }
  const seen = new Set<string>([config.model.toLowerCase()]);
  for (const p of config.providers ?? []) {
    if (!p?.name) continue;
    const label = p.defaultModel?.trim() ? `${p.name}:${p.defaultModel.trim()}` : `${p.name}:<model>`;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(label);
  }
  return parts.join(", ");
}

export function createSubagentSkillTool(skillLoader: SkillLoader): ToolDefinition<{ name: string }> {
  const loaded = new Set<string>();
  return {
    name: "load_skill",
    description:
      "Load the full SKILL.md instructions for a listed skill whenever the delegated task matches that skill's specialized domain (e.g. ui-ux-pro-max, ui-styling, design, tdd, diagnosing-bugs).",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({ name: z.string().min(1) }),
    jsonSchema: {
      type: "object",
      properties: { name: { type: "string", description: "Skill name from the Available Skills list" } },
      required: ["name"],
    },
    execute: async (args) => {
      const meta = skillLoader.getSkill(args.name);
      if (!meta) {
        const names = skillLoader.listSkills().map((s) => s.name).join(", ");
        return { output: `Skill "${args.name}" not found. Available skills: ${names || "(none)"}`, isError: true };
      }
      const key = meta.name.toLowerCase();
      if (loaded.has(key)) {
        return { output: `Skill "${meta.name}" is already loaded above; follow those instructions directly.` };
      }
      const body = skillLoader.readSkillBody(args.name);
      if (!body) return { output: `Skill "${args.name}" has empty or unreadable SKILL.md.`, isError: true };
      loaded.add(key);
      return { output: `<skill name="${meta.name}" source="${meta.filePath}">\n${body}\n</skill>` };
    },
  };
}

export interface SubagentWorktreeHost {
  getWorktreeDiff(id: string): SubagentWorktreeDiff;
  mergeWorktree(id: string, options?: { cleanup?: boolean }): SubagentWorktreeMergeResult;
  discardWorktree(id: string): { ok: boolean; message?: string; error?: string };
}

/**
 * Exposes git worktree diff / merge / discard directly to the coordinator agent so parallel
 * `use_worktree=true` subagents can be inspected and merged cleanly inside a single session.
 */
export function createSubagentWorktreeTool(host: SubagentWorktreeHost): ToolDefinition<{
  agent_id: string;
  action: "diff" | "merge" | "discard";
  cleanup?: boolean;
}> {
  return {
    name: "manage_subagent_worktree",
    description:
      "Inspect diff, cleanly merge into current branch, or discard a finished subagent's isolated git worktree (created with delegate_subagent use_worktree=true).",
    readOnly: false,
    riskLevel: "moderate",
    schema: z.object({
      agent_id: z.string().min(1),
      action: z.enum(["diff", "merge", "discard"]),
      cleanup: z.boolean().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", description: "Finished subagent ID whose worktree should be inspected/merged/discarded" },
        action: { type: "string", enum: ["diff", "merge", "discard"], description: "Operation: diff, merge, or discard" },
        cleanup: { type: "boolean", description: "When action='merge', remove the temporary worktree and branch after merge (default true)" },
      },
      required: ["agent_id", "action"],
    },
    execute: async (args) => {
      if (args.action === "diff") {
        const res = host.getWorktreeDiff(args.agent_id);
        if (!res.available) return { output: res.error || "Worktree not available.", isError: true };
        const files = res.changedFiles.map((f) => `  ${f.status} ${f.path}`).join("\n") || "  (no changes)";
        return {
          output: `Worktree #${args.agent_id} (branch: ${res.branchName ?? "unknown"})\nChanged files:\n${files}\n\n${res.diff.slice(0, 8000)}`,
        };
      }
      if (args.action === "merge") {
        const res = host.mergeWorktree(args.agent_id, { cleanup: args.cleanup ?? true });
        if (!res.ok) {
          const conflicts = res.conflicts?.length ? `\nConflicts: ${res.conflicts.join(", ")}` : "";
          return { output: `${res.error || "Worktree merge failed."}${conflicts}`, isError: true };
        }
        return { output: res.message || `Merged worktree #${args.agent_id}.` };
      }
      const res = host.discardWorktree(args.agent_id);
      if (!res.ok) return { output: res.error || "Worktree discard failed.", isError: true };
      return { output: res.message || `Discarded worktree #${args.agent_id}.` };
    },
  };
}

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
    maxStepsPerTurn: readOnly ? 20 : worktreeExists ? 24 : 35,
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
  const headlessBrowser = new HeadlessBrowserSession();
  const roleLower = `${matchedRole?.id ?? ""} ${matchedRole?.name ?? ""} ${persisted.role}`.toLowerCase();
  const needsBrowser =
    /\b(?:verification|code-reviewer)\b/.test(roleLower) ||
    (!worktreeExists && /\b(?:ui|frontend|html|css|browser|page|smoke|screenshot)\b|页面|前端|浏览器/i.test(persisted.task));
  const needsSkill = /\bload_skill\b|@skill:/i.test(persisted.task);
  const skillTool = needsSkill && deps.skillLoader && deps.skillLoader.listSkills().length > 0 ? [createSubagentSkillTool(deps.skillLoader)] : [];
  const allBuiltin = [
    ...createBuiltinTools({ fileStateTracker: childFileTracker }),
    ...(needsBrowser ? [createWebSmokeTool({ deferred: false }), ...headlessBrowser.createTools({ deferred: false })] : []),
    ...skillTool,
  ];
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
  const skillCatalog = needsSkill ? (deps.skillLoader?.buildPromptSection() ?? "") : "";
  const childContext = new ContextManager(
    childConfig,
    [
      `Subagent Role: ${matchedRole?.name || persisted.role}${matchedRole?.systemPrompt ? `\nRole Instructions: ${matchedRole.systemPrompt}` : ""}\nYou are running in an isolated subagent context (${readOnly ? "READ-ONLY" : "READ-WRITE"}). Continue seamlessly from your prior conversation history.`,
      ...(skillCatalog ? [skillCatalog] : []),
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
    readOnly || worktreeExists
      ? undefined
      : (_paths, sig) =>
          runLightweightVerifySensor(effectiveWorkspace, childConfig.verifyCommands, deps.getSandbox(), sig),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => childFileTracker?.getRecentFilePaths(5) ?? [],
  );

  return {
    id: persisted.id,
    role: persisted.role,
    task: persisted.task,
    readOnly,
    status: "done",
    parentSessionDir: deps.getParentSessionDir(),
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
