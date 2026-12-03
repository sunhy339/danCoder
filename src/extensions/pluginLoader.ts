import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { RiskLevel, ToolDefinition } from "../contracts/types.js";
import type { HookEngine, PostToolMiddleware, PreToolMiddleware } from "../tools/hookEngine.js";

export interface PluginToolSpec {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
  readOnly?: boolean;
  riskLevel?: RiskLevel;
  deferred?: boolean;
  execute(args: Record<string, unknown>): Promise<string | { output: string; isError?: boolean }> | string;
}

export interface PluginCommandSpec {
  name: string;
  description: string;
  handler(arg: string): Promise<string> | string;
}

export interface PluginAPI {
  readonly workspaceRoot: string;
  registerTool(spec: PluginToolSpec): void;
  registerCommand(name: string, description: string, handler: PluginCommandSpec["handler"]): void;
  onPreTool(fn: PreToolMiddleware): void;
  onPostTool(fn: PostToolMiddleware): void;
}

export interface LoadedPluginInfo {
  name: string;
  filePath: string;
  scope: "project" | "user";
  toolCount: number;
  commandCount: number;
  error?: string;
}

/**
 * Node: plugin_loader
 * Lightweight Pi/OpenCode-style ESM plugin loader scanning .dancoder/plugins/*.mjs
 * and ~/.dancoder/plugins/*.mjs. Each plugin exports `setup(api)` or default function.
 */
export class PluginLoader {
  private loaded: LoadedPluginInfo[] = [];
  private tools: ToolDefinition<any>[] = [];
  private commands = new Map<string, PluginCommandSpec>();

  constructor(
    private readonly workspaceRoot: string,
    private readonly hookEngine: HookEngine,
  ) {}

  async loadAll(): Promise<LoadedPluginInfo[]> {
    this.loaded = [];
    this.tools = [];
    this.commands.clear();

    const roots: Array<{ dir: string; scope: "user" | "project" }> = [
      { dir: path.join(os.homedir(), ".dancoder", "plugins"), scope: "user" },
      { dir: path.join(this.workspaceRoot, ".dancoder", "plugins"), scope: "project" },
    ];

    for (const { dir, scope } of roots) {
      if (!fs.existsSync(dir)) continue;
      let files: string[];
      try {
        files = fs
          .readdirSync(dir)
          .filter((f) => f.endsWith(".mjs") || f.endsWith(".js"))
          .sort();
      } catch {
        continue;
      }

      for (const f of files) {
        const filePath = path.join(dir, f);
        const pluginName = f.replace(/\.(mjs|js)$/, "");
        let toolCount = 0;
        let commandCount = 0;

        const api: PluginAPI = {
          workspaceRoot: this.workspaceRoot,
          registerTool: (spec) => {
            toolCount += 1;
            this.tools.push({
              name: spec.name,
              description: `[plugin:${pluginName}] ${spec.description}`,
              readOnly: spec.readOnly ?? false,
              riskLevel: spec.riskLevel ?? (spec.readOnly ? "safe" : "moderate"),
              deferred: spec.deferred ?? false,
              schema: z.record(z.unknown()),
              jsonSchema: spec.parameters ?? { type: "object", properties: {} },
              execute: async (args) => {
                const res = await spec.execute(args);
                if (typeof res === "string") return { output: res };
                return res;
              },
            });
          },
          registerCommand: (name, description, handler) => {
            commandCount += 1;
            const clean = name.replace(/^\//, "").toLowerCase();
            this.commands.set(clean, { name: clean, description, handler });
          },
          onPreTool: (fn) => this.hookEngine.registerPreTool(fn),
          onPostTool: (fn) => this.hookEngine.registerPostTool(fn),
        };

        try {
          const url = pathToFileURL(filePath).href;
          const mod = (await import(url)) as {
            setup?: (api: PluginAPI) => Promise<void> | void;
            default?: (api: PluginAPI) => Promise<void> | void;
          };
          const setupFn = mod.setup ?? mod.default;
          if (typeof setupFn !== "function") {
            throw new Error("Plugin must export a `setup(api)` or default function.");
          }
          await setupFn(api);
          this.loaded.push({ name: pluginName, filePath, scope, toolCount, commandCount });
        } catch (err) {
          this.loaded.push({
            name: pluginName,
            filePath,
            scope,
            toolCount,
            commandCount,
            error: (err as Error).message,
          });
        }
      }
    }

    return this.loaded;
  }

  getTools(): ToolDefinition<any>[] {
    return this.tools;
  }

  getCommands(): PluginCommandSpec[] {
    return [...this.commands.values()];
  }

  async executeCommand(name: string, arg: string): Promise<string | null> {
    const cmd = this.commands.get(name.toLowerCase());
    if (!cmd) return null;
    return cmd.handler(arg);
  }

  getStatusSummary(): string {
    if (this.loaded.length === 0) {
      return "No plugins loaded. Drop a .mjs file exporting `setup(api)` into .dancoder/plugins/ or ~/.dancoder/plugins/.";
    }
    return this.loaded
      .map((p) => {
        if (p.error) return `  [error]  ${p.name} [${p.scope}]: ${p.error}`;
        return `  [loaded] ${p.name} [${p.scope}] (${p.toolCount} tools, ${p.commandCount} commands)`;
      })
      .join("\n");
  }
}
