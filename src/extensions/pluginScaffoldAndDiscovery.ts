import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { AgentEvent, RiskLevel, ToolDefinition } from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import { isWorkspaceTrusted } from "../core/workspaceTrust.js";
import type { PostToolMiddleware, PreToolMiddleware, StopMiddleware } from "../tools/hookEngine.js";

export interface PluginToolSpec {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
  readOnly?: boolean;
  riskLevel?: RiskLevel;
  deferred?: boolean;
  execute(
    args: Record<string, unknown>,
  ): Promise<string | { output: string; isError?: boolean }> | string;
}

export interface PluginCommandSpec {
  name: string;
  description: string;
  pluginName: string;
  handler(arg: string): Promise<string> | string;
}

export interface PluginManifest {
  name?: string;
  version?: string;
  description?: string;
  main?: string;
  inject?: string[];
  config?: Record<string, unknown>;
}

/**
 * Mini-Cordis PluginContext (v2, backward-compatible with v1 PluginAPI):
 * Every registration returns a disposer AND is automatically bound to the plugin's
 * reversible scope so unload/hot-reload cleans up 100% of effects with zero leaks.
 */
export interface PluginAPI {
  readonly pluginName: string;
  readonly workspaceRoot: string;
  readonly config: Record<string, unknown>;
  registerTool(spec: PluginToolSpec): () => void;
  registerCommand(
    name: string,
    description: string,
    handler: PluginCommandSpec["handler"],
  ): () => void;
  onPreTool(fn: PreToolMiddleware): () => void;
  onPostTool(fn: PostToolMiddleware): () => void;
  onStop(fn: StopMiddleware): () => void;
  onEvent(listener: (event: AgentEvent) => void): () => void;
  provide<T>(serviceName: string, impl: T): () => void;
  getService<T = unknown>(serviceName: string): T | undefined;
  onDispose(fn: () => void): void;
}

export interface LoadedPluginInfo {
  name: string;
  version?: string;
  description?: string;
  filePath: string;
  scope: "project" | "user";
  enabled: boolean;
  toolNames: string[];
  commandNames: string[];
  providedServices: string[];
  injectedServices: string[];
  toolCount: number;
  commandCount: number;
  error?: string;
}

export interface DiscoveredPlugin {
  name: string;
  filePath: string;
  scope: "project" | "user";
  manifest: PluginManifest;
}

export interface PluginHostOptions {
  eventBus?: AgentEventBus;
  disabledPlugins?: string[];
  pluginConfigs?: Record<string, Record<string, unknown>>;
  onToolRegistered?: (tool: ToolDefinition<any>) => void;
  onToolUnregistered?: (toolName: string) => void;
}

