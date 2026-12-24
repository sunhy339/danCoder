import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import { resolveSafePath } from "../tools/sandbox.js";
import {
  CODE_EXTS,
  IGNORED_DIRS,
  extractImports,
  extractSymbols,
  findEnclosingSymbol,
  resolveImportToRelPath,
  type CachedIndexedFile,
  type CodeChunk,
  type FileSymbolEntry,
  type SymbolInfo,
} from "./repoMapParsing.js";
import {
  buildChunksForFile,
  computeHashedVector,
  expandBilingualQueryTokens,
  rankCodeChunks,
  tokenizeCode,
  type CodebaseSearchHit,
} from "./repoMapSearch.js";

export {
  computeHashedVector,
  expandBilingualQueryTokens,
  extractImports,
  extractSymbols,
  tokenizeCode,
  type CodebaseSearchHit,
  type CodeChunk,
  type FileSymbolEntry,
  type SymbolInfo,
};

/**
 * Node: repomap_persistent_lsp
 * Incremental local semantic codebase index (code-aware BM25 + symbol chunking)
 * and reference-ranked structural RepoMap (inspired by Aider / Cursor).
 */
export class RepoMapEngine {
  private fileCache = new Map<string, CachedIndexedFile>();
  private diskLoaded = false;
  private cachedArchHint: string | null = null;
  private cachedArchHintAt = 0;

  constructor(private readonly workspaceRoot: string) {}

  private getDiskCachePath(): string {
    return path.join(this.workspaceRoot, ".dancoder", "code-index.json");
  }

  private loadDiskCache(): void {
    if (this.diskLoaded) return;
    this.diskLoaded = true;
    const cachePath = this.getDiskCachePath();
    if (!fs.existsSync(cachePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(cachePath, "utf8")) as {
        version?: number;
        files?: Array<{
          relPath: string;
          mtimeMs: number;
          size: number;
          symbols: FileSymbolEntry["symbols"];
          imports?: string[];
          chunks: Array<{
            relPath: string;
            startLine: number;
            endLine: number;
            symbolName: string;
            signature: string;
            preview: string;
            termFreqs: Record<string, number>;
            tokenCount: number;
            pathTokens: string[];
            symbolTokens: string[];
          }>;
        }>;
      };
      if (raw?.version !== 2 || !Array.isArray(raw.files)) return;
      const rootAbs = path.resolve(this.workspaceRoot);
      for (const f of raw.files) {
        const abs = path.resolve(rootAbs, f.relPath);
        const inside =
          process.platform === "win32"
            ? abs.toLowerCase().startsWith(rootAbs.toLowerCase() + path.sep)
            : abs.startsWith(rootAbs + path.sep);
        if (!inside) continue;
        const chunks: CodeChunk[] = (f.chunks ?? []).map((c) => ({
          relPath: c.relPath,
          startLine: c.startLine,
          endLine: c.endLine,
          symbolName: c.symbolName,
          signature: c.signature,
          preview: c.preview,
          termFreqs: new Map(Object.entries(c.termFreqs ?? {})),
          tokenCount: c.tokenCount,
          pathTokens: new Set(c.pathTokens ?? []),
          symbolTokens: new Set(c.symbolTokens ?? []),
        }));
        this.fileCache.set(abs, {
          mtimeMs: f.mtimeMs,
          size: f.size,
          relPath: f.relPath,
          text: "",
          symbols: f.symbols ?? [],
          imports: f.imports ?? [],
          chunks,
        });
      }
    } catch {
      // Ignore corrupt cache; will rebuild cleanly
    }
  }

