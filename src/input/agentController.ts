import crypto from "node:crypto";
import type {
  DanCoderConfig,
  InputEnvelope,
  LLMProvider,
  PermissionMode,
  ReasoningEffort,
  SandboxBackend,
  SandboxMode,
} from "../contracts/types.js";
import { AgentEventBus } from "../core/eventBus.js";
import { ContextManager } from "../core/contextManager.js";
import { OpenAICompatProvider } from "../core/llmProvider.js";
import { AnthropicNativeProvider } from "../core/anthropicProvider.js";
import { estimateUsageCostUsd } from "../core/costEstimator.js";
import { ReActLoop } from "../core/reactLoop.js";
import { SessionStore } from "../core/sessionStore.js";
import { createBuiltinTools } from "../tools/builtinTools.js";
import { createWebTools } from "../tools/webTools.js";
import { HookEngine } from "../tools/hookEngine.js";
import { PermissionGate } from "../tools/permissionGate.js";
import { createSandboxBackend } from "../tools/sandbox.js";
import { ToolPipeline } from "../tools/toolPipeline.js";
import { SkillLoader } from "../extensions/skillLoader.js";
import { MemoryStore } from "../extensions/memoryStore.js";
import { McpClientManager } from "../extensions/mcpClient.js";
import { PlanTracker } from "../extensions/planTracker.js";
import { CheckpointManager } from "../extensions/checkpointManager.js";
import { SubagentRunner } from "../extensions/subagentRunner.js";
import { PluginLoader } from "../extensions/pluginLoader.js";
import { DiagnosticsEngine } from "../extensions/lspDiagnostics.js";
import { BackgroundTaskManager } from "../extensions/backgroundTaskManager.js";
import { RepoMapEngine } from "../extensions/repoMap.js";
import { resolveSafePath } from "../tools/sandbox.js";
import { saveUserProviderProfile } from "./configLoader.js";
import { expandFileMentions } from "./mentionExpander.js";
import { handleSlashCommand } from "./slashCommands.js";

/**
 * Node: entry_input (Full-Duplex Input Router, Queue & Agent Controller)
 * Coordinates bootstrap, /commands, !shell, @mentions, mid-turn Steer queue,
 * ReActLoop execution, and Stop Hook finalization.
 */
export class AgentController {
  readonly eventBus: AgentEventBus;
  readonly hookEngine: HookEngine;
  readonly permissionGate: PermissionGate;
  readonly skillLoader: SkillLoader;
  readonly memoryStore: MemoryStore;
  readonly mcpClient: McpClientManager;
  readonly planTracker: PlanTracker;
  readonly checkpointManager: CheckpointManager;
  readonly subagentRunner: SubagentRunner;
  readonly pluginLoader: PluginLoader;
  readonly diagnosticsEngine: DiagnosticsEngine;
  readonly backgroundTasks: BackgroundTaskManager;
  readonly repoMapEngine: RepoMapEngine;
  readonly contextManager: ContextManager;
  private sandbox: SandboxBackend;
  private toolPipeline: ToolPipeline;
  private provider: LLMProvider;
  private reactLoop: ReActLoop;
  private session: SessionStore;

  private running = false;
  private activeAbort: AbortController | null = null;
  private steerQueue: string[] = [];
  private followUpQueue: InputEnvelope[] = [];
  private cachedModels: string[] | null = null;
  private exitHandler?: () => void;

