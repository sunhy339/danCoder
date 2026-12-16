import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { HookCommandRule, McpServerConfig } from "../contracts/types.js";
import { proxyFetch } from "../core/proxyFetch.js";

const SAFE_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export const pluginBundleConfigFieldSchema = z.object({
  key: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Config key must be a valid identifier"),
  label: z.string().min(1),
  description: z.string().optional(),
  required: z.boolean().optional(),
  secret: z.boolean().optional(),
  default: z.string().optional(),
});

const bundleSkillSchema = z
  .object({
    name: z.string().regex(SAFE_SLUG_RE),
    path: z.string().min(1).optional(),
    content: z.string().min(1).optional(),
  })
  .refine((v) => Boolean(v.path) || Boolean(v.content), {
    message: "Each bundled skill must provide either 'path' or 'content'.",
  });

const bundleMcpSchema = z.object({
  name: z.string().regex(SAFE_SLUG_RE),
  transport: z.enum(["stdio", "http"]).optional().default("stdio"),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string()).optional(),
  url: z.string().optional(),
  headers: z.record(z.string()).optional(),
});

const bundleHookSchema = z.object({
  event: z.enum([
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "PostToolUse",
    "PostToolUseFailure",
    "PreCompact",
    "PostCompact",
    "SubagentStart",
    "SubagentStop",
    "Stop",
  ]),
  matcher: z.string().optional(),
  command: z.string().min(1),
  timeoutMs: z.number().int().positive().max(120_000).optional(),
});

const bundleAgentSchema = z.object({
  name: z.string().regex(SAFE_SLUG_RE),
  description: z.string().min(1),
  systemPrompt: z.string().min(1),
  readOnly: z.boolean().optional().default(false),
  model: z.string().optional(),
  tools: z.array(z.string()).optional(),
  disallowedTools: z.array(z.string()).optional(),
});

export const pluginBundleManifestSchema = z.object({
  name: z.string().regex(SAFE_SLUG_RE, "Plugin bundle name must be a safe slug"),
  version: z.string().min(1).default("1.0.0"),
  description: z.string().min(1),
  author: z.string().optional(),
  configSchema: z.array(pluginBundleConfigFieldSchema).optional().default([]),
  skills: z.array(bundleSkillSchema).optional().default([]),
  mcpServers: z.array(bundleMcpSchema).optional().default([]),
  hooks: z.array(bundleHookSchema).optional().default([]),
  agents: z.array(bundleAgentSchema).optional().default([]),
});

export type PluginBundleConfigField = z.infer<typeof pluginBundleConfigFieldSchema>;
export type PluginBundleManifest = z.infer<typeof pluginBundleManifestSchema>;

export interface ParsedGitHubSource {
  kind: "github";
  owner: string;
  repo: string;
  branch?: string;
  subpath?: string;
}

export interface ParsedLocalSource {
  kind: "local";
  dirAbs: string;
}

export type ParsedBundleSource = ParsedGitHubSource | ParsedLocalSource;

export interface InstalledBundleRecord {
  slug: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  source: string;
  installedAt: number;
  configSchema: PluginBundleConfigField[];
  /** Stored with secret fields masked in UI responses */
  configValues: Record<string, string>;
  ownedSkills: string[];
  ownedMcpNames: string[];
  ownedHooks: Array<{ event: string; command: string; matcher?: string }>;
  ownedAgentIds: string[];
}