  private saveDiskCache(): void {
    const dotDir = path.join(this.workspaceRoot, ".dancoder");
    if (this.fileCache.size < 25 && !fs.existsSync(dotDir)) return;
    try {
      fs.mkdirSync(dotDir, { recursive: true });
      const files = [...this.fileCache.values()].map((f) => ({
        relPath: f.relPath,
        mtimeMs: f.mtimeMs,
        size: f.size,
        symbols: f.symbols,
        imports: f.imports,
        chunks: f.chunks.map((c) => ({
          relPath: c.relPath,
          startLine: c.startLine,
          endLine: c.endLine,
          symbolName: c.symbolName,
          signature: c.signature,
          preview: c.preview,
          termFreqs: Object.fromEntries(c.termFreqs.entries()),
          tokenCount: c.tokenCount,
          pathTokens: [...c.pathTokens],
          symbolTokens: [...c.symbolTokens],
        })),
      }));
      const cachePath = this.getDiskCachePath();
      const tmpPath = `${cachePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify({ version: 2, files }), "utf8");
      fs.renameSync(tmpPath, cachePath);
    } catch {
      // Best-effort cache write
    }
  }

  private collectCodeFiles(dirAbs: string, limit = 1500, deadlineMs?: number): { files: string[]; truncated: boolean } {
    const out: string[] = [];
    let visitedDirs = 0;
    let truncated = false;
    const maxDirs = 1200;
    const maxDepth = 10;
    const walk = (cur: string, depth: number) => {
      if (out.length >= limit || visitedDirs >= maxDirs || depth > maxDepth) {
        truncated = true;
        return;
      }
      if (deadlineMs && (visitedDirs & 15) === 0 && Date.now() >= deadlineMs) {
        truncated = true;
        return;
      }
      visitedDirs += 1;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(cur, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (out.length >= limit || truncated) {
          truncated = true;
          break;
        }
        const full = path.join(cur, ent.name);
        if (ent.isDirectory()) {
          if (IGNORED_DIRS.has(ent.name)) continue;
          walk(full, depth + 1);
        } else if (ent.isFile() && CODE_EXTS.has(path.extname(ent.name).toLowerCase())) {
          out.push(full);
        }
      }
    };
    walk(dirAbs, 0);
    return { files: out, truncated };
  }

  private refreshIndex(dirAbs: string, deadlineMs?: number): CachedIndexedFile[] {
    this.loadDiskCache();
    const { files, truncated } = this.collectCodeFiles(dirAbs, 1500, deadlineMs);
    const liveSet = new Set(files);
    let dirty = false;
    let timedOut = truncated;
    if (!truncated && path.resolve(dirAbs) === path.resolve(this.workspaceRoot)) {
      for (const key of this.fileCache.keys()) {
        if (!liveSet.has(key)) {
          this.fileCache.delete(key);
          dirty = true;
        }
      }
    }

    const indexed: CachedIndexedFile[] = [];
    for (let i = 0; i < files.length; i++) {
      if (deadlineMs && (i & 15) === 0 && Date.now() >= deadlineMs) {
        timedOut = true;
        break;
      }
      const abs = files[i];
      try {
        const stat = fs.statSync(abs);
        if (stat.size > 256 * 1024) continue;
        const cached = this.fileCache.get(abs);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
          indexed.push(cached);
          continue;
        }
        const text = fs.readFileSync(abs, "utf8");
        const relPath = path.relative(this.workspaceRoot, abs).replace(/\\/g, "/");
        const ext = path.extname(abs).toLowerCase();
        const symbols = extractSymbols(text, ext);
        const imports = extractImports(text, ext);
        const chunks = buildChunksForFile(relPath, text, symbols);
        const rec: CachedIndexedFile = {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          relPath,
          text,
          symbols,
          imports,
          chunks,
        };
        this.fileCache.set(abs, rec);
        indexed.push(rec);
        dirty = true;
      } catch {
        // skip unreadable file
      }
    }
    if (dirty && !timedOut && path.resolve(dirAbs) === path.resolve(this.workspaceRoot)) {
      this.saveDiskCache();
    }
    return indexed;
  }

  /**
   * Hybrid semantic code search over symbol-aware chunks.
   */
  searchCodebase(query: string, topK = 8, subDir?: string): CodebaseSearchHit[] {
    const rootAbs = subDir
      ? resolveSafePath(this.workspaceRoot, subDir)
      : path.resolve(this.workspaceRoot);
    const indexedFiles = this.refreshIndex(rootAbs);
    if (indexedFiles.length === 0) return [];
    const allChunks: CodeChunk[] = [];
    for (const f of indexedFiles) {
      for (const c of f.chunks) allChunks.push(c);
    }
    return rankCodeChunks(allChunks, query, topK);
  }

  buildCompactArchitectureHint(maxModules = 12, maxBudgetMs = 150): string {
    const now = Date.now();
    if (this.cachedArchHint !== null && now - this.cachedArchHintAt < 60_000) {
      return this.cachedArchHint;
    }
    const indexedFiles = this.refreshIndex(path.resolve(this.workspaceRoot), now + maxBudgetMs);
    if (indexedFiles.length <= 20) {
      this.cachedArchHint = "";
      this.cachedArchHintAt = Date.now();
      return "";
    }
    const refCounts = new Map<string, number>();
    for (const f of indexedFiles) {
      for (const imp of f.imports) {
        const base = path.basename(imp, path.extname(imp)).toLowerCase();
        if (base.length > 2) {
          refCounts.set(base, (refCounts.get(base) ?? 0) + 1);
        }
      }
    }
    const ranked = indexedFiles.map((f) => {
      const base = path.basename(f.relPath, path.extname(f.relPath)).toLowerCase();
      const score = f.symbols.length + Math.min(30, (refCounts.get(base) ?? 0) * 3);
      return { f, score };
    });
    ranked.sort((a, b) => b.score - a.score);
    const lines = ranked.slice(0, maxModules).map(({ f }) => {
      const syms = f.symbols
        .slice(0, 5)
        .map((s) => `${s.name}@L${s.line}`)
        .join(", ");
      return `  ${f.relPath}${syms ? `: ${syms}` : ""}`;
    });
    this.cachedArchHint = `Key Codebase Modules (${indexedFiles.length} code files indexed; use codebase_search for semantic lookup):\n${lines.join("\n")}`;
    this.cachedArchHintAt = Date.now();
    return this.cachedArchHint;
  }

  buildRepoMap(subDir?: string, maxFiles = 25): string {
    const rootAbs = subDir
      ? resolveSafePath(this.workspaceRoot, subDir)
      : path.resolve(this.workspaceRoot);
    const { files } = this.collectCodeFiles(rootAbs);
    if (files.length === 0) return "(No supported source files found for RepoMap.)";

    const contents = new Map<string, string>();
    const entries: FileSymbolEntry[] = [];
    const relPathSet = new Set<string>();

    for (const abs of files) {
      try {
        if (fs.statSync(abs).size > 256 * 1024) continue;
        const text = fs.readFileSync(abs, "utf8");
        const relPath = path.relative(this.workspaceRoot, abs).replace(/\\/g, "/");
        const ext = path.extname(abs).toLowerCase();
        contents.set(relPath, text);
        relPathSet.add(relPath);
        const symbols = extractSymbols(text, ext);
        const imports = extractImports(text, ext);
        entries.push({ relPath, symbols, imports, refScore: 0 });
      } catch {
        // skip
      }
    }

    const inDegree = new Map<string, number>();
    for (const e of entries) {
      for (const spec of e.imports) {
        const resolved = resolveImportToRelPath(e.relPath, spec, relPathSet);
        if (resolved && resolved !== e.relPath) {
          inDegree.set(resolved, (inDegree.get(resolved) ?? 0) + 1);
        }
      }
    }

    const allText = [...contents.values()].join("\n");
    for (const e of entries) {
      const base = path.basename(e.relPath, path.extname(e.relPath));
      let score = e.symbols.length + (inDegree.get(e.relPath) ?? 0) * 4;
      if (base.length > 2) {
        const matches = allText.match(new RegExp(`\\b${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"));
        score += Math.min(20, matches?.length ?? 0);
      }
      e.refScore = score;
    }

    entries.sort((a, b) => b.refScore - a.refScore);
    const top = entries.slice(0, maxFiles);

    const lines: string[] = [`RepoMap (${top.length} of ${entries.length} code files, ranked by import & symbol centrality):`];
    for (const e of top) {
      const depCount = inDegree.get(e.relPath) ?? 0;
      lines.push(`\n${e.relPath}${depCount > 0 ? `  [imported by ${depCount}]` : ""}`);
      if (e.symbols.length === 0) {
        lines.push("  (no top-level symbols)");
      } else {
        for (const s of e.symbols.slice(0, 12)) {
          const prefix = s.parent ? `${s.parent}.` : "";
          lines.push(`  L${s.line}: ${prefix}${s.name} — ${s.signature}`);
        }
        if (e.symbols.length > 12) {
          lines.push(`  ... (+${e.symbols.length - 12} more symbols)`);
        }
      }
    }
    return lines.join("\n");
  }

