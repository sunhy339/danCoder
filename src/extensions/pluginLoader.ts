import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { AgentEvent, RiskLevel, ToolDefinition } from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import { isWorkspaceTrusted } from "../core/workspaceTrust.js";
import type { HookEngine, PostToolMiddleware, PreToolMiddleware, StopMiddleware } from "../tools/hookEngine.js";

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

interface DiscoveredPlugin {
  name: string;
  filePath: string;
  scope: "project" | "user";
  manifest: PluginManifest;
}

interface ActivePluginScope {
  info: LoadedPluginInfo;
  disposers: Array<() => void>;
}

export interface PluginHostOptions {
  eventBus?: AgentEventBus;
  disabledPlugins?: string[];
  pluginConfigs?: Record<string, Record<string, unknown>>;
  onToolRegistered?: (tool: ToolDefinition<any>) => void;
  onToolUnregistered?: (toolName: string) => void;
}

/**
 * Node: plugin_loader (Mini-Cordis v2 Microkernel)
 * - Supports both flat `.mjs`/`.js` files AND directory packages (`<name>/index.mjs` + `plugin.json`)
 * - Reversible PluginScope: unloading/hot-reloading unwinds tools, commands, hooks, event listeners & IoC services
 * - IoC Service Bus (`provide` / `getService` / `inject` topological ordering)
 * - Cache-busting ESM hot-reload (`?t=...`) + Creator Mode `manage_plugins` tool
 */
export class PluginLoader {
  private readonly hostServices = new Map<string, unknown>();
  private readonly pluginServices = new Map<string, { owner: string; impl: unknown }>();
  private readonly scopes = new Map<string, ActivePluginScope>();
  private readonly toolsByName = new Map<string, ToolDefinition<any>>();
  private readonly commands = new Map<string, PluginCommandSpec>();
  private readonly disabledSet: Set<string>;
  private readonly pluginConfigs: Record<string, Record<string, unknown>>;
  private readonly eventBus?: AgentEventBus;
  private onToolRegistered?: (tool: ToolDefinition<any>) => void;
  private onToolUnregistered?: (toolName: string) => void;
  private reloadEpoch = 0;

  constructor(
    private readonly workspaceRoot: string,
    private readonly hookEngine: HookEngine,
    options: PluginHostOptions = {},
  ) {
    this.eventBus = options.eventBus;
    this.disabledSet = new Set((options.disabledPlugins ?? []).map((n) => n.toLowerCase()));
    this.pluginConfigs = options.pluginConfigs ?? {};
    this.onToolRegistered = options.onToolRegistered;
    this.onToolUnregistered = options.onToolUnregistered;
  }

  /**
   * Registers a host core service (e.g. sandbox, lsp, repoMap, eventBus, config)
   * consumable by plugins via `ctx.getService(name)`.
   */
  registerService<T>(name: string, impl: T): void {
    this.hostServices.set(name, impl);
  }

  setToolSyncHandlers(
    onRegister: (tool: ToolDefinition<any>) => void,
    onUnregister: (toolName: string) => void,
  ): void {
    this.onToolRegistered = onRegister;
    this.onToolUnregistered = onUnregister;
  }

  getService<T = unknown>(name: string): T | undefined {
    if (this.pluginServices.has(name)) {
      return this.pluginServices.get(name)!.impl as T;
    }
    return this.hostServices.get(name) as T | undefined;
  }