export function parseBundleSource(raw: string): ParsedBundleSource | { error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { error: "请提供 GitHub 仓库地址（如 owner/repo 或 https://github.com/owner/repo）或本地目录路径。" };

  // GitHub full URL (with optional /tree/<branch>/<subpath>)
  const ghUrl = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/tree\/([^/]+)(?:\/(.*))?)?\/?$/i.exec(
    trimmed,
  );
  if (ghUrl) {
    return {
      kind: "github",
      owner: ghUrl[1]!,
      repo: ghUrl[2]!,
      branch: ghUrl[3] || undefined,
      subpath: ghUrl[4]?.replace(/^\/+|\/+$/g, "") || undefined,
    };
  }

  // Local path check first if it looks like an absolute or relative filesystem path
  if (
    path.isAbsolute(trimmed) ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    trimmed.startsWith(".\\") ||
    trimmed.startsWith("..\\") ||
    fs.existsSync(trimmed)
  ) {
    const abs = path.resolve(trimmed);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
      return { error: `本地插件包目录不存在：${abs}` };
    }
    return { kind: "local", dirAbs: abs };
  }

  // GitHub shorthand: owner/repo or owner/repo/subpath
  const shortM = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\/(.+))?$/.exec(trimmed);
  if (shortM) {
    return {
      kind: "github",
      owner: shortM[1]!,
      repo: shortM[2]!,
      subpath: shortM[3]?.replace(/^\/+|\/+$/g, "") || undefined,
    };
  }

  return { error: `无法识别的插件包来源："${trimmed}"。支持 owner/repo、GitHub URL 或本地目录路径。` };
}

export function substituteTemplateVars(input: string, vars: Record<string, string>): string {
  return input.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (_m, key: string) => {
    return Object.prototype.hasOwnProperty.call(vars, key) ? vars[key]! : "";
  });
}

function isSafeRelativeAssetPath(rel: string): boolean {
  const norm = rel.replace(/\\/g, "/");
  if (norm.startsWith("/") || /^[A-Za-z]:/.test(norm)) return false;
  const parts = norm.split("/");
  return !parts.some((p) => p === "..");
}

const MANIFEST_CANDIDATES = ["plugin.json", ".dancoder-plugin/plugin.json", ".claude-plugin/plugin.json"];

export async function inspectBundleSource(source: string): Promise<
  | {
      ok: true;
      parsed: ParsedBundleSource;
      manifest: PluginBundleManifest;
      resolvedBranch?: string;
    }
  | { ok: false; error: string }
> {
  const parsed = parseBundleSource(source);
  if ("error" in parsed) return { ok: false, error: parsed.error };

  if (parsed.kind === "local") {
    let rawJson: string | null = null;
    for (const rel of MANIFEST_CANDIDATES) {
      const candidate = path.join(parsed.dirAbs, rel);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        rawJson = fs.readFileSync(candidate, "utf8");
        break;
      }
    }
    if (!rawJson) {
      return {
        ok: false,
        error: `在目录 ${parsed.dirAbs} 中未找到 plugin.json（或 .dancoder-plugin/plugin.json）。`,
      };
    }
    try {
      const validated = pluginBundleManifestSchema.parse(JSON.parse(rawJson));
      return { ok: true, parsed, manifest: validated };
    } catch (err) {
      return { ok: false, error: `plugin.json 校验失败：${(err as Error).message}` };
    }
  }

  // GitHub remote probe
  const branches = parsed.branch ? [parsed.branch] : ["main", "master"];
  const prefix = parsed.subpath ? `${parsed.subpath}/` : "";
  let lastErr = "";

  for (const br of branches) {
    for (const candidate of MANIFEST_CANDIDATES) {
      const url = `https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${br}/${prefix}${candidate}`;
      try {
        const res = await proxyFetch(url, { headers: { "User-Agent": "DanCoder-PluginBundle/1.0" } });
        if (!res.ok) {
          lastErr = `HTTP ${res.status} (${url})`;
          continue;
        }
        const text = await res.text();
        const validated = pluginBundleManifestSchema.parse(JSON.parse(text));
        return { ok: true, parsed, manifest: validated, resolvedBranch: br };
      } catch (err) {
        lastErr = (err as Error).message;
      }
    }
  }
  return {
    ok: false,
    error: `未能从 GitHub 加载 plugin.json（${parsed.owner}/${parsed.repo}）：${lastErr || "文件不存在"}`,
  };
}