  constructor(
    public readonly config: DanCoderConfig,
    options?: {
      provider?: LLMProvider;
      resumeSessionId?: string;
      onExit?: () => void;
    },
  ) {
    this.exitHandler = options?.onExit;
    this.eventBus = new AgentEventBus();
    this.hookEngine = new HookEngine(config.workspaceRoot, config.hooks);
    this.permissionGate = new PermissionGate(config.permissionMode, this.eventBus, config.permissions);
    this.skillLoader = new SkillLoader(config.workspaceRoot);
    this.memoryStore = new MemoryStore(config.workspaceRoot);
    this.mcpClient = new McpClientManager(config.mcpServers);
    this.contextManager = new ContextManager(config, [
      this.skillLoader.buildPromptSection(),
      this.memoryStore.buildPromptSection(),
    ]);
    this.sandbox = createSandboxBackend(config);
    this.session = new SessionStore(
      config.sessionsDir,
      config.workspaceRoot,
      config.model,
      options?.resumeSessionId,
    );
    this.planTracker = new PlanTracker(
      this.session.sessionDir,
      this.eventBus,
      () => this.permissionGate.getMode(),
      (mode: PermissionMode) => {
        this.config.permissionMode = mode;
        this.permissionGate.setMode(mode);
      },
    );
    this.checkpointManager = new CheckpointManager(
      config.workspaceRoot,
      this.session.sessionDir,
    );
    this.pluginLoader = new PluginLoader(config.workspaceRoot, this.hookEngine);
    this.diagnosticsEngine = new DiagnosticsEngine(config.workspaceRoot);
    this.backgroundTasks = new BackgroundTaskManager(config.workspaceRoot);
    this.repoMapEngine = new RepoMapEngine(config.workspaceRoot);

    // Copy-On-Write file snapshot before any write_file / edit_file executes
    this.hookEngine.registerPreTool(({ toolName, args }) => {
      if ((toolName === "write_file" || toolName === "edit_file") && typeof args.path === "string") {
        try {
          const abs = resolveSafePath(this.config.workspaceRoot, args.path);
          this.checkpointManager.snapshotFileBeforeMutation(abs);
        } catch {
          // Path escape will be caught and rejected by the tool itself
        }
      }
      return { action: "allow" };
    });

    // Immediate post-edit syntax/type diagnostics (JSON / Python / TypeScript)
    this.hookEngine.registerPostTool(async ({ toolName, args, isError }) => {
      if (isError) return;
      if ((toolName === "write_file" || toolName === "edit_file") && typeof args.path === "string") {
        const notes = await this.diagnosticsEngine.diagnoseFile(args.path);
        if (notes.length > 0) return { extraNotes: notes };
      }
    });

    this.provider = options?.provider ?? this.buildProvider();

    this.subagentRunner = new SubagentRunner({
      config: this.config,
      getProvider: () => this.provider,
      getSandbox: () => this.sandbox,
      hookEngine: this.hookEngine,
      parentPermissionGate: this.permissionGate,
      parentEventBus: this.eventBus,
      getParentSessionDir: () => this.session.sessionDir,
    });

    this.toolPipeline = this.createPipeline();
    this.reactLoop = this.createLoop();
  }

  private buildProvider(): LLMProvider {
    const isAnthropic =
      this.config.protocol === "anthropic" ||
      this.config.baseUrl.toLowerCase().includes("anthropic.com");
    if (isAnthropic) {
      return new AnthropicNativeProvider({
        apiKey: this.config.apiKey,
        baseUrl: this.config.baseUrl,
      });
    }
    return new OpenAICompatProvider({
      apiKey: this.config.apiKey,
      baseUrl: this.config.baseUrl,
    });
  }

  private createPipeline(): ToolPipeline {
    const tools = [
      ...createBuiltinTools(),
      ...createWebTools(),
      ...this.repoMapEngine.createTools(),
      this.skillLoader.createTool(),
      ...this.memoryStore.createTools(),
      this.planTracker.createTool(),
      this.planTracker.createExitPlanTool(),
      ...this.subagentRunner.createTools(),
      ...this.backgroundTasks.createTools(),
      ...this.pluginLoader.getTools(),
      ...this.mcpClient.createToolDefinitions(),
    ];
    return new ToolPipeline(
      this.config,
      tools,
      this.hookEngine,
      this.permissionGate,
      this.sandbox,
      this.eventBus,
      () => this.session.outputsDir,
      () => this.session.sessionId,
    );
  }

  private createLoop(): ReActLoop {
    return new ReActLoop(
      this.config,
      this.contextManager,
      this.provider,
      this.toolPipeline,
      this.eventBus,
      () => this.steerQueue.splice(0),
      () => this.steerQueue.length + this.followUpQueue.length,
      () => {
        const rem = this.planTracker.buildDynamicReminder(this.permissionGate.getMode());
        return rem ? [rem] : [];
      },
    );
  }

