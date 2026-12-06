import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";

export interface SkillMeta {
  name: string;
  description: string;
  filePath: string;
  scope: "project" | "user";
  source?: string;
}

const MAX_SKILL_BODY_CHARS = 128 * 1024;

function parseFrontmatter(raw: string): { name?: string; description?: string; body: string } {
  const normalized = raw.replace(/^\uFEFF/, "");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(normalized);
  if (!match) return { body: normalized };

  const yamlBlock = match[1];
  const body = match[2];
  let name: string | undefined;
  let description: string | undefined;

  const lines = yamlBlock.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s/.test(line) || !line.trim()) continue;
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const rawVal = line.slice(idx + 1).trim();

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

  return { name, description, body };
}

/**
 * Node: skill_loader
 * Discovers SKILL.md files from project (.dancoder/skills, .agents/skills) and user (~/.dancoder/skills),
 * injects a concise catalog into the stable system prompt, and provides on-demand loading.
 */
export class SkillLoader {
  private skills = new Map<string, SkillMeta>();

  constructor(private readonly workspaceRoot: string) {
    this.reload();
  }

  reload(): void {
    this.skills.clear();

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
          // Project skills override user skills with the same name
          this.skills.set(name, {
            name,
            description,
            filePath: skillFile,
            scope,
            source,
          });
        } catch {
          // Skip unreadable skill
        }
      }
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
   * Concise catalog injected into ContextManager's Cache-First stablePrefix.
   */
  buildPromptSection(): string {
    const list = this.listSkills();
    if (list.length === 0) return "";
    const lines = list.map((s) => {
      const compact = s.description.replace(/\s+/g, " ").trim();
      const shortDesc = compact.length > 80 ? `${compact.slice(0, 77)}...` : compact;
      return `- ${s.name}: ${shortDesc}`;
    });
    return [
      "Available Skills (call load_skill to read full instructions when relevant):",
      ...lines,
    ].join("\n");
  }

  /**
   * Read-only tool allowing the LLM to autonomously load a skill's SKILL.md on demand.
   */
  createTool(): ToolDefinition<{ name: string }> {
    return {
      name: "load_skill",
      description:
        "Load the full SKILL.md instructions for a listed skill ONLY when the user's request directly matches that skill's specialized workflow. Do NOT call load_skill for ordinary coding, debugging, refactoring, or testing tasks.",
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
        const body = this.readSkillBody(args.name);
        if (!body) {
          return { output: `Skill "${args.name}" has empty or unreadable SKILL.md.`, isError: true };
        }
        return {
          output: `<skill name="${meta.name}" source="${meta.filePath}">\n${body}\n</skill>`,
        };
      },
    };
  }
}
