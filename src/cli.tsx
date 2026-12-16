#!/usr/bin/env node
import fs from "node:fs";
import { render } from "ink";
import type { PermissionMode, ReasoningEffort, SandboxMode } from "./contracts/types.js";
import { loadConfig } from "./input/configLoader.js";
import { AgentController } from "./input/agentController.js";
import { SessionStore } from "./core/sessionStore.js";
import { InkApp } from "./ui/InkApp.js";
import { runHeadless } from "./ui/headlessRunner.js";
import { runWatchLoop } from "./ui/watchRunner.js";
import { launchDesktopWindow, startDesktopBridgeServer } from "./desktop/bridgeServer.js";
import { AcpServer } from "./extensions/acpProtocol.js";

const CLI_HELP = `DanCoder — Terminal Coding Agent Harness

Usage: dancoder [options]

Options:
  --app                       Launch DanCoder Codex-style Desktop App window (Edge/Chrome --app)
  --web                       Start local Web UI server and open in default browser
  acp | --acp                 Run as a standard Agent Client Protocol (ACP) JSON-RPC 2.0 server over stdio
  --port <n>                  Port for --app / --web server (default: 3847)
  -p, --prompt <text>         Run a single headless prompt and exit
  --json                      Output headless result as JSON
  --output-schema <file>      Enforce JSON Schema file on headless stdout (exit 2 on mismatch)
  --watch <command>           Watch workspace files and auto-fix when <command> fails
  --watch-dir <dir>           Directory to watch (default: workspace root)
  --max-fixes <n>             Max auto-fix attempts in --watch mode (default: 3)
  -c, --continue              Continue the most recent session in this workspace
  --resume <sessionId>        Resume a specific previous session by ID
  --model <name>              Override active LLM model
  --effort <level>            Reasoning effort: none | low | medium | high
  --mode <mode>               Permission mode: default | auto-edit | plan | dontAsk | bypass
  --sandbox <backend>         Sandbox backend: local | os-sandbox | docker
  --docker-image <image>      Docker image for docker sandbox (default: node:22-alpine)
  --max-context <tokens>      Context window budget in tokens (e.g. 128000)
  --compact-ratio <ratio>     Auto-compaction ratio 0.3-0.95 (default: 0.8)
  --max-steps <n>             Max ReAct tool steps per turn (default: 25)
  --tool-timeout <ms>         Single tool timeout in ms (default: 30000)
  --disable-plugin <name>     Skip loading a specific plugin at startup (repeatable)
  -h, --help                  Show this help message
`;

function parseArgs(argv: string[]) {
  const args: {
    help?: boolean;
    appMode?: boolean;
    webMode?: boolean;
    acpMode?: boolean;
    port?: number;
    prompt?: string;
    json?: boolean;
    outputSchemaPath?: string;
    watchCmd?: string;
    watchDir?: string;
    maxFixes?: number;
    continueLatest?: boolean;
    model?: string;
    effort?: ReasoningEffort;
    mode?: PermissionMode;
    sandbox?: SandboxMode;
    dockerImage?: string;
    maxContextTokens?: number;
    compactThresholdRatio?: number;
    maxStepsPerTurn?: number;
    toolTimeoutMs?: number;
    disabledPlugins?: string[];
    resume?: string;
  } = {};

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      args.help = true;
    } else if (a === "--app") {
      args.appMode = true;
    } else if (a === "--web") {
      args.webMode = true;
    } else if (a === "acp" || a === "--acp") {
      args.acpMode = true;
    } else if (a === "--port" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 0 && n <= 65535) args.port = Math.round(n);
    } else if (a === "-c" || a === "--continue") {
      args.continueLatest = true;
    } else if ((a === "-p" || a === "--prompt") && argv[i + 1]) {
      args.prompt = argv[++i];
    } else if (a === "--json") {
      args.json = true;
    } else if (a === "--output-schema" && argv[i + 1]) {
      args.outputSchemaPath = argv[++i];
    } else if (a === "--watch" && argv[i + 1]) {
      args.watchCmd = argv[++i];
    } else if (a === "--watch-dir" && argv[i + 1]) {
      args.watchDir = argv[++i];
    } else if (a === "--max-fixes" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 0) args.maxFixes = Math.round(n);
    } else if (a === "--model" && argv[i + 1]) {
      args.model = argv[++i];
    } else if (a === "--effort" && argv[i + 1]) {
      args.effort = argv[++i] as ReasoningEffort;
    } else if (a === "--mode" && argv[i + 1]) {
      const m = argv[++i];
      if (!["default", "auto-edit", "plan", "dontAsk", "bypass"].includes(m)) {
        console.error(`Invalid --mode "${m}". Use: default | auto-edit | plan | dontAsk | bypass`);
        process.exit(1);
      }
      args.mode = m as PermissionMode;
    } else if (a === "--sandbox" && argv[i + 1]) {
      args.sandbox = argv[++i] as SandboxMode;
    } else if (a === "--docker-image" && argv[i + 1]) {
      args.dockerImage = argv[++i];
    } else if (a === "--max-context" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 4000) args.maxContextTokens = Math.round(n);
    } else if (a === "--compact-ratio" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 0.3 && n <= 0.95) args.compactThresholdRatio = n;
    } else if (a === "--max-steps" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 1) args.maxStepsPerTurn = Math.round(n);
    } else if (a === "--tool-timeout" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 1000) args.toolTimeoutMs = Math.round(n);
    } else if (a === "--disable-plugin" && argv[i + 1]) {
      args.disabledPlugins = [...(args.disabledPlugins ?? []), argv[++i]];
    } else if (a === "--resume" && argv[i + 1]) {
      args.resume = argv[++i];
    }
  }
  return args;
}