async function resolveSkillContent(
  parsed: ParsedBundleSource,
  resolvedBranch: string | undefined,
  skillPath: string,
): Promise<string> {
  if (!isSafeRelativeAssetPath(skillPath)) {
    throw new Error(`Unsafe skill asset path: ${skillPath}`);
  }
  if (parsed.kind === "local") {
    const abs = path.resolve(parsed.dirAbs, skillPath);
    const rootNorm = path.resolve(parsed.dirAbs) + path.sep;
    if (!abs.startsWith(rootNorm)) {
      throw new Error(`Skill path escapes bundle directory: ${skillPath}`);
    }
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
      const md = path.join(abs, "SKILL.md");
      if (!fs.existsSync(md)) throw new Error(`Missing SKILL.md inside ${skillPath}`);
      return fs.readFileSync(md, "utf8");
    }
    if (!fs.existsSync(abs)) throw new Error(`Skill file not found: ${skillPath}`);
    return fs.readFileSync(abs, "utf8");
  }

  const br = resolvedBranch || parsed.branch || "main";
  const prefix = parsed.subpath ? `${parsed.subpath}/` : "";
  const cleanRel = skillPath.replace(/^\.\/+/, "");
  const tryUrls = cleanRel.toLowerCase().endsWith(".md")
    ? [`https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${br}/${prefix}${cleanRel}`]
    : [`https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${br}/${prefix}${cleanRel.replace(/\/+$/, "")}/SKILL.md`];

  for (const url of tryUrls) {
    const res = await proxyFetch(url, { headers: { "User-Agent": "DanCoder-PluginBundle/1.0" } });
    if (res.ok) return await res.text();
  }
  throw new Error(`Failed to fetch bundled skill "${skillPath}" from GitHub.`);
}

