import fs from "node:fs";
import path from "node:path";
import type { PermissionMode, ReasoningEffort, SandboxMode } from "../contracts/types.js";
import { SessionStore } from "../core/sessionStore.js";

export interface SlashCommandContext {
  workspaceRoot: string;
  sessionsDir: string;
  getModel(): string;
  setModel(model: string): void;
  getReasoningEffort(): ReasoningEffort;
  setReasoningEffort(effort: ReasoningEffort): void;
  getPermissionMode(): PermissionMode;
  setPermissionMode(mode: PermissionMode): void;
  getAgentTeamMode?(): boolean;
  setAgentTeamMode?(enabled: boolean): void;
  handleDoctorCommand?(): string;
  getSandboxMode(): SandboxMode;
  setSandboxMode(mode: SandboxMode): void;
  clearSession(): void;
  resumeSession(sessionId: string): boolean;
  compactSession(focus?: string): Promise<string>;
  getContextSummary(): string;
  listToolsSummary(): string;
  listHooksSummary(): string;
  listSkillsSummary(): string;
  resolveSkillPrompt(name: string, arg: string): string | null;
  resolveMcpPrompt?(serverName: string, arg: string): string | null;
  handleMemoryCommand(arg: string): string;
  handleDreamCommand?(): Promise<string>;
  handleEvolveCommand?(arg: string): Promise<string>;
  handleReviewCommand?(mode: "review" | "ultrareview", arg: string): Promise<string>;
  handleAcpCommand?(arg: string): Promise<string>;
  handleGoalCommand?(arg: string): Promise<string>;
  handleBtwCommand?(arg: string): Promise<string>;
  handleInitCommand?(arg: string): Promise<{ output?: string; expandedPrompt?: string }>;
  handleBranchCommand?(arg: string): string;
  handleUndoCommand?(): string;
  handleLoopCommand?(arg: string): string;
  handleGrillCommand?(arg: string): { output?: string; expandedPrompt?: string };
  handleHandoffCommand?(arg: string): Promise<string>;
  handleLearnCommand?(arg: string): Promise<string>;
  handleInsightsCommand?(arg: string): string;
  listMcpSummary(): string;
  handlePluginsCommand(arg: string): Promise<string> | string;
  handleSubagentsCommand(arg: string): string;
  handleAgentsCommand?(): string;
  handleTasksCommand(arg: string): string;
  handleRepoMapCommand(arg: string): string;
  handleLspCommand(): string;
  handleConfigCommand(arg: string): string;
  handlePermissionsCommand(arg: string): string;
  handleTrustCommand?(arg: string): Promise<string> | string;
  handleDiffCommand(arg: string): string;
  buildCommitPrompt(arg: string): string;
  executePluginCommand(name: string, arg: string): Promise<string | null>;
  getPlanSummary(): string | null;
  handleRewindCommand(arg: string): string;
  handleProviderCommand(arg: string): string;
  requestExit(): void;
}

export interface SlashCommandResult {
  handled: boolean;
  output?: string;
  /** If a custom .dancoder/commands/<name>.md template matched, returns expanded prompt for LLM */
  expandedPrompt?: string;
}

