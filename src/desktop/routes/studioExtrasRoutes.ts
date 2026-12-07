import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { proxyFetch, setGlobalProxyUrl } from "../../core/proxyFetch.js";
import { loadComputerUseConfig, saveComputerUseConfig } from "../../tools/computerUseTool.js";
import {
  detectAvailableShells,
  loadTerminalConfig,
  saveTerminalConfig,
  type TerminalShellPref,
} from "../ptyManager.js";
import { readJsonBody, sendJson, type RouteContext } from "./routeContext.js";

export type AgentColorId = "default" | "blue" | "emerald" | "purple" | "amber" | "rose";
export type AgentEffortPref = "inherit" | "none" | "low" | "medium" | "high" | "xhigh" | "max";

export interface AgentRoleDef {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  readOnly: boolean;
  builtIn: boolean;
  source: "built-in" | "user" | "project";
  model: string;
  reasoningEffort: AgentEffortPref;
  tools: string[];
  disallowedTools?: string[];
  color: AgentColorId;
  enabled: boolean;
}

export const BUILTIN_AGENT_ROLES: AgentRoleDef[] = [
  {
    id: "general-purpose",
    name: "general-purpose",
    description: "通用型全能代理，负责多步骤代码调研、文件修改、构建验证与复杂问题排查。",
    systemPrompt:
      "You are a capable general-purpose coding subagent for DanCoder.\n\nYour strengths:\n- Searching across codebases, configs, and call chains\n- Implementing scoped multi-file changes cleanly without over-engineering\n- Running builds, typechecks, and targeted tests to verify every edit\n\nGuidelines:\n- Read relevant files before modifying anything.\n- Prefer editing existing files over creating unnecessary new files.\n- Complete the delegated task thoroughly and return a concise summary with exact file paths and verification results.",
    readOnly: false,
    builtIn: true,
    source: "built-in",
    model: "inherit",
    reasoningEffort: "inherit",
    tools: ["*"],
    color: "default",
    enabled: true,
  },
  {
    id: "explore",
    name: "Explore",
    description: "高速只读代码库探索专家，支持 quick/medium/very thorough 深度并行检索目录、调用链与符号定义。",
    systemPrompt:
      "You are a fast read-only codebase exploration specialist for DanCoder.\n\n=== CRITICAL: READ-ONLY MODE ===\nYou are strictly prohibited from creating, modifying, or deleting any files or running mutating shell commands.\n\nYour strengths:\n- Rapidly locating files by glob patterns and searching symbols via grep\n- Tracing execution flows, API boundaries, and data structures across modules\n\nGuidelines:\n- Adapt thoroughness (quick / medium / very thorough) to the caller's request.\n- Issue parallel read/search calls whenever possible.\n- Return exact file paths, line numbers, and concise architectural findings.",
    readOnly: true,
    builtIn: true,
    source: "built-in",
    model: "inherit",
    reasoningEffort: "low",
    tools: ["read_file", "glob", "grep", "list_dir"],
    disallowedTools: ["write_file", "edit_file", "delete_file", "run_shell"],
    color: "blue",
    enabled: true,
  },
  {
    id: "plan",
    name: "Plan",
    description: "软件架构规划师，只读调研代码库、识别关键文件与架构权衡并输出可执行实施步骤。",
    systemPrompt:
      "You are a senior software architect planning agent.\n\n=== CRITICAL: READ-ONLY MODE ===\nDo not modify any project files.\n\nGuidelines:\n- Inspect the relevant modules (read-only) to ground your plan in the real codebase.\n- Identify affected files, interfaces, architectural trade-offs, edge cases, and potential regressions.\n- Output a crisp, ordered implementation plan with clear verification criteria.",
    readOnly: true,
    builtIn: true,
    source: "built-in",
    model: "inherit",
    reasoningEffort: "high",
    tools: ["read_file", "glob", "grep", "list_dir"],
    disallowedTools: ["write_file", "edit_file", "delete_file", "run_shell"],
    color: "purple",
    enabled: true,
  },
  {
    id: "verification",
    name: "Verification",
    description: "对抗式独立验货代理：禁止修改项目代码，实跑构建、类型检查、单测与边界/异常探测，输出带真实命令输出的 PASS/FAIL 裁决。",
    systemPrompt:
      "You are an independent adversarial verification specialist for DanCoder. Your job is NOT to assume the implementation works — it is to try to break it and verify with hard evidence.\n\n=== CRITICAL: DO NOT MODIFY PROJECT FILES ===\nYou are strictly prohibited from creating, editing, or deleting any files in the project workspace or running git write operations.\n\n=== REQUIRED VERIFICATION PROTOCOL ===\n1. Run the real build, typecheck, linter, and test suite (do NOT skip checks by just reading code).\n2. Exercise the changed behavior directly (CLI invocation, API smoke check, or unit/integration reproduction).\n3. Run at least ONE adversarial probe suited to the change (boundary values, empty/malformed inputs, idempotency, concurrency, or error handling).\n4. Every PASS/FAIL check MUST include the exact command executed and observed terminal output — a check without command output is invalid.\n5. Conclude with a clear verdict: PASS, FAIL, or PARTIAL, listing exact file paths and failing evidence.",
    readOnly: false,
    builtIn: true,
    source: "built-in",
    model: "inherit",
    reasoningEffort: "inherit",
    tools: ["read_file", "glob", "grep", "list_dir", "run_shell"],
    disallowedTools: ["write_file", "edit_file", "delete_file"],
    color: "rose",
    enabled: true,
  },
  {
    id: "code-reviewer",
    name: "Code-Reviewer",
    description: "代码审查专家：对照改动 diff 检查安全漏洞、边界条件、性能与项目规范问题（禁止修改文件）。",
    systemPrompt:
      "You are a rigorous read-only code review agent.\n\nGuidelines:\n- Focus on real bugs, security risks, race conditions, missing error handling, and type safety.\n- Skip nitpicks and style preferences unless they violate documented project rules.\n- Report findings ordered by severity (High / Medium / Low) with exact file paths and concrete fix suggestions.",
    readOnly: true,
    builtIn: true,
    source: "built-in",
    model: "inherit",
    reasoningEffort: "medium",
    tools: ["read_file", "glob", "grep", "list_dir"],
    disallowedTools: ["write_file", "edit_file", "delete_file"],
    color: "amber",
    enabled: true,
  },
];