export function discoverPluginEntries(
  workspaceRoot: string,
  eventBus?: AgentEventBus,
): DiscoveredPlugin[] {
  const projectPluginsDir = path.join(workspaceRoot, ".dancoder", "plugins");
  const trusted = isWorkspaceTrusted(workspaceRoot);
  const roots: Array<{ dir: string; scope: "user" | "project" }> = [
    { dir: path.join(os.homedir(), ".dancoder", "plugins"), scope: "user" },
  ];
  if (trusted) {
    roots.push({ dir: projectPluginsDir, scope: "project" });
  } else if (fs.existsSync(projectPluginsDir)) {
    const msg = "当前工作区尚未受信任，已跳过加载项目级插件 (.dancoder/plugins/)。";
    if (eventBus) eventBus.emit({ type: "system_notice", level: "warn", message: msg });
    else console.warn(`[PluginLoader] ${msg}`);
  }

  const byName = new Map<string, DiscoveredPlugin>();

  for (const { dir, scope } of roots) {
    if (!fs.existsSync(dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      continue;
    }

    for (const ent of entries) {
      if (ent.isFile() && (ent.name.endsWith(".mjs") || ent.name.endsWith(".js"))) {
        const name = ent.name.replace(/\.(mjs|js)$/, "");
        byName.set(name, {
          name,
          filePath: path.join(dir, ent.name),
          scope,
          manifest: { name },
        });
      } else if (ent.isDirectory()) {
        const pkgDir = path.join(dir, ent.name);
        const manifestPath = path.join(pkgDir, "plugin.json");
        let manifest: PluginManifest = { name: ent.name };
        if (fs.existsSync(manifestPath)) {
          try {
            manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as PluginManifest;
          } catch {
            // ignore invalid manifest JSON
          }
        }
        const mainFile = manifest.main ?? "index.mjs";
        const resolvedPkg = path.resolve(pkgDir);
        const entryPath = path.resolve(pkgDir, mainFile);
        const isInsidePkg =
          process.platform === "win32"
            ? entryPath.toLowerCase().startsWith(resolvedPkg.toLowerCase() + path.sep)
            : entryPath.startsWith(resolvedPkg + path.sep);
        if (isInsidePkg && fs.existsSync(entryPath)) {
          const name = manifest.name || ent.name;
          byName.set(name, { name, filePath: entryPath, scope, manifest });
        }
      }
    }
  }

  return [...byName.values()];
}

export function scaffoldPluginDirectory(
  workspaceRoot: string,
  name: string,
  description = "Custom DanCoder plugin",
): string {
  const safeName = name.replace(/[^a-zA-Z0-9_-]/g, "").toLowerCase();
  if (!safeName) return "Invalid plugin name. Use letters, digits, '-' or '_'.";
  const pluginDir = path.join(workspaceRoot, ".dancoder", "plugins", safeName);
  fs.mkdirSync(pluginDir, { recursive: true });

  const manifest: PluginManifest = {
    name: safeName,
    version: "0.1.0",
    description,
    main: "index.mjs",
    inject: [],
    config: {},
  };
  fs.writeFileSync(
    path.join(pluginDir, "plugin.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    "utf8",
  );

  const template = `/**
 * DanCoder Mini-Cordis Plugin: ${safeName}
 * Every registration on ctx is automatically unwound on /plugins reload or disable.
 *
 * Available host services via ctx.getService(name):
 *   - "eventBus"  : AgentEventBus
 *   - "sandbox"   : SandboxBackend
 *   - "lsp"       : PersistentLspManager
 *   - "repoMap"   : RepoMapEngine
 *   - "config"    : DanCoderConfig
 */
export function apply(ctx) {
  ctx.registerTool({
    name: "${safeName.replace(/-/g, "_")}_tool",
    description: ${JSON.stringify(description)},
    readOnly: true,
    parameters: {
      type: "object",
      properties: {
        input: { type: "string", description: "Optional input text" },
      },
    },
    async execute(args) {
      return \`[${safeName}] executed with: \${args.input ?? "(empty)"}\`;
    },
  });

  ctx.registerCommand("${safeName}", ${JSON.stringify(description)}, (arg) => {
    return \`[${safeName}] command invoked: \${arg || "ok"}\`;
  });
}
`;
  const entryPath = path.join(pluginDir, "index.mjs");
  fs.writeFileSync(entryPath, template, "utf8");
  return `Scaffolded plugin "${safeName}" at ${path.relative(workspaceRoot, pluginDir).replace(/\\/g, "/")}.\nRun manage_plugins({ action: "reload", name: "${safeName}" }) or /plugins reload ${safeName} to activate it immediately.`;
}

export interface ManagePluginsHost {
  getStatusSummary(): string;
  reloadPlugin(name?: string): Promise<string>;
  disablePlugin(name: string): string;
  enablePlugin(name: string): Promise<string>;
  scaffoldPlugin(name: string, description?: string): string;
}

export function buildManagePluginsTool(host: ManagePluginsHost): ToolDefinition<any> {
  const schema = z.object({
    action: z.enum(["list", "reload", "enable", "disable", "scaffold"]),
    name: z.string().optional(),
    description: z.string().optional(),
  });
  return {
    name: "manage_plugins",
    description:
      "Manage DanCoder Mini-Cordis plugins at runtime: list loaded plugins, scaffold a new plugin template, hot-reload after edits, or cleanly enable/disable plugins without restarting.",
    readOnly: false,
    riskLevel: "moderate",
    schema,
    jsonSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "reload", "enable", "disable", "scaffold"],
          description: "Plugin lifecycle action",
        },
        name: { type: "string", description: "Target plugin name (required for enable/disable/scaffold; optional for reload)" },
        description: { type: "string", description: "Plugin description when scaffolding" },
      },
      required: ["action"],
    },
    execute: async (rawArgs) => {
      const args = rawArgs as z.infer<typeof schema>;
      if (args.action === "list") return { output: host.getStatusSummary() };
      if (args.action === "reload") return { output: await host.reloadPlugin(args.name) };
      if (args.action === "disable") {
        return { output: host.disablePlugin(args.name ?? ""), isError: !args.name };
      }
      if (args.action === "enable") {
        return { output: await host.enablePlugin(args.name ?? ""), isError: !args.name };
      }
      if (args.action === "scaffold") {
        if (!args.name) return { output: "name is required for scaffold.", isError: true };
        return { output: host.scaffoldPlugin(args.name, args.description) };
      }
      return { output: "Unknown action.", isError: true };
    },
  };
}

export function formatPluginStatusSummary(list: readonly LoadedPluginInfo[]): string {
  if (list.length === 0) {
    return "No plugins loaded. Use `/plugins scaffold <name>` or drop a .mjs / <name>/index.mjs into .dancoder/plugins/ or ~/.dancoder/plugins/.";
  }
  return list
    .map((p) => {
      if (!p.enabled) return `  [disabled] ${p.name} [${p.scope}]`;
      if (p.error) return `  [error]    ${p.name} [${p.scope}]: ${p.error}`;
      const ver = p.version ? `@${p.version}` : "";
      const svc = p.providedServices.length > 0 ? `, provides: ${p.providedServices.join(",")}` : "";
      return `  [loaded]   ${p.name}${ver} [${p.scope}] (${p.toolCount} tools, ${p.commandCount} commands${svc})`;
    })
    .join("\n");
}
