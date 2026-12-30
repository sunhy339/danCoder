import type { z } from "zod";

/**
 * Deterministic multi-model tool-call adapter.
 *
 * Different LLM families (Claude, GPT, Gemini, DeepSeek, Qwen, Llama/Ollama) often drift on
 * tool names (e.g. `Read` / `file_read`, `Edit` / `str_replace`, `Bash` / `shell`, `Agent` /
 * `spawn_subagent`), parameter names (e.g. `file_path` vs `path`, `old_string` vs `old_str`,
 * `cmd` vs `command`), or wrap JSON arguments in Markdown code fences / trailing commas.
 *
 * Normalizing these deterministically in runtime code removes fragile prompt dependence and
 * prevents avoidable schema-validation retry loops.
 */

const CANONICAL_TOOL_NAME_MAP: Readonly<Record<string, string>> = {
  // read_file
  read: "read_file",
  file_read: "read_file",
  readfile: "read_file",
  view_file: "read_file",
  cat: "read_file",
  open_file: "read_file",

  // edit_file
  edit: "edit_file",
  file_edit: "edit_file",
  editfile: "edit_file",
  str_replace: "edit_file",
  str_replace_editor: "edit_file",
  replace_in_file: "edit_file",
  patch_file: "edit_file",
  multiedit: "edit_file",

  // write_file
  write: "write_file",
  file_write: "write_file",
  writefile: "write_file",
  create_file: "write_file",
  save_file: "write_file",

  // run_shell
  bash: "run_shell",
  shell: "run_shell",
  execute_command: "run_shell",
  run_command: "run_shell",
  exec: "run_shell",
  terminal: "run_shell",
  cmd: "run_shell",

  // glob
  find_files: "glob",
  find_by_name: "glob",
  list_files: "glob",
  file_search: "glob",

  // grep
  ripgrep: "grep",
  rg: "grep",
  search_files: "grep",
  grep_search: "grep",
  code_search: "grep",
  search_content: "grep",

  // delegate_subagent
  agent: "delegate_subagent",
  spawn_subagent: "delegate_subagent",
  subagent: "delegate_subagent",
  task: "delegate_subagent",

  // web tools
  webfetch: "web_fetch",
  fetch_url: "web_fetch",
  http_get: "web_fetch",
  websearch: "web_search",
  search_web: "web_search",

  // plan tools
  enterplanmode: "enter_plan_mode",
  exitplanmode: "exit_plan_mode",
  todowrite: "update_plan",
  todo_write: "update_plan",
};

/**
 * Resolves a model-emitted tool name to its canonical DanCoder tool name if a known alias matches.
 * Returns the original name when no alias rule applies.
 */
export function resolveCanonicalToolName(rawName: string): string {
  const trimmed = rawName.trim();
  if (!trimmed) return rawName;
  const key = trimmed.toLowerCase().replace(/[\s-]+/g, "_");
  return CANONICAL_TOOL_NAME_MAP[key] ?? trimmed;
}

/**
 * Attempts to recover a plain JSON object from malformed LLM tool arguments
 * (e.g. wrapped in ```json ... ``` fences or containing trailing commas).
 * Returns null if the input cannot be safely parsed into a non-array JSON object.
 */
export function tryRepairMalformedJson(raw: string): Record<string, unknown> | null {
  if (!raw || typeof raw !== "string") return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;

  // Strip Markdown code fences if present
  const fenceMatch = /^```(?:json|JSON)?\s*\r?\n?([\s\S]*?)\r?\n?```$/m.exec(cleaned);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  }

  // Extract outermost JSON object if surrounded by stray prose
  if (!cleaned.startsWith("{")) {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      cleaned = cleaned.slice(firstBrace, lastBrace + 1);
    }
  }

  // Remove trailing commas before closing } or ]
  const withoutTrailingCommas = cleaned.replace(/,\s*([}\]])/g, "$1");

  for (const candidate of [cleaned, withoutTrailingCommas]) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // try next candidate
    }
  }

  return null;
}

function aliasKey(
  obj: Record<string, unknown>,
  targetKey: string,
  aliases: readonly string[],
): void {
  if (obj[targetKey] !== undefined) return;
  for (const alias of aliases) {
    if (obj[alias] !== undefined) {
      obj[targetKey] = obj[alias];
      delete obj[alias];
      return;
    }
  }
}