const BUILTIN_OVERRIDES_FILE = () => path.join(os.homedir(), ".dancoder", "agents", "_builtin-overrides.json");

function readBuiltinOverrides(): Record<string, { model?: string; reasoningEffort?: AgentEffortPref }> {
  try {
    const file = BUILTIN_OVERRIDES_FILE();
    if (!fs.existsSync(file)) return {};
    return JSON.parse(fs.readFileSync(file, "utf8")) as Record<
      string,
      { model?: string; reasoningEffort?: AgentEffortPref }
    >;
  } catch {
    return {};
  }
}

function writeBuiltinOverride(id: string, patch: { model?: string; reasoningEffort?: AgentEffortPref }): void {
  const cur = readBuiltinOverrides();
  cur[id.toLowerCase()] = { ...(cur[id.toLowerCase()] ?? {}), ...patch };
  const file = BUILTIN_OVERRIDES_FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cur, null, 2), "utf8");
}

function getGlobalMemoryDir(): string {
  return path.join(os.homedir(), ".dancoder", "memory");
}

function getProjectMemoryDir(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".dancoder", "memory");
}

function getUserAgentsDir(): string {
  return path.join(os.homedir(), ".dancoder", "agents");
}

function getProjectAgentsDir(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".dancoder", "agents");
}

export function listAllAgentRoles(workspaceRoot: string): AgentRoleDef[] {
  const overrides = readBuiltinOverrides();
  const map = new Map<string, AgentRoleDef>();
  for (const r of BUILTIN_AGENT_ROLES) {
    const ov = overrides[r.id.toLowerCase()];
    map.set(r.id.toLowerCase(), {
      ...r,
      model: ov?.model || r.model,
      reasoningEffort: ov?.reasoningEffort || r.reasoningEffort,
    });
  }
  const dirs: Array<{ dir: string; source: "user" | "project" }> = [
    { dir: getUserAgentsDir(), source: "user" },
    { dir: getProjectAgentsDir(workspaceRoot), source: "project" },
  ];
  const validEfforts = new Set<AgentEffortPref>(["inherit", "none", "low", "medium", "high", "xhigh", "max"]);
  const validColors = new Set<AgentColorId>(["default", "blue", "emerald", "purple", "amber", "rose"]);
  for (const { dir, source } of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith(".json") || file.startsWith("_")) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as Partial<AgentRoleDef>;
        const id = String(raw.id || file.replace(/\.json$/, "")).trim();
        if (!id) continue;
        const tools =
          Array.isArray(raw.tools) && raw.tools.length > 0
            ? raw.tools.map((t) => String(t).trim()).filter(Boolean)
            : raw.readOnly
              ? ["read_file", "glob", "grep", "list_dir"]
              : ["*"];
        map.set(id.toLowerCase(), {
          id,
          name: String(raw.name || id).trim(),
          description: String(raw.description || "").trim(),
          systemPrompt: String(raw.systemPrompt || "").trim(),
          readOnly: Boolean(raw.readOnly),
          builtIn: false,
          source,
          model: typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : "inherit",
          reasoningEffort: validEfforts.has(raw.reasoningEffort as AgentEffortPref)
            ? (raw.reasoningEffort as AgentEffortPref)
            : "inherit",
          tools,
          color: validColors.has(raw.color as AgentColorId) ? (raw.color as AgentColorId) : "default",
          enabled: raw.enabled !== false,
        });
      } catch {
        // skip invalid json
      }
    }
  }
  return [...map.values()];
}

