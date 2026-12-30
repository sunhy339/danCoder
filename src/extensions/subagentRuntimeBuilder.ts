import path from "node:path";
import { z } from "zod";
import type { DanCoderConfig, LLMProvider, ToolDefinition } from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import { ContextManager } from "../core/contextManager.js";
import { ReActLoop } from "../core/reactLoop.js";
import type { SessionStore } from "../core/sessionStore.js";
import { runLightweightVerifySensor } from "../core/verificationGates.js";
import { createBuiltinTools } from "../tools/builtinTools.js";
import { FileStateTracker } from "../tools/fileStateTracker.js";
import { PermissionGate } from "../tools/permissionGate.js";
import { ToolPipeline } from "../tools/toolPipeline.js";
import { createWebTools } from "../tools/webTools.js";
import type { AgentRoleDef } from "./agentRoleStore.js";
import { HeadlessBrowserSession } from "./headlessBrowserSession.js";
import type { SkillLoader } from "./skillLoader.js";
import type { SubagentDependencies } from "./subagentRunner.js";
import type { TeamCollaborationHub } from "./teamCollaboration.js";
import { createWebSmokeTool } from "./webSmokeVerifier.js";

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

export interface BuildSubagentRuntimeParams {
  deps: SubagentDependencies;
  teamHub: TeamCollaborationHub;
  agentId: string;
  roleLabel: string;
  matchedRole?: AgentRoleDef;
  task: string;
  readOnly: boolean;
  isBackground: boolean;
  isRevive: boolean;
  isTeamMode: boolean;
  worktreePath?: string;
  parentSessionDir: string;
  childConfig: DanCoderConfig;
  childProvider: LLMProvider;
  childSession: SessionStore;
  childBus: AgentEventBus;
  getDynamicReminders?: () => string[];
}

export interface BuiltSubagentRuntime {
  childPipeline: ToolPipeline;
  childContext: ContextManager;
  childLoop: ReActLoop;
  childFileTracker?: FileStateTracker;
  headlessBrowser: HeadlessBrowserSession;
}

/**
 * Single source of truth for assembling a child subagent's toolset, permission gate,
 * prompt-cache-keyed ContextManager, and ReActLoop — shared by both initial spawn
 * (`subagentTools.ts`) and persisted revival (`subagentLifecycle.ts`).
 */
