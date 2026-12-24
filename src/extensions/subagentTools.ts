import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { DanCoderConfig, ReasoningEffort, ToolDefinition } from "../contracts/types.js";
import { AgentEventBus } from "../core/eventBus.js";
import { ContextManager } from "../core/contextManager.js";
import { ReActLoop } from "../core/reactLoop.js";
import { runLightweightVerifySensor } from "../core/verificationGates.js";
import { SessionStore } from "../core/sessionStore.js";
import { recordUsageEntry } from "../core/usageLedger.js";
import { createBuiltinTools } from "../tools/builtinTools.js";
import { createWebTools } from "../tools/webTools.js";
import { FileStateTracker } from "../tools/fileStateTracker.js";
import { PermissionGate } from "../tools/permissionGate.js";
import { ToolPipeline } from "../tools/toolPipeline.js";
import { listAllAgentRoles } from "./agentRoleStore.js";
import { HeadlessBrowserSession } from "./headlessBrowserSession.js";
import {
  buildForkedContextSummary,
  createSubagentSkillTool,
  createSubagentWorktreeTool,
  formatAvailableModelCatalog,
  hasBlockingOrUnfinishedOutput,
  resolveSubagentModelSpec,
} from "./subagentLifecycle.js";
import { buildTeammatePromptAddendum, type TeamAutonomousCoordinator } from "./teamAutonomousCoordinator.js";
import {
  buildCheckAndSendSubagentTools,
  buildSubagentDynamicReminders,
  resolveEffectiveUpstreamAgentIds,
  waitForUpstreamContracts,
} from "./subagentCoordinationHelpers.js";
import type { TeamCollaborationHub } from "./teamCollaboration.js";
import type { SubagentQueue } from "./subagentQueue.js";
import type { SubagentDependencies, SubagentRecord, SubagentRunner } from "./subagentRunner.js";
import { extractFallbackAssistantText, type SubagentSummaryItem } from "./subagentPersistence.js";
import { checkWorktreeContractSync, createSubagentWorktree, runGitSync } from "./subagentWorktree.js";

export interface SubagentToolsHost {
  runner: SubagentRunner;
  deps: SubagentDependencies;
  agents: Map<string, SubagentRecord>;
  queue: SubagentQueue;
  turn: AsyncLocalStorage<SubagentRecord>;
  teamHub: TeamCollaborationHub;
  autonomousCoordinator: TeamAutonomousCoordinator;
  isNested: (source?: string) => boolean;
  persistIndex: (targetSessionDir?: string) => void;
  listSummaries: () => SubagentSummaryItem[];
  loadPersistedSummaries: () => SubagentSummaryItem[];
  getSummary: (arg?: string) => string;
  sendFollowUp: SubagentRunner["sendFollowUp"];
}

/**
 * Builds the subagent tool suite: delegate_subagent, check_subagent,
 * send_subagent_message, manage_subagent_worktree, and coordinator team tools.
 */