function toPositiveInt(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v) && v >= 1) {
    return Math.floor(v);
  }
  if (typeof v === "string" && /^\d+$/.test(v.trim())) {
    const n = Number.parseInt(v.trim(), 10);
    if (n >= 1) return n;
  }
  return undefined;
}

export interface ReadFileRange {
  startLine: number;
  endLine?: number;
  limit?: number;
  warning?: string;
  error?: string;
}

/**
 * Normalizes `read_file` line range arguments cleanly:
 * - `start_line`: 1-based inclusive start line (default 1)
 * - `end_line`: 1-based absolute inclusive end line (>= start_line; takes precedence if both provided)
 * - `limit`: positive number of lines to read from `start_line` (`end_line = start_line + limit - 1`)
 */
export function normalizeReadFileRange(args: Record<string, unknown>): ReadFileRange {
  const rawStart = args.start_line;
  const rawEnd = args.end_line;
  const rawLimit = args.limit;
  const startLine = toPositiveInt(rawStart) ?? 1;

  if (rawLimit !== undefined) {
    const numLim = typeof rawLimit === "number" ? rawLimit : Number(rawLimit);
    if (!Number.isInteger(numLim) || numLim <= 0) {
      return { startLine, error: `Invalid limit (${String(rawLimit)}): must be a positive integer.` };
    }
  }

  const parsedEnd = toPositiveInt(rawEnd);
  const parsedLimit = toPositiveInt(rawLimit);

  if (parsedEnd !== undefined && parsedEnd < startLine) {
    return {
      startLine,
      endLine: parsedEnd,
      error: `Invalid line range: end_line (${parsedEnd}) is less than start_line (${startLine}). Use absolute 1-based end_line >= start_line, or pass limit for a line count.`,
    };
  }

  if (parsedEnd !== undefined && parsedLimit !== undefined) {
    return {
      startLine,
      endLine: parsedEnd,
      limit: parsedLimit,
      warning: "Both end_line and limit were provided; end_line is absolute and takes precedence.",
    };
  }

  if (parsedEnd !== undefined) {
    return { startLine, endLine: parsedEnd };
  }

  if (parsedLimit !== undefined) {
    return { startLine, endLine: startLine + parsedLimit - 1, limit: parsedLimit };
  }

  return { startLine };
}

/**
 * Normalizes common cross-model parameter aliases for built-in DanCoder tools.
 * Never overwrites an already-present canonical key and returns a shallow copy.
 */
