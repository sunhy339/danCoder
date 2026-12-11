import type { NodeExecutorRegistry } from "../executorRegistry.js";
import type { AcpHarnessHooks } from "../types.js";
import { registerControlExecutors } from "./controlExecutors.js";
import { registerIoExecutors } from "./ioExecutors.js";

export interface BuiltinExecutorHost {
  workspaceRoot: string;
  resolveNodeCwd: (rawCwd?: string) => string;
  hooks?: AcpHarnessHooks;
}

export function registerBuiltinExecutors(registry: NodeExecutorRegistry, host: BuiltinExecutorHost): void {
  registerControlExecutors(registry, { workspaceRoot: host.workspaceRoot });
  registerIoExecutors(registry, { resolveNodeCwd: host.resolveNodeCwd, hooks: host.hooks });
}
