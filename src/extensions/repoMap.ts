import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import { resolveSafePath } from "../tools/sandbox.js";

const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", ".arch", ".dancoder", "__pycache__"]);
const CODE_EXTS = new Set([".ts", ".tsx", ".js", ".mjs", ".py", ".go", ".rs"]);

export interface FileSymbolEntry {
  relPath: string;
  symbols: Array<{ line: number; kind: string; name: string; signature: string }>;
  refScore: number;
}

function extractSymbols(content: string, ext: string): FileSymbolEntry["symbols"] {
  const lines = content.split(/\r?\n/);
  const out: FileSymbolEntry["symbols"] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (ext === ".ts" || ext === ".tsx" || ext === ".js" || ext === ".mjs") {
      const m =
        /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(class|interface|type|function|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(
          line,
        );
      if (m) {
        // Only capture exported consts or functions/classes/interfaces/types
        if (m[1] === "const" && !line.trim().startsWith("export ")) continue;
        out.push({ line: i + 1, kind: m[1], name: m[2], signature: line.trim().slice(0, 100) });
      }
    } else if (ext === ".py") {
      const m = /^\s*(?:async\s+)?(class|def)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (m && !m[2].startsWith("__")) {
        out.push({ line: i + 1, kind: m[1], name: m[2], signature: line.trim().slice(0, 100) });
      }
    } else if (ext === ".go") {
      const m = /^(?:func|type)\s+(?:\([^)]+\)\s+)?([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (m) {
        out.push({
          line: i + 1,
          kind: line.startsWith("func") ? "func" : "type",
          name: m[1],
          signature: line.trim().slice(0, 100),
        });
      }
    } else if (ext === ".rs") {
      const m = /^\s*(?:pub\s+)?(?:async\s+)?(fn|struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
        line,
      );
      if (m) {
        out.push({ line: i + 1, kind: m[1], name: m[2], signature: line.trim().slice(0, 100) });
      }
    }
  }
  return out;
}

/**
 * Node: repomap_persistent_lsp
 * Builds a reference-ranked structural RepoMap (inspired by Aider) and fast symbol definition/reference lookup.
 */
export class RepoMapEngine {
  constructor(private readonly workspaceRoot: string) {}

  private collectCodeFiles(dirAbs: string, limit = 400): string[] {
    const out: string[] = [];
    const walk = (cur: string) => {
      if (out.length >= limit) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(cur, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (out.length >= limit) break;
        const full = path.join(cur, ent.name);
        if (ent.isDirectory()) {
          if (IGNORED_DIRS.has(ent.name)) continue;
          walk(full);
        } else if (ent.isFile() && CODE_EXTS.has(path.extname(ent.name).toLowerCase())) {
          out.push(full);
        }
      }
    };
    walk(dirAbs);
    return out;
  }

  buildRepoMap(subDir?: string, maxFiles = 25): string {
    const rootAbs = subDir
      ? resolveSafePath(this.workspaceRoot, subDir)
      : path.resolve(this.workspaceRoot);
    const files = this.collectCodeFiles(rootAbs);
    if (files.length === 0) return "(No supported source files found for RepoMap.)";

    const contents = new Map<string, string>();
    const entries: FileSymbolEntry[] = [];

    for (const abs of files) {
      try {
        if (fs.statSync(abs).size > 256 * 1024) continue;
        const text = fs.readFileSync(abs, "utf8");
        const relPath = path.relative(this.workspaceRoot, abs).replace(/\\/g, "/");
        contents.set(relPath, text);
        const symbols = extractSymbols(text, path.extname(abs).toLowerCase());
        entries.push({ relPath, symbols, refScore: 0 });
      } catch {
        // skip
      }
    }

    // Score files by how often their basename / exported symbols are referenced across other files
    const allText = [...contents.values()].join("\n");
    for (const e of entries) {
      const base = path.basename(e.relPath, path.extname(e.relPath));
      let score = e.symbols.length;
      if (base.length > 2) {
        const matches = allText.match(new RegExp(`\\b${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"));
        score += Math.min(30, matches?.length ?? 0);
      }
      e.refScore = score;
    }

    entries.sort((a, b) => b.refScore - a.refScore);
    const top = entries.slice(0, maxFiles);

    const lines: string[] = [`RepoMap (${top.length} of ${entries.length} code files, ranked by centrality):`];
    for (const e of top) {
      lines.push(`\n${e.relPath}`);
      if (e.symbols.length === 0) {
        lines.push("  (no top-level symbols)");
      } else {
        for (const s of e.symbols.slice(0, 12)) {
          lines.push(`  L${s.line}: ${s.signature}`);
        }
        if (e.symbols.length > 12) {
          lines.push(`  ... (+${e.symbols.length - 12} more symbols)`);
        }
      }
    }
    return lines.join("\n");
  }

  findSymbol(symbolName: string): string {
    const files = this.collectCodeFiles(path.resolve(this.workspaceRoot));
    const defs: string[] = [];
    const refs: string[] = [];
    const wordRe = new RegExp(`\\b${symbolName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);

    for (const abs of files) {
      try {
        if (fs.statSync(abs).size > 256 * 1024) continue;
        const text = fs.readFileSync(abs, "utf8");
        if (!wordRe.test(text)) continue;
        const rel = path.relative(this.workspaceRoot, abs).replace(/\\/g, "/");
        const symbols = extractSymbols(text, path.extname(abs).toLowerCase());
        const defLines = new Set<number>();

        for (const s of symbols) {
          if (s.name === symbolName) {
            defs.push(`  ${rel}:${s.line}  [${s.kind}] ${s.signature}`);
            defLines.add(s.line);
          }
        }
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (defLines.has(i + 1)) continue;
          if (wordRe.test(lines[i])) {
            refs.push(`  ${rel}:${i + 1}  ${lines[i].trim().slice(0, 100)}`);
            if (refs.length >= 40) break;
          }
        }
      } catch {
        // skip
      }
    }

    if (defs.length === 0 && refs.length === 0) {
      return `Symbol "${symbolName}" not found in workspace.`;
    }
    return [
      `Definitions (${defs.length}):`,
      ...(defs.length > 0 ? defs : ["  (none)"]),
      `\nReferences (${refs.length}${refs.length >= 40 ? "+" : ""}):`,
      ...(refs.length > 0 ? refs : ["  (none)"]),
    ].join("\n");
  }

  createTools(): ToolDefinition<any>[] {
    const repoMapTool: ToolDefinition<{ dir?: string; max_files?: number }> = {
      name: "repo_map",
      description:
        "Generate a compact, reference-ranked structural map of workspace code files and their exported classes/interfaces/functions.",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        dir: z.string().optional(),
        max_files: z.number().int().positive().max(60).optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          dir: { type: "string", description: "Optional subdirectory to map" },
          max_files: { type: "integer", description: "Max ranked files to include (default 25)" },
        },
      },
      execute: async (args) => ({
        output: this.buildRepoMap(args.dir, args.max_files ?? 25),
      }),
    };

    const findSymbolTool: ToolDefinition<{ name: string }> = {
      name: "find_symbol",
      description:
        "Find definitions and cross-file references of a class, interface, function, or type symbol across the workspace.",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        name: z.string().min(1),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Exact symbol name to locate" },
        },
        required: ["name"],
      },
      execute: async (args) => ({
        output: this.findSymbol(args.name),
      }),
    };

    return [repoMapTool, findSymbolTool];
  }
}