  async start(): Promise<void> {
    const plugins = await this.pluginLoader.loadAll();
    const loadedPlugins = plugins.filter((p) => !p.error);
    if (this.pluginLoader.getTools().length > 0) {
      this.toolPipeline.registerTools(this.pluginLoader.getTools());
    }
    if (loadedPlugins.length > 0) {
      this.eventBus.emit({
        type: "system_notice",
        level: "info",
        message: `Loaded ${loadedPlugins.length} plugin(s) (${this.pluginLoader.getTools().length} tool(s), ${this.pluginLoader.getCommands().length} command(s)).`,
      });
    }
    for (const p of plugins.filter((x) => x.error)) {
      this.eventBus.emit({
        type: "system_notice",
        level: "warn",
        message: `Plugin "${p.name}" failed to load: ${p.error}`,
      });
    }

    if (this.config.mcpServers.length > 0) {
      const mcpRes = await this.mcpClient.connectAll();
      if (mcpRes.toolCount > 0) {
        this.toolPipeline.registerTools(this.mcpClient.createToolDefinitions());
        this.eventBus.emit({
          type: "system_notice",
          level: "info",
          message: `Connected ${mcpRes.connectedCount} MCP server(s), registered ${mcpRes.toolCount} tool(s).`,
        });
      }
      for (const err of mcpRes.errors) {
        this.eventBus.emit({ type: "system_notice", level: "warn", message: err });
      }
    }

    const notes = await this.hookEngine.runSimpleEvent("SessionStart", {
      session_id: this.session.sessionId,
      workspace_root: this.config.workspaceRoot,
    });
    for (const note of notes) {
      this.eventBus.emit({ type: "system_notice", level: "info", message: note });
    }
  }

  dispose(): void {
    this.interrupt();
    this.subagentRunner.abortAll();
    this.backgroundTasks.stopAll();
    this.sandbox.dispose?.();
    this.mcpClient.closeAll();
  }

  isRunning(): boolean {
    return this.running;
  }

  getSessionId(): string {
    return this.session.sessionId;
  }

  getQueueLength(): number {
    return this.steerQueue.length + this.followUpQueue.length;
  }

  cyclePermissionMode(): PermissionMode {
    const order: PermissionMode[] = ["default", "auto-edit", "plan"];
    const cur = this.permissionGate.getMode();
    const next = order[(order.indexOf(cur) + 1) % order.length];
    this.config.permissionMode = next;
    this.permissionGate.setMode(next);
    return next;
  }

  private maskKey(key: string): string {
    if (!key) return "(not set)";
    if (key.length <= 10) return "***";
    return `${key.slice(0, 6)}...${key.slice(-4)}`;
  }

  updateProviderRuntime(opts: {
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    protocol?: "openai" | "anthropic";
  }): void {
    if (opts.baseUrl) this.config.baseUrl = opts.baseUrl;
    if (opts.apiKey !== undefined) this.config.apiKey = opts.apiKey;
    if (opts.model) this.config.model = opts.model;
    if (opts.protocol) this.config.protocol = opts.protocol;
    this.cachedModels = null;
    this.provider = this.buildProvider();
    this.reactLoop = this.createLoop();
  }

  async listAvailableModels(forceRefresh = false): Promise<string[]> {
    if (!forceRefresh && this.cachedModels && this.cachedModels.length > 0) {
      return this.cachedModels;
    }
    try {
      if (this.provider.listModels) {
        const fetched = await this.provider.listModels();
        if (fetched.length > 0) {
          this.cachedModels = fetched.includes(this.config.model)
            ? fetched
            : [this.config.model, ...fetched];
          return this.cachedModels;
        }
      }
    } catch {
      // Fallback to current model if /models endpoint is unavailable
    }
    this.cachedModels = [this.config.model];
    return this.cachedModels;
  }

  interrupt(): void {
    if (this.activeAbort && !this.activeAbort.signal.aborted) {
      this.activeAbort.abort();
      this.eventBus.emit({
        type: "system_notice",
        level: "warn",
        message: "Interrupt signal sent; stopping active step...",
      });
    }
  }