async function main() {
  const cli = parseArgs(process.argv.slice(2));
  if (cli.help) {
    process.stdout.write(CLI_HELP);
    process.exit(0);
  }
  const config = loadConfig({
    model: cli.model,
    reasoningEffort: cli.effort,
    permissionMode: cli.mode,
    sandboxMode: cli.sandbox,
    dockerImage: cli.dockerImage,
    maxContextTokens: cli.maxContextTokens,
    compactThresholdRatio: cli.compactThresholdRatio,
    maxStepsPerTurn: cli.maxStepsPerTurn,
    toolTimeoutMs: cli.toolTimeoutMs,
    disabledPlugins: cli.disabledPlugins,
  });

  if (!config.apiKey) {
    process.stderr.write(
      "Warning: DANCODER_API_KEY is not set. Create .env or set DANCODER_API_KEY before sending prompts.\n",
    );
  }

  const resolvedResumeId =
    cli.resume ??
    (cli.continueLatest ? SessionStore.getLatestSessionId(config.sessionsDir) ?? undefined : undefined);

  let inkInstance: ReturnType<typeof render> | null = null;
  let disposed = false;
  const controller = new AgentController(config, {
    resumeSessionId: resolvedResumeId,
    onExit: () => cleanupAndExit(0),
  });

  const cleanupAndExit = (code = 0) => {
    if (!disposed) {
      disposed = true;
      controller.dispose();
    }
    inkInstance?.unmount();
    void exitAfterWrites(code);
  };

  if (cli.acpMode) {
    const server = new AcpServer(process.stdin, process.stdout, {
      createSession: async (cwd) => {
        await SessionStore.flushAll();
        if (cwd && cwd !== controller.config.workspaceRoot) {
          try {
            controller.switchWorkspace(cwd);
          } catch {
            // keep current workspace if invalid
          }
        }
        return controller.getSessionId();
      },
      runPrompt: async (_sessionId, promptText, emitUpdate, abortSignal) => {
        const off = controller.eventBus.subscribe((ev) => {
          if (ev.type === "text_delta" && ev.delta) {
            emitUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: ev.delta } });
          } else if (ev.type === "thinking_delta" && ev.delta) {
            emitUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: ev.delta } });
          } else if (ev.type === "tool_start") {
            emitUpdate({ sessionUpdate: "tool_call", toolCallId: ev.callId, title: ev.toolName, status: "in_progress" });
          } else if (ev.type === "tool_end") {
            emitUpdate({
              sessionUpdate: "tool_call_update",
              toolCallId: ev.callId,
              title: ev.toolName,
              status: ev.isError ? "failed" : "completed",
            });
          }
        });
        const onAbort = () => controller.interrupt();
        abortSignal.addEventListener("abort", onAbort, { once: true });
        try {
          await controller.submitInput(promptText);
          return { stopReason: abortSignal.aborted ? "cancelled" : "end_turn" };
        } finally {
          off();
          abortSignal.removeEventListener("abort", onAbort);
        }
      },
    });
    server.start();
    const stopAcp = () => {
      server.dispose();
      cleanupAndExit(0);
    };
    process.on("SIGINT", stopAcp);
    process.on("SIGTERM", stopAcp);
    return;
  }

  if (cli.appMode || cli.webMode) {
    const bridge = await startDesktopBridgeServer(controller, { port: cli.port });
    process.stdout.write(`DanCoder Desktop Bridge running at ${bridge.url} (Ctrl+C to stop)\n`);
    launchDesktopWindow(bridge.url, Boolean(cli.appMode));
    const shutdown = async () => {
      await bridge.close();
      cleanupAndExit(0);
    };
    process.on("SIGINT", () => void shutdown());
    process.on("SIGTERM", () => void shutdown());
    return;
  }

  process.on("SIGTERM", () => cleanupAndExit(0));

  if (cli.watchCmd) {
    const watchAbort = new AbortController();
    process.on("SIGINT", () => watchAbort.abort());
    try {
      await runWatchLoop(controller, {
        command: cli.watchCmd,
        watchDir: cli.watchDir,
        maxFixes: cli.maxFixes,
        abortSignal: watchAbort.signal,
      });
      cleanupAndExit(0);
      return;
    } catch (err) {
      if (!disposed) {
        disposed = true;
        controller.dispose();
      }
      throw err;
    }
  }

  if (cli.prompt) {
    let outputSchema: Record<string, unknown> | undefined;
    if (cli.outputSchemaPath) {
      outputSchema = JSON.parse(fs.readFileSync(cli.outputSchemaPath, "utf8")) as Record<string, unknown>;
    }
    try {
      const res = await runHeadless(controller, cli.prompt, { json: cli.json, outputSchema });
      cleanupAndExit(res.exitCode);
      return;
    } catch (err) {
      if (!disposed) {
        disposed = true;
        controller.dispose();
      }
      throw err;
    }
  }

  inkInstance = render(<InkApp controller={controller} />, { patchConsole: false });
  await inkInstance.waitUntilExit();
  if (!disposed) {
    disposed = true;
    controller.dispose();
  }
  await SessionStore.flushAll();
}

async function exitAfterWrites(code: number): Promise<never> {
  try {
    await SessionStore.flushAll();
  } catch (error) {
    console.error("Session persistence failed:", error);
    code = 1;
  }
  process.exit(code);
}

main().catch((err) => {
  process.stderr.write(`Fatal error: ${(err as Error).message}\n`);
  return exitAfterWrites(1);
});