  findSymbol(symbolName: string): string {
    const { files } = this.collectCodeFiles(path.resolve(this.workspaceRoot));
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
          if (s.name === symbolName || (s.parent && `${s.parent}.${s.name}` === symbolName)) {
            const qual = s.parent ? `${s.parent}.${s.name}` : s.name;
            defs.push(`  ${rel}:${s.line}  [${s.kind} ${qual}] ${s.signature}`);
            defLines.add(s.line);
          }
        }
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (defLines.has(i + 1)) continue;
          const trimmed = lines[i].trim();
          if (trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("*")) continue;
          if (wordRe.test(lines[i])) {
            const enclosing = findEnclosingSymbol(symbols, i + 1);
            const scopeNote = enclosing ? ` (in ${enclosing})` : "";
            refs.push(`  ${rel}:${i + 1}${scopeNote}  ${trimmed.slice(0, 100)}`);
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
      `\nReferences & Callers (${refs.length}${refs.length >= 40 ? "+" : ""}):`,
      ...(refs.length > 0 ? refs : ["  (none)"]),
    ].join("\n");
  }

  getSymbolGraph(target: { file?: string; symbol?: string }): string {
    const indexedFiles = this.refreshIndex(path.resolve(this.workspaceRoot));
    const relPathSet = new Set(indexedFiles.map((f) => f.relPath));

    if (target.file) {
      const normalized = target.file.replace(/\\/g, "/").replace(/^\.\//, "");
      const fileRec =
        indexedFiles.find((f) => f.relPath === normalized) ||
        indexedFiles.find((f) => f.relPath.endsWith(`/${normalized}`));
      if (!fileRec) {
        return `File "${target.file}" not found in indexed code files (${indexedFiles.length} indexed).`;
      }

      const outgoing: string[] = [];
      for (const spec of fileRec.imports) {
        const resolved = resolveImportToRelPath(fileRec.relPath, spec, relPathSet);
        outgoing.push(resolved ? `  -> ${resolved}  (from "${spec}")` : `  -> [external] ${spec}`);
      }

      const incoming: string[] = [];
      for (const other of indexedFiles) {
        if (other.relPath === fileRec.relPath) continue;
        for (const spec of other.imports) {
          const resolved = resolveImportToRelPath(other.relPath, spec, relPathSet);
          if (resolved === fileRec.relPath) {
            incoming.push(`  <- ${other.relPath}`);
            break;
          }
        }
      }

      const symLines = fileRec.symbols.slice(0, 30).map((s) => {
        const qual = s.parent ? `${s.parent}.${s.name}` : s.name;
        return `  L${s.line} [${s.kind}] ${qual}`;
      });

      return [
        `Symbol & Dependency Graph for ${fileRec.relPath}`,
        `\nDefined Symbols (${fileRec.symbols.length}):`,
        ...(symLines.length > 0 ? symLines : ["  (none)"]),
        `\nImports / Outgoing Dependencies (${outgoing.length}):`,
        ...(outgoing.length > 0 ? outgoing : ["  (none)"]),
        `\nImported By / Blast Radius (${incoming.length}):`,
        ...(incoming.length > 0 ? incoming : ["  (none)"]),
      ].join("\n");
    }

    if (target.symbol) {
      return this.findSymbol(target.symbol);
    }

    return "Provide either 'file' or 'symbol' to inspect its dependency and caller graph.";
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

    const codebaseSearchTool: ToolDefinition<{ query: string; dir?: string; top_k?: number }> = {
      name: "codebase_search",
      description:
        "Semantic code search over the workspace using local incremental BM25 + symbol-aware chunking. Use this in medium/large repos to locate features, bug sources, or concepts by natural language or identifier intent (returns ranked file paths, line ranges, symbol signatures, and code previews).",
      readOnly: true,
      riskLevel: "safe",
      schema: z.object({
        query: z.string().min(1),
        dir: z.string().optional(),
        top_k: z.number().int().positive().max(15).optional(),
      }),
      jsonSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Natural-language or concept query (e.g. 'JWT token refresh expiration check')",
          },
          dir: { type: "string", description: "Optional subdirectory to restrict search" },
          top_k: { type: "integer", description: "Max ranked code chunks to return (default 8, max 15)" },
        },
        required: ["query"],
      },
      execute: async (args) => {
        const hits = this.searchCodebase(args.query, args.top_k ?? 8, args.dir);
        if (hits.length === 0) {
          return { output: `No semantic codebase matches for "${args.query}". Try broader terms or grep.` };
        }
        const formatted = hits
          .map(
            (h, i) =>
              `[${i + 1}] ${h.relPath}:${h.startLine}-${h.endLine} (${h.symbolName}, score=${h.score})\n${h.preview}`,
          )
          .join("\n\n");
        return { output: `Codebase semantic search (${hits.length} hits for "${args.query}"):\n\n${formatted}` };
      },
    };

    const symbolGraphTool: ToolDefinition<{ file?: string; symbol?: string }> = {
      name: "symbol_graph",
      description:
        "Zero-LSP polyglot symbol & dependency graph (TS/JS, Python, GDScript, Go, Rust, Java, C#, Kotlin, C/C++, Ruby, PHP, Swift). Pass 'file' to inspect its symbols, imports, and incoming dependents (blast radius before refactoring), or 'symbol' to inspect definitions and enclosing-function callers.",
      readOnly: true,
      riskLevel: "safe",
      schema: z
        .object({
          file: z.string().min(1).optional(),
          symbol: z.string().min(1).optional(),
        })
        .refine((v) => Boolean(v.file) || Boolean(v.symbol), {
          message: "Provide either 'file' or 'symbol'.",
        }),
      jsonSchema: {
        type: "object",
        properties: {
          file: { type: "string", description: "Relative file path to inspect exports, imports, and incoming dependents" },
          symbol: { type: "string", description: "Symbol name (or Class.method) to inspect definitions and callers" },
        },
      },
      execute: async (args) => ({
        output: this.getSymbolGraph(args),
      }),
    };

    return [codebaseSearchTool, repoMapTool, findSymbolTool, symbolGraphTool];
  }
}
