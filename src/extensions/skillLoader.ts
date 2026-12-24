import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { HookCommandRule, HookEventName, ToolDefinition } from "../contracts/types.js";
import { isWorkspaceTrusted } from "../core/workspaceTrust.js";
import type { KnowledgeTelemetryStore } from "./knowledgeTelemetry.js";

const VALID_HOOK_EVENTS = new Set<HookEventName>([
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
]);

export interface SkillMeta {
  name: string;
  description: string;
  filePath: string;
  scope: "project" | "user";
  source?: string;
  /** Optional path globs from frontmatter (`paths:` / `globs:`). When set, the skill auto-activates when files matching any glob are touched. */
  paths?: string[];
  /** Optional session-scoped hooks declared in SKILL.md frontmatter (`hooks:`). */
  hooks?: HookCommandRule[];
}

const MAX_SKILL_BODY_CHARS = 128 * 1024;
const MAX_LISTING_DESC_CHARS = 80;
const MAX_CATALOG_CHARS = 3_600;

function globToSkillRegExp(pattern: string): RegExp {
  const normalized = pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  let re = "^";
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        i += 1;
        if (normalized[i + 1] === "/") {
          i += 1;
          re += "(?:.*/)?";
        } else {
          re += ".*";
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else if (".+^${}()|[]\\".includes(ch)) {
      re += "\\" + ch;
    } else {
      re += ch;
    }
  }
  re += "$";
  return new RegExp(re, "i");
}

