import crypto from "node:crypto";
import type {
  DanCoderConfig,
  ImageAttachment,
  InputEnvelope,
  LLMProvider,
} from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import type { ContextManager } from "../core/contextManager.js";
import type { ReActLoop } from "../core/reactLoop.js";
import { SessionStore } from "../core/sessionStore.js";
import type { HookEngine } from "../tools/hookEngine.js";
import type { PermissionGate } from "../tools/permissionGate.js";
import type { ToolPipeline } from "../tools/toolPipeline.js";
import type { AutoDreamConsolidator } from "../extensions/autoDream.js";
import type { AutoMemoryExtractor } from "../extensions/autoMemoryExtractor.js";
import type { CheckpointManager } from "../extensions/checkpointManager.js";
import type { McpClientManager } from "../extensions/mcpClient.js";
import type { MemoryStore } from "../extensions/memoryStore.js";
import type { PlanTracker } from "../extensions/planTracker.js";
import { generatePromptSuggestion } from "../extensions/promptSuggestion.js";
import { generateSessionTitle } from "../extensions/sessionTitleGenerator.js";
import { buildLocalRuleSessionTitle } from "../core/localModelProfile.js";
import { resolveExecutionProfile } from "../core/executionProfile.js";
import type { SkillLoader } from "../extensions/skillLoader.js";
import { buildSubagentRecoveryReminder } from "../extensions/subagentRecoveryPrompt.js";
import type { SubagentRunner } from "../extensions/subagentRunner.js";
import { prepareAcpRetryPrompt, resolveAcpRetryEngine, type AcpChatEngineRequest } from "./acpChatTurn.js";
import { classifyUserInputIntent } from "./inputIntent.js";
import { expandFileMentions } from "./mentionExpander.js";
import { expandInlineSkillAndMcpMentions } from "./promptMentions.js";

export interface SteerQueueEntry {
  text: string;
  images?: ImageAttachment[];
  sessionId?: string;
}

export interface ControllerTurnRuntimeState {
  disposed?: boolean;
  running: boolean;
  activeTurnSessionId: string | null;
  activeAbort: AbortController | null;
  steerQueue: SteerQueueEntry[];
  followUpQueue: InputEnvelope[];
  bgWakeupTimer: ReturnType<typeof setTimeout> | null;
  suggestionAbort: AbortController | null;
  interactiveSuggestionsEnabled: boolean;
  promptSuggestionsBySession: Map<string, string | null>;
  titleGenAbortBySession: Map<string, AbortController>;
  titleGenSeqBySession: Map<string, number>;
  surfacedMemoryTopics: Map<string, Set<string>>;
  draftSessions: Map<string, SessionStore>;
}

export interface ControllerTurnRuntimeHost {
  config: DanCoderConfig;
  eventBus: AgentEventBus;
  permissionGate: PermissionGate;
  planTracker: PlanTracker;
  autoMemoryExtractor: AutoMemoryExtractor;
  autoDream: AutoDreamConsolidator;
  state: ControllerTurnRuntimeState;
  getHookEngine: () => HookEngine;
  getSkillLoader: () => SkillLoader;
  getMemoryStore: () => MemoryStore;
  getMcpClient: () => McpClientManager;
  getCheckpointManager: () => CheckpointManager;
  getSubagentRunner: () => SubagentRunner;
  getContextManager: () => ContextManager;
  getToolPipeline: () => ToolPipeline;
  getProvider: () => LLMProvider;
  getReActLoop: () => ReActLoop;
  getSession: () => SessionStore;
  isAgentTeamEnabled: () => boolean;
  getActiveAcpEngine: () => AcpChatEngineRequest | null;
  buildPreflightContext: (promptText: string, alreadyAttached: string[]) => string;
  clearPromptSuggestion: (sessionId?: string) => void;
  submitAcpTurn: (userText: string, engine: AcpChatEngineRequest, images?: ImageAttachment[], options?: { skipAppendUserMessage?: boolean }) => Promise<void>;
}

export function drainMatchingControllerSteers(
  state: ControllerTurnRuntimeState,
  currentSessionId: string,
  targetSessionId?: string | null,
): SteerQueueEntry[] {
  const sid = targetSessionId ?? state.activeTurnSessionId ?? currentSessionId;
  const matched: SteerQueueEntry[] = [];
  const remaining: SteerQueueEntry[] = [];
  for (const item of state.steerQueue) {
    if (!item.sessionId || item.sessionId === sid) matched.push(item);
    else remaining.push(item);
  }
  state.steerQueue = remaining;
  return matched;
}