export function buildSubagentToolSuite(host: SubagentToolsHost): ToolDefinition<any>[] {
  const { deps, agents, queue, turn, teamHub, autonomousCoordinator } = host;
  const availableRoles = listAllAgentRoles(deps.config.workspaceRoot).filter((r) => r.enabled !== false);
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
  const modelCatalog = formatAvailableModelCatalog(deps.config);

  const delegateTool: ToolDefinition<{
    name?: string;
    role: string;
    task: string;
    model?: string;
    reasoning_effort?: ReasoningEffort;
    read_only?: boolean;
    max_steps?: number;
    background?: boolean;
    use_worktree?: boolean;
    fork_context?: boolean;
    depends_on?: string[];
  }> = {
    name: "delegate_subagent",
    description:
      `Delegate a self-contained subtask to an isolated subagent ONLY when it genuinely adds value. Direct-First rule: for single-stream coding slices, bug fixes, or targeted 1-5 file edits, do the work directly yourself to reuse the main prompt cache and avoid handoff overhead. Use delegate_subagent ONLY when: (1) 2+ independent workstreams can genuinely run in parallel, (2) broad noisy read-only exploration would bloat the main context (use Explore), or (3) independent adversarial Verification or an explicit user/team request calls for it. NEVER spawn a single subagent for a sequential coding task and immediately block waiting on check_subagent. Always pass a short readable \`name\` (e.g. 'core', 'frontend', 'tester', matching the task board owner). Pass \`depends_on: ["design"]\` when a writable worktree depends on an upstream Plan/contract agent so it automatically receives the locked contract before editing. Pass optional \`model\` / \`reasoning_effort\` to run heterogeneous models in one session (or 'profile:model' for another provider profile). Set use_worktree=true (with read_only=false) to isolate parallel edits in a dedicated git worktree (merge via manage_subagent_worktree), and fork_context=true to pass recent codebase findings.\n\nAvailable agent roles (prefer exact role names so their specialized prompts, tool guardrails, and model overrides apply):\n${roleCatalogLines}`,
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({
      name: z.string().min(1).max(32).optional(),
      role: z.string().min(1).max(60),
      task: z.string().min(1),
      model: z.string().min(1).max(120).optional(),
      reasoning_effort: z.enum(["none", "low", "medium", "high", "xhigh", "max"]).optional(),
      read_only: z.boolean().optional(),
      max_steps: z.number().int().positive().max(200).optional(),
      background: z.boolean().optional(),
      use_worktree: z.boolean().optional(),
      fork_context: z.boolean().optional(),
      depends_on: z.array(z.string().min(1).max(32)).max(8).optional(),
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
        max_steps: { type: "integer", description: "Max ReAct steps (default 16 for isolated worktree [max 24], 20 read-only, 28 writable)" },
        background: { type: "boolean", description: "If true, returns agent_id once a slot opens and execution starts. Requests wait up to 60s when busy." },
        use_worktree: { type: "boolean", description: "If true (requires read_only=false), creates an isolated git worktree branch (merge via manage_subagent_worktree)" },
        fork_context: { type: "boolean", description: "If true, inherits a compact summary of the coordinator's inspected files & recent findings to skip redundant reads" },
        depends_on: { type: "array", items: { type: "string" }, description: "Optional upstream subagent IDs to await before starting; their final contracts are automatically injected." },
      },
      required: ["role", "task"],
    },
    execute: (args, ctx) =>
      queue.run(
        ctx.abortSignal,
        async () => {
          const matchedRole = listAllAgentRoles(deps.config.workspaceRoot).find(
            (r) =>
              r.id.toLowerCase() === args.role.trim().toLowerCase() ||
              r.name.toLowerCase() === args.role.trim().toLowerCase(),
          );
          if (matchedRole && matchedRole.enabled === false) {
            return { output: `Agent role "${matchedRole.name}" is currently disabled in settings.`, isError: true };
          }
          const roleRequiresShellVerify = Boolean(
            matchedRole &&
              matchedRole.readOnly === false &&
              matchedRole.tools.some((t) => t.toLowerCase() === "run_shell") &&
              matchedRole.disallowedTools?.some((t) => t.toLowerCase() === "write_file"),
          );
          const readOnly = roleRequiresShellVerify ? false : (args.read_only ?? matchedRole?.readOnly ?? true);
          const maxStepsCap = args.use_worktree
            ? Math.max(16, Math.min(deps.config.subagentMaxSteps ?? 24, 24))
            : Math.max(20, Math.min(deps.config.subagentMaxSteps ?? 80, 200));
          const defaultSteps = readOnly ? 20 : args.use_worktree ? 16 : 28;
          const maxSteps = Math.min(args.max_steps ?? defaultSteps, maxStepsCap);
          const rawSlug = (args.name ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24);
          let agentId = rawSlug && rawSlug !== "team-lead" && rawSlug !== "coordinator" ? rawSlug : `sub_${crypto.randomBytes(3).toString("hex")}`;
          if (rawSlug && agents.has(agentId)) {
            let n = 2;
            while (agents.has(`${agentId}-${n}`)) n++;
            agentId = `${agentId}-${n}`;
          }

          let effectiveWorkspace = deps.config.workspaceRoot;
          let worktreePath: string | undefined;
          let branchName: string | undefined;

          if (args.use_worktree) {
            if (readOnly) return { output: "use_worktree=true requires read_only=false.", isError: true };
            const syncErr = checkWorktreeContractSync(deps.config.workspaceRoot, args.task);
            if (syncErr) return { output: syncErr, isError: true };
            const wt = createSubagentWorktree(deps.config.workspaceRoot, agentId);
            if ("error" in wt) return { output: wt.error, isError: true };
            effectiveWorkspace = wt.worktreePath;
            worktreePath = wt.worktreePath;
            branchName = wt.branchName;
          }

          const modelSpec = resolveSubagentModelSpec({
            requestedModel: args.model,
            requestedEffort: args.reasoning_effort,
            agentId,
            matchedRole,
            config: deps.config,
            teamHub,
            readOnly,
          });
          const childConfig: DanCoderConfig = {
            ...deps.config,
            workspaceRoot: effectiveWorkspace,
            maxStepsPerTurn: maxSteps,
            permissionMode: readOnly ? "plan" : deps.parentPermissionGate.getMode(),
            model: modelSpec.model,
            reasoningEffort: modelSpec.reasoningEffort,
          };
          const childProvider =
            modelSpec.profile && deps.resolveProvider ? deps.resolveProvider(modelSpec.profile) : deps.getProvider();

          const childBus = new AgentEventBus();
          const trace: string[] = [];
          const isBackground = Boolean(args.background);
          const ac = new AbortController();

          let lastPersistMs = 0;
          childBus.subscribe((ev) => {
            const liveRec = agents.get(agentId);
            if (ev.type === "tool_start") {
              if (liveRec) liveRec.lastTraceAt = Date.now();
              trace.push(`[tool] ${ev.toolName}(${JSON.stringify(ev.args).slice(0, 70)})`);
            } else if (ev.type === "tool_end") {
              if (liveRec) liveRec.lastTraceAt = Date.now();
              trace.push(`[${ev.isError ? "err" : "ok"} ${ev.durationMs}ms] ${ev.toolName}: ${ev.summary.slice(0, 70)}`);
            } else if (ev.type === "ask_approval") {
              const liveSignal = liveRec?.abortController.signal ?? ac.signal;
              void deps.parentEventBus
                .requestApproval({ ...ev.request, summary: `[subagent:${args.role}] ${ev.request.summary}` }, args.background ? liveSignal : ctx.abortSignal)
                .then(ev.resolve);
            } else if (ev.type === "step_usage") {
              if (liveRec) {
                liveRec.tokens = Math.max(liveRec.tokens, ev.cumulative.totalTokens);
                liveRec.lastTraceAt = Date.now();
                if (liveRec.lastTraceAt - lastPersistMs >= 3000) {
                  lastPersistMs = liveRec.lastTraceAt;
                  host.persistIndex(birthParentSessionDir);
                }
              }
            } else if (ev.type === "ask_continue") {
              ev.resolve({ continueRunning: false });
            }
          });

          const birthParentSessionDir = deps.getParentSessionDir();
          const subSessionsRoot = path.join(birthParentSessionDir, "subagents");
          const childSession = new SessionStore(subSessionsRoot, childConfig.workspaceRoot, childConfig.model);
          const childFileTracker = deps.fileStateTracker ? new FileStateTracker() : undefined;
          const headlessBrowser = new HeadlessBrowserSession();
          const roleLower = `${matchedRole?.id ?? ""} ${matchedRole?.name ?? ""} ${args.role}`.toLowerCase();
          const isVerifierRole = /\b(?:verification|code-reviewer)\b/.test(roleLower);
          const isExploreOrPlan = /\b(?:explore|plan)\b/.test(roleLower);
          const taskLower = args.task.toLowerCase();
          const matchedNamedSkill =
            deps.skillLoader?.listSkills().some((s) => taskLower.includes(s.name.toLowerCase())) ?? false;
          const exposeSkillsToSubagent = /\bload_skill\b|@skill:/i.test(args.task) || matchedNamedSkill;
          const needsBrowserTools =
            isVerifierRole ||
            (!worktreePath &&
              /\b(?:ui|frontend|html|css|browser|page|smoke|screenshot|playwright|vite|react|vue|dom|layout|button)\b|页面|界面|前端|浏览器|截图|原型|弹窗|按钮/i.test(args.task));
          const needsWebTools =
            isExploreOrPlan ||
            /https?:\/\/|\b(?:web|search|online|market|competitor|docs?|documentation|latest|benchmark|pricing)\b|调研|搜索|竞品|联网|官网|文档/i.test(args.task);
          const isTeamMode = deps.isTeamModeEnabled ? deps.isTeamModeEnabled() : true;
          const skillTools =
            exposeSkillsToSubagent && deps.skillLoader && deps.skillLoader.listSkills().length > 0
              ? [createSubagentSkillTool(deps.skillLoader)]
              : [];
          const browserTools = needsBrowserTools
            ? [(await import("./webSmokeVerifier.js")).createWebSmokeTool({ deferred: false }), ...headlessBrowser.createTools({ deferred: false })]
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
          const childTools = [
            ...allBuiltin.filter((t) => {
              const lower = t.name.toLowerCase();
              if (disallowedSet && disallowedSet.has(lower)) return false;
              if (readOnly && !t.readOnly) return false;
              if (allowedSet && !allowedSet.has(lower)) return false;
              return true;
            }),
            ...(deps.getReadOnlyLspTools?.() ?? []),
            ...(isTeamMode ? teamHub.createTools(agentId) : []),
          ];
          const parentMode = deps.parentPermissionGate.getMode();
          const effectiveChildMode = readOnly ? "plan" : isBackground && parentMode !== "bypass" ? "dontAsk" : childConfig.permissionMode;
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

          const parentSessionId = path.basename(birthParentSessionDir) || "default";
          const sharedCacheKey = worktreePath
            ? `${parentSessionId}:sub:${agentId}:${childConfig.model}`
            : `${parentSessionId}:sub:${readOnly ? "ro" : "rw"}:${childConfig.model}`;
          const skillCatalog = exposeSkillsToSubagent ? (deps.skillLoader?.buildPromptSection() ?? "") : "";
          const childContext = new ContextManager(
            childConfig,
            [
              `Subagent Role: ${matchedRole?.name || args.role}${matchedRole?.systemPrompt ? `\nRole Instructions: ${matchedRole.systemPrompt}` : ""}\nYou are running in an isolated subagent context (${readOnly ? "READ-ONLY" : "READ-WRITE"}). Only inspect local workspace files if the delegated task explicitly concerns the local codebase; for general industry/conceptual research, do NOT read unrelated local files. Do NOT waste turns re-loading workflow/review skills already handled by the coordinator; directly inspect the target files/evidence and return a concise, high-density structured summary with exact file paths, interface contracts, and verified command evidence.`,
              ...(skillCatalog ? [skillCatalog] : []),
            ],
            sharedCacheKey,
          );

          const upstreamDep = resolveEffectiveUpstreamAgentIds({
            explicitDependsOn: args.depends_on,
            useWorktree: args.use_worktree,
            selfId: agentId,
            agents,
            workspaceRoot: deps.config.workspaceRoot,
          });
          const childLoop = new ReActLoop(
            childConfig,
            childContext,
            childProvider,
            childPipeline,
            childBus,
            () =>
              isTeamMode
                ? teamHub
                    .readInbox(agentId, { unreadOnly: true, markAsRead: true })
                    .map((m) => `[Peer message from ${m.from}${m.topic ? ` (${m.topic})` : ""}]:\n${m.body}`)
                : [],
            () => 0,
            () => {
              const live = agents.get(agentId);
              return live
                ? buildSubagentDynamicReminders(live, {
                    tokenBudget: deps.config.subagentTokenBudget,
                    stallWarnSec: deps.config.subagentStallWarnSec,
                  })
                : [];
            },
            readOnly || worktreePath
              ? undefined
              : (_paths, sig) => runLightweightVerifySensor(effectiveWorkspace, childConfig.verifyCommands, deps.getSandbox(), sig),
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            () => childFileTracker?.getRecentFilePaths(5) ?? [],
          );

          const nowStart = Date.now();
          const record: SubagentRecord = {
            id: agentId,
            role: args.role,
            task: args.task,
            readOnly,
            status: "running",
            parentSessionDir: birthParentSessionDir,
            worktreePath,
            branchName,
            dependsOn: upstreamDep.ids.length > 0 ? upstreamDep.ids : undefined,
            startedAt: nowStart,
            lastTraceAt: nowStart,
            tokens: 0,
            trace,
            lastOutput: "",
            childConfig,
            session: childSession,
            loop: childLoop,
            abortController: ac,
            activePromise: null,
          };
          agents.set(agentId, record);
          host.persistIndex(birthParentSessionDir);
          teamHub.bindDispatchedTask(agentId, args.task);
          const dispatchMsg = teamHub.postMessage(
            {
              from: "coordinator",
              to: agentId,
              topic: "task-dispatch",
              summary: args.task.replace(/\s+/g, " ").trim().slice(0, 50),
              protocolType: "task_assignment",
              body: args.task,
            },
            { sessionDir: birthParentSessionDir },
          );
          dispatchMsg.readBy.add(agentId);

          const runWork = async (): Promise<string> => {
            const onParentAbort = () => ac.abort();
            try {
              if (!args.background) {
                if (ctx.abortSignal?.aborted) ac.abort();
                else ctx.abortSignal?.addEventListener("abort", onParentAbort, { once: true });
              }
              deps.parentEventBus.emit({
                type: "system_notice",
                level: "info",
                message: `[subagent:${args.role} #${agentId}] started (${readOnly ? "read-only" : "read-write"}${args.background ? ", background" : ""}${branchName ? `, wt:${branchName}` : ""})...`,
              });
              const startHookNotes = await deps.hookEngine.runSimpleEvent(
                "SubagentStart",
                { agent_id: agentId, role: args.role, read_only: readOnly, background: isBackground },
                ac.signal,
              );
              const upstreamContracts =
                upstreamDep.ids.length > 0
                  ? await waitForUpstreamContracts({
                      upstreamIds: upstreamDep.ids,
                      agents,
                      teamHub,
                      downstreamId: agentId,
                      abortSignal: ac.signal,
                    })
                  : { contractBlock: "", waitedIds: [], timedOutIds: [] };
              const forkedBlock = args.fork_context ? buildForkedContextSummary(deps.getParentMessages?.()) : "";
              const teamBlock = isTeamMode ? buildTeammatePromptAddendum(agentId, host.listSummaries()).trim() : "";
              const wtHint = worktreePath
                ? `[Isolated Git Worktree: ${worktreePath} (branch: ${branchName}). Sibling modules/tests live in other worktrees—do NOT cherry-pick sibling branches or run full-repo test suites expecting missing sibling files; verify only your own files with syntax/compile checks (e.g. py_compile / node --check) and finish concisely once your slice is written.]`
                : "";
              const effectiveTask = [
                upstreamContracts.contractBlock,
                args.task,
                wtHint,
                teamBlock,
                forkedBlock,
                startHookNotes.length > 0 ? `<subagent-hook-context>\n${startHookNotes.join("\n")}\n</subagent-hook-context>` : "",
              ]
                .filter(Boolean)
                .join("\n\n");

              const result = await childLoop.runTurn(childSession, effectiveTask, ac.signal, undefined, {
                disableExitVerificationGates: Boolean(worktreePath),
              });
              record.tokens = Math.max(record.tokens, result.usage.totalTokens);
              record.finishedAt = Date.now();
              record.status = result.aborted ? "aborted" : "done";
              if (result.usage.totalTokens > 0) {
                recordUsageEntry({
                  source: "subagent",
                  provider: deps.config.protocol || "default",
                  model: childConfig.model,
                  promptTokens: result.usage.promptTokens,
                  completionTokens: result.usage.completionTokens,
                  cachedTokens: result.usage.cachedTokens ?? 0,
                  totalTokens: result.usage.totalTokens,
                  durationMs: record.finishedAt - record.startedAt,
                  ok: !result.aborted,
                  sessionId: childSession.sessionId,
                  nodeId: agentId,
                  nodeName: args.role,
                  workspace: deps.config.workspaceRoot,
                });
              }

              let wtNote = "";
              if (worktreePath) {
                const st = runGitSync(["status", "--short"], worktreePath);
                wtNote = `\n[Worktree Branch: ${branchName} | Path: ${worktreePath}]\nChanged files:\n${st.out || "(no changes)"}`;
              }
              const effectiveText = result.finalText.trim() || extractFallbackAssistantText(childSession);
              const lastStepBrief = trace.length > 0 ? trace[trace.length - 1]!.replace(/\s+/g, " ").slice(0, 100) : "";
              const statusTag = result.aborted ? " | status: aborted" : "";
              const header = `[Subagent Report · ${args.role} (#${agentId}) | model: ${childConfig.model} | tokens: ${record.tokens}${statusTag} | session: ${childSession.sessionId}]`;
              const fallbackBody = result.aborted
                ? `(子代理已被中止，尚未产出最终报告${lastStepBrief ? `；中止前最后一步：${lastStepBrief}` : ""})`
                : "(empty output)";
              record.lastOutput = `${header}\n\n${effectiveText || fallbackBody}${wtNote}`;
              host.persistIndex(birthParentSessionDir);

              const alreadyReported = teamHub
                .listAllMessages()
                .some((m) => m.from === agentId && m.to === "coordinator" && m.protocolType !== "idle_notification");
              if (!alreadyReported) {
                const reportBody = (effectiveText || fallbackBody).slice(0, 600);
                teamHub.postMessage(
                  {
                    from: agentId,
                    to: "coordinator",
                    topic: result.aborted ? "aborted" : "report",
                    summary: `${args.role} ${result.aborted ? "已中止" : "已完成"}: ${reportBody.replace(/\s+/g, " ").slice(0, 60)}`,
                    protocolType: "direct",
                    body: reportBody,
                  },
                  { noAutoWake: true, sessionDir: birthParentSessionDir },
                );
              }
              if (!args.background) {
                const fgBlocked = !result.aborted && hasBlockingOrUnfinishedOutput(effectiveText);
                const brief = (effectiveText || (result.aborted ? "任务已中止" : "已完成")).replace(/\s+/g, " ").trim().slice(0, 140);
                for (const t of teamHub.listTasks().filter((x) => x.owner === agentId && x.status === "in_progress")) {
                  teamHub.updateTask(
                    t.id,
                    {
                      status: result.aborted ? "blocked" : fgBlocked ? "blocked" : "done",
                      note: result.aborted
                        ? "子代理已中止，未产出最终报告"
                        : fgBlocked
                          ? `子代理输出含阻塞/未完成信号，已拒绝自动标为 done：${brief}`
                          : t.note || brief,
                    },
                    agentId,
                  );
                }
              }

              deps.parentEventBus.emit({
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
              host.persistIndex(birthParentSessionDir);
              teamHub.postMessage(
                {
                  from: agentId,
                  to: "coordinator",
                  topic: "error",
                  summary: `${args.role} 执行失败: ${(err as Error).message.slice(0, 60)}`,
                  protocolType: "direct",
                  body: record.lastOutput.slice(0, 600),
                },
                { noAutoWake: true, sessionDir: birthParentSessionDir },
              );
              deps.parentEventBus.emit({
                type: "system_notice",
                level: "error",
                message: `[subagent:${args.role} #${agentId}] error: ${(err as Error).message}`,
              });
              return record.lastOutput;
            } finally {
              void headlessBrowser.dispose();
              record.activePromise = null;
              queueMicrotask(() => queue.drain());
              if (!args.background) {
                ctx.abortSignal?.removeEventListener("abort", onParentAbort);
              } else if (!record.notified) {
                record.notified = true;
                const terminalStatus = record.status === "running" ? "done" : record.status;
                const terminalOutput = record.lastOutput;
                const parentSessionId = path.basename(birthParentSessionDir) || undefined;
                try {
                  await Promise.race([
                    autonomousCoordinator.onTurnFinished({
                      agentId,
                      role: args.role,
                      status: terminalStatus,
                      lastOutput: terminalOutput,
                    }),
                    new Promise<void>((resolve) => setTimeout(resolve, 50)),
                  ]);
                } catch {
                  // autonomous coordinator errors must not break cleanup
                }
                if (deps.onBackgroundComplete) {
                  const preview = (terminalOutput || "(no output)").trim().slice(0, 1200);
                  const xml = [
                    "<task-notification>",
                    `  <task-id>${agentId}</task-id>`,
                    `  <role>${args.role}</role>`,
                    `  <status>${terminalStatus}</status>`,
                    `  <tokens>${record.tokens}</tokens>`,
                    `  <summary>${preview}</summary>`,
                    "</task-notification>",
                  ].join("\n");
                  try {
                    deps.onBackgroundComplete(xml, {
                      agentId,
                      role: args.role,
                      status: terminalStatus,
                      parentSessionId,
                    });
                  } catch {
                    // notification callback must not fail subagent cleanup
                  }
                }
              }
              void deps.hookEngine.runSimpleEvent("SubagentStop", { agent_id: agentId, role: args.role, status: record.status, tokens: record.tokens });
            }
          };

          const promise = turn.run(record, () => Promise.resolve().then(runWork));
          record.activePromise = promise;

          if (args.background) {
            return { output: `Spawned background subagent #${agentId} (${args.role}, model: ${childConfig.model}${branchName ? `, worktree branch: ${branchName}` : ""}). It runs asynchronously and will auto-wake you via <task-notification> when finished — end your turn now (or do unrelated work) instead of immediately blocking on check_subagent(wait=true).` };
          }
          const report = await promise;
          return { output: report, isError: record.status === "error" || record.status === "aborted" };
        },
        { source: ctx.sessionId, nested: host.isNested(ctx.sessionId) },
      ),
  };

  return [delegateTool, ...buildCheckAndSendSubagentTools(host), createSubagentWorktreeTool(host.runner), ...teamHub.createTools("coordinator")];
}
