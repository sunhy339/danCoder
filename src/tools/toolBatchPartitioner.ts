import type { PermissionMode, ToolCall, ToolDefinition } from "../contracts/types.js";
import { CODE_MODE_DISALLOWED_TOOLS, CODE_MODE_TOOL_NAME, type CodeModeToolInfo } from "./codeModeTool.js";
import { CALL_DEFERRED_TOOL_NAME, resolveEffectiveSchedulingCall } from "./deferredToolBridge.js";
import { normalizeToolArguments, tryRepairMalformedJson } from "../core/toolCallAdapter.js";
import { normalizeCanonicalEditPath } from "./toolScheduling.js";

export const SEQUENTIAL_SAFE_TOOLS = new Set([
  "ask_user_question",
  "enter_plan_mode",
  "exit_plan_mode",
  "update_plan",
  "task_create",
  "task_update",
]);

/**
 * Tools physically exposed when Agent Team / Coordinator mode is active.
 */
export const COORDINATOR_MODE_ALLOWED_TOOLS = new Set([
  "delegate_subagent",
  "check_subagent",
  "send_subagent_message",
  "stop_subagent",
  "manage_subagent_worktree",
  "delegate_acp_agent",
  "run_acp_pipeline",
  "update_plan",
  "task_create",
  "task_update",
  "task_list",
  "enter_plan_mode",
  "exit_plan_mode",
  "ask_user_question",
  "read_file",
  "glob",
  "grep",
  "codebase_search",
  "tool_search",
  CALL_DEFERRED_TOOL_NAME,
  CODE_MODE_TOOL_NAME,
  "verify_changes",
  "web_smoke_check",
  "web_browser_open",
  "web_browser_snapshot",
  "web_browser_act",
  "web_browser_close",
  "load_skill",
  "adversarial_review",
  "list_sessions",
  "read_session",
  "memory_read",
  "memory_write",
]);

export interface ToolCallPartition {
  kind: "read" | "edit" | "serial";
  mode: "parallel" | "serial";
  calls: ToolCall[];
}

/**
 * Order-preserving batch partitioner grouping consecutive parallel-safe reads
 * and disjoint edits while preserving read-after-write causality.
 */
export function partitionToolCallBatch(
  calls: ToolCall[],
  registry: ReadonlyMap<string, Pick<ToolDefinition<any>, "readOnly">>,
  permissionMode: PermissionMode,
  workspaceRoot?: string,
): ToolCallPartition[] {
  const canParallelEdit = permissionMode === "bypass" || permissionMode === "auto-edit";
  const partitions: ToolCallPartition[] = [];
  let editClaimedPaths = new Set<string>();

  for (const call of calls) {
    const { effectiveCall, canonicalName } = resolveEffectiveSchedulingCall(call, registry);
    const def = registry.get(effectiveCall.name) ?? registry.get(canonicalName);
    const effectiveName = def ? (registry.has(effectiveCall.name) ? effectiveCall.name : canonicalName) : effectiveCall.name;
    const isParallelRead = Boolean(def?.readOnly && !SEQUENTIAL_SAFE_TOOLS.has(effectiveName));
    if (isParallelRead) {
      const prev = partitions[partitions.length - 1];
      if (prev && prev.kind === "read") prev.calls.push(call);
      else partitions.push({ kind: "read", mode: "parallel", calls: [call] });
      editClaimedPaths = new Set<string>();
      continue;
    }

    const isFileEdit = effectiveName === "edit_file" || effectiveName === "write_file";
    const rawArgsObj =
      isFileEdit && effectiveCall.arguments && typeof effectiveCall.arguments === "object"
        ? (effectiveCall.arguments as Record<string, unknown>)
        : null;
    const rawPath = rawArgsObj
      ? String(rawArgsObj.path ?? rawArgsObj.file_path ?? rawArgsObj.filepath ?? rawArgsObj.filePath ?? "")
      : "";
    const canonicalPath = rawPath ? normalizeCanonicalEditPath(rawPath, workspaceRoot) : "";

    if (canParallelEdit && isFileEdit && canonicalPath) {
      const prev = partitions[partitions.length - 1];
      if (prev && prev.kind === "edit" && !editClaimedPaths.has(canonicalPath)) {
        prev.calls.push(call);
        editClaimedPaths.add(canonicalPath);
      } else {
        partitions.push({ kind: "edit", mode: "parallel", calls: [call] });
        editClaimedPaths = new Set<string>([canonicalPath]);
      }
      continue;
    }

    partitions.push({ kind: "serial", mode: "serial", calls: [call] });
    editClaimedPaths = new Set<string>();
  }

  return partitions;
}

export function prepareToolCallArguments(
  canonicalToolName: string,
  call: ToolCall,
): { ok: true; args: Record<string, unknown> } | { ok: false; parseError: string } {
  let rawObj: Record<string, unknown> = call.arguments ?? {};
  if (typeof rawObj.__parseError === "string") {
    const repaired = typeof call.rawArguments === "string" ? tryRepairMalformedJson(call.rawArguments) : null;
    if (!repaired) return { ok: false, parseError: rawObj.__parseError };
    rawObj = repaired;
  }
  return { ok: true, args: normalizeToolArguments(canonicalToolName, rawObj) };
}

export function listReadOnlyCodeModeTools(
  registry: ReadonlyMap<string, ToolDefinition<any>>,
  query?: string,
): CodeModeToolInfo[] {
  const tokens = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const items: Array<{ info: CodeModeToolInfo; score: number }> = [];

  for (const tool of registry.values()) {
    if (!tool.readOnly || CODE_MODE_DISALLOWED_TOOLS.has(tool.name)) continue;
    const requiredRaw = tool.jsonSchema?.required;
    const requiredArgs = Array.isArray(requiredRaw) ? requiredRaw.filter((x): x is string => typeof x === "string") : [];
    const info: CodeModeToolInfo = {
      name: tool.name,
      description: tool.description,
      deferred: Boolean(tool.deferred),
      requiredArgs,
    };
    if (tokens.length === 0 || query?.trim() === "*") {
      items.push({ info, score: 1 });
      continue;
    }
    const hay = `${tool.name} ${tool.description}`.toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (tool.name.toLowerCase().includes(tok)) score += 3;
      else if (hay.includes(tok)) score += 1;
    }
    if (score > 0) items.push({ info, score });
  }

  items.sort((a, b) => b.score - a.score || a.info.name.localeCompare(b.info.name));
  return items.map((x) => x.info);
}
