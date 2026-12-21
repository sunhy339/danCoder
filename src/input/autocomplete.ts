import fs from "node:fs";
import path from "node:path";

export interface SuggestionItem {
  value: string;
  label: string;
  description: string;
}

export const MODE_OPTIONS: SuggestionItem[] = [
  { value: "default", label: "default", description: "Read-only auto-allow; prompt for writes & shell" },
  { value: "auto-edit", label: "auto-edit", description: "Auto-allow file edits; prompt for shell commands" },
  { value: "plan", label: "plan", description: "Read-only planning mode; block all writes & shell" },
  { value: "bypass", label: "bypass", description: "Auto-allow all non-catastrophic tools" },
];

export const SANDBOX_OPTIONS: SuggestionItem[] = [
  { value: "local", label: "local", description: "Windows PowerShell / OS shell with path & command guards" },
  { value: "os-sandbox", label: "os-sandbox", description: "No-Docker OS sandbox (secret env strip, tree kill, bwrap/seatbelt)" },
  { value: "docker", label: "docker", description: "Isolated persistent Docker container (--network none)" },
];

export const EFFORT_OPTIONS: SuggestionItem[] = [
  { value: "none", label: "none", description: "Disable explicit reasoning_effort parameter" },
  { value: "low", label: "low", description: "Fast responses with light reasoning" },
  { value: "medium", label: "medium", description: "Balanced speed and reasoning depth (recommended)" },
  { value: "high", label: "high", description: "Deep reasoning for complex debugging/architecture" },
  { value: "xhigh", label: "xhigh", description: "Extra-high reasoning (GPT-5/6 / Codex / o3)" },
  { value: "max", label: "max", description: "Maximum thinking budget (Claude / Gemini / xhigh fallback)" },
];

const BUILTIN_COMMANDS: SuggestionItem[] = [
  { value: "/model", label: "/model [name]", description: "Pick or switch active LLM model" },
  { value: "/engine", label: "/engine [dancoder|antigravity] [model]", description: "Switch active chat engine (native streaming ACP)" },
  { value: "/provider", label: "/provider [use|set|save]", description: "Pick or hot-swap LLM provider & API key" },
  { value: "/effort", label: "/effort [none|low|medium|high|xhigh|max]", description: "Pick or switch reasoning effort" },
  { value: "/mode", label: "/mode [default|auto-edit|plan|bypass]", description: "Pick or switch permission mode" },
  { value: "/team", label: "/team [on|off]", description: "Toggle Agent Team multi-agent orchestration mode" },
  { value: "/doctor", label: "/doctor", description: "Run local environment & runtime health diagnostics" },
  { value: "/plan", label: "/plan [task]", description: "Enter read-only Plan mode & decompose task" },
  { value: "/execute", label: "/execute", description: "Approve plan & execute step-by-step" },
  { value: "/sandbox", label: "/sandbox [local|os-sandbox|docker]", description: "Pick or switch sandbox backend" },
  { value: "/compact", label: "/compact [focus]", description: "Compact context into summary anchor" },
  { value: "/context", label: "/context [set <n>]", description: "Show token budget or set max context" },
  { value: "/cost", label: "/cost", description: "Show estimated USD cost, tokens & cache hit rate" },
  { value: "/config", label: "/config [set <k> <v>]", description: "View or persist runtime settings (context, steps, timeout...)" },
  { value: "/permissions", label: "/permissions [remove|clear]", description: "Inspect or revoke persisted/session allow rules" },
  { value: "/trust", label: "/trust [status|on|off]", description: "Manage workspace trust for project hooks, plugins, MCP & .env" },
  { value: "/resume", label: "/resume [sessionId]", description: "List or resume saved sessions" },
  { value: "/rewind", label: "/rewind [checkpointId]", description: "Rewind files & conversation to a prior turn" },
  { value: "/tools", label: "/tools", description: "List registered tools" },
  { value: "/hooks", label: "/hooks", description: "List configured external hooks" },
  { value: "/skills", label: "/skills", description: "List discovered SKILL.md skills" },
  { value: "/memory", label: "/memory", description: "View or record cross-session memory" },
  { value: "/mcp", label: "/mcp", description: "View connected MCP servers & tools" },
  { value: "/plugins", label: "/plugins [reload|enable|disable|scaffold]", description: "Manage Mini-Cordis plugins with hot-reload" },
  { value: "/agents", label: "/agents", description: "List built-in & custom subagent roles, models, and tool guardrails" },
  { value: "/subagents", label: "/subagents [id|cleanup]", description: "Inspect subagent traces or cleanup worktrees" },
  { value: "/tasks", label: "/tasks [id|stop <id>]", description: "Manage background daemon tasks & logs" },
  { value: "/repomap", label: "/repomap [dir]", description: "Show ranked structural RepoMap of workspace" },
  { value: "/lsp", label: "/lsp", description: "Show Persistent LSP servers & TS engine status" },
  { value: "/diff", label: "/diff [staged|path]", description: "Inspect colorized git diff of workspace changes" },
  { value: "/commit", label: "/commit [hint]", description: "Draft commit message from git diff & commit" },
  { value: "/clear", label: "/clear", description: "Start a fresh session" },
  { value: "/help", label: "/help", description: "Show all slash commands" },
  { value: "/exit", label: "/exit", description: "Exit DanCoder" },
];