export function buildSubagentRuntime(params: BuildSubagentRuntimeParams): BuiltSubagentRuntime {
  const {
    deps,
    teamHub,
    agentId,
    roleLabel,
    matchedRole,
    task,
    readOnly,
    isBackground,
    isRevive,
    isTeamMode,
    worktreePath,
    parentSessionDir,
    childConfig,
    childProvider,
    childSession,
    childBus,
    getDynamicReminders,
  } = params;

  const childFileTracker = deps.fileStateTracker ? new FileStateTracker() : undefined;
  const headlessBrowser = new HeadlessBrowserSession();
  const roleLower = `${matchedRole?.id ?? ""} ${matchedRole?.name ?? ""} ${roleLabel}`.toLowerCase();
  const isVerifierRole = /\b(?:verification|code-reviewer)\b/.test(roleLower);
  const isExploreOrPlan = /\b(?:explore|plan)\b/.test(roleLower);
  const taskLower = task.toLowerCase();
  const matchedNamedSkill =
    !isRevive && (deps.skillLoader?.listSkills().some((s) => taskLower.includes(s.name.toLowerCase())) ?? false);
  const exposeSkillsToSubagent = /\bload_skill\b|@skill:/i.test(task) || matchedNamedSkill;
  const needsBrowserTools =
    isVerifierRole ||
    (!worktreePath &&
      /\b(?:ui|frontend|html|css|browser|page|smoke|screenshot|playwright|vite|react|vue|dom|layout|button)\b|页面|界面|前端|浏览器|截图|原型|弹窗|按钮/i.test(
        task,
      ));
  const needsWebTools =
    !isRevive &&
    (isExploreOrPlan ||
      /https?:\/\/|\b(?:web|search|online|market|competitor|docs?|documentation|latest|benchmark|pricing)\b|调研|搜索|竞品|联网|官网|文档/i.test(
        task,
      ));

  const skillTools =
    exposeSkillsToSubagent && deps.skillLoader && deps.skillLoader.listSkills().length > 0
      ? [createSubagentSkillTool(deps.skillLoader)]
      : [];
  const browserTools = needsBrowserTools
    ? [createWebSmokeTool({ deferred: false }), ...headlessBrowser.createTools({ deferred: false })]
    : [];
  const allBuiltin = [
    ...createBuiltinTools({ fileStateTracker: childFileTracker }),
    ...(needsWebTools ? createWebTools(deps.config.webSearch) : []),
    ...browserTools,
    ...skillTools,
  ];

  const roleTools = matchedRole?.tools;
  const allowAllTools = !roleTools || roleTools.length === 0 || roleTools.includes("*");
  const allowedSet = allowAllTools ? null : new Set(roleTools.map((t) => t.toLowerCase()));
  const disallowedSet =
    matchedRole?.disallowedTools && matchedRole.disallowedTools.length > 0
      ? new Set(matchedRole.disallowedTools.map((t) => t.toLowerCase()))
      : null;

  const allowToolForRole = (name: string): boolean => {
    const lower = name.toLowerCase();
    if (disallowedSet && disallowedSet.has(lower)) return false;
    if (allowedSet && !allowedSet.has(lower)) return false;
    return true;
  };

  const childTools = [
    ...allBuiltin.filter((t) => (!readOnly || t.readOnly) && allowToolForRole(t.name)),
    ...(deps.getReadOnlyLspTools?.() ?? []).filter((t) => allowToolForRole(t.name)),
    ...(isTeamMode ? teamHub.createTools(agentId) : []),
  ];

  const parentMode = deps.parentPermissionGate.getMode();
  const effectiveChildMode = readOnly
    ? "plan"
    : (isBackground || isRevive) && parentMode !== "bypass"
      ? "dontAsk"
      : childConfig.permissionMode;
  const childGate = new PermissionGate(effectiveChildMode, childBus, childConfig.permissions);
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

  const parentSessionId = path.basename(parentSessionDir) || "default";
  const sharedCacheKey = worktreePath
    ? `${parentSessionId}:sub:${agentId}:${childConfig.model}`
    : `${parentSessionId}:sub:${readOnly ? "ro" : "rw"}:${childConfig.model}`;
  const skillCatalog = exposeSkillsToSubagent ? (deps.skillLoader?.buildPromptSection() ?? "") : "";
  const roleLeadLine = isRevive
    ? `Subagent Role: ${matchedRole?.name || roleLabel}${matchedRole?.systemPrompt ? `\nRole Instructions: ${matchedRole.systemPrompt}` : ""}\nYou are running in an isolated subagent context (${readOnly ? "READ-ONLY" : "READ-WRITE"}). Continue seamlessly from your prior conversation history.`
    : `Subagent Role: ${matchedRole?.name || roleLabel}${matchedRole?.systemPrompt ? `\nRole Instructions: ${matchedRole.systemPrompt}` : ""}\nYou are running in an isolated subagent context (${readOnly ? "READ-ONLY" : "READ-WRITE"}). Only inspect local workspace files if the delegated task explicitly concerns the local codebase; for general industry/conceptual research, do NOT read unrelated local files. Do NOT waste turns re-loading workflow/review skills already handled by the coordinator; directly inspect the target files/evidence and return a concise, high-density structured summary with exact file paths, interface contracts, and verified command evidence.`;

  const childContext = new ContextManager(
    childConfig,
    [roleLeadLine, ...(skillCatalog ? [skillCatalog] : [])],
    sharedCacheKey,
  );

  const drainPeerMessages = isTeamMode
    ? () =>
        teamHub
          .readInbox(agentId, { unreadOnly: true, markAsRead: true })
          .map((m) => `[Peer message from ${m.from}${m.topic ? ` (${m.topic})` : ""}]:\n${m.body}`)
    : () => [];

  const childLoop = new ReActLoop(
    childConfig,
    childContext,
    childProvider,
    childPipeline,
    childBus,
    drainPeerMessages,
    () => 0,
    getDynamicReminders,
    readOnly || worktreePath
      ? undefined
      : (_paths, sig) =>
          runLightweightVerifySensor(childConfig.workspaceRoot, childConfig.verifyCommands, deps.getSandbox(), sig),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => childFileTracker?.getRecentFilePaths(5) ?? [],
  );

  return { childPipeline, childContext, childLoop, childFileTracker, headlessBrowser };
}