  private discoverPlugins(): DiscoveredPlugin[] {
    const projectPluginsDir = path.join(this.workspaceRoot, ".dancoder", "plugins");
    const trusted = isWorkspaceTrusted(this.workspaceRoot);
    const roots: Array<{ dir: string; scope: "user" | "project" }> = [
      { dir: path.join(os.homedir(), ".dancoder", "plugins"), scope: "user" },
    ];
    if (trusted) {
      roots.push({ dir: projectPluginsDir, scope: "project" });
    } else if (fs.existsSync(projectPluginsDir)) {
      const msg = "当前工作区尚未受信任，已跳过加载项目级插件 (.dancoder/plugins/)。";
      if (this.eventBus) this.eventBus.emit({ type: "system_notice", level: "warn", message: msg });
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

  /**
   * Unloads a single plugin and runs all its reversible disposers in LIFO order.
   */
  unloadPlugin(name: string): boolean {
    const scope = this.scopes.get(name);
    if (!scope) return false;
    for (let i = scope.disposers.length - 1; i >= 0; i--) {
      try {
        scope.disposers[i]();
      } catch {
        // Isolate cleanup errors
      }
    }
    this.scopes.delete(name);
    return true;
  }

  disposeAll(): void {
    const names = [...this.scopes.keys()].reverse();
    for (const name of names) {
      this.unloadPlugin(name);
    }
  }

  private async mountSingle(disc: DiscoveredPlugin, bustCache: boolean): Promise<LoadedPluginInfo> {
    this.unloadPlugin(disc.name);

    const disposers: Array<() => void> = [];
    const toolNames: string[] = [];
    const commandNames: string[] = [];
    const providedServices: string[] = [];
    const injectedServices: string[] = [...(disc.manifest.inject ?? [])];

    const mergedConfig: Record<string, unknown> = {
      ...(disc.manifest.config ?? {}),
      ...(this.pluginConfigs[disc.name] ?? {}),
    };

      if (this.disabledSet.has(disc.name.toLowerCase())) {
      const disabledInfo: LoadedPluginInfo = {
        name: disc.name, version: disc.manifest.version, description: disc.manifest.description,
        filePath: disc.filePath, scope: disc.scope, enabled: false,
        toolNames: [], commandNames: [], providedServices: [], injectedServices, toolCount: 0, commandCount: 0,
      };
      this.scopes.set(disc.name, { info: disabledInfo, disposers: [] });
      return disabledInfo;
    }

    const track = (fn: () => void): (() => void) => {
      let called = false;
      const wrapped = () => {
        if (called) return;
        called = true;
        fn();
      };
      disposers.push(wrapped);
      return wrapped;
    };

    const api: PluginAPI = {
      pluginName: disc.name,
      workspaceRoot: this.workspaceRoot,
      config: mergedConfig,
      registerTool: (spec) => {
        const def: ToolDefinition<any> = {
          name: spec.name,
          description: `[plugin:${disc.name}] ${spec.description}`,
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
        };
        this.toolsByName.set(def.name, def);
        toolNames.push(def.name);
        this.onToolRegistered?.(def);
        return track(() => {
          this.toolsByName.delete(def.name);
          this.onToolUnregistered?.(def.name);
        });
      },
      registerCommand: (name, description, handler) => {
        const clean = name.replace(/^\//, "").toLowerCase();
        this.commands.set(clean, { name: clean, description, pluginName: disc.name, handler });
        commandNames.push(clean);
        return track(() => {
          const cur = this.commands.get(clean);
          if (cur && cur.pluginName === disc.name) {
            this.commands.delete(clean);
          }
        });
      },
      onPreTool: (fn) => track(this.hookEngine.registerPreTool(fn)),
      onPostTool: (fn) => track(this.hookEngine.registerPostTool(fn)),
      onStop: (fn) => track(this.hookEngine.registerStop(fn)),
      onEvent: (listener) => {
        if (!this.eventBus) return () => {};
        return track(this.eventBus.subscribe(listener));
      },
      provide: (serviceName, impl) => {
        this.pluginServices.set(serviceName, { owner: disc.name, impl });
        providedServices.push(serviceName);
        return track(() => {
          const cur = this.pluginServices.get(serviceName);
          if (cur && cur.owner === disc.name) {
            this.pluginServices.delete(serviceName);
          }
        });
      },
      getService: <T = unknown>(serviceName: string) => this.getService<T>(serviceName),
      onDispose: (fn) => {
        track(fn);
      },
    };

    try {
      const baseUrl = pathToFileURL(disc.filePath).href;
      let importUrl = baseUrl;
      if (bustCache) {
        const src = fs.readFileSync(disc.filePath, "utf8");
        const hasRelativeOrMetaUrl =
          /(?:from|import)\s*(?:\(\s*)?["']\.\.?\//.test(src) || /\bimport\.meta\.url\b/.test(src);
        if (!hasRelativeOrMetaUrl) {
          importUrl = `data:text/javascript;base64,${Buffer.from(src, "utf8").toString("base64")}`;
        } else {
          importUrl = `${baseUrl}?t=${Date.now()}_${++this.reloadEpoch}`;
        }
      }
      const mod = (await import(importUrl)) as {
        apply?: (ctx: PluginAPI) => Promise<void> | void;
        setup?: (ctx: PluginAPI) => Promise<void> | void;
        default?:
          | ((ctx: PluginAPI) => Promise<void> | void)
          | { apply?: (ctx: PluginAPI) => Promise<void> | void; inject?: string[] };
        inject?: string[];
      };

      const modInject = Array.isArray(mod.inject)
        ? mod.inject
        : typeof mod.default === "object" && mod.default && Array.isArray(mod.default.inject)
          ? mod.default.inject
          : [];
      for (const dep of modInject) {
        if (!injectedServices.includes(dep)) injectedServices.push(dep);
      }

      // Check required injected services
      const missingDeps = injectedServices.filter((dep) => this.getService(dep) === undefined);
      if (missingDeps.length > 0) {
        throw new Error(`Missing required service(s): ${missingDeps.join(", ")}`);
      }

      const entryFn =
        mod.apply ??
        mod.setup ??
        (typeof mod.default === "function" ? mod.default : mod.default?.apply);
      if (typeof entryFn !== "function") {
        throw new Error("Plugin must export `apply(ctx)`, `setup(api)`, or default function.");
      }

      await entryFn(api);

      const info: LoadedPluginInfo = {
        name: disc.name,
        version: disc.manifest.version,
        description: disc.manifest.description,
        filePath: disc.filePath,
        scope: disc.scope,
        enabled: true,
        toolNames,
        commandNames,
        providedServices,
        injectedServices,
        toolCount: toolNames.length,
        commandCount: commandNames.length,
      };
      this.scopes.set(disc.name, { info, disposers });
      return info;
    } catch (err) {
      // Roll back partial side effects on failed mount
      for (let i = disposers.length - 1; i >= 0; i--) {
        try {
          disposers[i]();
        } catch {
          // ignore
        }
      }
      const errInfo: LoadedPluginInfo = {
        name: disc.name,
        version: disc.manifest.version,
        description: disc.manifest.description,
        filePath: disc.filePath,
        scope: disc.scope,
        enabled: true,
        toolNames: [],
        commandNames: [],
        providedServices: [],
        injectedServices,
        toolCount: 0,
        commandCount: 0,
        error: (err as Error).message,
      };
      this.scopes.set(disc.name, { info: errInfo, disposers: [] });
      return errInfo;
    }
  }

  /**
   * Loads (or hot-reloads) all discovered plugins with 2-pass dependency resolution
   * so plugins providing services mount before plugins declaring `inject` on them.
   */
  async loadAll(bustCache = false): Promise<LoadedPluginInfo[]> {
    this.disposeAll();
    const discovered = this.discoverPlugins();

    // Pass 1: mount plugins with no declared manifest `inject` (or all deps already satisfied)
    const deferred: DiscoveredPlugin[] = [];
    for (const d of discovered) {
      const deps = d.manifest.inject ?? [];
      const ready = deps.every((dep) => this.getService(dep) !== undefined);
      if (ready) {
        await this.mountSingle(d, bustCache);
      } else {
        deferred.push(d);
      }
    }

    // Pass 2+: mount remaining plugins whose service dependencies were provided in earlier passes
    let remaining = deferred;
    for (let round = 0; round < 3 && remaining.length > 0; round++) {
      const next: DiscoveredPlugin[] = [];
      let progress = false;
      for (const d of remaining) {
        const deps = d.manifest.inject ?? [];
        if (deps.every((dep) => this.getService(dep) !== undefined)) {
          await this.mountSingle(d, bustCache);
          progress = true;
        } else {
          next.push(d);
        }
      }
      remaining = next;
      if (!progress) break;
    }

    // Mount any still-unsatisfied plugins so their missing-dependency error is surfaced clearly
    for (const d of remaining) {
      await this.mountSingle(d, bustCache);
    }

    return [...this.scopes.values()].map((s) => s.info);
  }

  async reloadPlugin(name?: string): Promise<string> {
    if (!name) {
      const all = await this.loadAll(true);
      const ok = all.filter((p) => p.enabled && !p.error).length;
      return `Hot-reloaded ${ok}/${all.length} plugin(s).\n${this.getStatusSummary()}`;
    }
    const discovered = this.discoverPlugins().find((d) => d.name.toLowerCase() === name.toLowerCase());
    if (!discovered) {
      return `Plugin "${name}" not found in .dancoder/plugins/ or ~/.dancoder/plugins/.`;
    }
    const info = await this.mountSingle(discovered, true);
    if (info.error) return `Failed to reload plugin "${info.name}": ${info.error}`;
    if (!info.enabled) return `Plugin "${info.name}" is disabled. Run /plugins enable ${info.name}.`;
    return `Hot-reloaded plugin "${info.name}" (${info.toolCount} tools, ${info.commandCount} commands).`;
  }

  disablePlugin(name: string): string {
    const clean = name.trim();
    if (!clean) return "Usage: /plugins disable <name>";
    const lower = clean.toLowerCase();
    this.disabledSet.add(lower);
    const matchedKey = [...this.scopes.keys()].find((k) => k.toLowerCase() === lower);
    const scope = matchedKey ? this.scopes.get(matchedKey) : undefined;
    if (matchedKey && scope) {
      this.unloadPlugin(matchedKey);
      this.scopes.set(matchedKey, {
        info: {
          ...scope.info,
          enabled: false,
          toolNames: [],
          commandNames: [],
          providedServices: [],
          toolCount: 0,
          commandCount: 0,
          error: undefined,
        },
        disposers: [],
      });
    }
    return `Disabled plugin "${matchedKey ?? clean}" and cleanly unwound all its tools, hooks & listeners.`;
  }

  async enablePlugin(name: string): Promise<string> {
    const clean = name.trim();
    if (!clean) return "Usage: /plugins enable <name>";
    this.disabledSet.delete(clean.toLowerCase());
    return this.reloadPlugin(clean);
  }

  scaffoldPlugin(name: string, description = "Custom DanCoder plugin"): string {
    const safeName = name.replace(/[^a-zA-Z0-9_-]/g, "").toLowerCase();
    if (!safeName) return "Invalid plugin name. Use letters, digits, '-' or '_'.";
    const pluginDir = path.join(this.workspaceRoot, ".dancoder", "plugins", safeName);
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
    return `Scaffolded plugin "${safeName}" at ${path.relative(this.workspaceRoot, pluginDir).replace(/\\/g, "/")}.\nRun manage_plugins({ action: "reload", name: "${safeName}" }) or /plugins reload ${safeName} to activate it immediately.`;
  }

  /**
   * Creator Mode tool allowing the Agent to scaffold, hot-reload, enable, disable & inspect plugins in-session.
   */
  createManageTool(): ToolDefinition<any> {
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
        if (args.action === "list") return { output: this.getStatusSummary() };
        if (args.action === "reload") return { output: await this.reloadPlugin(args.name) };
        if (args.action === "disable") {
          return { output: this.disablePlugin(args.name ?? ""), isError: !args.name };
        }
        if (args.action === "enable") {
          return { output: await this.enablePlugin(args.name ?? ""), isError: !args.name };
        }
        if (args.action === "scaffold") {
          if (!args.name) return { output: "name is required for scaffold.", isError: true };
          return { output: this.scaffoldPlugin(args.name, args.description) };
        }
        return { output: "Unknown action.", isError: true };
      },
    };
  }

  getLoadedPlugins(): LoadedPluginInfo[] {
    return [...this.scopes.values()].map((s) => s.info);
  }

  getTools(): ToolDefinition<any>[] {
    return [...this.toolsByName.values()];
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
    const list = [...this.scopes.values()].map((s) => s.info);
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
}