const BUILTIN_HELP = [
  "Available Slash Commands:",
  "  /help                       Show this help message",
  "  /clear                      Clear current conversation and start a new session",
  "  /compact [focus]            Compact conversation history into a summary anchor",
  "  /context | /cost            Show context size, token usage & estimated USD cost (or /context set <tokens> [ratio])",
  "  /config [set <k> <v>]       View or update runtime settings (maxContextTokens, compactThresholdRatio, maxStepsPerTurn, toolTimeoutMs...)",
  "  /permissions [remove|clear] View or revoke persisted/session tool allow rules",
  "  /trust [status|on|off]      Manage workspace trust for project hooks, plugins, MCP & .env",
  "  /model [name]               Pick or switch active LLM model",
  "  /provider [use|set|save]    View, pick, or hot-swap LLM provider (baseUrl / apiKey)",
  "  /effort [none|low|medium|high|xhigh|max] Pick or switch reasoning effort",
  "  /mode [default|auto-edit|plan|dontAsk|bypass]  Pick or switch permission mode",
  "  /team [on|off]              Toggle Agent Team parallel subagent & verification mode",
  "  /doctor                     Run local environment & runtime health diagnostics",
  "  /plan [task]                Enter read-only Plan mode (optionally decompose a task)",
  "  /execute                    Approve current plan, exit Plan mode, and execute step-by-step",
  "  /goal <goal> [--verify cmd] Run an autonomous multi-iteration goal loop until verified (status|pause|resume|stop|list)",
  "  /btw <question>             Ask a quick side question without polluting main conversation context",
  "  /init                       Scan workspace and scaffold project DANCODER.md instructions",
  "  /branch [name]              Fork current conversation into a parallel branch session",
  "  /undo                       One-click rollback of the most recent turn's file edits & messages",
  "  /loop [interval] <prompt>   Run a prompt or slash command on a recurring session timer (list|stop)",
  "  /grill [idea/plan]          Relentless decision-tree interview before writing code",
  "  /handoff [focus]            Summarize long session into a structured handoff doc & start fresh",
  "  /learn [rule/lesson]        Distill a correction or rule into persistent cross-session memory",
  "  /insights [days]            Analyze recent session trajectories, tokens, cache rate & tool hotspots",
  "  /sandbox [local|os-sandbox|docker]  Pick or switch sandbox backend",
  "  /tools                      List registered tools",
  "  /hooks                      List configured external hooks",
  "  /skills                     List discovered SKILL.md skills (invoke via /<skill-name>)",
  "  /memory [add <topic> <note>|dream] View, add, or consolidate persistent cross-session memories",
  "  /dream                      Run AutoDream 4-phase memory consolidation across recent sessions",
  "  /evolve [list|apply|rollback] Analyze recent trajectories and distill controlled SKILL.md proposals (RSI)",
  "  /mcp                        Show connected MCP servers and external tools",
  "  /acp [list|run|pipe|workflows] Drive external ACP harnesses (Claude Code/Codex/Gemini/Antigravity) & DAG pipelines",
  "  /plugins [reload|enable|disable|scaffold]  Manage Mini-Cordis plugins with hot-reload",
  "  /agents                     List built-in & custom subagent roles, models, and tool boundaries",
  "  /subagents [id|cleanup]     List subagents, inspect readable trace, or cleanup git worktrees",
  "  /tasks [id|stop <id>]       List background daemon tasks, view logs, or stop a task",
  "  /repomap [dir]              Display reference-ranked structural RepoMap of workspace",
  "  /lsp                        Show Persistent LSP servers & in-process TS engine status",
  "  /diff [staged|path]         Show colorized git diff of workspace changes",
  "  /review [ref] [--staged]    Run 3-perspective parallel adversarial code review on git diff",
  "  /ultrareview [ref] [--models p:m] Run cross-model adversarial review with consensus deduplication",
  "  /commit [hint]              Generate a commit message from git diff and commit with approval",
  "  /resume [sessionId]         List recent sessions or resume one by ID",
  "  /rewind [checkpointId]      Rewind workspace files & conversation history to an earlier turn",
  "  /exit | /quit               Exit DanCoder",
  "  !<shell command>            Execute a shell command directly without calling LLM",
  "  @path/to/file               Attach file content to your prompt",
].join("\n");