export function normalizeToolArguments(
  canonicalToolName: string,
  rawArgs: Record<string, unknown>,
): Record<string, unknown> {
  if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
    return rawArgs;
  }
  const args: Record<string, unknown> = { ...rawArgs };

  switch (canonicalToolName) {
    case "read_file": {
      aliasKey(args, "path", ["file_path", "filepath", "filePath", "filename", "file", "target_file"]);
      aliasKey(args, "start_line", ["startLine", "from_line", "line_start"]);
      aliasKey(args, "end_line", ["endLine", "to_line", "line_end"]);
      // Normalize 0/negative line hints emitted by some models (e.g. start_line: 0, end_line: 0 -> full file)
      if (typeof args.start_line === "number" && args.start_line <= 0) {
        if (typeof args.end_line === "number" && args.end_line <= 0) {
          delete args.start_line;
          delete args.end_line;
        } else {
          args.start_line = 1;
        }
      } else if (typeof args.end_line === "number" && args.end_line <= 0) {
        delete args.end_line;
      }
      // OpenAI Responses API structured tool calls often emit 0 for omitted optional integer params (e.g. limit: 0)
      if (typeof args.limit === "number" && args.limit <= 0) {
        delete args.limit;
      }
      // Claude/OpenAI offset+limit style -> 1-based start_line / end_line
      if (args.start_line === undefined && args.offset !== undefined) {
        const off = toPositiveInt(args.offset);
        if (off !== undefined) {
          args.start_line = off;
          delete args.offset;
        }
      }
      if (args.end_line === undefined && args.limit !== undefined) {
        const lim = toPositiveInt(args.limit);
        if (lim !== undefined) {
          const start = toPositiveInt(args.start_line) ?? 1;
          args.end_line = start + lim - 1;
          delete args.limit;
        }
      } else if (args.end_line !== undefined && args.limit !== undefined) {
        // Keep both only if limit is invalid so schema validation surfaces the error; otherwise end_line takes precedence
        if (toPositiveInt(args.limit) !== undefined) {
          delete args.limit;
        }
      }
      break;
    }

    case "edit_file": {
      aliasKey(args, "path", ["file_path", "filepath", "filePath", "filename", "file", "target_file"]);
      aliasKey(args, "old_str", ["old_string", "old_text", "oldString", "oldText", "search", "find", "target"]);
      aliasKey(args, "new_str", ["new_string", "new_text", "newString", "newText", "replace", "replacement"]);
      aliasKey(args, "replace_all", ["replaceAll", "all"]);
      if (Array.isArray(args.edits)) {
        args.edits = args.edits.map((item) => {
          if (!item || typeof item !== "object" || Array.isArray(item)) return item;
          const copy: Record<string, unknown> = { ...(item as Record<string, unknown>) };
          aliasKey(copy, "old_str", ["old_string", "old_text", "oldString", "oldText", "search", "find", "target"]);
          aliasKey(copy, "new_str", ["new_string", "new_text", "newString", "newText", "replace", "replacement"]);
          aliasKey(copy, "replace_all", ["replaceAll", "all"]);
          return copy;
        });
      }
      break;
    }

    case "write_file": {
      aliasKey(args, "path", ["file_path", "filepath", "filePath", "filename", "file", "target_file"]);
      aliasKey(args, "content", ["text", "file_content", "contents", "data", "body"]);
      break;
    }

    case "run_shell": {
      aliasKey(args, "command", ["cmd", "script", "shell_command", "command_line"]);
      aliasKey(args, "timeout_ms", ["timeout", "timeoutMs"]);
      deleteEmptyStrings(args, ["cwd"]);
      deleteZeroInts(args, ["timeout_ms"]);
      break;
    }

    case "glob": {
      aliasKey(args, "pattern", ["glob", "glob_pattern", "query"]);
      aliasKey(args, "dir", ["path", "directory", "folder", "cwd", "root"]);
      deleteEmptyStrings(args, ["dir"]);
      break;
    }

    case "grep": {
      aliasKey(args, "pattern", ["query", "regex", "search", "text"]);
      aliasKey(args, "dir", ["path", "directory", "folder", "cwd", "root"]);
      aliasKey(args, "file_pattern", ["glob", "include", "filePattern", "files"]);
      deleteEmptyStrings(args, ["dir", "file_pattern"]);
      break;
    }

    case "delegate_subagent": {
      aliasKey(args, "role", ["subagent_type", "agent_type", "type", "name"]);
      aliasKey(args, "task", ["prompt", "instruction", "instructions", "description"]);
      aliasKey(args, "read_only", ["readOnly"]);
      aliasKey(args, "max_steps", ["maxSteps", "max_turns", "maxTurns"]);
      aliasKey(args, "background", ["run_in_background", "runInBackground", "async"]);
      aliasKey(args, "use_worktree", ["useWorktree", "worktree"]);
      aliasKey(args, "model", ["model_name", "modelName"]);
      aliasKey(args, "reasoning_effort", ["reasoningEffort", "effort"]);
      deleteEmptyStrings(args, ["name", "model", "reasoning_effort"]);
      deleteZeroInts(args, ["max_steps"]);
      if (Array.isArray(args.depends_on)) {
        const cleaned = args.depends_on.map((x) => String(x ?? "").trim()).filter(Boolean);
        if (cleaned.length > 0) args.depends_on = cleaned;
        else delete args.depends_on;
      }
      break;
    }

    case "check_subagent": {
      aliasKey(args, "agent_id", ["id", "subagent_id", "agentId"]);
      deleteZeroInts(args, ["timeout_sec"]);
      break;
    }

    case "delegate_acp_agent": {
      deleteEmptyStrings(args, ["model", "effort", "provider", "cwd"]);
      deleteZeroInts(args, ["timeout_ms"]);
      break;
    }

    case "codebase_search": {
      deleteZeroInts(args, ["top_k"]);
      break;
    }

    case "tool_search": {
      deleteZeroInts(args, ["limit"]);
      break;
    }

    case "read_task_output": {
      deleteZeroInts(args, ["tail_lines"]);
      break;
    }

    case "web_smoke_check": {
      deleteZeroInts(args, ["timeout_ms"]);
      break;
    }

    case "verify_work": {
      deleteEmptyStrings(args, ["model", "smoke_url"]);
      break;
    }

    case "web_browser_act": {
      if (Array.isArray(args.steps)) {
        args.steps = args.steps.map((item) => {
          if (!item || typeof item !== "object" || Array.isArray(item)) return item;
          const copy: Record<string, unknown> = { ...(item as Record<string, unknown>) };
          deleteEmptyStrings(copy, ["ref", "selector", "key"]);
          if (copy.action !== "fill") deleteEmptyStrings(copy, ["value"]);
          deleteZeroInts(copy, ["ms"]);
          return copy;
        });
      }
      break;
    }

    case "web_fetch": {
      aliasKey(args, "url", ["uri", "href", "link"]);
      break;
    }

    case "web_search": {
      aliasKey(args, "query", ["q", "search", "keyword", "keywords"]);
      break;
    }

    case "task_update": {
      aliasKey(args, "task_id", ["taskId", "id", "step_id", "stepId"]);
      break;
    }

    default:
      break;
  }

  return args;
}