function parsePathsList(rawVal: string, blockLines?: string[]): string[] {
  const items: string[] = [];
  if (blockLines && blockLines.length > 0) {
    for (const ln of blockLines) {
      const m = /^-\s+(.+)$/.exec(ln.trim());
      const v = (m ? m[1] : ln).trim().replace(/^["']|["']$/g, "");
      if (v) items.push(v);
    }
  } else if (rawVal) {
    const inner = rawVal.replace(/^\[|\]$/g, "");
    for (const part of inner.split(",")) {
      const v = part.trim().replace(/^["']|["']$/g, "");
      if (v) items.push(v);
    }
  }
  return [...new Set(items)];
}

function parseHooksBlock(blockLines: string[], skillSource: string): HookCommandRule[] {
  const rules: HookCommandRule[] = [];
  let current: Partial<HookCommandRule> | null = null;

  const flush = () => {
    if (current && current.event && current.command) {
      rules.push({
        event: current.event,
        command: current.command,
        matcher: current.matcher,
        timeoutMs: current.timeoutMs,
        once: current.once,
        source: skillSource,
      });
    }
    current = null;
  };

  for (const rawLine of blockLines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const isNewItem = trimmed.startsWith("-");
    const kvLine = isNewItem ? trimmed.slice(1).trim() : trimmed;
    if (isNewItem) flush();
    if (!current) current = {};
    const colon = kvLine.indexOf(":");
    if (colon === -1) continue;
    const k = kvLine.slice(0, colon).trim().toLowerCase();
    const v = kvLine.slice(colon + 1).trim().replace(/^["']|["']$/g, "");
    if (k === "event" && VALID_HOOK_EVENTS.has(v as HookEventName)) {
      current.event = v as HookEventName;
    } else if (k === "matcher" && v) {
      current.matcher = v;
    } else if (k === "command" && v) {
      current.command = v;
    } else if (k === "once") {
      current.once = v.toLowerCase() === "true";
    } else if (k === "timeoutms" || k === "timeout_ms") {
      const n = Number.parseInt(v, 10);
      if (Number.isFinite(n) && n > 0) current.timeoutMs = n;
    }
  }
  flush();
  return rules;
}

function parseFrontmatter(raw: string): {
  name?: string;
  description?: string;
  paths?: string[];
  hooks?: HookCommandRule[];
  body: string;
} {
  const normalized = raw.replace(/^\uFEFF/, "");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(normalized);
  if (!match) return { body: normalized };

  const yamlBlock = match[1];
  const body = match[2];
  let name: string | undefined;
  let description: string | undefined;
  let paths: string[] | undefined;
  let hookLines: string[] | undefined;

  const lines = yamlBlock.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s/.test(line) || !line.trim()) continue;
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const rawVal = line.slice(idx + 1).trim();

    if (key === "paths" || key === "globs") {
      if (!rawVal) {
        const listLines: string[] = [];
        while (i + 1 < lines.length && (/^\s+-\s+/.test(lines[i + 1]) || lines[i + 1].trim() === "")) {
          i++;
          if (lines[i].trim()) listLines.push(lines[i]);
        }
        const parsedList = parsePathsList("", listLines);
        if (parsedList.length > 0) paths = parsedList;
      } else {
        const parsedList = parsePathsList(rawVal);
        if (parsedList.length > 0) paths = parsedList;
      }
      continue;
    }

    if (key === "hooks" && !rawVal) {
      const collected: string[] = [];
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || lines[i + 1].trim() === "")) {
        i++;
        if (lines[i].trim()) collected.push(lines[i]);
      }
      if (collected.length > 0) hookLines = collected;
      continue;
    }

    let val: string;
    if (/^[|>][+-]?$/.test(rawVal)) {
      const folded = rawVal.startsWith(">");
      const blockLines: string[] = [];
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || lines[i + 1].trim() === "")) {
        i++;
        blockLines.push(lines[i].trim());
      }
      val = (folded ? blockLines.join(" ") : blockLines.join("\n")).trim();
    } else {
      val = rawVal.replace(/^["']|["']$/g, "");
    }

    if (key === "name") name = val;
    if (key === "description") description = val;
  }

  const hooks = hookLines ? parseHooksBlock(hookLines, `skill:${name || "unknown"}`) : undefined;
  return { name, description, paths, hooks: hooks && hooks.length > 0 ? hooks : undefined, body };
}

/**
 * Node: skill_loader
 * Discovers SKILL.md files from project (.dancoder/skills, .agents/skills) and user (~/.dancoder/skills),
 * injects a concise catalog into the stable system prompt, and provides on-demand loading.
 */
export class SkillLoader {
  private skills = new Map<string, SkillMeta>();
  private activatedConditionalSkills = new Set<string>();
  private telemetry?: KnowledgeTelemetryStore;
  private lastReloadAt = 0;
  private cachedPromptSection: string | undefined = undefined;

  setTelemetry(telemetry: KnowledgeTelemetryStore): void {
    this.telemetry = telemetry;
  }
  /** Ordered list of all skill names activated in the current session (via load_skill or path match), preserved across compactions. */
  private invokedSkillOrder: string[] = [];
  /** Skills whose full body is currently present in active (uncompacted) conversation context. */
  private loadedInActiveContext = new Set<string>();

  constructor(private readonly workspaceRoot: string) {
    this.reload();
  }

  resetSessionActivations(): void {
    this.activatedConditionalSkills.clear();
    this.invokedSkillOrder = [];
    this.loadedInActiveContext.clear();
  }

  recordSkillInvoked(name: string): void {
    const key = name.toLowerCase();
    if (!this.skills.has(key)) return;
    if (!this.invokedSkillOrder.includes(key)) {
      this.invokedSkillOrder.push(key);
    }
  }

  /** Marks a skill as both invoked in this session AND fully loaded in the current uncompacted context. */
  recordSkillLoadedInContext(name: string): void {
    const key = name.toLowerCase();
    if (!this.skills.has(key)) return;
    this.recordSkillInvoked(key);
    this.loadedInActiveContext.add(key);
  }

  isSkillLoadedInContext(name: string): boolean {
    return this.loadedInActiveContext.has(name.toLowerCase());
  }

  getInvokedSkillNames(): string[] {
    return [...this.invokedSkillOrder];
  }

  getActivatedConditionalSkillNames(): string[] {
    return [...this.activatedConditionalSkills];
  }

  /**
   * Builds a bounded restoration block of skills activated in the current session so
   * post-compaction durable anchors preserve active workflow rules across auto/manual compacts.
   */
  buildPostCompactSkillsRestoration(options?: {
    maxPerSkillChars?: number;
    maxTotalChars?: number;
  }): string | null {
    if (this.invokedSkillOrder.length === 0) return null;
    const maxPer = options?.maxPerSkillChars ?? 2_500;
    const maxTotal = options?.maxTotalChars ?? 6_000;
    const blocks: string[] = [];
    let total = 0;

    for (const name of this.invokedSkillOrder) {
      if (total >= maxTotal) {
        this.loadedInActiveContext.delete(name);
        continue;
      }
      const body = this.readSkillBody(name);
      if (!body) continue;
      const cap = Math.min(maxPer, maxTotal - total);
      if (cap < 200) {
        this.loadedInActiveContext.delete(name);
        continue;
      }
      const truncated = body.length > cap;
      if (truncated) this.loadedInActiveContext.delete(name);
      const snippet = truncated
        ? `${body.slice(0, cap)}\n... [truncated; call load_skill("${name}") if full text is needed]`
        : body;
      blocks.push(`<restored-skill name="${name}">\n${snippet}\n</restored-skill>`);
      total += snippet.length;
    }

    if (blocks.length === 0) return null;
    return `Active Session Skills (preserved across compaction):\n${blocks.join("\n\n")}`;
  }

  reloadIfStale(ttlMs = 30_000): void {
    if (Date.now() - this.lastReloadAt >= ttlMs) {
      this.reload();
    }
  }

  reload(): void {
    this.skills.clear();
    this.cachedPromptSection = undefined;
    this.lastReloadAt = Date.now();

    const home = os.homedir();
    const roots: Array<{ dir: string; scope: "user" | "project"; source: string }> = [
      { dir: path.join(home, ".codex", "skills"), scope: "user", source: "~/.codex/skills" },
      { dir: path.join(home, ".claude", "skills"), scope: "user", source: "~/.claude/skills" },
      { dir: path.join(home, ".agents", "skills"), scope: "user", source: "~/.agents/skills" },
      { dir: path.join(home, ".dancoder", "skills"), scope: "user", source: "~/.dancoder/skills" },
      { dir: path.join(this.workspaceRoot, ".claude", "skills"), scope: "project", source: ".claude/skills" },
      { dir: path.join(this.workspaceRoot, ".agents", "skills"), scope: "project", source: ".agents/skills" },
      { dir: path.join(this.workspaceRoot, ".dancoder", "skills"), scope: "project", source: ".dancoder/skills" },
    ];

    const workspaceTrusted = isWorkspaceTrusted(this.workspaceRoot);
    for (const { dir, scope, source } of roots) {
      if (!fs.existsSync(dir)) continue;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
        const skillFile = path.join(dir, ent.name, "SKILL.md");
        if (!fs.existsSync(skillFile)) continue;
        try {
          const raw = fs.readFileSync(skillFile, "utf8");
          const parsed = parseFrontmatter(raw);
          const name = (parsed.name || ent.name).toLowerCase();
          const description = parsed.description || `Skill from ${ent.name}/SKILL.md`;
          const allowHooks = scope === "user" || workspaceTrusted;
          // Project skills override user skills with the same name
          this.skills.set(name, {
            name,
            description,
            filePath: skillFile,
            scope,
            source,
            paths: parsed.paths,
            hooks: allowHooks ? parsed.hooks?.map((h) => ({ ...h, source: `skill:${name}` })) : undefined,
          });
        } catch {
          // Skip unreadable skill
        }
      }
    }

    // Prune stale session activation records for skills removed from disk
    this.invokedSkillOrder = this.invokedSkillOrder.filter((k) => this.skills.has(k));
    for (const k of this.loadedInActiveContext) {
      if (!this.skills.has(k)) this.loadedInActiveContext.delete(k);
    }
    for (const k of this.activatedConditionalSkills) {
      if (!this.skills.has(k)) this.activatedConditionalSkills.delete(k);
    }
  }

  listSkills(): SkillMeta[] {
    return [...this.skills.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  getSkill(name: string): SkillMeta | undefined {
    return this.skills.get(name.toLowerCase());
  }

  readSkillBody(name: string): string | null {
    const meta = this.getSkill(name);
    if (!meta || !fs.existsSync(meta.filePath)) return null;
    const raw = fs.readFileSync(meta.filePath, "utf8");
    const body = parseFrontmatter(raw).body.trim();
    if (body.length > MAX_SKILL_BODY_CHARS) {
      return `${body.slice(0, MAX_SKILL_BODY_CHARS)}\n\n[Truncated: SKILL.md exceeded ${MAX_SKILL_BODY_CHARS} chars]`;
    }
    return body;
  }

  /**
   * Code-driven conditional skill activation: when a tool reads or edits a workspace file,
   * returns any path-scoped skills whose `paths`/`globs` match that file and haven't been
   * activated yet in this session (marking them active so each triggers once per session).
   */
  matchConditionalSkillsForPath(rawFilePath: string): SkillMeta[] {
    const trimmed = (rawFilePath || "").trim();
    if (!trimmed) return [];
    const abs = path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(this.workspaceRoot, trimmed);
    const rel = path.relative(this.workspaceRoot, abs).replace(/\\/g, "/");
    if (!rel || rel.startsWith("..")) return [];

    const matched: SkillMeta[] = [];
    for (const skill of this.listSkills()) {
      if (!skill.paths || skill.paths.length === 0) continue;
      if (this.activatedConditionalSkills.has(skill.name)) continue;
      const hit = skill.paths.some((pat) => {
        try {
          return globToSkillRegExp(pat).test(rel);
        } catch {
          return false;
        }
      });
      if (hit) {
        this.activatedConditionalSkills.add(skill.name);
        this.recordSkillInvoked(skill.name);
        this.telemetry?.recordHit("skill", skill.name, "conditional_path");
        matched.push(skill);
      }
    }
    return matched;
  }

  /**
   * Concise, budget-bounded catalog injected into ContextManager's Cache-First stablePrefix.
   * Path-scoped conditional skills are omitted here and auto-injected deterministically when matching files are touched.
   */
  buildPromptSection(): string {
    if (this.cachedPromptSection !== undefined) return this.cachedPromptSection;
    const list = this.listSkills().filter((s) => !s.paths || s.paths.length === 0);
    if (list.length === 0) {
      this.cachedPromptSection = "";
      return "";
    }
    const lines: string[] = [];
    let totalChars = 0;
    for (const s of list) {
      const compact = s.description.replace(/\s+/g, " ").trim();
      const shortDesc =
        compact.length > MAX_LISTING_DESC_CHARS
          ? `${compact.slice(0, MAX_LISTING_DESC_CHARS - 3)}...`
          : compact;
      const entry = `- ${s.name}: ${shortDesc}`;
      if (totalChars + entry.length > MAX_CATALOG_CHARS) {
        lines.push(`- ${s.name}`);
      } else {
        lines.push(entry);
        totalChars += entry.length + 1;
      }
    }
    this.cachedPromptSection = [
      "Available Skills (call load_skill ONLY when a task genuinely benefits from specialized domain methodology such as Web UI design systems, complex debugging, or formal code review — skip for routine scripts/compact tools, and load at most 1–2 skills per turn):",
      ...lines,
    ].join("\n");
    return this.cachedPromptSection;
  }

  /**
   * Read-only tool allowing the LLM to autonomously load a skill's SKILL.md on demand.
   */
  createTool(onSkillActivated?: (meta: SkillMeta) => void): ToolDefinition<{ name: string }> {
    return {
      name: "load_skill",
      description:
        "Load the full SKILL.md instructions for a listed skill ONLY when the user's request genuinely needs specialized domain guidance (e.g. Web UI/dashboard design systems, deep bug diagnosis, or formal reviews). Skip for routine scripts/small fixes, and never load more than 1–2 skills per turn.",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        name: z.string().min(1),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Skill name from the Available Skills list" },
        },
        required: ["name"],
      },
      execute: async (args) => {
        const meta = this.getSkill(args.name);
        if (!meta) {
          const names = this.listSkills()
            .map((s) => s.name)
            .join(", ");
          return {
            output: `Skill "${args.name}" not found. Available skills: ${names || "(none)"}`,
            isError: true,
          };
        }
        if (this.isSkillLoadedInContext(meta.name)) {
          return {
            output: `Skill "${meta.name}" is already loaded in the current conversation context above. Follow those instructions directly without calling load_skill again.`,
          };
        }
        const body = this.readSkillBody(args.name);
        if (!body) {
          return { output: `Skill "${args.name}" has empty or unreadable SKILL.md.`, isError: true };
        }
        this.recordSkillLoadedInContext(meta.name);
        this.telemetry?.recordHit("skill", meta.name, "load_skill");
        onSkillActivated?.(meta);
        return {
          output: `<skill name="${meta.name}" source="${meta.filePath}">\n${body}\n</skill>`,
        };
      },
    };
  }
}