function readWorkspaceSettingsJson(workspaceRoot: string): Record<string, unknown> {
  const file = path.join(workspaceRoot, ".dancoder", "settings.json");
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function writeWorkspaceSettingsJson(workspaceRoot: string, data: Record<string, unknown>): void {
  const file = path.join(workspaceRoot, ".dancoder", "settings.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

function getBundlesDir(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".dancoder", "bundles");
}

export async function installPluginBundle(
  workspaceRoot: string,
  source: string,
  rawConfigValues: Record<string, string> = {},
): Promise<{ ok: true; record: InstalledBundleRecord } | { ok: false; error: string }> {
  const inspected = await inspectBundleSource(source);
  if (!inspected.ok) return inspected;

  const { parsed, manifest, resolvedBranch } = inspected;
  const slug = manifest.name.toLowerCase();

  // Build resolved config values and validate required fields
  const resolvedVars: Record<string, string> = {};
  for (const field of manifest.configSchema) {
    const val = (rawConfigValues[field.key] ?? field.default ?? "").trim();
    if (field.required && !val) {
      return { ok: false, error: `缺少必填配置参数：${field.label} (${field.key})` };
    }
    resolvedVars[field.key] = val;
  }

  // Fetch/resolve all skill assets BEFORE uninstalling any prior version so network failures never wipe an installed bundle
  const resolvedSkills: Array<{ name: string; content: string }> = [];
  for (const sk of manifest.skills) {
    const content = sk.content
      ? substituteTemplateVars(sk.content, resolvedVars)
      : await resolveSkillContent(parsed, resolvedBranch, sk.path!);
    resolvedSkills.push({ name: sk.name, content });
  }

  // If upgrading an existing bundle, uninstall its prior owned assets first for clean idempotency
  if (fs.existsSync(path.join(getBundlesDir(workspaceRoot), slug, "installed.json"))) {
    uninstallPluginBundle(workspaceRoot, slug);
  }

  const ownedSkills: string[] = [];
  const ownedMcpNames: string[] = [];
  const ownedHooks: Array<{ event: string; command: string; matcher?: string }> = [];
  const ownedAgentIds: string[] = [];

  // 1. Install bundled Skills
  for (const sk of resolvedSkills) {
    const skillFolder = `${slug}__${sk.name}`;
    const skillDir = path.join(workspaceRoot, ".dancoder", "skills", skillFolder);
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), sk.content, "utf8");
    ownedSkills.push(skillFolder);
  }

  // 2. Install bundled MCP servers & Hooks into workspace .dancoder/settings.json
  if (manifest.mcpServers.length > 0 || manifest.hooks.length > 0) {
    const settings = readWorkspaceSettingsJson(workspaceRoot);
    const existingMcps = Array.isArray(settings.mcpServers) ? (settings.mcpServers as McpServerConfig[]) : [];
    const nextMcps = [...existingMcps];

    for (const srv of manifest.mcpServers) {
      const mcpName = `${slug}_${srv.name}`;
      const built: McpServerConfig = {
        name: mcpName,
        ...(srv.command ? { command: substituteTemplateVars(srv.command, resolvedVars) } : {}),
        ...(srv.args ? { args: srv.args.map((a) => substituteTemplateVars(a, resolvedVars)) } : {}),
        ...(srv.env
          ? {
              env: Object.fromEntries(
                Object.entries(srv.env).map(([k, v]) => [k, substituteTemplateVars(v, resolvedVars)]),
              ),
            }
          : {}),
        ...(srv.url ? { url: substituteTemplateVars(srv.url, resolvedVars) } : {}),
        ...(srv.headers
          ? {
              headers: Object.fromEntries(
                Object.entries(srv.headers).map(([k, v]) => [k, substituteTemplateVars(v, resolvedVars)]),
              ),
            }
          : {}),
      };
      const idx = nextMcps.findIndex((m) => m.name === mcpName);
      if (idx >= 0) nextMcps[idx] = built;
      else nextMcps.push(built);
      ownedMcpNames.push(mcpName);
    }

    const existingHooks = Array.isArray(settings.hooks) ? (settings.hooks as HookCommandRule[]) : [];
    const nextHooks = [...existingHooks];
    for (const hk of manifest.hooks) {
      const rule: HookCommandRule = {
        event: hk.event,
        command: substituteTemplateVars(hk.command, resolvedVars),
        ...(hk.matcher ? { matcher: hk.matcher } : {}),
        ...(hk.timeoutMs ? { timeoutMs: hk.timeoutMs } : {}),
      };
      nextHooks.push(rule);
      ownedHooks.push({ event: rule.event, command: rule.command, matcher: rule.matcher });
    }

    settings.mcpServers = nextMcps;
    settings.hooks = nextHooks;
    writeWorkspaceSettingsJson(workspaceRoot, settings);
  }

  // 3. Install bundled SubAgent roles into .dancoder/agents/
  if (manifest.agents.length > 0) {
    const agentsDir = path.join(workspaceRoot, ".dancoder", "agents");
    fs.mkdirSync(agentsDir, { recursive: true });
    for (const ag of manifest.agents) {
      const agentId = `${slug}__${ag.name}`;
      const agentObj = {
        id: agentId,
        name: ag.name,
        description: ag.description,
        systemPrompt: substituteTemplateVars(ag.systemPrompt, resolvedVars),
        readOnly: ag.readOnly,
        model: ag.model || "inherit",
        reasoningEffort: "inherit",
        tools: ag.tools && ag.tools.length > 0 ? ag.tools : ag.readOnly ? ["read_file", "glob", "grep", "list_dir"] : ["*"],
        ...(ag.disallowedTools ? { disallowedTools: ag.disallowedTools } : {}),
        color: "blue",
        enabled: true,
      };
      fs.writeFileSync(path.join(agentsDir, `${agentId}.json`), JSON.stringify(agentObj, null, 2), "utf8");
      ownedAgentIds.push(agentId);
    }
  }

  // 4. Persist bundle installation receipt (secret values masked in receipt)
  const maskedConfig: Record<string, string> = {};
  for (const field of manifest.configSchema) {
    const val = resolvedVars[field.key] ?? "";
    maskedConfig[field.key] = field.secret && val ? "••••••" : val;
  }

  const record: InstalledBundleRecord = {
    slug,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    author: manifest.author,
    source,
    installedAt: Date.now(),
    configSchema: manifest.configSchema,
    configValues: maskedConfig,
    ownedSkills,
    ownedMcpNames,
    ownedHooks,
    ownedAgentIds,
  };

  const bundleDir = path.join(getBundlesDir(workspaceRoot), slug);
  fs.mkdirSync(bundleDir, { recursive: true });
  fs.writeFileSync(path.join(bundleDir, "installed.json"), JSON.stringify(record, null, 2), "utf8");

  return { ok: true, record };
}