const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", ".arch", ".dancoder"]);

interface CachedEntry {
  relPath: string;
  isDir: boolean;
}

let cachedEntries: { root: string; ts: number; entries: CachedEntry[] } | null = null;

function listWorkspaceEntriesCached(workspaceRoot: string): CachedEntry[] {
  const now = Date.now();
  if (cachedEntries && cachedEntries.root === workspaceRoot && now - cachedEntries.ts < 5000) {
    return cachedEntries.entries;
  }

  const results: CachedEntry[] = [];
  const walk = (dir: string) => {
    if (results.length >= 1200) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const ent of entries) {
      if (results.length >= 1200) break;
      const full = path.join(dir, ent.name);
      const rel = path.relative(workspaceRoot, full).replace(/\\/g, "/");
      if (ent.isDirectory()) {
        if (IGNORED_DIRS.has(ent.name)) continue;
        results.push({ relPath: `${rel}/`, isDir: true });
        walk(full);
      } else if (ent.isFile()) {
        results.push({ relPath: rel, isDir: false });
      }
    }
  };

  walk(workspaceRoot);
  cachedEntries = { root: workspaceRoot, ts: now, entries: results };
  return results;
}

export function getSlashSuggestions(
  input: string,
  workspaceRoot: string,
  extraSkills: Array<{ name: string; description: string }> = [],
  pluginCommands: Array<{ name: string; description: string; pluginName?: string }> = [],
  mcpServers: Array<{ name: string; toolCount: number }> = [],
): SuggestionItem[] {
  if (!input.startsWith("/") || input.includes(" ")) return [];
  const query = input.toLowerCase();

  const all: SuggestionItem[] = [...BUILTIN_COMMANDS];

  for (const s of extraSkills) {
    all.push({
      value: `/${s.name}`,
      label: `/${s.name}`,
      description: `[skill] ${s.description.slice(0, 48)}`,
    });
  }

  for (const m of mcpServers) {
    all.push({
      value: `/mcp:${m.name}`,
      label: `/mcp:${m.name}`,
      description: `[mcp] ${m.toolCount > 0 ? `${m.toolCount} tools` : "MCP server"}`,
    });
  }

  for (const c of pluginCommands) {
    all.push({
      value: `/${c.name}`,
      label: `/${c.name}`,
      description: `[plugin${c.pluginName ? `:${c.pluginName}` : ""}] ${c.description.slice(0, 44)}`,
    });
  }

  const cmdDir = path.join(workspaceRoot, ".dancoder", "commands");
  if (fs.existsSync(cmdDir)) {
    try {
      for (const f of fs.readdirSync(cmdDir)) {
        if (f.endsWith(".md")) {
          const name = "/" + f.slice(0, -3);
          all.push({ value: name, label: name, description: "Custom prompt template" });
        }
      }
    } catch {
      // ignore
    }
  }

  return all.filter((item) => item.value.toLowerCase().includes(query));
}