function deleteEmptyStrings(args: Record<string, unknown>, keys: readonly string[]): void {
  for (const key of keys) {
    if (typeof args[key] === "string" && args[key].trim() === "") {
      delete args[key];
    }
  }
}

function deleteZeroInts(args: Record<string, unknown>, keys: readonly string[]): void {
  for (const key of keys) {
    if (typeof args[key] === "number" && args[key] === 0) {
      delete args[key];
    }
  }
}

function formatIssuePath(pathSegments: readonly (string | number)[]): string {
  if (pathSegments.length === 0) return "(root)";
  return pathSegments.reduce<string>((acc, seg, idx) => {
    if (typeof seg === "number") return `${acc}[${seg}]`;
    return idx === 0 ? seg : `${acc}.${seg}`;
  }, "");
}

/**
 * Formats Zod validation errors into a concise, structured, LLM-friendly diagnostic
 * grouped by missing required fields, type/value mismatches, and unexpected keys,
 * plus an expected-fields summary from the tool's JSON Schema.
 */
export function formatZodValidationErrorForLLM(
  toolName: string,
  error: z.ZodError,
  jsonSchema?: Record<string, unknown>,
): string {
  const missing: string[] = [];
  const mismatches: string[] = [];
  const unexpected: string[] = [];

  for (const issue of error.issues) {
    const field = formatIssuePath(issue.path);
    if (issue.code === "invalid_type" && issue.received === "undefined") {
      missing.push(field);
    } else if (issue.code === "unrecognized_keys") {
      for (const k of issue.keys) unexpected.push(k);
    } else if (issue.code === "invalid_type") {
      mismatches.push(`${field} (expected ${issue.expected}, received ${issue.received})`);
    } else {
      mismatches.push(`${field}: ${issue.message}`);
    }
  }

  const lines: string[] = [`Schema validation failed for ${toolName}:`];
  if (missing.length > 0) {
    lines.push(`- Missing required parameter(s): ${[...new Set(missing)].join(", ")}`);
  }
  if (mismatches.length > 0) {
    lines.push(`- Invalid parameter(s): ${mismatches.join("; ")}`);
  }
  if (unexpected.length > 0) {
    lines.push(`- Unexpected parameter(s): ${[...new Set(unexpected)].join(", ")}`);
  }

  const props = jsonSchema?.properties;
  if (props && typeof props === "object" && !Array.isArray(props)) {
    const requiredSet = new Set(
      Array.isArray(jsonSchema?.required)
        ? (jsonSchema.required as unknown[]).map((r) => String(r))
        : [],
    );
    const fieldList = Object.keys(props as Record<string, unknown>)
      .map((k) => (requiredSet.has(k) ? `${k} (required)` : k))
      .join(", ");
    if (fieldList) {
      lines.push(`- Expected schema fields: ${fieldList}`);
    }
  }

  return lines.join("\n");
}