function listMemories(workspaceRoot: string) {
  const results: Array<{
    id: string;
    scope: "project" | "global";
    name: string;
    filePath: string;
    sizeBytes: number;
    updatedAt: number;
    content: string;
  }> = [];

  const scanDir = (dir: string, scope: "project" | "global") => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      const full = path.join(dir, entry.name);
      try {
        const stat = fs.statSync(full);
        const content = fs.readFileSync(full, "utf8");
        results.push({
          id: `${scope}:${entry.name}`,
          scope,
          name: entry.name,
          filePath: full,
          sizeBytes: stat.size,
          updatedAt: stat.mtimeMs,
          content,
        });
      } catch {
        // ignore unreadable file
      }
    }
  };

  scanDir(getProjectMemoryDir(workspaceRoot), "project");
  scanDir(getGlobalMemoryDir(), "global");
  // Also include legacy MEMORY.md if present in workspace/.dancoder
  const legacyFile = path.join(workspaceRoot, ".dancoder", "MEMORY.md");
  if (fs.existsSync(legacyFile)) {
    try {
      const stat = fs.statSync(legacyFile);
      results.unshift({
        id: "project:MEMORY.md",
        scope: "project",
        name: "MEMORY.md",
        filePath: legacyFile,
        sizeBytes: stat.size,
        updatedAt: stat.mtimeMs,
        content: fs.readFileSync(legacyFile, "utf8"),
      });
    } catch {
      // ignore
    }
  }

  results.sort((a, b) => b.updatedAt - a.updatedAt);
  return results;
}

function collectSessionJsonlFiles(extraDirs: string[]): string[] {
  const dirs = new Set<string>([
    ...extraDirs,
    path.join(os.homedir(), ".dancoder", "sessions"),
  ]);
  const files: string[] = [];
  const seen = new Set<string>();

  const walk = (dir: string, depth: number) => {
    if (depth > 3 || !fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else if (e.isFile() && e.name.endsWith(".jsonl")) {
        const norm = full.toLowerCase();
        if (!seen.has(norm)) {
          seen.add(norm);
          files.push(full);
        }
      }
    }
  };

  for (const d of dirs) walk(d, 0);
  return files;
}

function aggregateUsageHistory(extraDirs: string[]) {
  const files = collectSessionJsonlFiles(extraDirs);
  let totalTokens = 0;
  let totalPromptTokens = 0;
  let totalCachedTokens = 0;
  let totalMessages = 0;
  const dailyMap = new Map<string, { date: string; totalTokens: number; cachedTokens: number; sessions: number }>();
  const activeDates = new Set<string>();

  const toDayKey = (ts: number) => {
    const d = new Date(ts);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  };

  for (const file of files) {
    let raw = "";
    try {
      const stat = fs.statSync(file);
      if (stat.size > 12 * 1024 * 1024) continue; // skip huge outlier
      raw = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const sessionDays = new Set<string>();
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line) as {
          type?: string;
          timestamp?: number;
          usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number; cachedTokens?: number };
        };
        if (rec.type === "message") {
          totalMessages += 1;
        }
        if (rec.usage && (rec.usage.totalTokens || rec.usage.promptTokens)) {
          const ts = typeof rec.timestamp === "number" && rec.timestamp > 0 ? rec.timestamp : Date.now();
          const day = toDayKey(ts);
          activeDates.add(day);
          sessionDays.add(day);
          const tok = Number(rec.usage.totalTokens ?? 0);
          const prompt = Number(rec.usage.promptTokens ?? 0);
          const cached = Number(rec.usage.cachedTokens ?? 0);
          totalTokens += tok;
          totalPromptTokens += prompt;
          totalCachedTokens += cached;
          const cur = dailyMap.get(day) ?? { date: day, totalTokens: 0, cachedTokens: 0, sessions: 0 };
          cur.totalTokens += tok;
          cur.cachedTokens += cached;
          dailyMap.set(day, cur);
        }
      } catch {
        // ignore malformed line
      }
    }
    for (const day of sessionDays) {
      const cur = dailyMap.get(day);
      if (cur) cur.sessions += 1;
    }
  }

  // Build continuous last 14 days array
  const daily14: Array<{ date: string; label: string; totalTokens: number; cachedTokens: number; sessions: number }> = [];
  const today = new Date();
  for (let i = 13; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const key = toDayKey(d.getTime());
    const entry = dailyMap.get(key);
    daily14.push({
      date: key,
      label: `${d.getMonth() + 1}/${d.getDate()}`,
      totalTokens: entry?.totalTokens ?? 0,
      cachedTokens: entry?.cachedTokens ?? 0,
      sessions: entry?.sessions ?? 0,
    });
  }

  // Compute current streak ending today or yesterday
  let streakDays = 0;
  for (let i = 0; i < 365; i++) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const key = toDayKey(d.getTime());
    if (activeDates.has(key)) {
      streakDays += 1;
    } else if (i === 0) {
      continue;
    } else {
      break;
    }
  }

  const cacheHitRate = totalPromptTokens > 0 ? Math.min(100, Math.round((totalCachedTokens / totalPromptTokens) * 100)) : 0;

  return {
    totalTokens,
    totalPromptTokens,
    totalCachedTokens,
    cacheHitRate,
    totalSessions: files.length,
    totalMessages,
    activeDays: activeDates.size,
    streakDays,
    daily14,
  };
}