  /**
   * Main entry point for user input from Ink TUI or Headless CLI.
   */
  async submitInput(rawInput: string): Promise<void> {
    const trimmed = rawInput.trim();
    if (!trimmed) return;

    // 1. Direct shell passthrough (!cmd)
    if (trimmed.startsWith("!")) {
      const cmd = trimmed.slice(1).trim();
      if (!cmd) return;
      const res = await this.sandbox.exec(cmd, {
        cwd: this.config.workspaceRoot,
        timeoutMs: this.config.toolTimeoutMs,
      });
      const out = [res.stdout.trimEnd(), res.stderr.trimEnd()].filter(Boolean).join("\n");
      this.eventBus.emit({
        type: "system_notice",
        level: res.exitCode === 0 ? "info" : "warn",
        message: `! ${cmd} (exit ${res.exitCode})\n${out || "(no output)"}`,
      });
      return;
    }

    // 2. Slash commands (/...)
    if (trimmed.startsWith("/")) {
      const res = await handleSlashCommand(trimmed, {
        workspaceRoot: this.config.workspaceRoot,
        sessionsDir: this.config.sessionsDir,
        getModel: () => this.config.model,
        setModel: (m) => {
          this.config.model = m;
        },
        getReasoningEffort: () => this.config.reasoningEffort,
        setReasoningEffort: (effort: ReasoningEffort) => {
          this.config.reasoningEffort = effort;
        },
        getPermissionMode: () => this.permissionGate.getMode(),
        setPermissionMode: (mode: PermissionMode) => {
          this.config.permissionMode = mode;
          this.permissionGate.setMode(mode);
        },
        getSandboxMode: () => this.config.sandboxMode,
        setSandboxMode: (mode: SandboxMode) => {
          this.config.sandboxMode = mode;
          this.sandbox = createSandboxBackend(this.config);
          this.toolPipeline = this.createPipeline();
          this.reactLoop = this.createLoop();
        },
        clearSession: () => {
          this.session = new SessionStore(
            this.config.sessionsDir,
            this.config.workspaceRoot,
            this.config.model,
          );
          this.planTracker.switchSessionDir(this.session.sessionDir);
          this.checkpointManager.switchSessionDir(this.session.sessionDir);
        },
        resumeSession: (id: string) => {
          const all = SessionStore.listSessions(this.config.sessionsDir);
          if (!all.some((s) => s.sessionId === id)) return false;
          this.session = new SessionStore(
            this.config.sessionsDir,
            this.config.workspaceRoot,
            this.config.model,
            id,
          );
          this.planTracker.switchSessionDir(this.session.sessionDir);
          this.checkpointManager.switchSessionDir(this.session.sessionDir);
          return true;
        },
        compactSession: async (focus?: string) => {
          return this.contextManager.compact(this.session, this.provider, focus);
        },
        getContextSummary: () => {
          const built = this.contextManager.buildPayload(
            this.session,
            this.toolPipeline.getToolSchemas(),
          );
          const u = this.reactLoop.getCumulativeUsage();
          const pct = Math.round((built.estimatedTokens / this.config.maxContextTokens) * 100);
          const usd = estimateUsageCostUsd(this.config.model, u);
          return [
            `Session: ${this.session.sessionId}`,
            `Model: ${this.config.model} (effort: ${this.config.reasoningEffort}, protocol: ${this.provider.name}) | Mode: ${this.permissionGate.getMode()} | Sandbox: ${this.config.sandboxMode}`,
            `Estimated Context: ~${built.estimatedTokens} / ${this.config.maxContextTokens} tokens (${pct}%)`,
            `Cumulative Usage: prompt=${u.promptTokens}, completion=${u.completionTokens}, cached=${u.cachedTokens ?? 0}, total=${u.totalTokens}`,
            `Estimated Cost: ~$${usd.toFixed(4)} USD`,
          ].join("\n");
        },
        listToolsSummary: () => {
          return this.toolPipeline
            .listTools()
            .map((t) => `  ${t.name.padEnd(12)} [${t.readOnly ? "read-only" : t.riskLevel}] ${t.description}`)
            .join("\n");
        },
        listHooksSummary: () => {
          const rules = this.hookEngine.getRules();
          if (rules.length === 0) return "No external hooks configured in .dancoder/settings.json.";
          return rules
            .map((r) => `  [${r.event}] matcher=${r.matcher ?? "*"} -> ${r.command}`)
            .join("\n");
        },
        listSkillsSummary: () => {
          this.skillLoader.reload();
          const list = this.skillLoader.listSkills();
          if (list.length === 0) {
            return "No skills found. Add .dancoder/skills/<name>/SKILL.md or ~/.dancoder/skills/<name>/SKILL.md.";
          }
          return list
            .map((s) => `  /${s.name.padEnd(18)} [${s.scope}] ${s.description}`)
            .join("\n");
        },
        resolveSkillPrompt: (name: string, arg: string) => {
          const body = this.skillLoader.readSkillBody(name);
          if (!body) return null;
          return [
            `Follow the instructions of skill "/${name}" below:`,
            `<skill name="${name}">\n${body}\n</skill>`,
            arg ? `User request: ${arg}` : "Apply this skill to the current workspace.",
          ].join("\n\n");
        },
        handleMemoryCommand: (arg: string) => {
          const parts = arg.trim().split(/\s+/);
          if (parts[0] === "add" && parts.length >= 3) {
            const topic = parts[1];
            const note = parts.slice(2).join(" ");
            this.memoryStore.writeTopic(topic, note.slice(0, 120), note, true);
            return `Saved memory under topic "${topic}" and updated MEMORY.md.`;
          }
          const idx = this.memoryStore.readIndex();
          return idx
            ? `${idx}\n\n(Use /memory add <topic> <note> to add a memory)`
            : "No persistent memories yet. Use /memory add <topic> <note> or ask the agent to remember something.";
        },
        listMcpSummary: () => this.mcpClient.getStatusSummary(),
        listPluginsSummary: () => this.pluginLoader.getStatusSummary(),
        handleSubagentsCommand: (arg: string) => this.subagentRunner.getSummary(arg),
        handleTasksCommand: (arg: string) => this.backgroundTasks.getSummary(arg),
        handleRepoMapCommand: (arg: string) => this.repoMapEngine.buildRepoMap(arg || undefined),
        executePluginCommand: (name: string, arg: string) =>
          this.pluginLoader.executeCommand(name, arg),
        getPlanSummary: () => {
          const p = this.planTracker.getPlan();
          return p ? this.planTracker.renderMarkdown(p) : null;
        },
        handleRewindCommand: (arg: string) => {
          const id = arg.trim();
          const list = this.checkpointManager.listCheckpoints();
          if (!id || id === "list") {
            if (list.length === 0) return "No checkpoints recorded in this session yet.";
            const lines = list.map((cp) => {
              const fileCount = Object.keys(cp.files).length;
              return `  ${cp.id}  [Turn ${cp.turnIndex}, ${fileCount} file(s)]  ${cp.promptPreview}`;
            });
            return `Available Checkpoints (use /rewind <id>):\n${lines.join("\n")}`;
          }
          const res = this.checkpointManager.rewindTo(id);
          if (!res) return `Checkpoint "${id}" not found. Run /rewind to list available checkpoints.`;
          this.session.truncateToRecordCount(res.targetRecordCount);
          const parts = [
            `Rewound to before Turn "${res.promptPreview}" (${res.checkpointId}).`,
            res.restoredFiles.length > 0 ? `  Restored files: ${res.restoredFiles.join(", ")}` : "",
            res.deletedFiles.length > 0 ? `  Deleted newly created files: ${res.deletedFiles.join(", ")}` : "",
            res.restoredFiles.length === 0 && res.deletedFiles.length === 0
              ? "  (Conversation history rewound; no files were modified in those turns.)"
              : "",
          ].filter(Boolean);
          return parts.join("\n");
        },
        handleProviderCommand: (arg: string) => {
          const parts = arg.trim().split(/\s+/).filter(Boolean);
          const sub = (parts[0] ?? "").toLowerCase();

          if (!sub || sub === "list") {
            const profiles = this.config.providers
              .map((p) => `  ${p.name.padEnd(12)} ${p.baseUrl}${p.defaultModel ? ` (${p.defaultModel})` : ""}`)
              .join("\n");
            return [
              `Active Provider:`,
              `  baseUrl : ${this.config.baseUrl}`,
              `  apiKey  : ${this.maskKey(this.config.apiKey)}`,
              `  model   : ${this.config.model}`,
              ``,
              `Available Profiles (/provider use <name>):`,
              profiles,
              ``,
              `Usage:`,
              `  /provider use <name>`,
              `  /provider set <baseUrl> [apiKey] [model]`,
              `  /provider save <name>`,
            ].join("\n");
          }

          if (sub === "use" && parts[1]) {
            const name = parts[1].toLowerCase();
            const found = this.config.providers.find((p) => p.name.toLowerCase() === name);
            if (!found) {
              return `Provider profile "${parts[1]}" not found. Run /provider to see available profiles.`;
            }
            this.updateProviderRuntime({
              baseUrl: found.baseUrl,
              apiKey: found.apiKey ?? this.config.apiKey,
              model: found.defaultModel ?? this.config.model,
              protocol: found.protocol ?? "openai",
            });
            return `Switched provider to "${found.name}" (${this.config.baseUrl}, model=${this.config.model}). Run /model to pick models from this provider.`;
          }

          if (sub === "set" && parts[1]) {
            const [, baseUrl, apiKey, model] = parts;
            this.updateProviderRuntime({
              baseUrl,
              apiKey: apiKey ?? this.config.apiKey,
              model: model ?? this.config.model,
            });
            return `Updated active provider:\n  baseUrl : ${this.config.baseUrl}\n  apiKey  : ${this.maskKey(this.config.apiKey)}\n  model   : ${this.config.model}`;
          }

          if (sub === "save" && parts[1]) {
            const name = parts[1];
            const profile = {
              name,
              baseUrl: this.config.baseUrl,
              apiKey: this.config.apiKey || undefined,
              defaultModel: this.config.model,
            };
            const savedTo = saveUserProviderProfile(profile);
            const idx = this.config.providers.findIndex(
              (p) => p.name.toLowerCase() === name.toLowerCase(),
            );
            if (idx >= 0) this.config.providers[idx] = profile;
            else this.config.providers.push(profile);
            return `Saved provider profile "${name}" to ${savedTo}.`;
          }

          return `Invalid /provider syntax. Use:\n  /provider\n  /provider use <name>\n  /provider set <baseUrl> [apiKey] [model]\n  /provider save <name>`;
        },
        requestExit: () => {
          this.dispose();
          this.exitHandler?.();
        },
      });

      if (res.output) {
        this.eventBus.emit({ type: "system_notice", level: "info", message: res.output });
      }
      if (!res.expandedPrompt) return;
      // Custom command expanded into a prompt; continue to prompt execution
      await this.enqueueOrRunPrompt(res.expandedPrompt);
      return;
    }

    // 3. Normal prompt (expand @file mentions)
    await this.enqueueOrRunPrompt(trimmed);
  }