export function listInstalledBundles(workspaceRoot: string): InstalledBundleRecord[] {
  const dir = getBundlesDir(workspaceRoot);
  if (!fs.existsSync(dir)) return [];
  const out: InstalledBundleRecord[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const receipt = path.join(dir, entry.name, "installed.json");
    if (!fs.existsSync(receipt)) continue;
    try {
      out.push(JSON.parse(fs.readFileSync(receipt, "utf8")) as InstalledBundleRecord);
    } catch {
      // skip corrupt receipt
    }
  }
  return out.sort((a, b) => b.installedAt - a.installedAt);
}

export function uninstallPluginBundle(
  workspaceRoot: string,
  slug: string,
): { ok: boolean; message?: string; error?: string } {
  const safeSlug = slug.trim().toLowerCase();
  if (!SAFE_SLUG_RE.test(safeSlug)) {
    return { ok: false, error: `无效的插件包标识：${slug}` };
  }
  const bundleDir = path.join(getBundlesDir(workspaceRoot), safeSlug);
  const receiptPath = path.join(bundleDir, "installed.json");
  if (!fs.existsSync(receiptPath)) {
    return { ok: false, error: `未找到已安装的复合插件包：${safeSlug}` };
  }

  let record: InstalledBundleRecord;
  try {
    record = JSON.parse(fs.readFileSync(receiptPath, "utf8")) as InstalledBundleRecord;
  } catch {
    return { ok: false, error: `插件包清单已损坏：${safeSlug}` };
  }

  const isStrictlyInside = (parentDir: string, candidate: string): boolean => {
    const rootResolved = path.resolve(parentDir);
    const targetResolved = path.resolve(candidate);
    const rel = path.relative(rootResolved, targetResolved);
    return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
  };

  // 1. Remove owned Skills (strictly confined inside .dancoder/skills/)
  const skillsRoot = path.join(workspaceRoot, ".dancoder", "skills");
  for (const skillFolder of record.ownedSkills ?? []) {
    if (!skillFolder || !SAFE_SLUG_RE.test(skillFolder)) continue;
    const skillDir = path.resolve(skillsRoot, skillFolder);
    if (!isStrictlyInside(skillsRoot, skillDir)) continue;
    if (fs.existsSync(skillDir)) {
      fs.rmSync(skillDir, { recursive: true, force: true });
    }
  }

  // 2. Remove owned MCP servers & Hooks from .dancoder/settings.json
  if ((record.ownedMcpNames?.length ?? 0) > 0 || (record.ownedHooks?.length ?? 0) > 0) {
    const settings = readWorkspaceSettingsJson(workspaceRoot);
    if (Array.isArray(settings.mcpServers) && record.ownedMcpNames?.length) {
      const ownedSet = new Set(record.ownedMcpNames);
      settings.mcpServers = (settings.mcpServers as McpServerConfig[]).filter((m) => !ownedSet.has(m.name));
    }
    if (Array.isArray(settings.hooks) && record.ownedHooks?.length) {
      const ownedHookKeys = new Set(
        record.ownedHooks.map((h) => `${h.event}|${h.matcher ?? ""}|${h.command}`),
      );
      settings.hooks = (settings.hooks as HookCommandRule[]).filter(
        (h) => !ownedHookKeys.has(`${h.event}|${h.matcher ?? ""}|${h.command}`),
      );
    }
    writeWorkspaceSettingsJson(workspaceRoot, settings);
  }

  // 3. Remove owned SubAgent JSON files (strictly confined inside .dancoder/agents/)
  const agentsRoot = path.join(workspaceRoot, ".dancoder", "agents");
  for (const agentId of record.ownedAgentIds ?? []) {
    if (!agentId || !SAFE_SLUG_RE.test(agentId)) continue;
    const agentFile = path.resolve(agentsRoot, `${agentId}.json`);
    if (!isStrictlyInside(agentsRoot, agentFile)) continue;
    if (fs.existsSync(agentFile)) {
      fs.rmSync(agentFile, { force: true });
    }
  }

  // 4. Remove bundle receipt folder
  fs.rmSync(bundleDir, { recursive: true, force: true });

  return {
    ok: true,
    message: `已卸载复合插件包「${record.name}」及其关联的 ${record.ownedSkills.length} 技能、${record.ownedMcpNames.length} MCP、${record.ownedHooks.length} Hook、${record.ownedAgentIds.length} 子代理。`,
  };
}