const CONFIG_KEY_OPTIONS: SuggestionItem[] = [
  { value: "set maxContextTokens ", label: "maxContextTokens", description: "Context window budget (e.g. 128k, 200k)" },
  { value: "set compactThresholdRatio ", label: "compactThresholdRatio", description: "Auto-compact ratio (e.g. 0.8 or 80%)" },
  { value: "set maxStepsPerTurn ", label: "maxStepsPerTurn", description: "Max ReAct steps per turn (default 25)" },
  { value: "set toolTimeoutMs ", label: "toolTimeoutMs", description: "Single tool timeout (e.g. 30s, 60s)" },
  { value: "set toolOutputMaxLines ", label: "toolOutputMaxLines", description: "Tool output max lines (default 200)" },
  { value: "set toolOutputMaxBytes ", label: "toolOutputMaxBytes", description: "Tool output max bytes (e.g. 20k, 32k)" },
  { value: "set dockerImage ", label: "dockerImage", description: "Docker sandbox image (e.g. node:22-alpine)" },
];

/**
 * Provides argument autocomplete when user types "/mode ", "/sandbox ", "/effort ", "/model ", or "/config ".
 */
export function getSlashArgSuggestions(
  input: string,
  availableModels: string[],
): { replaceStart: number; items: SuggestionItem[] } | null {
  if (!input.startsWith("/")) return null;
  const spaceIdx = input.indexOf(" ");
  if (spaceIdx === -1) return null;

  const cmd = input.slice(1, spaceIdx).toLowerCase();
  const argQuery = input.slice(spaceIdx + 1).toLowerCase();
  const replaceStart = spaceIdx + 1;

  let pool: SuggestionItem[] = [];
  if (cmd === "mode") {
    pool = MODE_OPTIONS;
  } else if (cmd === "sandbox") {
    pool = SANDBOX_OPTIONS;
  } else if (cmd === "effort") {
    pool = EFFORT_OPTIONS;
  } else if (cmd === "team") {
    pool = [
      { value: "on", label: "on", description: "Enable Agent Team parallel subagent & verification workflow" },
      { value: "off", label: "off", description: "Disable Agent Team mode (single-agent direct execution)" },
    ];
  } else if (cmd === "config") {
    pool = CONFIG_KEY_OPTIONS;
  } else if (cmd === "model") {
    pool = availableModels.map((m) => ({
      value: m,
      label: m,
      description: "provider model",
    }));
  } else {
    return null;
  }

  const filtered = pool
    .filter((item) => !argQuery || item.value.toLowerCase().includes(argQuery))
    .slice(0, 50);

  return filtered.length > 0 ? { replaceStart, items: filtered } : null;
}

export function getFileMentionContext(
  input: string,
  workspaceRoot: string,
  extraSkills: Array<{ name: string; description: string }> = [],
  mcpServers: Array<{ name: string; toolCount: number }> = [],
): { tokenStart: number; suggestions: SuggestionItem[] } | null {
  const match = /(?:^|\s)(@[^\s]*)$/.exec(input);
  if (!match) return null;

  const atToken = match[1];
  const tokenStart = input.length - atToken.length;
  const query = atToken.slice(1).toLowerCase();

  const skillItems: SuggestionItem[] = extraSkills
    .filter(
      (s) =>
        !query ||
        s.name.toLowerCase().includes(query) ||
        `skill:${s.name}`.toLowerCase().includes(query) ||
        s.description.toLowerCase().includes(query),
    )
    .slice(0, 12)
    .map((s) => ({
      value: `@skill:${s.name}`,
      label: `@skill:${s.name}`,
      description: `[skill] ${s.description.slice(0, 44)}`,
    }));

  const mcpItems: SuggestionItem[] = mcpServers
    .filter(
      (m) =>
        !query ||
        m.name.toLowerCase().includes(query) ||
        `mcp:${m.name}`.toLowerCase().includes(query),
    )
    .slice(0, 10)
    .map((m) => ({
      value: `@mcp:${m.name}`,
      label: `@mcp:${m.name}`,
      description: `[mcp] ${m.toolCount > 0 ? `${m.toolCount} tools` : "MCP server"}`,
    }));

  const entries = listWorkspaceEntriesCached(workspaceRoot);
  const fileItems: SuggestionItem[] = entries
    .filter((e) => !query || e.relPath.toLowerCase().includes(query))
    .slice(0, 30)
    .map((e) => ({
      value: `@${e.relPath}`,
      label: `@${e.relPath}`,
      description: e.isDir ? "folder" : "file",
    }));

  return { tokenStart, suggestions: [...skillItems, ...mcpItems, ...fileItems] };
}
