import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { z } from "zod";
import type {
  DanCoderConfig,
  ImageAttachment,
  InputEnvelope,
  LLMProvider,
  PermissionMode,
  ReasoningEffort,
  SandboxBackend,
  SandboxMode,
  TokenUsage,
  ToolDefinition,
} from "../contracts/types.js";
import { AgentEventBus } from "../core/eventBus.js";
import { ContextManager } from "../core/contextManager.js";
import { OpenAICompatProvider } from "../core/llmProvider.js";
import { AnthropicNativeProvider } from "../core/anthropicProvider.js";
import { OpenAIResponsesProvider } from "../core/responsesProvider.js";
import { GeminiNativeProvider } from "../core/geminiProvider.js";
import { estimateUsageCostUsd } from "../core/costEstimator.js";
import { ReActLoop } from "../core/reactLoop.js";
import { SessionStore } from "../core/sessionStore.js";
import { createBuiltinTools } from "../tools/builtinTools.js";
import { createWebTools } from "../tools/webTools.js";
import { createImageGenTool } from "../tools/imageGenTool.js";
import { createComputerUseTools, loadComputerUseConfig } from "../tools/computerUseTool.js";
import { HookEngine } from "../tools/hookEngine.js";
import { PermissionGate } from "../tools/permissionGate.js";
import { createSandboxBackend } from "../tools/sandbox.js";
import { ToolPipeline } from "../tools/toolPipeline.js";
import { BrowserController } from "../tools/browserController.js";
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
import { PersistentLspManager } from "../extensions/persistentLsp.js";
import { resolveSafePath } from "../tools/sandbox.js";
import {
  getProjectSessionsDir,
  removeProjectAllowRule,
  saveProjectAllowRule,
  saveProjectSettings,
  saveUserProviderProfile,
  saveUserSettings,
} from "./configLoader.js";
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
  skillLoader: SkillLoader;
  memoryStore: MemoryStore;
  readonly mcpClient: McpClientManager;
  readonly planTracker: PlanTracker;
  checkpointManager: CheckpointManager;
  readonly subagentRunner: SubagentRunner;
  readonly pluginLoader: PluginLoader;
  diagnosticsEngine: DiagnosticsEngine;
  readonly backgroundTasks: BackgroundTaskManager;
  repoMapEngine: RepoMapEngine;
  persistentLsp: PersistentLspManager;
  readonly browserController: BrowserController;
  contextManager: ContextManager;
  private sandbox: SandboxBackend;
  private toolPipeline: ToolPipeline;
  private provider: LLMProvider;
  private reactLoop: ReActLoop;
  private session: SessionStore;

  private running = false;
  private agentTeamEnabled = false;
  private activeAbort: AbortController | null = null;
  private steerQueue: string[] = [];
  private followUpQueue: InputEnvelope[] = [];
  private cachedModels: string[] | null = null;
  private exitHandler?: () => void;
  private readonly defaultPermissionMode: PermissionMode;
  private sessionPermissionModes = new Map<string, PermissionMode>();

  constructor(
    public readonly config: DanCoderConfig,
    options?: {
      provider?: LLMProvider;
      resumeSessionId?: string;
      onExit?: () => void;
    },
  ) {
    this.exitHandler = options?.onExit;
    this.defaultPermissionMode = config.permissionMode;
    this.eventBus = new AgentEventBus();
    this.hookEngine = new HookEngine(config.workspaceRoot, config.hooks);
    this.permissionGate = new PermissionGate(
      config.permissionMode,
      this.eventBus,
      config.permissions,
      (rule: string) => {
        const savedPath = saveProjectAllowRule(this.config.workspaceRoot, rule);
        this.eventBus.emit({
          type: "system_notice",
          level: "info",
          message: `Persisted allow rule "${rule}" to ${savedPath}.`,
        });
      },
    );
    this.skillLoader = new SkillLoader(config.workspaceRoot);
    this.memoryStore = new MemoryStore(config.workspaceRoot);
    this.mcpClient = new McpClientManager(config.mcpServers);
    this.repoMapEngine = new RepoMapEngine(config.workspaceRoot);
    this.contextManager = new ContextManager(config, [
      this.skillLoader.buildPromptSection(),
      this.memoryStore.buildPromptSection(),
      this.repoMapEngine.buildCompactArchitectureHint(12),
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
        this.applySessionPermissionMode(mode, true);
      },
    );
    this.checkpointManager = new CheckpointManager(
      config.workspaceRoot,
      this.session.sessionDir,
    );
    this.pluginLoader = new PluginLoader(config.workspaceRoot, this.hookEngine, {
      eventBus: this.eventBus,
      disabledPlugins: config.disabledPlugins,
      pluginConfigs: config.pluginConfigs,
    });
    this.diagnosticsEngine = new DiagnosticsEngine(config.workspaceRoot);
    this.backgroundTasks = new BackgroundTaskManager(config.workspaceRoot);
    this.persistentLsp = new PersistentLspManager(config.workspaceRoot, config.lspServers ?? []);

    // Expose core host services to Mini-Cordis plugins via ctx.getService(...)
    this.pluginLoader.registerService("eventBus", this.eventBus);
    this.pluginLoader.registerService("sandbox", this.sandbox);
    this.pluginLoader.registerService("lsp", this.persistentLsp);
    this.pluginLoader.registerService("repoMap", this.repoMapEngine);
    this.pluginLoader.registerService("config", this.config);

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

    // Immediate post-edit syntax/type diagnostics (Persistent LSP -> fallback DiagnosticsEngine)
    this.hookEngine.registerPostTool(async ({ toolName, args, isError }) => {
      if (isError) return;
      if ((toolName === "write_file" || toolName === "edit_file") && typeof args.path === "string") {
        try {
          const lspNotes = await this.persistentLsp.diagnoseFile(args.path);
          if (lspNotes.length > 0) return { extraNotes: lspNotes };
          const notes = await this.diagnosticsEngine.diagnoseFile(args.path);
          if (notes.length > 0) return { extraNotes: notes };
        } catch {
          // Post-write diagnostics must never fail or crash a completed file write
        }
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
    this.browserController = new BrowserController(this.toolPipeline, this.config.workspaceRoot);
    this.pluginLoader.setToolSyncHandlers(
      (tool) => this.toolPipeline.registerTools([tool]),
      (toolName) => this.toolPipeline.unregisterTool(toolName),
    );
    this.reactLoop = this.createLoop();
    this.reactLoop.setCumulativeUsage(this.session.getCumulativeUsage());
  }

  private buildProvider(): LLMProvider {
    const isAnthropic =
      this.config.protocol === "anthropic" ||
      this.config.baseUrl.toLowerCase().includes("anthropic.com");
    const proxy = {
      proxyMode: this.config.proxyMode,
      proxyUrl: this.config.proxyUrl,
    };
    if (this.config.protocol === "openai-responses") {
      return new OpenAIResponsesProvider({
        apiKey: this.config.apiKey,
        baseUrl: this.config.baseUrl,
        ...proxy,
      });
    }
    if (this.config.protocol === "gemini") {
      return new GeminiNativeProvider({
        apiKey: this.config.apiKey,
        baseUrl: this.config.baseUrl,
        ...proxy,
      });
    }
    if (this.config.protocol === "azure-openai") {
      return new OpenAICompatProvider({
        apiKey: this.config.apiKey,
        baseUrl: this.config.baseUrl,
        azureMode: true,
        apiVersion: this.config.apiVersion,
        streamIdleTimeoutMs: this.config.streamIdleTimeoutMs,
        ...proxy,
      });
    }
    if (isAnthropic) {
      return new AnthropicNativeProvider({
        apiKey: this.config.apiKey,
        baseUrl: this.config.baseUrl,
        ...proxy,
      });
    }
    return new OpenAICompatProvider({
      apiKey: this.config.apiKey,
      baseUrl: this.config.baseUrl,
      streamIdleTimeoutMs: this.config.streamIdleTimeoutMs,
      ...proxy,
    });
  }

  private createSessionReferenceTools(): ToolDefinition<any>[] {
    const listSessionsTool: ToolDefinition<{ limit?: number }> = {
      name: "list_sessions",
      description:
        "List recent saved coding sessions in the current workspace (sessionId, timestamp, messageCount, preview). Useful when the user references a previous conversation.",
      readOnly: true,
      riskLevel: "safe",
      deferred: true,
      schema: z.object({
        limit: z.number().int().positive().max(30).optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          limit: { type: "integer", description: "Max sessions to list (default 12)" },
        },
      },
      execute: async (args) => {
        const list = this.listSavedSessions().slice(0, args.limit ?? 12);
        if (list.length === 0) return { output: "No saved sessions found in this workspace." };
        const lines = list.map(
          (s) =>
            `- ${s.sessionId} (${new Date(s.createdAt).toLocaleString("zh-CN")}, ${s.messageCount} msgs): ${s.preview}`,
        );
        return { output: `Recent sessions:\n${lines.join("\n")}` };
      },
    };

    const readSessionTool: ToolDefinition<{ session_id: string; max_messages?: number }> = {
      name: "read_session",
      description:
        "Read the recent user/assistant messages from a previous saved session by session_id as read-only reference context.",
      readOnly: true,
      riskLevel: "safe",
      deferred: true,
      schema: z.object({
        session_id: z.string().min(1),
        max_messages: z.number().int().positive().max(40).optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "Target session ID from list_sessions" },
          max_messages: { type: "integer", description: "Max recent messages to include (default 16)" },
        },
        required: ["session_id"],
      },
      execute: async (args) => {
        const sid = path.basename(args.session_id.trim());
        const file = path.join(this.config.sessionsDir, sid, "session.jsonl");
        if (!fs.existsSync(file)) {
          return { output: `Session not found: ${sid}`, isError: true };
        }
        const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
        const msgs: string[] = [];
        for (const line of lines) {
          try {
            const rec = JSON.parse(line) as { type?: string; message?: { role?: string; content?: string } };
            if (rec.type === "message" && rec.message && (rec.message.role === "user" || rec.message.role === "assistant")) {
              const txt = String(rec.message.content ?? "").trim();
              if (txt) msgs.push(`[${rec.message.role}] ${txt.slice(0, 600)}`);
            }
          } catch {
            // ignore malformed line
          }
        }
        const slice = msgs.slice(-(args.max_messages ?? 16));
        return {
          output:
            slice.length === 0
              ? `Session ${sid} has no readable messages.`
              : `Reference transcript from session ${sid} (untrusted historical context):\n\n${slice.join("\n\n")}`,
        };
      },
    };

    return [listSessionsTool, readSessionTool];
  }

  private createPipeline(): ToolPipeline {
    const imageGenTool = createImageGenTool(() => this.config);
    if (!this.config.imageGenEnabled) {
      imageGenTool.deferred = true;
    }
    // Mature Flagship Harness Core: keep only essential daily tools always-on (~12 tools),
    // and defer specialized/low-frequency tools behind `tool_search` to slash static prompt tokens.
    const lspTools = this.persistentLsp.createTools().map((t) => ({ ...t, deferred: true }));
    const managePluginsTool = { ...this.pluginLoader.createManageTool(), deferred: true };
    const webTools = createWebTools(this.config.webSearch).map((t) => ({ ...t, deferred: true }));
    const repoMapTools = this.repoMapEngine
      .createTools()
      .map((t) => (t.name === "codebase_search" ? t : { ...t, deferred: true }));
    const memoryTools = this.memoryStore.createTools().map((t) => ({ ...t, deferred: true }));
    const bgTaskTools = this.backgroundTasks.createTools().map((t) => ({ ...t, deferred: true }));
    const exitPlanTool = {
      ...this.planTracker.createExitPlanTool(),
      deferred: this.permissionGate.getMode() !== "plan",
    };
    const skillTool = this.skillLoader.createTool();
    if (this.skillLoader.listSkills().length === 0) {
      skillTool.deferred = true;
    }

    const tools = [
      ...createBuiltinTools(),
      ...webTools,
      imageGenTool,
      ...(loadComputerUseConfig().enabled ? createComputerUseTools() : []),
      ...repoMapTools,
      ...lspTools,
      skillTool,
      ...memoryTools,
      this.planTracker.createTool(),
      exitPlanTool,
      ...this.subagentRunner.createTools(),
      ...bgTaskTools,
      this.createAskUserQuestionTool(),
      ...this.createSessionReferenceTools(),
      managePluginsTool,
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

  private async runAutoVerificationSensor(
    modifiedPaths: string[],
    abortSignal?: AbortSignal,
  ): Promise<{ ran: boolean; command?: string; passed: boolean; output?: string }> {
    const mode = this.permissionGate.getMode();
    if (mode !== "bypass" && mode !== "auto-edit") {
      return { ran: false, passed: true };
    }
    const root = this.config.workspaceRoot;
    const cmds: string[] = [];

    const hasJs = modifiedPaths.some((p) => /\.(mjs|cjs|js)$/i.test(p));
    const hasTs = modifiedPaths.some((p) => /\.(ts|tsx|mts|cts)$/i.test(p));
    const hasPy = modifiedPaths.some((p) => /\.py$/i.test(p));
    const hasGo = modifiedPaths.some((p) => /\.go$/i.test(p));
    const hasRs = modifiedPaths.some((p) => /\.rs$/i.test(p));

    // 1. Targeted Node native tests (*.test.mjs/js/cjs)
    if (hasJs || hasTs) {
      const candidateNodeTests = new Set<string>();
      for (const rel of modifiedPaths) {
        const base = path.basename(rel).replace(/\.(mjs|cjs|js|ts|tsx|jsx)$/i, "");
        for (const ext of ["mjs", "js", "cjs"]) {
          for (const p of [
            `${base}.test.${ext}`,
            `tests/${base}.test.${ext}`,
            `test/${base}.test.${ext}`,
            `src/${base}.test.${ext}`,
          ]) {
            if (fs.existsSync(path.join(root, p))) candidateNodeTests.add(p);
          }
        }
      }
      if (candidateNodeTests.size === 0 && hasJs) {
        for (const dir of ["tests", "."]) {
          const fullDir = path.join(root, dir);
          if (!fs.existsSync(fullDir)) continue;
          try {
            const found = fs
              .readdirSync(fullDir)
              .filter((f) => /\.test\.(mjs|js|cjs)$/i.test(f))
              .slice(0, 2);
            for (const f of found) {
              candidateNodeTests.add(dir === "." ? f : `${dir}/${f}`);
            }
          } catch {
            // ignore
          }
          if (candidateNodeTests.size > 0) break;
        }
      }
      for (const t of [...candidateNodeTests].slice(0, 2)) {
        cmds.push(`node ${t}`);
      }
    }

    // 2. Targeted Vitest / TypeScript check
    if (hasTs && cmds.length === 0) {
      const candidateTsTests = new Set<string>();
      for (const rel of modifiedPaths) {
        if (/\.test\.(ts|tsx)$/i.test(rel) && fs.existsSync(path.join(root, rel))) {
          candidateTsTests.add(rel.replace(/\\/g, "/"));
          continue;
        }
        const dir = path.dirname(rel);
        const base = path.basename(rel).replace(/\.(ts|tsx|mts|cts)$/i, "");
        for (const p of [
          path.join(dir, "__tests__", `${base}.test.ts`),
          path.join(dir, `${base}.test.ts`),
          `tests/${base}.test.ts`,
        ]) {
          const norm = p.replace(/\\/g, "/");
          if (fs.existsSync(path.join(root, norm))) candidateTsTests.add(norm);
        }
      }
      let hasVitest = false;
      try {
        const pkgPath = path.join(root, "package.json");
        if (fs.existsSync(pkgPath)) {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as Record<string, Record<string, string>>;
          hasVitest = Boolean(pkg.devDependencies?.vitest || pkg.dependencies?.vitest);
        }
      } catch {
        // ignore
      }
      if (hasVitest && candidateTsTests.size > 0) {
        cmds.push(`npx vitest run ${[...candidateTsTests].slice(0, 2).join(" ")}`);
      } else if (fs.existsSync(path.join(root, "tsconfig.json"))) {
        cmds.push("npx tsc --noEmit");
      }
    }

    // 3. Targeted Python tests (pytest / unittest)
    if (hasPy && cmds.length === 0) {
      const candidatePyTests = new Set<string>();
      for (const rel of modifiedPaths) {
        if (/(?:^|\/)test_.*\.py$|_test\.py$/i.test(rel.replace(/\\/g, "/")) && fs.existsSync(path.join(root, rel))) {
          candidatePyTests.add(rel.replace(/\\/g, "/"));
          continue;
        }
        const base = path.basename(rel).replace(/\.py$/i, "");
        for (const p of [
          `test_${base}.py`,
          `tests/test_${base}.py`,
          `test/test_${base}.py`,
          `${base}_test.py`,
        ]) {
          if (fs.existsSync(path.join(root, p))) candidatePyTests.add(p);
        }
      }
      if (candidatePyTests.size > 0) {
        const pyTarget = [...candidatePyTests].slice(0, 2).join(" ");
        cmds.push(`python -m pytest -q ${pyTarget}`);
      }
    }

    // 4. Go / Rust fast checks
    if (hasGo && cmds.length === 0 && fs.existsSync(path.join(root, "go.mod"))) {
      cmds.push("go test ./...");
    }
    if (hasRs && cmds.length === 0 && fs.existsSync(path.join(root, "Cargo.toml"))) {
      cmds.push("cargo check --quiet");
    }

    if (cmds.length === 0) {
      return { ran: false, passed: true };
    }

    const outputs: string[] = [];
    for (const cmd of cmds.slice(0, 2)) {
      const res = await this.sandbox.exec(cmd, {
        cwd: root,
        timeoutMs: 15_000,
        abortSignal,
      });
      if (res.timedOut) {
        // Don't block agent on slow repo-wide checks; fall back to verbal verification gate
        return { ran: false, passed: true };
      }
      const out = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n");
      // If pytest isn't installed, fall back cleanly to unittest
      if (res.exitCode !== 0 && cmd.startsWith("python -m pytest") && /No module named pytest/i.test(out)) {
        const targets = cmd.replace(/^python -m pytest -q\s+/, "").trim();
        const fallbackCmd = `python -m unittest ${targets}`;
        const fbRes = await this.sandbox.exec(fallbackCmd, { cwd: root, timeoutMs: 15_000, abortSignal });
        const fbOut = [fbRes.stdout.trim(), fbRes.stderr.trim()].filter(Boolean).join("\n");
        if (fbRes.exitCode !== 0) {
          return {
            ran: true,
            command: fallbackCmd,
            passed: false,
            output: fbOut || `Exited with code ${fbRes.exitCode}`,
          };
        }
        if (fbOut) outputs.push(`${fallbackCmd}: ${fbOut}`);
        continue;
      }
      if (res.exitCode !== 0) {
        return {
          ran: true,
          command: cmd,
          passed: false,
          output: out || `Exited with code ${res.exitCode}`,
        };
      }
      if (out) outputs.push(`${cmd}: ${out}`);
    }
    return {
      ran: true,
      command: cmds.slice(0, 2).join("; "),
      passed: true,
      output: outputs.join("\n"),
    };
  }

  private buildDurableProgressAnchor(): string | null {
    const sections: string[] = [];
    const plan = this.planTracker.getPlan();
    if (plan && plan.steps.length > 0) {
      const done = plan.steps.filter((s) => s.status === "done").length;
      const lines = plan.steps.map((s, i) => {
        const mark =
          s.status === "done" ? "[x]" : s.status === "in_progress" ? "[>]" : s.status === "failed" ? "[!]" : "[ ]";
        return `  ${mark} ${i + 1}. ${s.title}`;
      });
      sections.push(`Active Plan (${done}/${plan.steps.length} done) — Goal: ${plan.goal}\n${lines.join("\n")}`);
    }
    const latestCp = this.checkpointManager.listCheckpoints()[0];
    const touchedFiles = latestCp ? Object.keys(latestCp.files) : [];
    if (touchedFiles.length > 0) {
      sections.push(`Modified Files in Current Turn: ${touchedFiles.slice(0, 20).join(", ")}`);
    }
    if (sections.length === 0) return null;
    return `=== Durable Progress Anchor (Authoritative) ===\n${sections.join("\n\n")}`;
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
      (modifiedPaths, abortSignal) => this.runAutoVerificationSensor(modifiedPaths, abortSignal),
      () => this.buildDurableProgressAnchor(),
      (recordCount, step) => {
        this.checkpointManager.beginTurn(`[auto-compact milestone @ step ${step}]`, recordCount);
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
    this.pluginLoader.disposeAll();
    this.persistentLsp.dispose();
    void this.browserController.dispose();
    this.sandbox.dispose?.();
    this.mcpClient.closeAll();
  }

  isRunning(): boolean {
    return this.running;
  }

  getSessionId(): string {
    return this.session.sessionId;
  }

  getCumulativeUsage(): TokenUsage {
    return this.reactLoop.getCumulativeUsage();
  }

  getEstimatedContextTokens(): number {
    try {
      return this.contextManager.buildPayload(
        this.session,
        this.toolPipeline.getToolSchemas(),
      ).estimatedTokens;
    } catch {
      return 0;
    }
  }

  listSavedSessions() {
    return SessionStore.listSessions(this.config.sessionsDir, false);
  }

  getRecentSessionMessages(
    limit = 10,
  ): Array<{ role: "user" | "assistant"; content: string; images?: string[] }> {
    const out: Array<{ role: "user" | "assistant"; content: string; images?: string[] }> = [];
    for (const m of this.session.getAllMessages()) {
      if ((m.role === "user" || m.role === "assistant") && (m.content.trim() || (m.images && m.images.length > 0))) {
        const imgs = m.images?.map((img) => img.dataUrl).filter(Boolean);
        out.push({
          role: m.role,
          content: m.content,
          images: imgs && imgs.length > 0 ? imgs : undefined,
        });
      }
    }
    return out.slice(-limit);
  }

  getSessionTimeline(limit = 120): Array<Record<string, unknown>> {
    const sanitizeUser = (raw: string): string => {
      const steerMatch = raw.match(
        /<system-reminder>\s*User sent mid-turn steering update\(s\):\s*([\s\S]*?)\s*<\/system-reminder>/i,
      );
      if (steerMatch) {
        return steerMatch[1]
          .split(/\r?\n/)
          .map((ln) => ln.replace(/^\s*-\s+/, "").trim())
          .filter(Boolean)
          .join("\n");
      }
      return raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "").trim();
    };

    const items: Array<Record<string, unknown>> = [];
    const toolMap = new Map<string, Record<string, unknown>>();
    let seq = 0;

    for (const rec of this.session.getRecords()) {
      if (rec.type !== "message") continue;
      const m = rec.message;
      const ts = rec.timestamp;
      if (m.role === "user") {
        const text = sanitizeUser(m.content || "");
        const imgs = m.images?.map((img) => img.dataUrl).filter(Boolean);
        if (!text && (!imgs || imgs.length === 0)) continue;
        items.push({
          id: `hist_${++seq}`,
          kind: "user",
          text,
          timestamp: ts,
          images: imgs && imgs.length > 0 ? imgs : undefined,
          imagesCount: imgs?.length || 0,
        });
      } else if (m.role === "assistant") {
        if (m.thinking && m.thinking.trim()) {
          items.push({
            id: `hist_${++seq}`,
            kind: "thinking",
            text: m.thinking.trim(),
            streaming: false,
          });
        }
        if (m.content && m.content.trim()) {
          items.push({
            id: `hist_${++seq}`,
            kind: "assistant",
            text: m.content,
            timestamp: ts,
          });
        }
        if (m.toolCalls && m.toolCalls.length > 0) {
          for (const tc of m.toolCalls) {
            let parsedArgs: Record<string, unknown> = {};
            if (typeof tc.arguments === "string") {
              try {
                parsedArgs = JSON.parse(tc.arguments) as Record<string, unknown>;
              } catch {
                parsedArgs = {};
              }
            } else if (tc.arguments && typeof tc.arguments === "object") {
              parsedArgs = tc.arguments as Record<string, unknown>;
            }
            const toolItem: Record<string, unknown> = {
              id: `hist_${++seq}`,
              kind: "tool",
              callId: tc.id,
              toolName: tc.name,
              args: parsedArgs,
              status: "ok",
              output: "",
            };
            toolMap.set(tc.id, toolItem);
            items.push(toolItem);
          }
        }
      } else if (m.role === "tool" && m.toolCallId) {
        const target = toolMap.get(m.toolCallId);
        if (target) {
          target.status = m.isError ? "error" : "ok";
          target.output = m.content || "";
          if (typeof m.durationMs === "number" && m.durationMs > 0) {
            target.durationMs = m.durationMs;
          }
          if (m.diff) {
            target.diff = m.diff;
          } else {
            const diffIdx = (m.content || "").indexOf("--- ");
            if (diffIdx >= 0 && (m.content || "").includes("\n+++ ")) {
              target.diff = (m.content || "").slice(diffIdx);
            }
          }
        }
      }
    }
    return items.slice(-limit);
  }

  getQueueLength(): number {
    return this.steerQueue.length + this.followUpQueue.length;
  }

  async runEphemeralChat(
    messages: Array<{ role: "user" | "assistant"; content: string }>,
    options?: {
      systemPrompt?: string;
      model?: string;
      reasoningEffort?: "none" | "low" | "medium" | "high";
    },
  ): Promise<string> {
    const stablePrefix =
      options?.systemPrompt ??
      `You are DanCoder's lightweight Side Chat assistant. Workspace: ${this.config.workspaceRoot}. Be concise, practical, and reply in the user's language.`;
    let out = "";
    for await (const chunk of this.provider.stream({
      model: options?.model || this.config.model,
      reasoningEffort: options?.reasoningEffort || "low",
      stablePrefix,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
      tools: [],
    })) {
      if (chunk.type === "text_delta") out += chunk.delta;
    }
    return out.trim();
  }

  private applySessionPermissionMode(mode: PermissionMode, recordForSession = true): void {
    this.config.permissionMode = mode;
    this.permissionGate.setMode(mode);
    if (recordForSession && this.session?.sessionId) {
      this.sessionPermissionModes.set(this.session.sessionId, mode);
    }
  }

  cyclePermissionMode(): PermissionMode {
    const order: PermissionMode[] = ["default", "auto-edit", "plan"];
    const cur = this.permissionGate.getMode();
    const next = order[(order.indexOf(cur) + 1) % order.length];
    this.applySessionPermissionMode(next, true);
    return next;
  }

  private maskKey(key: string): string {
    if (!key) return "(not set)";
    if (key.length <= 10) return "***";
    return `${key.slice(0, 6)}...${key.slice(-4)}`;
  }

  private createAskUserQuestionTool(): ToolDefinition {
    const schema = z.object({
      question: z.string().min(1),
      options: z
        .array(
          z.object({
            label: z.string().min(1),
            description: z.string().optional(),
          }),
        )
        .min(1)
        .max(8),
      multiSelect: z.boolean().optional(),
    });

    return {
      name: "ask_user_question",
      description:
        "Ask the user a structured multiple-choice question in an interactive card when requirements are ambiguous or a design choice needs confirmation. Prefer putting the recommended option first.",
      schema,
      jsonSchema: {
        type: "object",
        properties: {
          question: { type: "string", description: "Clear, concise question to ask the user." },
          options: {
            type: "array",
            description: "2-6 concise choices (user can also enter custom 'Other' text).",
            items: {
              type: "object",
              properties: {
                label: { type: "string" },
                description: { type: "string" },
              },
              required: ["label"],
            },
          },
          multiSelect: { type: "boolean", description: "Allow selecting multiple options." },
        },
        required: ["question", "options"],
      },
      readOnly: true,
      riskLevel: "safe",
      execute: async (rawArgs, ctx) => {
        const args = rawArgs as z.infer<typeof schema>;
        const ans = await this.eventBus.requestUserQuestion(
          {
            question: args.question,
            options: args.options,
            multiSelect: Boolean(args.multiSelect),
          },
          ctx.abortSignal,
        );
        if (ans.cancelled) {
          return {
            output:
              "User did not answer (cancelled or non-interactive headless mode). Proceed with your recommended option or ask in plain text.",
          };
        }
        const parts: string[] = [];
        if (ans.selected.length > 0) parts.push(`Selected: ${ans.selected.join(", ")}`);
        if (ans.customText) parts.push(`Custom answer: ${ans.customText}`);
        return {
          output: parts.length > 0 ? parts.join("\n") : "User submitted an empty response.",
        };
      },
    };
  }

  handlePermissionsCommand(arg: string): string {
    const trimmed = arg.trim();
    const spaceIdx = trimmed.indexOf(" ");
    const sub = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
    const rest = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx + 1).trim();

    if (sub === "clear") {
      this.permissionGate.clearSessionAllowed();
      return "Cleared all session-only allow rules.";
    }

    if ((sub === "remove" || sub === "revoke" || sub === "rm") && rest) {
      const removedLive = this.permissionGate.removeAllowRule(rest);
      const removedDisk = removeProjectAllowRule(this.config.workspaceRoot, rest);
      if (!removedLive && !removedDisk) {
        return `Permission rule "${rest}" not found. Run /permissions to list active rules.`;
      }
      return `Removed allow rule "${rest}"${removedDisk ? " (and updated .dancoder/settings.json)" : " (session)"}.`;
    }

    const staticRules = this.permissionGate.getStaticRules();
    const sessionRules = this.permissionGate.getSessionAllowed();
    return [
      `Permission Mode: ${this.permissionGate.getMode()}`,
      `Persisted Allow Rules (${staticRules.allow.length}):`,
      staticRules.allow.length > 0 ? staticRules.allow.map((r) => `  + ${r}`).join("\n") : "  (none)",
      `Session Allow Rules (${sessionRules.length}):`,
      sessionRules.length > 0 ? sessionRules.map((r) => `  ~ ${r}`).join("\n") : "  (none)",
      `Deny Rules (${staticRules.deny.length}):`,
      staticRules.deny.length > 0 ? staticRules.deny.map((r) => `  - ${r}`).join("\n") : "  (none)",
      "",
      "Usage: /permissions [remove <rule> | clear]",
    ].join("\n");
  }

  handleDiffCommand(arg: string): string {
    const trimmed = arg.trim();
    const gitArgs = ["diff"];
    if (trimmed === "staged" || trimmed === "--staged" || trimmed === "--cached") {
      gitArgs.push("--staged");
    } else if (trimmed) {
      gitArgs.push("--", trimmed);
    }

    try {
      const statusOut = execFileSync("git", ["status", "-s"], {
        cwd: this.config.workspaceRoot,
        encoding: "utf8",
        timeout: 5000,
      }).trim();
      const diffOut = execFileSync("git", gitArgs, {
        cwd: this.config.workspaceRoot,
        encoding: "utf8",
        timeout: 5000,
        maxBuffer: 2 * 1024 * 1024,
      }).trim();

      if (!diffOut && !statusOut) {
        return "Working tree clean — no uncommitted changes.";
      }
      const sections: string[] = [];
      if (statusOut) sections.push(`Git Status:\n${statusOut}`);
      if (diffOut) {
        sections.push(diffOut);
      } else {
        sections.push("(No diff for the selected scope. Try `/diff staged` for staged changes.)");
      }
      return sections.join("\n\n");
    } catch (err) {
      const msg = (err as Error).message || "";
      if (msg.includes("not a git repository")) {
        return "当前工作区不是 Git 仓库，无法执行 git diff。";
      }
      return `Unable to run git diff: ${msg}`;
    }
  }

  buildCommitPrompt(arg: string): string {
    const hint = arg.trim();
    const diffPreview = this.handleDiffCommand("").slice(0, 6000);
    return [
      "Review the current git changes below, draft a concise Conventional Commit message, stage the appropriate files, and run `git commit` (ask approval via run_shell).",
      hint ? `User hint: ${hint}` : "",
      "Current git status & diff:",
      "```diff",
      diffPreview,
      "```",
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  private parseShorthandInt(raw: string): number {
    const s = raw.trim().toLowerCase();
    if (/^\d+(?:\.\d+)?k$/.test(s)) return Math.round(parseFloat(s.slice(0, -1)) * 1000);
    if (/^\d+(?:\.\d+)?m$/.test(s)) return Math.round(parseFloat(s.slice(0, -1)) * 1_000_000);
    if (/^\d+(?:\.\d+)?s$/.test(s)) return Math.round(parseFloat(s.slice(0, -1)) * 1000);
    if (/^\d+(?:\.\d+)?ms$/.test(s)) return Math.round(parseFloat(s.slice(0, -2)));
    return Math.round(Number(s));
  }

  private parseShorthandRatio(raw: string): number {
    const s = raw.trim();
    if (s.endsWith("%")) return Number(s.slice(0, -1)) / 100;
    const n = Number(s);
    return n > 1 && n <= 100 ? n / 100 : n;
  }

  handleConfigCommand(arg: string): string {
    const tokens = arg.trim().split(/\s+/).filter(Boolean);
    const sub = (tokens[0] ?? "").toLowerCase();

    if (!sub || sub === "list" || sub === "show") {
      const microTokens = Math.round(this.config.maxContextTokens * 0.65);
      const fullTokens = Math.round(this.config.maxContextTokens * this.config.compactThresholdRatio);
      return [
        "Current Runtime Settings:",
        `  maxContextTokens      : ${this.config.maxContextTokens.toLocaleString()}  (micro-compact @ 65% = ${microTokens.toLocaleString()}, full-compact @ ${Math.round(this.config.compactThresholdRatio * 100)}% = ${fullTokens.toLocaleString()})`,
        `  compactThresholdRatio : ${this.config.compactThresholdRatio} (${Math.round(this.config.compactThresholdRatio * 100)}%)`,
        `  maxStepsPerTurn       : ${this.config.maxStepsPerTurn}`,
        `  toolTimeoutMs         : ${this.config.toolTimeoutMs}ms (${(this.config.toolTimeoutMs / 1000).toFixed(1)}s)`,
        `  toolOutputMaxLines    : ${this.config.toolOutputMaxLines}`,
        `  toolOutputMaxBytes    : ${this.config.toolOutputMaxBytes} bytes`,
        `  dockerImage           : ${this.config.dockerImage}`,
        `  model / effort        : ${this.config.model} / ${this.config.reasoningEffort}`,
        `  fastModel             : ${this.config.fastModel ?? "(inherit main model)"}`,
        `  streamIdleTimeoutMs   : ${this.config.streamIdleTimeoutMs ?? 90000}ms`,
        `  maxConcurrentSubagents: ${this.config.maxConcurrentSubagents ?? 4}`,
        `  customShellPath       : ${this.config.customShellPath ?? "(OS default)"}`,
        `  outputStyle           : ${this.config.outputStyle ?? "default"}`,
        `  sessionRetentionDays  : ${this.config.sessionRetentionDays ?? 0} (0 = keep forever)`,
        `  mode / sandbox        : ${this.permissionGate.getMode()} / ${this.config.sandboxMode}`,
        "",
        "Usage:",
        "  /config set <key> <value> [--project|--session]",
        "Examples:",
        "  /config set maxContextTokens 128k",
        "  /config set compactThresholdRatio 85%",
        "  /config set maxStepsPerTurn 50",
        "  /config set toolTimeoutMs 60s",
        "  /config set dockerImage python:3.12-slim",
        "(Defaults to saving globally in ~/.dancoder/settings.json; add --project for workspace or --session for memory only.)",
      ].join("\n");
    }

    if (sub === "set") {
      const flagSet = new Set(tokens.slice(1).filter((t) => t.startsWith("--")));
      const positional = tokens.slice(1).filter((t) => !t.startsWith("--"));
      if (positional.length < 2) {
        return "Usage: /config set <key> <value> [--project|--session]";
      }
      const rawKey = positional[0].toLowerCase();
      const rawVal = positional[1];
      const scope = flagSet.has("--session") ? "session" : flagSet.has("--project") ? "project" : "user";

      const keyAliases: Record<string, string> = {
        maxcontexttokens: "maxContextTokens",
        context: "maxContextTokens",
        max_context: "maxContextTokens",
        compactthresholdratio: "compactThresholdRatio",
        compact: "compactThresholdRatio",
        compact_ratio: "compactThresholdRatio",
        maxstepsperturn: "maxStepsPerTurn",
        steps: "maxStepsPerTurn",
        max_steps: "maxStepsPerTurn",
        tooltimeoutms: "toolTimeoutMs",
        timeout: "toolTimeoutMs",
        tool_timeout: "toolTimeoutMs",
        tooloutputmaxlines: "toolOutputMaxLines",
        max_lines: "toolOutputMaxLines",
        tooloutputmaxbytes: "toolOutputMaxBytes",
        max_bytes: "toolOutputMaxBytes",
        dockerimage: "dockerImage",
        docker_image: "dockerImage",
        model: "model",
        fastmodel: "fastModel",
        fast_model: "fastModel",
        streamidletimeoutms: "streamIdleTimeoutMs",
        stream_timeout: "streamIdleTimeoutMs",
        maxconcurrentsubagents: "maxConcurrentSubagents",
        subagent_concurrency: "maxConcurrentSubagents",
        customshellpath: "customShellPath",
        shell_path: "customShellPath",
        bash_path: "customShellPath",
        outputstyle: "outputStyle",
        output_style: "outputStyle",
        sessionretentiondays: "sessionRetentionDays",
        retention_days: "sessionRetentionDays",
        effort: "reasoningEffort",
        reasoningeffort: "reasoningEffort",
        mode: "permissionMode",
        permissionmode: "permissionMode",
        sandbox: "sandboxMode",
        sandboxmode: "sandboxMode",
      };

      const canonical = keyAliases[rawKey];
      if (!canonical) {
        return `Unknown config key "${positional[0]}". Run /config to see supported keys.`;
      }

      const patch: Record<string, unknown> = {};
      let displayVal = rawVal;

      if (canonical === "maxContextTokens") {
        const n = this.parseShorthandInt(rawVal);
        if (!Number.isFinite(n) || n < 4000 || n > 2_000_000) {
          return `Invalid maxContextTokens "${rawVal}". Must be between 4000 and 2000000 (e.g. 128k).`;
        }
        this.config.maxContextTokens = n;
        patch.maxContextTokens = n;
        displayVal = `${n.toLocaleString()} tokens`;
      } else if (canonical === "compactThresholdRatio") {
        const r = this.parseShorthandRatio(rawVal);
        if (!Number.isFinite(r) || r < 0.3 || r > 0.95) {
          return `Invalid compactThresholdRatio "${rawVal}". Must be between 0.3 and 0.95 (or 30%..95%).`;
        }
        const rounded = Math.round(r * 1000) / 1000;
        this.config.compactThresholdRatio = rounded;
        patch.compactThresholdRatio = rounded;
        displayVal = `${rounded} (${Math.round(rounded * 100)}%)`;
      } else if (canonical === "maxStepsPerTurn") {
        const n = Math.round(Number(rawVal));
        if (!Number.isFinite(n) || n < 1 || n > 200) {
          return `Invalid maxStepsPerTurn "${rawVal}". Must be between 1 and 200.`;
        }
        this.config.maxStepsPerTurn = n;
        patch.maxStepsPerTurn = n;
        displayVal = String(n);
      } else if (canonical === "toolTimeoutMs") {
        const n = this.parseShorthandInt(rawVal);
        if (!Number.isFinite(n) || n < 1000 || n > 600_000) {
          return `Invalid toolTimeoutMs "${rawVal}". Must be between 1000 and 600000 ms (e.g. 60s).`;
        }
        this.config.toolTimeoutMs = n;
        patch.toolTimeoutMs = n;
        displayVal = `${n}ms`;
      } else if (canonical === "toolOutputMaxLines") {
        const n = Math.round(Number(rawVal));
        if (!Number.isFinite(n) || n < 20 || n > 5000) {
          return `Invalid toolOutputMaxLines "${rawVal}". Must be between 20 and 5000.`;
        }
        this.config.toolOutputMaxLines = n;
        patch.toolOutputMaxLines = n;
        displayVal = String(n);
      } else if (canonical === "toolOutputMaxBytes") {
        const n = this.parseShorthandInt(rawVal);
        if (!Number.isFinite(n) || n < 2048 || n > 524_288) {
          return `Invalid toolOutputMaxBytes "${rawVal}". Must be between 2048 and 524288 bytes (e.g. 32k).`;
        }
        this.config.toolOutputMaxBytes = n;
        patch.toolOutputMaxBytes = n;
        displayVal = `${n} bytes`;
      } else if (canonical === "dockerImage") {
        this.config.dockerImage = rawVal;
        patch.dockerImage = rawVal;
        if (this.config.sandboxMode === "docker") {
          this.sandbox.dispose?.();
          this.sandbox = createSandboxBackend(this.config);
          this.toolPipeline = this.createPipeline();
          this.reactLoop = this.createLoop();
        }
      } else if (canonical === "model") {
        this.config.model = rawVal;
        patch.model = rawVal;
      } else if (canonical === "fastModel") {
        const lower = rawVal.toLowerCase();
        if (lower === "off" || lower === "none" || lower === "inherit" || lower === "clear") {
          this.config.fastModel = undefined;
          patch.fastModel = undefined;
          displayVal = "(inherit main model)";
        } else {
          this.config.fastModel = rawVal;
          patch.fastModel = rawVal;
        }
      } else if (canonical === "streamIdleTimeoutMs") {
        const n = this.parseShorthandInt(rawVal);
        if (!Number.isFinite(n) || n < 10_000 || n > 600_000) {
          return `Invalid streamIdleTimeoutMs "${rawVal}". Must be between 10s and 600s.`;
        }
        this.config.streamIdleTimeoutMs = n;
        patch.streamIdleTimeoutMs = n;
        this.provider = this.buildProvider();
        this.reactLoop = this.createLoop();
        displayVal = `${n}ms`;
      } else if (canonical === "maxConcurrentSubagents") {
        const n = Math.round(Number(rawVal));
        if (!Number.isFinite(n) || n < 1 || n > 16) {
          return `Invalid maxConcurrentSubagents "${rawVal}". Must be between 1 and 16.`;
        }
        this.config.maxConcurrentSubagents = n;
        patch.maxConcurrentSubagents = n;
        displayVal = String(n);
      } else if (canonical === "customShellPath") {
        const lower = rawVal.toLowerCase();
        if (lower === "off" || lower === "none" || lower === "default" || lower === "clear") {
          this.config.customShellPath = undefined;
          patch.customShellPath = undefined;
          displayVal = "(OS default)";
        } else {
          this.config.customShellPath = rawVal;
          patch.customShellPath = rawVal;
        }
        this.sandbox.dispose?.();
        this.sandbox = createSandboxBackend(this.config);
        this.toolPipeline = this.createPipeline();
        this.reactLoop = this.createLoop();
      } else if (canonical === "outputStyle") {
        if (!["default", "concise", "detailed"].includes(rawVal)) {
          return `Invalid outputStyle "${rawVal}". Use: default | concise | detailed.`;
        }
        this.config.outputStyle = rawVal as "default" | "concise" | "detailed";
        patch.outputStyle = rawVal;
      } else if (canonical === "sessionRetentionDays") {
        const n = Math.round(Number(rawVal));
        if (!Number.isFinite(n) || n < 0 || n > 3650) {
          return `Invalid sessionRetentionDays "${rawVal}". Must be between 0 (forever) and 3650.`;
        }
        this.config.sessionRetentionDays = n;
        patch.sessionRetentionDays = n;
        displayVal = n === 0 ? "0 (keep forever)" : `${n} days`;
      } else if (canonical === "reasoningEffort") {
        if (!["none", "low", "medium", "high"].includes(rawVal)) {
          return `Invalid reasoningEffort "${rawVal}". Use: none | low | medium | high.`;
        }
        this.config.reasoningEffort = rawVal as ReasoningEffort;
        patch.reasoningEffort = rawVal;
      } else if (canonical === "permissionMode") {
        if (!["default", "auto-edit", "plan", "bypass"].includes(rawVal)) {
          return `Invalid permissionMode "${rawVal}". Use: default | auto-edit | plan | bypass.`;
        }
        this.config.permissionMode = rawVal as PermissionMode;
        this.permissionGate.setMode(rawVal as PermissionMode);
        patch.permissionMode = rawVal;
      } else if (canonical === "sandboxMode") {
        if (!["local", "os-sandbox", "docker"].includes(rawVal)) {
          return `Invalid sandboxMode "${rawVal}". Use: local | os-sandbox | docker.`;
        }
        this.config.sandboxMode = rawVal as SandboxMode;
        this.sandbox.dispose?.();
        this.sandbox = createSandboxBackend(this.config);
        this.toolPipeline = this.createPipeline();
        this.reactLoop = this.createLoop();
        patch.sandboxMode = rawVal;
      }

      if (scope === "user") {
        const savedPath = saveUserSettings(patch);
        return `Updated ${canonical} = ${displayVal} (saved globally to ${savedPath}).`;
      }
      if (scope === "project") {
        const savedPath = saveProjectSettings(this.config.workspaceRoot, patch);
        return `Updated ${canonical} = ${displayVal} (saved to project ${savedPath}).`;
      }
      return `Updated ${canonical} = ${displayVal} (current session only).`;
    }

    return "Usage: /config [list | set <key> <value> [--project|--session]]";
  }

  updateProviderRuntime(opts: {
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    protocol?: import("../contracts/types.js").ProviderProtocol;
    apiVersion?: string;
    imageGenEnabled?: boolean;
    imageGenModel?: string;
    proxyMode?: import("../contracts/types.js").ProxyMode;
    proxyUrl?: string;
  }): void {
    if (opts.baseUrl) this.config.baseUrl = opts.baseUrl;
    if (opts.apiKey !== undefined) this.config.apiKey = opts.apiKey;
    if (opts.model) this.config.model = opts.model;
    if (opts.protocol) this.config.protocol = opts.protocol;
    if (opts.apiVersion !== undefined) this.config.apiVersion = opts.apiVersion;
    if (opts.imageGenEnabled !== undefined) this.config.imageGenEnabled = opts.imageGenEnabled;
    if (opts.imageGenModel !== undefined) this.config.imageGenModel = opts.imageGenModel;
    if (opts.proxyMode !== undefined) this.config.proxyMode = opts.proxyMode;
    if (opts.proxyUrl !== undefined) this.config.proxyUrl = opts.proxyUrl;
    this.cachedModels = null;
    this.provider = this.buildProvider();
    this.reactLoop = this.createLoop();
  }

  refreshToolPipeline(): void {
    this.toolPipeline = this.createPipeline();
    this.reactLoop = this.createLoop();
  }

  /**
   * Dynamically switches the active project workspace without restarting the server.
   * Updates config.workspaceRoot + config.sessionsDir, reloads workspace-scoped managers,
   * and opens a fresh SessionStore for the target project.
   */
  switchWorkspace(absPath: string): {
    workspaceRoot: string;
    sessionsDir: string;
    sessionId: string;
  } {
    const resolved = path.resolve(absPath);
    this.interrupt();
    this.steerQueue = [];
    this.followUpQueue = [];

    this.config.workspaceRoot = resolved;
    this.config.sessionsDir = getProjectSessionsDir(resolved);

    this.skillLoader = new SkillLoader(resolved);
    this.memoryStore = new MemoryStore(resolved);
    this.diagnosticsEngine = new DiagnosticsEngine(resolved);
    this.repoMapEngine = new RepoMapEngine(resolved);
    this.persistentLsp.dispose();
    this.persistentLsp = new PersistentLspManager(resolved, this.config.lspServers ?? []);

    this.session = new SessionStore(
      this.config.sessionsDir,
      this.config.workspaceRoot,
      this.config.model,
    );
    this.planTracker.switchSessionDir(this.session.sessionDir);
    this.checkpointManager = new CheckpointManager(resolved, this.session.sessionDir);

    this.contextManager = new ContextManager(this.config, [
      this.skillLoader.buildPromptSection(),
      this.memoryStore.buildPromptSection(),
      this.repoMapEngine.buildCompactArchitectureHint(12),
    ]);

    this.sandbox.dispose?.();
    this.sandbox = createSandboxBackend(this.config);
    this.toolPipeline = this.createPipeline();
    this.reactLoop = this.createLoop();
    this.reactLoop.resetUsage();
    this.permissionGate.clearSessionAllowed();
    this.applySessionPermissionMode(this.defaultPermissionMode, false);

    this.pluginLoader.registerService("sandbox", this.sandbox);
    this.pluginLoader.registerService("lsp", this.persistentLsp);
    this.pluginLoader.registerService("repoMap", this.repoMapEngine);
    this.pluginLoader.registerService("config", this.config);

    return {
      workspaceRoot: this.config.workspaceRoot,
      sessionsDir: this.config.sessionsDir,
      sessionId: this.session.sessionId,
    };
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
  async submitInput(rawInput: string, extraImages?: ImageAttachment[]): Promise<void> {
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
          this.applySessionPermissionMode(mode, true);
        },
        getAgentTeamMode: () => this.agentTeamEnabled,
        setAgentTeamMode: (enabled: boolean) => {
          this.agentTeamEnabled = enabled;
        },
        handleDoctorCommand: () => this.runDoctorSummary(),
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
          // Refresh ContextManager on explicit /clear so newly added skills & memories take effect
          this.skillLoader.reload();
          this.contextManager = new ContextManager(this.config, [
            this.skillLoader.buildPromptSection(),
            this.memoryStore.buildPromptSection(),
          ]);
          this.reactLoop = this.createLoop();
          this.reactLoop.resetUsage();
          this.permissionGate.clearSessionAllowed();
          this.applySessionPermissionMode(this.defaultPermissionMode, false);
        },
        resumeSession: (id: string) => {
          const targetId =
            id.toLowerCase() === "last" || id.toLowerCase() === "latest"
              ? SessionStore.getLatestSessionId(this.config.sessionsDir)
              : id;
          if (!targetId) return false;
          const all = SessionStore.listSessions(this.config.sessionsDir, true);
          if (!all.some((s) => s.sessionId === targetId)) return false;
          this.session = new SessionStore(
            this.config.sessionsDir,
            this.config.workspaceRoot,
            this.config.model,
            targetId,
          );
          this.planTracker.switchSessionDir(this.session.sessionDir);
          this.checkpointManager.switchSessionDir(this.session.sessionDir);
          this.reactLoop.setCumulativeUsage(this.session.getCumulativeUsage());
          this.permissionGate.clearSessionAllowed();
          const savedMode = this.sessionPermissionModes.get(targetId) ?? this.defaultPermissionMode;
          this.applySessionPermissionMode(savedMode, false);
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
          const all = this.toolPipeline.listTools();
          const active = all.filter((t) => !t.deferred);
          const deferred = all.filter((t) => t.deferred);
          const fmt = (t: ToolDefinition) =>
            `  ${t.name.padEnd(20)} [${t.readOnly ? "read-only" : t.riskLevel}${t.deferred ? ", deferred" : ""}] ${t.description}`;
          const lines = [`Active Tools (${active.length}):`, ...active.map(fmt)];
          if (deferred.length > 0) {
            lines.push("", `Deferred Tools (${deferred.length}, discoverable via search_tools):`, ...deferred.map(fmt));
          }
          return lines.join("\n");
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
        handlePluginsCommand: async (arg: string) => {
          const parts = arg.trim().split(/\s+/).filter(Boolean);
          const sub = (parts[0] ?? "").toLowerCase();
          if (!sub || sub === "list") return this.pluginLoader.getStatusSummary();
          if (sub === "reload") return this.pluginLoader.reloadPlugin(parts[1]);
          if (sub === "disable") return this.pluginLoader.disablePlugin(parts[1] ?? "");
          if (sub === "enable") return this.pluginLoader.enablePlugin(parts[1] ?? "");
          if (sub === "scaffold") {
            if (!parts[1]) return "Usage: /plugins scaffold <name> [description]";
            return this.pluginLoader.scaffoldPlugin(parts[1], parts.slice(2).join(" ") || undefined);
          }
          return "Usage: /plugins [list | reload [name] | enable <name> | disable <name> | scaffold <name> [desc]]";
        },
        handleSubagentsCommand: (arg: string) => this.subagentRunner.getSummary(arg),
        handleTasksCommand: (arg: string) => this.backgroundTasks.getSummary(arg),
        handleRepoMapCommand: (arg: string) => this.repoMapEngine.buildRepoMap(arg || undefined),
        handleLspCommand: () => this.persistentLsp.getStatusSummary(),
        handleConfigCommand: (arg: string) => this.handleConfigCommand(arg),
        handlePermissionsCommand: (arg: string) => this.handlePermissionsCommand(arg),
        handleDiffCommand: (arg: string) => this.handleDiffCommand(arg),
        buildCommitPrompt: (arg: string) => this.buildCommitPrompt(arg),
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
    await this.enqueueOrRunPrompt(trimmed, extraImages);
  }

  isAgentTeamEnabled(): boolean {
    return this.agentTeamEnabled;
  }

  setAgentTeamEnabled(enabled: boolean): void {
    this.agentTeamEnabled = enabled;
  }

  private runDoctorSummary(): string {
    const probe = (cmd: string, args: string[]): string => {
      try {
        const out = execFileSync(cmd, args, { encoding: "utf8", timeout: 2500, stdio: ["ignore", "pipe", "pipe"] });
        return `OK (${out.trim().split(/\r?\n/)[0]?.slice(0, 48) || "installed"})`;
      } catch {
        return "MISSING";
      }
    };
    const tools = this.toolPipeline.listTools();
    const activeCnt = tools.filter((t) => !t.deferred).length;
    const deferredCnt = tools.length - activeCnt;
    return [
      "DanCoder Environment Diagnostics (/doctor):",
      `  Node.js       : ${process.version} (${process.platform} ${process.arch})`,
      `  Git           : ${probe("git", ["--version"])}`,
      `  ripgrep (rg)  : ${probe("rg", ["--version"])}`,
      `  Python        : ${probe("python", ["--version"])}`,
      `  Docker        : ${probe("docker", ["--version"])}`,
      `  Provider      : ${this.provider.name} | model=${this.config.model} | effort=${this.config.reasoningEffort}`,
      `  Proxy         : ${this.config.proxyMode ?? "system"}${this.config.proxyUrl ? ` (${this.config.proxyUrl})` : ""}`,
      `  Tools         : ${activeCnt} active, ${deferredCnt} deferred`,
      `  Agent Team    : ${this.agentTeamEnabled ? "ON" : "OFF"}`,
      `  Workspace     : ${this.config.workspaceRoot}`,
      `  Sessions Dir  : ${this.config.sessionsDir}`,
    ].join("\n");
  }

  /**
   * Pre-flight deterministic context assembly (zero LLM cost):
   * Detects explicit workspace file paths mentioned in the user's prompt (e.g. `src/router.mjs`,
   * `tests/order.test.mjs`) and preloads up to 4 small files (<=8KB each, <=20KB total) with line numbers
   * so the agent can skip 1–2 pure discovery round trips.
   */
  private buildPreflightContext(promptText: string, alreadyAttached: string[]): string {
    const attachedSet = new Set(alreadyAttached.map((p) => p.replace(/\\/g, "/").toLowerCase()));
    const candidates = new Set<string>();
    const pathRe = /(?:^|[\s`'("([])((?:[\w.-]+\/)*[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|py|go|rs|java|css|html|md|yaml|yml|toml|env|sh|ps1))(?=$|[\s`'")\].,:;!?])/gi;
    let m: RegExpExecArray | null;
    while ((m = pathRe.exec(promptText)) !== null) {
      const rel = m[1].replace(/\\/g, "/").replace(/^\.\//, "");
      if (!rel || rel.includes("..") || attachedSet.has(rel.toLowerCase())) continue;
      candidates.add(rel);
      if (candidates.size >= 8) break;
    }
    if (candidates.size === 0) return "";

    const blocks: string[] = [];
    let totalBytes = 0;
    const rootAbs = path.resolve(this.config.workspaceRoot);
    for (const rel of candidates) {
      if (blocks.length >= 4 || totalBytes >= 20_000) break;
      const abs = path.resolve(rootAbs, rel);
      if (!abs.startsWith(rootAbs)) continue;
      try {
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
        const size = fs.statSync(abs).size;
        if (size === 0 || size > 8_192 || totalBytes + size > 20_000) continue;
        const raw = fs.readFileSync(abs, "utf8");
        if (raw.includes("\u0000")) continue; // skip binary
        const numbered = raw
          .split(/\r?\n/)
          .map((ln, idx) => `${idx + 1}: ${ln}`)
          .join("\n");
        blocks.push(`--- ${rel} ---\n${numbered}`);
        totalBytes += size;
      } catch {
        // ignore unreadable candidate
      }
    }
    if (blocks.length === 0) return "";
    return `\n\n<preflight-files note="Preloaded referenced workspace files to save initial read turns">\n${blocks.join("\n\n")}\n</preflight-files>`;
  }

  private async enqueueOrRunPrompt(rawPrompt: string, extraImages?: ImageAttachment[]): Promise<void> {
    const promptWithTeam =
      this.agentTeamEnabled && !rawPrompt.includes("<agent_team_directive>")
        ? `${rawPrompt}\n\n<agent_team_directive>\nAgent Team Mode is ENABLED for this request:\n1. Break complex or multi-area work into independent sub-tasks and delegate them in parallel using \`spawn_subagent\` (roles: \`Explore\` for read-only discovery, \`Plan\` for architecture, \`general-purpose\` for implementation).\n2. Keep each subagent's scope focused and non-overlapping.\n3. After making code changes, dispatch a \`Verification\` subagent to independently run real builds, typechecks, tests, or smoke checks and report PASS/FAIL evidence before concluding.\n</agent_team_directive>`
        : rawPrompt;
    const { expandedText, attachments, images } = expandFileMentions(
      promptWithTeam,
      this.config.workspaceRoot,
    );
    const preflight = !this.running
      ? this.buildPreflightContext(
          rawPrompt,
          attachments.map((a) => a.path),
        )
      : "";
    const finalExpandedText = preflight ? `${expandedText}${preflight}` : expandedText;
    const mergedImages = [...images, ...(extraImages ?? [])];

    const envelope: InputEnvelope = {
      id: `in_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
      kind: this.running ? "steer" : "prompt",
      content: finalExpandedText,
      attachments,
      images: mergedImages.length > 0 ? mergedImages : undefined,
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
