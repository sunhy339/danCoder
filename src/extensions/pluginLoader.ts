import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import type { HookEngine } from "../tools/hookEngine.js";
import {
  buildManagePluginsTool,
  discoverPluginEntries,
  formatPluginStatusSummary,
  scaffoldPluginDirectory,
  type DiscoveredPlugin,
  type LoadedPluginInfo,
  type PluginAPI,
  type PluginCommandSpec,
  type PluginHostOptions,
  type PluginManifest,
  type PluginToolSpec,
} from "./pluginScaffoldAndDiscovery.js";

export type {
  LoadedPluginInfo,
  PluginAPI,
  PluginCommandSpec,
  PluginHostOptions,
  PluginManifest,
  PluginToolSpec,
};

interface ActivePluginScope {
  info: LoadedPluginInfo;
  disposers: Array<() => void>;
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
    return discoverPluginEntries(this.workspaceRoot, this.eventBus);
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
        name: disc.name,
        version: disc.manifest.version,
        description: disc.manifest.description,
        filePath: disc.filePath,
        scope: disc.scope,
        enabled: false,
        toolNames: [],
        commandNames: [],
        providedServices: [],
        injectedServices,
        toolCount: 0,
        commandCount: 0,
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
    return scaffoldPluginDirectory(this.workspaceRoot, name, description);
  }

  createManageTool(): ToolDefinition<any> {
    return buildManagePluginsTool(this);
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
    return formatPluginStatusSummary([...this.scopes.values()].map((s) => s.info));
  }
}
