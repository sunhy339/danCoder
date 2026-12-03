#!/usr/bin/env node
import React from "react";
import { render } from "ink";
import type { PermissionMode, SandboxMode } from "./contracts/types.js";
import { loadConfig } from "./input/configLoader.js";
import { AgentController } from "./input/agentController.js";
import { InkApp } from "./ui/InkApp.js";
import { runHeadless } from "./ui/headlessRunner.js";

function parseArgs(argv: string[]) {
  const args: {
    prompt?: string;
    json?: boolean;
    model?: string;
    mode?: PermissionMode;
    sandbox?: SandboxMode;
    resume?: string;
  } = {};

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === "-p" || a === "--prompt") && argv[i + 1]) {
      args.prompt = argv[++i];
    } else if (a === "--json") {
      args.json = true;
    } else if (a === "--model" && argv[i + 1]) {
      args.model = argv[++i];
    } else if (a === "--mode" && argv[i + 1]) {
      args.mode = argv[++i] as PermissionMode;
    } else if (a === "--sandbox" && argv[i + 1]) {
      args.sandbox = argv[++i] as SandboxMode;
    } else if (a === "--resume" && argv[i + 1]) {
      args.resume = argv[++i];
    }
  }
  return args;
}

async function main() {
  const cli = parseArgs(process.argv.slice(2));
  const config = loadConfig({
    model: cli.model,
    permissionMode: cli.mode,
    sandboxMode: cli.sandbox,
  });

  if (!config.apiKey) {
    process.stderr.write(
      "Warning: DANCODER_API_KEY is not set. Create .env or set DANCODER_API_KEY before sending prompts.\n",
    );
  }

  let inkInstance: ReturnType<typeof render> | null = null;
  const controller = new AgentController(config, {
    resumeSessionId: cli.resume,
    onExit: () => {
      inkInstance?.unmount();
      process.exit(0);
    },
  });

  if (cli.prompt) {
    const res = await runHeadless(controller, cli.prompt, { json: cli.json });
    process.exit(res.exitCode);
  }

  inkInstance = render(<InkApp controller={controller} />, { patchConsole: false });
  await inkInstance.waitUntilExit();
}

main().catch((err) => {
  process.stderr.write(`Fatal error: ${(err as Error).message}\n`);
  process.exit(1);
});