export function scheduleControllerBackgroundWakeup(host: ControllerTurnRuntimeHost): void {
  const { state } = host;
  if (state.disposed || state.running || host.getSubagentRunner().hasRunningSubagents()) return;
  if (state.bgWakeupTimer) clearTimeout(state.bgWakeupTimer);
  state.bgWakeupTimer = setTimeout(() => {
    state.bgWakeupTimer = null;
    if (state.disposed || state.running || host.getSubagentRunner().hasRunningSubagents()) return;
    const currentSessionId = host.getSession().sessionId;
    const notifications: string[] = [];
    const remaining: SteerQueueEntry[] = [];
    for (const item of state.steerQueue) {
      if (item.text.includes("<task-notification>") && (!item.sessionId || item.sessionId === currentSessionId)) {
        notifications.push(item.text);
      } else {
        remaining.push(item);
      }
    }
    if (notifications.length === 0) return;
    state.steerQueue = remaining;
    const envelope: InputEnvelope = {
      id: `bg_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
      kind: "steer",
      content: notifications.join("\n\n"),
      attachments: [],
      sessionId: currentSessionId,
      timestamp: Date.now(),
    };
    void executeControllerEnvelope(host, envelope).catch(() => {});
  }, 250);
}

export function scheduleControllerAutoSessionTitle(
  host: Pick<ControllerTurnRuntimeHost, "config" | "eventBus" | "state" | "getSession">,
  sessionId: string,
  sessionsDir: string,
  provider: LLMProvider,
): void {
  if (SessionStore.hasManualTitle(sessionsDir, sessionId)) return;
  const session = host.getSession();
  const msgs = session.sessionId === sessionId ? session.getActiveViewMessages() : [];
  if (msgs.length === 0) return;

  const userTurnCount = msgs.filter((m) => m.role === "user").length;
  const currentTitle = SessionStore.readAutoTitle(sessionsDir, sessionId) || undefined;
  if (currentTitle && userTurnCount > 1 && userTurnCount % 4 !== 0) return;

  if (!resolveExecutionProfile(host.config).allowBackgroundSideCalls) {
    const ruleTitle = buildLocalRuleSessionTitle(msgs);
    if (ruleTitle && ruleTitle !== currentTitle && SessionStore.setAutoTitle(sessionsDir, sessionId, ruleTitle)) {
      host.eventBus.emit({ type: "session_title_updated", sessionId, title: ruleTitle });
    }
    return;
  }

  host.state.titleGenAbortBySession.get(sessionId)?.abort();
  const ac = new AbortController();
  host.state.titleGenAbortBySession.set(sessionId, ac);
  const seq = (host.state.titleGenSeqBySession.get(sessionId) ?? 0) + 1;
  host.state.titleGenSeqBySession.set(sessionId, seq);

  const titleModel = host.config.fastModel || host.config.model;
  void generateSessionTitle({ provider, model: titleModel, messages: msgs, currentTitle, abortSignal: ac.signal }).then((title) => {
    if (host.state.titleGenSeqBySession.get(sessionId) !== seq) return;
    if (SessionStore.hasManualTitle(sessionsDir, sessionId)) return;
    if (!title || title === currentTitle) return;
    if (SessionStore.setAutoTitle(sessionsDir, sessionId, title)) {
      host.eventBus.emit({ type: "session_title_updated", sessionId, title });
    }
  });
}

function triggerPromptSuggestion(
  host: ControllerTurnRuntimeHost,
  provider: LLMProvider,
  sid: string,
  usage: { promptTokens?: number; cachedTokens?: number },
): void {
  // Never fire speculative side-channel prompts against a local single-slot loopback server
  // (e.g. llama-server -np 1), which would evict the main conversation's KV cache.
  if (!resolveExecutionProfile(host.config).allowBackgroundSideCalls) return;
  const { state } = host;
  state.suggestionAbort?.abort();
  const sugAbort = new AbortController();
  state.suggestionAbort = sugAbort;
  try {
    const built = host.getContextManager().buildPayload(host.getSession(), host.getToolPipeline().getToolSchemas());
    const uncachedTokens = Math.max(0, (usage.promptTokens ?? 0) - (usage.cachedTokens ?? 0));
    void generatePromptSuggestion({
      provider,
      basePayload: built.payload,
      abortSignal: sugAbort.signal,
      lastTurnUncachedTokens: uncachedTokens,
    }).then((suggestion) => {
      if (sugAbort.signal.aborted || state.running) return;
      state.promptSuggestionsBySession.set(sid, suggestion);
      if (suggestion) host.eventBus.emit({ type: "prompt_suggestion", suggestion, sessionId: sid });
    });
  } catch {
    // non-fatal side suggestion
  }
}

export async function enqueueOrRunControllerPrompt(
  host: ControllerTurnRuntimeHost,
  rawPrompt: string,
  extraImages?: ImageAttachment[],
): Promise<void> {
  const incompleteSteps = host.planTracker.getIncompleteSteps();
  const incompletePlanSummary =
    incompleteSteps.length > 0 ? incompleteSteps.map((s) => `- ${s.id} [${s.status}]: ${s.title}`).join("\n") : null;
  const subRunner = host.getSubagentRunner();
  const subSummaries = subRunner.listSummaries();
  const runningSubagentCount = subSummaries.filter((a) => a.status === "running").length;
  const interruptedSubagentSummary = buildSubagentRecoveryReminder(
    subSummaries,
    (id) => subRunner.canRevivePersisted(id),
  );
  const intent = classifyUserInputIntent(rawPrompt, {
    incompletePlanSummary,
    runningSubagentCount,
    interruptedSubagentSummary,
  });

  const promptWithIntent = intent.systemNote ? `${rawPrompt}\n\n${intent.systemNote}` : rawPrompt;
  const shouldAttachTeamDirective =
    host.isAgentTeamEnabled() &&
    intent.kind !== "pure_question" &&
    !promptWithIntent.includes("<agent_team_directive>");
  const promptWithTeam = shouldAttachTeamDirective
    ? `${promptWithIntent}\n\n<agent_team_directive>\nAgent Team Mode is ENABLED (Team Lead workflow — fan out for reads/large subsystems, stay direct for compact tools):\n1. For genuinely large multi-subsystem work or broad parallel research, define minimal shared interface contracts first (or pass \`depends_on\`), then delegate non-overlapping slices via \`delegate_subagent\` (\`use_worktree: true\` for parallel edits). For compact single-package tools (<= 5 files) or quick glue edits, implement directly yourself to avoid 15x coordination overhead unless the user explicitly asks to delegate.\n2. After spawning \`background: true\` subagents, end your turn so they run asynchronously and auto-wake you via \`<task-notification>\` — do NOT immediately block on \`check_subagent(wait=true)\`.\n3. As Team Lead, you retain direct access to \`edit_file\`, \`write_file\`, and \`run_shell\` — handle worktree merges, glue edits, tests, and real one-command entry-point verification directly yourself.\n4. Dispatch a \`Verification\` or \`Code-Reviewer\` subagent only when substantial multi-module changes genuinely warrant an independent fresh-context audit.\n</agent_team_directive>`
    : promptWithIntent;
  const { expandedText, attachments, images } = expandFileMentions(promptWithTeam, host.config.workspaceRoot);
  const inlineDirectives = expandInlineSkillAndMcpMentions(rawPrompt, host.getSkillLoader(), host.getMcpClient());
  const preflight = !host.state.running ? host.buildPreflightContext(rawPrompt, attachments.map((a) => a.path)) : "";
  const directiveSuffix = inlineDirectives.length > 0 ? `\n\n${inlineDirectives.join("\n\n")}` : "";
  const finalExpandedText = `${expandedText}${directiveSuffix}${preflight}`;
  const mergedImages = [...images, ...(extraImages ?? [])];

  const envelope: InputEnvelope = {
    id: `in_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
    kind: host.state.running ? "steer" : "prompt",
    content: finalExpandedText,
    attachments,
    images: mergedImages.length > 0 ? mergedImages : undefined,
    sessionId: host.getSession().sessionId,
    timestamp: Date.now(),
  };

  if (host.state.running) {
    host.state.steerQueue.push({
      text: envelope.content,
      images: envelope.images && envelope.images.length > 0 ? envelope.images : undefined,
      sessionId: envelope.sessionId,
    });
    host.eventBus.emit({
      type: "system_notice",
      level: "info",
      message: `Queued steering message (${host.state.steerQueue.length} pending for next step).`,
    });
    return;
  }

  await executeControllerEnvelope(host, envelope);
}

export async function drainControllerNextTurnAfterFinish(
  host: ControllerTurnRuntimeHost,
  finishedSid: string,
  turnAborted: boolean,
): Promise<void> {
  const { state } = host;
  if (turnAborted) {
    state.steerQueue = state.steerQueue.filter((item) => item.text.includes("<task-notification>"));
    state.followUpQueue = [];
  }
  if (state.steerQueue.some((item) => item.text.includes("<task-notification>"))) {
    scheduleControllerBackgroundWakeup(host);
  }

  const activeSession = host.getSession();
  if (!turnAborted && state.steerQueue.length > 0 && activeSession.sessionId === finishedSid) {
    const matching = drainMatchingControllerSteers(state, activeSession.sessionId, activeSession.sessionId);
    if (matching.length > 0) {
      const nextText = matching.map((i) => i.text).filter(Boolean).join("\n\n");
      const nextImages = matching.flatMap((i) => i.images ?? []).slice(0, 4);
      await executeControllerEnvelope(host, {
        id: `in_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
        kind: "prompt",
        content: nextText || "Describe the attached image(s).",
        attachments: [],
        images: nextImages.length > 0 ? nextImages : undefined,
        sessionId: activeSession.sessionId,
        timestamp: Date.now(),
      });
    }
  } else if (!turnAborted && state.followUpQueue.length > 0 && activeSession.sessionId === finishedSid) {
    const next = state.followUpQueue.shift()!;
    await executeControllerEnvelope(host, next);
  }
}

export async function executeControllerEnvelope(
  host: ControllerTurnRuntimeHost,
  envelope: InputEnvelope,
): Promise<void> {
  const { state } = host;
  const session = host.getSession();
  state.draftSessions.delete(envelope.sessionId);
  host.clearPromptSuggestion(envelope.sessionId);
  state.running = true;
  state.activeTurnSessionId = envelope.sessionId;
  state.activeAbort = new AbortController();
  host.getCheckpointManager().beginTurn(envelope.content, session.getRecordCount());
  let turnAborted = false;

  try {
    const hookNotes = await host.getHookEngine().runSimpleEvent(
      "UserPromptSubmit",
      { prompt: envelope.content, session_id: session.sessionId },
      state.activeAbort.signal,
    );
    const sidForRecall = session.sessionId;
    let surfaced = state.surfacedMemoryTopics.get(sidForRecall);
    if (!surfaced) {
      surfaced = new Set<string>();
      state.surfacedMemoryTopics.set(sidForRecall, surfaced);
    }
    const relevantMemories = host.getMemoryStore().buildRelevantMemoriesBlock(envelope.content, surfaced, 3);
    const promptParts = [envelope.content];
    if (relevantMemories) promptParts.push(relevantMemories);
    if (hookNotes.length > 0) promptParts.push(`<hook-context>\n${hookNotes.join("\n")}\n</hook-context>`);

    const turnResult = await host.getReActLoop().runTurn(
      session,
      promptParts.join("\n\n"),
      state.activeAbort.signal,
      envelope.images,
    );
    if (turnResult.aborted || state.activeAbort.signal.aborted) turnAborted = true;

    if (!turnResult.aborted && host.permissionGate.getMode() !== "plan") {
      const snapshotMessages = session.getActiveViewMessages();
      const sid = session.sessionId;
      const memStore = host.getMemoryStore();
      const prov = host.getProvider();
      const cfgSnap = { model: host.config.model, fastModel: host.config.fastModel };

      void host.autoMemoryExtractor
        .extractIfEligible({
          sessionId: sid,
          messages: snapshotMessages,
          memoryStore: memStore,
          provider: prov,
          config: cfgSnap,
          onSaved: (savedTopics) => {
            const surfacedSet = state.surfacedMemoryTopics.get(sid);
            if (surfacedSet) for (const t of savedTopics) surfacedSet.delete(t.toLowerCase());
            host.eventBus.emit({ type: "system_notice", level: "info", message: `Auto-saved durable memory (${savedTopics.join(", ")})` });
          },
        })
        .catch(() => {})
        .finally(() => {
          void host.autoDream.maybeDream({
            memoryStore: memStore,
            sessionsDir: host.config.sessionsDir,
            currentSessionId: sid,
            provider: prov,
            model: host.config.model,
            fastModel: host.config.fastModel,
            onCompleted: (dreamRes) => {
              if (dreamRes.upsertedTopics.length > 0 || dreamRes.removedTopics.length > 0) {
                host.eventBus.emit({
                  type: "system_notice",
                  level: "info",
                  message: `AutoDream improved durable memory (updated: ${dreamRes.upsertedTopics.join(", ") || "none"}; pruned: ${dreamRes.removedTopics.join(", ") || "none"})`,
                });
              }
            },
          });
        });

      if (state.interactiveSuggestionsEnabled && turnResult.finalText.trim().length > 0) {
        scheduleControllerAutoSessionTitle(host, sid, host.config.sessionsDir, prov);
        triggerPromptSuggestion(host, prov, sid, turnResult.usage);
      }
    }
  } catch (err) {
    host.eventBus.emit({ type: "error", message: (err as Error).message, recoverable: true });
  } finally {
    const finishedSid = state.activeTurnSessionId ?? host.getSession().sessionId;
    state.running = false;
    state.activeTurnSessionId = null;
    state.activeAbort = null;
    await drainControllerNextTurnAfterFinish(host, finishedSid, turnAborted);
  }
}

export async function retryControllerLastTurn(
  host: ControllerTurnRuntimeHost,
  mode: "continue" | "regenerate" = "continue",
  acpEngine?: AcpChatEngineRequest | null,
): Promise<{ ok: boolean; error?: string }> {
  const { state } = host;
  if (state.running) return { ok: false, error: "当前仍有任务在运行中，请等待完成或先停止后再重试。" };
  const session = host.getSession();
  await session.flush();
  const resolvedAcp = resolveAcpRetryEngine(session.sessionDir, acpEngine, host.getActiveAcpEngine());
  if (resolvedAcp) {
    const prep = prepareAcpRetryPrompt(session, mode);
    if (!prep) return { ok: false, error: "当前会话没有可重试的消息。" };
    await host.submitAcpTurn(prep.text, resolvedAcp, prep.images, { skipAppendUserMessage: true });
    return { ok: true };
  }

  const records = session.getRecords();
  let newCount = records.length;
  while (newCount > 1 && records[newCount - 1]?.type === "notice") newCount -= 1;
  if (mode === "regenerate" && newCount > 1) {
    const tail = records[newCount - 1];
    if (tail?.type === "message" && tail.message.role === "assistant" && (!tail.message.toolCalls || tail.message.toolCalls.length === 0)) {
      newCount -= 1;
    }
  }
  if (newCount < records.length) session.truncateToRecordCount(newCount);
  if (session.getActiveViewMessages().length === 0) return { ok: false, error: "当前会话没有可重试的消息。" };

  state.suggestionAbort?.abort();
  state.promptSuggestionsBySession.delete(session.sessionId);

  state.running = true;
  state.activeTurnSessionId = session.sessionId;
  state.activeAbort = new AbortController();
  let turnAborted = false;

  try {
    const turnResult = await host.getReActLoop().runTurn(session, "", state.activeAbort.signal, undefined, { skipAppendUserMessage: true });
    if (turnResult.aborted || state.activeAbort.signal.aborted) turnAborted = true;
    if (!turnResult.aborted && host.permissionGate.getMode() !== "plan" && state.interactiveSuggestionsEnabled && turnResult.finalText.trim().length > 0) {
      triggerPromptSuggestion(host, host.getProvider(), session.sessionId, turnResult.usage);
    }
    return { ok: true };
  } catch (err) {
    if (state.activeAbort?.signal.aborted) turnAborted = true;
    const message = (err as Error).message || String(err);
    host.eventBus.emit({ type: "error", message, recoverable: true });
    return { ok: false, error: message };
  } finally {
    const finishedSid = state.activeTurnSessionId ?? session.sessionId;
    state.running = false;
    state.activeTurnSessionId = null;
    state.activeAbort = null;
    await drainControllerNextTurnAfterFinish(host, finishedSid, turnAborted);
  }
}