  private async enqueueOrRunPrompt(rawPrompt: string): Promise<void> {
    const { expandedText, attachments, images } = expandFileMentions(
      rawPrompt,
      this.config.workspaceRoot,
    );

    const envelope: InputEnvelope = {
      id: `in_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
      kind: this.running ? "steer" : "prompt",
      content: expandedText,
      attachments,
      images,
      sessionId: this.session.sessionId,
      timestamp: Date.now(),
    };

    // Full-duplex: if already running, enqueue as mid-turn steer note
    if (this.running) {
      this.steerQueue.push(envelope.content);
      this.eventBus.emit({
        type: "system_notice",
        level: "info",
        message: `Queued steering message (${this.steerQueue.length} pending for next step).`,
      });
      return;
    }

    await this.executeEnvelope(envelope);
  }

  private async executeEnvelope(envelope: InputEnvelope): Promise<void> {
    this.running = true;
    this.activeAbort = new AbortController();
    this.checkpointManager.beginTurn(envelope.content, this.session.getRecordCount());

    try {
      const hookNotes = await this.hookEngine.runSimpleEvent("UserPromptSubmit", {
        prompt: envelope.content,
        session_id: this.session.sessionId,
      });
      const finalPrompt =
        hookNotes.length > 0
          ? `${envelope.content}\n\n<hook-context>\n${hookNotes.join("\n")}\n</hook-context>`
          : envelope.content;

      const result = await this.reactLoop.runTurn(
        this.session,
        finalPrompt,
        this.activeAbort.signal,
        envelope.images,
      );

      // Run Stop Hook if not aborted
      if (!result.aborted) {
        const stopRes = await this.hookEngine.runStop(result.finalText, result.aborted);
        if (stopRes.block && stopRes.reason) {
          this.eventBus.emit({
            type: "system_notice",
            level: "warn",
            message: `Stop hook requested continuation: ${stopRes.reason}`,
          });
          await this.reactLoop.runTurn(
            this.session,
            `<stop-hook-feedback>${stopRes.reason}</stop-hook-feedback>`,
            this.activeAbort.signal,
          );
        }
      }
    } catch (err) {
      this.eventBus.emit({
        type: "error",
        message: (err as Error).message,
        recoverable: true,
      });
    } finally {
      this.running = false;
      this.activeAbort = null;

      // Consume any remaining steer/follow-up messages that arrived near turn end
      if (this.steerQueue.length > 0) {
        const nextText = this.steerQueue.splice(0).join("\n\n");
        const nextEnv: InputEnvelope = {
          id: `in_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
          kind: "prompt",
          content: nextText,
          attachments: [],
          sessionId: this.session.sessionId,
          timestamp: Date.now(),
        };
        await this.executeEnvelope(nextEnv);
      } else if (this.followUpQueue.length > 0) {
        const next = this.followUpQueue.shift()!;
        await this.executeEnvelope(next);
      }
    }
  }
}