export async function handleSlashCommand(
  rawInput: string,
  ctx: SlashCommandContext,
): Promise<SlashCommandResult> {
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith("/")) return { handled: false };

  const spaceIdx = trimmed.indexOf(" ");
  const cmd = (spaceIdx === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIdx)).toLowerCase();
  const arg = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx + 1).trim();

  switch (cmd) {
    case "help":
      return { handled: true, output: BUILTIN_HELP };

    case "clear":
      ctx.clearSession();
      return { handled: true, output: "Started a fresh session." };

    case "compact": {
      const summary = (await ctx.compactSession(arg || undefined)).trim();
      const output = /^上下文(?:自动)?压缩完成|^上下文已压缩/i.test(summary)
        ? summary
        : summary
          ? `上下文压缩完成\n${summary}`
          : "上下文压缩完成";
      return { handled: true, output };
    }

    case "context": {
      const parts = arg.trim().split(/\s+/).filter(Boolean);
      if (parts[0]?.toLowerCase() === "set" && parts[1]) {
        const flags = parts.filter((p) => p.startsWith("--")).join(" ");
        const pos = parts.slice(1).filter((p) => !p.startsWith("--"));
        const lines = [ctx.handleConfigCommand(`set maxContextTokens ${pos[0]} ${flags}`.trim())];
        if (pos[1]) {
          lines.push(ctx.handleConfigCommand(`set compactThresholdRatio ${pos[1]} ${flags}`.trim()));
        }
        return { handled: true, output: lines.join("\n") };
      }
      return { handled: true, output: ctx.getContextSummary() };
    }

    case "cost":
      return { handled: true, output: ctx.getContextSummary() };

    case "config":
      return { handled: true, output: ctx.handleConfigCommand(arg) };

    case "permissions":
      return { handled: true, output: ctx.handlePermissionsCommand(arg) };

    case "trust":
      return {
        handled: true,
        output: ctx.handleTrustCommand
          ? await ctx.handleTrustCommand(arg)
          : "Workspace trust management (/trust) is not available in this runtime.",
      };

    case "model":
      if (!arg) return { handled: true, output: `Current model: ${ctx.getModel()}` };
      ctx.setModel(arg);
      return { handled: true, output: `Switched model to: ${arg}` };

    case "provider":
      return { handled: true, output: ctx.handleProviderCommand(arg) };

    case "effort": {
      if (!arg) return { handled: true, output: `Current reasoning effort: ${ctx.getReasoningEffort()}` };
      if (!["none", "low", "medium", "high", "xhigh", "max"].includes(arg)) {
        return {
          handled: true,
          output: `Invalid effort "${arg}". Use: none | low | medium | high | xhigh | max`,
        };
      }
      ctx.setReasoningEffort(arg as ReasoningEffort);
      return { handled: true, output: `Switched reasoning effort to: ${arg}` };
    }

    case "mode": {
      if (!arg) return { handled: true, output: `Current permission mode: ${ctx.getPermissionMode()}` };
      if (!["default", "auto-edit", "plan", "dontAsk", "bypass"].includes(arg)) {
        return {
          handled: true,
          output: `Invalid mode "${arg}". Use: default | auto-edit | plan | dontAsk | bypass`,
        };
      }
      ctx.setPermissionMode(arg as PermissionMode);
      return { handled: true, output: `Switched permission mode to: ${arg}` };
    }

    case "plan": {
      ctx.setPermissionMode("plan");
      if (arg) {
        return {
          handled: true,
          output: "Switched to PLAN mode (read-only). Analyzing and decomposing task...",
          expandedPrompt: arg,
        };
      }
      const existing = ctx.getPlanSummary();
      return {
        handled: true,
        output: existing
          ? `Switched to PLAN mode (read-only).\n\n${existing}\n(Type a task to plan, or /execute to run this plan.)`
          : "Switched to PLAN mode (read-only). Describe your task to generate a step-by-step plan, then run /execute.",
      };
    }

    case "execute":
    case "exec": {
      const existing = ctx.getPlanSummary();
      if (!existing) {
        return {
          handled: true,
          output: "No active plan found. Use /plan <task> first to create a step-by-step plan.",
        };
      }
      if (ctx.getPermissionMode() === "plan") {
        ctx.setPermissionMode("default");
      }
      return {
        handled: true,
        output: `Plan approved! Switched to "${ctx.getPermissionMode()}" mode and starting step-by-step execution...`,
        expandedPrompt:
          "The plan is approved. Execute the planned steps strictly in order. Before starting each step, mark it in_progress via update_plan; after verifying it, mark it done via update_plan.",
      };
    }

    case "sandbox": {
      if (!arg) return { handled: true, output: `Current sandbox mode: ${ctx.getSandboxMode()}` };
      if (arg !== "local" && arg !== "os-sandbox" && arg !== "docker") {
        return { handled: true, output: `Invalid sandbox "${arg}". Use: local | os-sandbox | docker` };
      }
      ctx.setSandboxMode(arg);
      return { handled: true, output: `Switched sandbox mode to: ${arg}` };
    }

    case "tools":
      return { handled: true, output: ctx.listToolsSummary() };

    case "hooks":
      return { handled: true, output: ctx.listHooksSummary() };

    case "skills":
      return { handled: true, output: ctx.listSkillsSummary() };

    case "memory":
      if (arg.trim().toLowerCase() === "dream" && ctx.handleDreamCommand) {
        return { handled: true, output: await ctx.handleDreamCommand() };
      }
      return { handled: true, output: ctx.handleMemoryCommand(arg) };

    case "dream":
      return {
        handled: true,
        output: ctx.handleDreamCommand
          ? await ctx.handleDreamCommand()
          : "AutoDream memory consolidation is not available in this runtime.",
      };

    case "evolve":
      return {
        handled: true,
        output: ctx.handleEvolveCommand
          ? await ctx.handleEvolveCommand(arg)
          : "Self-evolution (/evolve) is not available in this runtime.",
      };

    case "review":
    case "ultrareview":
      return {
        handled: true,
        output: ctx.handleReviewCommand
          ? await ctx.handleReviewCommand(cmd, arg)
          : "Adversarial code review (/review) is not available in this runtime.",
      };

    case "acp":
      return {
        handled: true,
        output: ctx.handleAcpCommand
          ? await ctx.handleAcpCommand(arg)
          : "ACP multi-harness hub (/acp) is not available in this runtime.",
      };

    case "wf":
    case "workflow":
      return {
        handled: true,
        output: ctx.handleAcpCommand
          ? await ctx.handleAcpCommand(arg.trim() ? `workflow ${arg.trim()}` : "workflows")
          : "工作流编排（/wf）在当前运行环境不可用。",
      };

    case "mcp":
      return { handled: true, output: ctx.listMcpSummary() };

    case "plugins":
      return { handled: true, output: await ctx.handlePluginsCommand(arg) };

    case "agents":
      return {
        handled: true,
        output: ctx.handleAgentsCommand ? ctx.handleAgentsCommand() : "No agent roles registry available.",
      };

    case "subagents":
      return { handled: true, output: ctx.handleSubagentsCommand(arg) };

    case "tasks":
      return { handled: true, output: ctx.handleTasksCommand(arg) };

    case "repomap":
      return { handled: true, output: ctx.handleRepoMapCommand(arg) };

    case "lsp":
      return { handled: true, output: ctx.handleLspCommand() };

    case "diff":
      return { handled: true, output: ctx.handleDiffCommand(arg) };

    case "team": {
      if (!ctx.getAgentTeamMode || !ctx.setAgentTeamMode) {
        return { handled: true, output: "当前运行环境不支持智能体团队协作模式。" };
      }
      const lower = arg.trim().toLowerCase();
      const onMsg = "已开启智能体团队协作模式（Team Lead：支持并行派发子代理与 Worktree 隔离，同时保留主代理直接编辑与运行验证命令能力）。";
      const offMsg = "已关闭智能体团队协作模式，恢复默认单代理协作。";
      if (!lower) {
        const next = !ctx.getAgentTeamMode();
        ctx.setAgentTeamMode(next);
        return { handled: true, output: next ? onMsg : offMsg };
      }
      if (lower === "on" || lower === "true" || lower === "1") {
        ctx.setAgentTeamMode(true);
        return { handled: true, output: onMsg };
      }
      if (lower === "off" || lower === "false" || lower === "0") {
        ctx.setAgentTeamMode(false);
        return { handled: true, output: offMsg };
      }
      return {
        handled: true,
        output: `当前智能体团队协作模式：${ctx.getAgentTeamMode() ? "已开启" : "已关闭"}（用法：/team on | off）`,
      };
    }

    case "doctor":
      return {
        handled: true,
        output: ctx.handleDoctorCommand ? ctx.handleDoctorCommand() : "Doctor diagnostics not available.",
      };

    case "commit":
      return { handled: true, expandedPrompt: ctx.buildCommitPrompt(arg) };

    case "rewind":
      return { handled: true, output: ctx.handleRewindCommand(arg) };

    case "undo":
      return {
        handled: true,
        output: ctx.handleUndoCommand
          ? ctx.handleUndoCommand()
          : "Undo is not available in this runtime.",
      };

    case "branch":
    case "fork":
      return {
        handled: true,
        output: ctx.handleBranchCommand
          ? ctx.handleBranchCommand(arg)
          : "Session branching is not available in this runtime.",
      };

    case "goal":
      return {
        handled: true,
        output: ctx.handleGoalCommand
          ? await ctx.handleGoalCommand(arg)
          : "Autonomous Goal Loop is not available in this runtime.",
      };

    case "btw":
      return {
        handled: true,
        output: ctx.handleBtwCommand
          ? await ctx.handleBtwCommand(arg)
          : "Side question (/btw) is not available in this runtime.",
      };

    case "init": {
      if (!ctx.handleInitCommand) {
        return { handled: true, output: "Project /init is not available in this runtime." };
      }
      const res = await ctx.handleInitCommand(arg);
      return { handled: true, output: res.output, expandedPrompt: res.expandedPrompt };
    }

    case "loop":
      return {
        handled: true,
        output: ctx.handleLoopCommand
          ? ctx.handleLoopCommand(arg)
          : "Session loop (/loop) is not available in this runtime.",
      };

    case "grill":
    case "grill-me": {
      if (!ctx.handleGrillCommand) {
        return { handled: true, output: "Grill mode (/grill) is not available in this runtime." };
      }
      const res = ctx.handleGrillCommand(arg);
      return { handled: true, output: res.output, expandedPrompt: res.expandedPrompt };
    }

    case "handoff":
      return {
        handled: true,
        output: ctx.handleHandoffCommand
          ? await ctx.handleHandoffCommand(arg)
          : "Session handoff (/handoff) is not available in this runtime.",
      };

    case "learn":
      return {
        handled: true,
        output: ctx.handleLearnCommand
          ? await ctx.handleLearnCommand(arg)
          : "Rule learning (/learn) is not available in this runtime.",
      };

    case "insights":
      return {
        handled: true,
        output: ctx.handleInsightsCommand
          ? ctx.handleInsightsCommand(arg)
          : "Usage insights (/insights) is not available in this runtime.",
      };

    case "resume": {
      const sessions = SessionStore.listSessions(ctx.sessionsDir);
      if (!arg) {
        if (sessions.length === 0) return { handled: true, output: "No saved sessions found." };
        const lines = sessions
          .slice(0, 10)
          .map((s) => `  ${s.sessionId}  (${s.messageCount} msgs)  ${s.preview}`);
        return {
          handled: true,
          output: `Recent sessions (use /resume <id>):\n${lines.join("\n")}`,
        };
      }
      const ok = ctx.resumeSession(arg);
      return {
        handled: true,
        output: ok ? `Resumed session: ${arg}` : `Session not found: ${arg}`,
      };
    }

    case "exit":
    case "quit":
      ctx.requestExit();
      return { handled: true, output: "Exiting DanCoder..." };

    default: {
      // Check custom prompt template in .dancoder/commands/<cmd>.md (strictly safe filename, no traversal)
      if (/^[a-z0-9_-]+$/i.test(cmd)) {
        const commandsDir = path.resolve(ctx.workspaceRoot, ".dancoder", "commands");
        const templatePath = path.resolve(commandsDir, `${cmd}.md`);
        const insideCommands =
          process.platform === "win32"
            ? templatePath.toLowerCase().startsWith(commandsDir.toLowerCase() + path.sep)
            : templatePath.startsWith(commandsDir + path.sep);
        if (insideCommands && fs.existsSync(templatePath)) {
          const template = fs.readFileSync(templatePath, "utf8");
          const expanded = template.replace(/\$ARGUMENTS/g, () => arg);
          return { handled: true, expandedPrompt: expanded };
        }
      }
      // Check plugin-registered slash commands
      const pluginOut = await ctx.executePluginCommand(cmd, arg);
      if (pluginOut !== null) {
        return { handled: true, output: pluginOut };
      }
      // Check /mcp:<server> [args] direct MCP invocation
      if (cmd.startsWith("mcp:") && ctx.resolveMcpPrompt) {
        const serverName = cmd.slice(4).trim();
        if (serverName) {
          const mcpPrompt = ctx.resolveMcpPrompt(serverName, arg);
          if (mcpPrompt) {
            return { handled: true, expandedPrompt: mcpPrompt };
          }
        }
      }
      // Check discovered SKILL.md skills (/<skill-name> [args])
      const skillPrompt = ctx.resolveSkillPrompt(cmd, arg);
      if (skillPrompt) {
        return { handled: true, expandedPrompt: skillPrompt };
      }
      return {
        handled: true,
        output: `Unknown command "/${cmd}". Type /help to see available commands.`,
      };
    }
  }
}