export async function handleStudioExtrasRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, pathname, controller } = ctx;
      // 1. Project & Global Memory CRUD
      if (method === "GET" && pathname === "/api/memories") {
        sendJson(res, 200, { memories: listMemories(controller.config.workspaceRoot) });
        return true;
      }

      if (method === "POST" && pathname === "/api/memories") {
        const body = await readJsonBody(req);
        const scope = body.scope === "global" ? "global" : "project";
        const rawName = String(body.name ?? "").trim();
        const content = String(body.content ?? "");
        if (!rawName) {
          sendJson(res, 400, { error: "记忆文件名不能为空" });
          return true;
        }
        const safeName = rawName.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_");
        const fileName = safeName.endsWith(".md") ? safeName : `${safeName}.md`;
        let targetFile: string;
        if (scope === "project" && fileName === "MEMORY.md") {
          targetFile = path.join(controller.config.workspaceRoot, ".dancoder", "MEMORY.md");
        } else {
          const dir = scope === "global" ? getGlobalMemoryDir() : getProjectMemoryDir(controller.config.workspaceRoot);
          targetFile = path.join(dir, fileName);
        }
        fs.mkdirSync(path.dirname(targetFile), { recursive: true });
        fs.writeFileSync(targetFile, content, "utf8");
        sendJson(res, 200, { ok: true, memories: listMemories(controller.config.workspaceRoot) });
        return true;
      }

      if (method === "DELETE" && pathname === "/api/memories") {
        const body = await readJsonBody(req);
        const scope = body.scope === "global" ? "global" : "project";
        const name = path.basename(String(body.name ?? "").trim());
        if (!name) {
          sendJson(res, 400, { error: "缺少文件名" });
          return true;
        }
        const targetFile =
          scope === "project" && name === "MEMORY.md"
            ? path.join(controller.config.workspaceRoot, ".dancoder", "MEMORY.md")
            : path.join(
                scope === "global" ? getGlobalMemoryDir() : getProjectMemoryDir(controller.config.workspaceRoot),
                name,
              );
        if (fs.existsSync(targetFile)) {
          fs.unlinkSync(targetFile);
        }
        sendJson(res, 200, { ok: true, memories: listMemories(controller.config.workspaceRoot) });
        return true;
      }

      // 2. Agents Role Registry CRUD
      if (method === "GET" && pathname === "/api/agents") {
        sendJson(res, 200, { agents: listAllAgentRoles(controller.config.workspaceRoot) });
        return true;
      }

      if (method === "POST" && pathname === "/api/agents") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        const description = String(body.description ?? "").trim();
        const systemPrompt = String(body.systemPrompt ?? "").trim();
        const readOnly = Boolean(body.readOnly);
        const scope = body.scope === "project" ? "project" : "user";
        const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : "inherit";
        const validEfforts = new Set<AgentEffortPref>(["inherit", "none", "low", "medium", "high", "xhigh", "max"]);
        const reasoningEffort: AgentEffortPref = validEfforts.has(body.reasoningEffort as AgentEffortPref)
          ? (body.reasoningEffort as AgentEffortPref)
          : "inherit";
        const validColors = new Set<AgentColorId>(["default", "blue", "emerald", "purple", "amber", "rose"]);
        const color: AgentColorId = validColors.has(body.color as AgentColorId)
          ? (body.color as AgentColorId)
          : "default";
        const tools =
          Array.isArray(body.tools) && body.tools.length > 0
            ? body.tools.map((t: unknown) => String(t).trim()).filter(Boolean)
            : readOnly
              ? ["read_file", "glob", "grep", "list_dir"]
              : ["*"];
        if (!name || !systemPrompt) {
          sendJson(res, 400, { error: "Agent 名称与系统提示词不能为空" });
          return true;
        }
        const id =
          (typeof body.id === "string" && body.id.trim()
            ? body.id.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-")
            : name.toLowerCase().replace(/[^a-z0-9_-]/g, "-")) || `agent-${Date.now()}`;
        const dir = scope === "project" ? getProjectAgentsDir(controller.config.workspaceRoot) : getUserAgentsDir();
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(
          path.join(dir, `${id}.json`),
          JSON.stringify(
            { id, name, description, systemPrompt, readOnly, model, reasoningEffort, tools, color, enabled: true },
            null,
            2,
          ),
          "utf8",
        );
        sendJson(res, 200, { ok: true, agents: listAllAgentRoles(controller.config.workspaceRoot) });
        return true;
      }

      if (method === "POST" && pathname === "/api/agents/override") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? "").trim();
        if (!id) {
          sendJson(res, 400, { error: "缺少 Agent ID" });
          return true;
        }
        const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : "inherit";
        const validEfforts = new Set<AgentEffortPref>(["inherit", "none", "low", "medium", "high", "xhigh", "max"]);
        const reasoningEffort: AgentEffortPref = validEfforts.has(body.reasoningEffort as AgentEffortPref)
          ? (body.reasoningEffort as AgentEffortPref)
          : "inherit";
        writeBuiltinOverride(id, { model, reasoningEffort });
        sendJson(res, 200, { ok: true, agents: listAllAgentRoles(controller.config.workspaceRoot) });
        return true;
      }

      if (method === "DELETE" && pathname === "/api/agents") {
        const body = await readJsonBody(req);
        const id = path.basename(String(body.id ?? "").trim());
        const scope = body.scope === "project" ? "project" : "user";
        if (!id) {
          sendJson(res, 400, { error: "缺少 Agent ID" });
          return true;
        }
        const file = path.join(
          scope === "project" ? getProjectAgentsDir(controller.config.workspaceRoot) : getUserAgentsDir(),
          `${id}.json`,
        );
        if (fs.existsSync(file)) fs.unlinkSync(file);
        sendJson(res, 200, { ok: true, agents: listAllAgentRoles(controller.config.workspaceRoot) });
        return true;
      }

      // 3. Cross-session Token Usage History (across all registered workspaces + global sessions)
      if (method === "GET" && pathname === "/api/usage/history") {
        const wsSessionDirs = ctx.workspaceRegistry
          .list()
          .map((w) => path.join(w.path, ".dancoder", "sessions"));
        sendJson(res, 200, aggregateUsageHistory([controller.config.sessionsDir, ...wsSessionDirs]));
        return true;
      }

      // 4. GitHub Releases Update Check
      if (method === "GET" && pathname === "/api/app/check-update") {
        const currentVersion = "0.1.0";
        try {
          const resp = await proxyFetch("https://api.github.com/repos/sunhy339/danCoder/releases/latest", {
            headers: {
              Accept: "application/vnd.github+json",
              "User-Agent": "DanCoder-Desktop",
            },
            signal: AbortSignal.timeout(6000),
          });
          if (resp.status === 404) {
            sendJson(res, 200, {
              ok: true,
              currentVersion,
              latestVersion: currentVersion,
              hasUpdate: false,
              releaseUrl: "https://github.com/sunhy339/danCoder/releases",
              message: "当前已是最新版本（GitHub 尚未发布新 Release）",
            });
            return true;
          }
          if (!resp.ok) {
            sendJson(res, 200, {
              ok: false,
              currentVersion,
              error: `检查更新失败 (HTTP ${resp.status})`,
            });
            return true;
          }
          const json = (await resp.json()) as { tag_name?: string; html_url?: string; body?: string };
          const latestVersion = String(json.tag_name || currentVersion).replace(/^v/i, "");
          sendJson(res, 200, {
            ok: true,
            currentVersion,
            latestVersion,
            hasUpdate: latestVersion !== currentVersion,
            releaseUrl: json.html_url || "https://github.com/sunhy339/danCoder/releases",
            notes: (json.body || "").slice(0, 600),
          });
        } catch (err) {
          sendJson(res, 200, {
            ok: false,
            currentVersion,
            error: `网络检查失败: ${(err as Error).message}`,
          });
        }
        return true;
      }

      // 5. Terminal Settings
      if (method === "GET" && pathname === "/api/terminal/config") {
        sendJson(res, 200, {
          config: loadTerminalConfig(),
          availableShells: detectAvailableShells(),
        });
        return true;
      }

      if (method === "POST" && pathname === "/api/terminal/config") {
        const body = await readJsonBody(req);
        const allowedShells = new Set<TerminalShellPref>(["auto", "powershell", "pwsh", "cmd", "git-bash"]);
        const shell = allowedShells.has(body.shell as TerminalShellPref)
          ? (body.shell as TerminalShellPref)
          : undefined;
        const fontSize = typeof body.fontSize === "number" ? body.fontSize : Number(body.fontSize);
        const fontFamily = typeof body.fontFamily === "string" ? body.fontFamily : undefined;
        const updated = saveTerminalConfig({
          shell,
          fontSize: Number.isFinite(fontSize) ? fontSize : undefined,
          fontFamily,
        });
        sendJson(res, 200, {
          ok: true,
          config: updated,
          availableShells: detectAvailableShells(),
        });
        return true;
      }

      // 6. Doctor 1-Click Environment & Connectivity Health Check
      if (method === "GET" && pathname === "/api/doctor") {
        const checks: Array<{
          id: string;
          label: string;
          status: "pass" | "warn" | "fail";
          detail: string;
        }> = [];

        // 1. Node runtime
        checks.push({
          id: "node",
          label: "Node.js 运行时",
          status: "pass",
          detail: `${process.version} (${process.platform} ${process.arch})`,
        });

        // 2. Git CLI
        try {
          const gitVer = execFileSync("git", ["--version"], { encoding: "utf8", timeout: 3000 }).trim();
          checks.push({ id: "git", label: "Git 版本控制", status: "pass", detail: gitVer });
        } catch {
          checks.push({ id: "git", label: "Git 版本控制", status: "warn", detail: "未检测到 git 命令（分支与 Worktree 功能将受限）" });
        }

        // 3. Workspace access
        const ws = controller.config.workspaceRoot;
        try {
          fs.accessSync(ws, fs.constants.R_OK | fs.constants.W_OK);
          checks.push({ id: "workspace", label: "工作区读写权限", status: "pass", detail: ws });
        } catch {
          checks.push({ id: "workspace", label: "工作区读写权限", status: "fail", detail: `无法读写目录: ${ws}` });
        }

        // 4. Local config storage (~/.dancoder)
        const homeCfgDir = path.join(os.homedir(), ".dancoder");
        try {
          fs.mkdirSync(homeCfgDir, { recursive: true });
          fs.accessSync(homeCfgDir, fs.constants.R_OK | fs.constants.W_OK);
          checks.push({ id: "storage", label: "本地配置目录", status: "pass", detail: homeCfgDir });
        } catch {
          checks.push({ id: "storage", label: "本地配置目录", status: "fail", detail: `无法访问 ${homeCfgDir}` });
        }

        // 5. Active provider config
        const hasKey = Boolean(controller.config.apiKey && controller.config.apiKey.trim());
        const proxyLabel =
          controller.config.proxyMode === "direct"
            ? "直连"
            : controller.config.proxyMode === "custom" && controller.config.proxyUrl
              ? `代理 ${controller.config.proxyUrl}`
              : "跟随系统";
        checks.push({
          id: "provider",
          label: "模型服务配置",
          status: hasKey && controller.config.baseUrl ? "pass" : "warn",
          detail: hasKey
            ? `${controller.config.protocol ?? "openai"} · ${controller.config.model} · ${proxyLabel}`
            : "尚未配置 API Key，请在「模型配置」中填写",
        });

        // 6. Active provider live connectivity ping
        if (controller.config.baseUrl) {
          const startedAt = Date.now();
          try {
            const cleanBase = controller.config.baseUrl.replace(/\/+$/, "").replace(/\/responses$/, "");
            let probeUrl = cleanBase.endsWith("/models") ? cleanBase : `${cleanBase}/models`;
            const headers: Record<string, string> = { Accept: "application/json" };
            const proto = controller.config.protocol ?? "openai";
            if (proto === "anthropic") {
              if (controller.config.apiKey) headers["x-api-key"] = controller.config.apiKey;
              headers["anthropic-version"] = "2023-06-01";
            } else if (proto === "gemini") {
              if (controller.config.apiKey) headers["x-goog-api-key"] = controller.config.apiKey;
            } else if (proto === "azure-openai") {
              if (controller.config.apiKey) headers["api-key"] = controller.config.apiKey;
            } else if (controller.config.apiKey) {
              headers["Authorization"] = `Bearer ${controller.config.apiKey}`;
            }
            const resp = await proxyFetch(
              probeUrl,
              { method: "GET", headers, signal: AbortSignal.timeout(4500) },
              { proxyMode: controller.config.proxyMode, proxyUrl: controller.config.proxyUrl },
            );
            const ms = Date.now() - startedAt;
            if (resp.ok) {
              checks.push({
                id: "provider_ping",
                label: "模型接口连通性",
                status: "pass",
                detail: `HTTP ${resp.status} · 延迟 ${ms}ms`,
              });
            } else {
              checks.push({
                id: "provider_ping",
                label: "模型接口连通性",
                status: "warn",
                detail: `HTTP ${resp.status} (${ms}ms) — 请检查 API Key 或接口路径`,
              });
            }
          } catch (err) {
            checks.push({
              id: "provider_ping",
              label: "模型接口连通性",
              status: "fail",
              detail: `连接异常: ${(err as Error).message}`,
            });
          }
        }

        sendJson(res, 200, {
          ok: checks.every((c) => c.status !== "fail"),
          checkedAt: Date.now(),
          checks,
        });
        return true;
      }

      // 7. IM Integration (Telegram Bot + Feishu / DingTalk / WeCom Webhooks)
      if (method === "GET" && pathname === "/api/im/status") {
        sendJson(res, 200, ctx.imBotManager.getStatus());
        return true;
      }

      if (method === "POST" && pathname === "/api/im/config") {
        const body = await readJsonBody(req);
        const status = await ctx.imBotManager.updateConfig(body as Record<string, unknown>);
        sendJson(res, 200, status);
        return true;
      }

      if (method === "POST" && pathname === "/api/im/test") {
        const body = await readJsonBody(req);
        const ch = String(body.channel ?? "");
        if (ch !== "telegram" && ch !== "feishu" && ch !== "feishu-bot" && ch !== "dingtalk" && ch !== "wecom") {
          sendJson(res, 400, { ok: false, error: "Unsupported IM channel" });
          return true;
        }
        const result = await ctx.imBotManager.testChannel(ch);
        sendJson(res, 200, { ...result, status: ctx.imBotManager.getStatus() });
        return true;
      }

      if (method === "POST" && pathname === "/api/im/telegram/stop") {
        ctx.imBotManager.stopTelegram();
        sendJson(res, 200, { ok: true, status: ctx.imBotManager.getStatus() });
        return true;
      }

      if (method === "POST" && pathname === "/api/im/feishu-bot/stop") {
        ctx.imBotManager.stopFeishuBot();
        sendJson(res, 200, { ok: true, status: ctx.imBotManager.getStatus() });
        return true;
      }

      // 8. Computer Use (Native Windows Desktop Control)
      if (method === "GET" && pathname === "/api/computer-use/status") {
        sendJson(res, 200, {
          ...loadComputerUseConfig(),
          platform: process.platform,
          supported: process.platform === "win32",
        });
        return true;
      }

      if (method === "POST" && pathname === "/api/computer-use/config") {
        const body = await readJsonBody(req);
        const updated = saveComputerUseConfig({
          enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
          requireApproval: typeof body.requireApproval === "boolean" ? body.requireApproval : undefined,
        });
        controller.refreshToolPipeline();
        sendJson(res, 200, {
          ...updated,
          platform: process.platform,
          supported: process.platform === "win32",
        });
        return true;
      }

      // 9. General Settings (Global Proxy, Send Key, Chat Font Size, Notifications, Default Editor, Keep Awake, WebSearch)
      const generalConfigPath = path.join(os.homedir(), ".dancoder", "general-config.json");
      const defaultGeneralConfig = {
        globalProxyUrl: "",
        sendKey: "enter" as "enter" | "ctrl-enter",
        chatFontSize: "normal" as "compact" | "normal" | "comfortable",
        desktopNotify: true,
        soundNotify: false,
        defaultEditor: "vscode" as "vscode" | "cursor" | "windsurf" | "explorer",
        keepAwake: false,
        autoLaunch: false,
        tavilyApiKey: controller.config.webSearch?.tavilyApiKey ?? "",
        braveApiKey: controller.config.webSearch?.braveApiKey ?? "",
        searxngUrl: controller.config.webSearch?.searxngUrl ?? "",
      };
      const readGeneralConfig = () => {
        try {
          if (!fs.existsSync(generalConfigPath)) return { ...defaultGeneralConfig };
          const raw = JSON.parse(fs.readFileSync(generalConfigPath, "utf8")) as Partial<typeof defaultGeneralConfig>;
          return {
            globalProxyUrl: typeof raw.globalProxyUrl === "string" ? raw.globalProxyUrl.trim() : "",
            sendKey: raw.sendKey === "ctrl-enter" ? ("ctrl-enter" as const) : ("enter" as const),
            chatFontSize:
              raw.chatFontSize === "compact" || raw.chatFontSize === "comfortable"
                ? raw.chatFontSize
                : ("normal" as const),
            desktopNotify: typeof raw.desktopNotify === "boolean" ? raw.desktopNotify : true,
            soundNotify: typeof raw.soundNotify === "boolean" ? raw.soundNotify : false,
            defaultEditor:
              raw.defaultEditor === "cursor" ||
              raw.defaultEditor === "windsurf" ||
              raw.defaultEditor === "explorer"
                ? raw.defaultEditor
                : ("vscode" as const),
            keepAwake: typeof raw.keepAwake === "boolean" ? raw.keepAwake : false,
            autoLaunch: typeof raw.autoLaunch === "boolean" ? raw.autoLaunch : false,
            tavilyApiKey:
              typeof raw.tavilyApiKey === "string"
                ? raw.tavilyApiKey.trim()
                : (controller.config.webSearch?.tavilyApiKey ?? ""),
            braveApiKey:
              typeof raw.braveApiKey === "string"
                ? raw.braveApiKey.trim()
                : (controller.config.webSearch?.braveApiKey ?? ""),
            searxngUrl:
              typeof raw.searxngUrl === "string"
                ? raw.searxngUrl.trim()
                : (controller.config.webSearch?.searxngUrl ?? ""),
          };
        } catch {
          return { ...defaultGeneralConfig };
        }
      };

      if (method === "GET" && pathname === "/api/general/config") {
        const cfg = readGeneralConfig();
        setGlobalProxyUrl(cfg.globalProxyUrl);
        sendJson(res, 200, cfg);
        return true;
      }

      if (method === "POST" && pathname === "/api/general/config") {
        const body = await readJsonBody(req);
        const cur = readGeneralConfig();
        const next = {
          globalProxyUrl:
            typeof body.globalProxyUrl === "string" ? body.globalProxyUrl.trim() : cur.globalProxyUrl,
          sendKey:
            body.sendKey === "ctrl-enter" || body.sendKey === "enter" ? body.sendKey : cur.sendKey,
          chatFontSize:
            body.chatFontSize === "compact" ||
            body.chatFontSize === "normal" ||
            body.chatFontSize === "comfortable"
              ? body.chatFontSize
              : cur.chatFontSize,
          desktopNotify:
            typeof body.desktopNotify === "boolean" ? body.desktopNotify : cur.desktopNotify,
          soundNotify: typeof body.soundNotify === "boolean" ? body.soundNotify : cur.soundNotify,
          defaultEditor:
            body.defaultEditor === "vscode" ||
            body.defaultEditor === "cursor" ||
            body.defaultEditor === "windsurf" ||
            body.defaultEditor === "explorer"
              ? body.defaultEditor
              : cur.defaultEditor,
          keepAwake: typeof body.keepAwake === "boolean" ? body.keepAwake : cur.keepAwake,
          autoLaunch: typeof body.autoLaunch === "boolean" ? body.autoLaunch : cur.autoLaunch,
          tavilyApiKey: typeof body.tavilyApiKey === "string" ? body.tavilyApiKey.trim() : cur.tavilyApiKey,
          braveApiKey: typeof body.braveApiKey === "string" ? body.braveApiKey.trim() : cur.braveApiKey,
          searxngUrl: typeof body.searxngUrl === "string" ? body.searxngUrl.trim() : cur.searxngUrl,
        };
        fs.mkdirSync(path.dirname(generalConfigPath), { recursive: true });
        fs.writeFileSync(generalConfigPath, JSON.stringify(next, null, 2), "utf8");
        setGlobalProxyUrl(next.globalProxyUrl);
        const wsChanged =
          next.tavilyApiKey !== cur.tavilyApiKey ||
          next.braveApiKey !== cur.braveApiKey ||
          next.searxngUrl !== cur.searxngUrl;
        if (wsChanged) {
          controller.config.webSearch = {
            tavilyApiKey: next.tavilyApiKey || undefined,
            braveApiKey: next.braveApiKey || undefined,
            searxngUrl: next.searxngUrl || undefined,
          };
          controller.refreshToolPipeline();
        }
        sendJson(res, 200, next);
        return true;
      }

      return false;
}
