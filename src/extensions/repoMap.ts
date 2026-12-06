import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import { resolveSafePath } from "../tools/sandbox.js";

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".next",
  ".arch",
  ".dancoder",
  "__pycache__",
  "target",
  "vendor",
  "release",
]);
const CODE_EXTS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".cs",
]);

const CODE_STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "when", "where",
  "what", "how", "are", "was", "were", "have", "has", "been", "not", "but", "can",
  "return", "const", "let", "var", "import", "export", "default", "true", "false",
  "null", "undefined", "void", "async", "await", "function", "class", "def", "self",
]);

export interface FileSymbolEntry {
  relPath: string;
  symbols: Array<{ line: number; kind: string; name: string; signature: string }>;
  refScore: number;
}

export interface CodeChunk {
  relPath: string;
  startLine: number;
  endLine: number;
  symbolName: string;
  signature: string;
  preview: string;
  termFreqs: Map<string, number>;
  tokenCount: number;
  pathTokens: Set<string>;
  symbolTokens: Set<string>;
}

interface CachedIndexedFile {
  mtimeMs: number;
  size: number;
  relPath: string;
  text: string;
  symbols: FileSymbolEntry["symbols"];
  chunks: CodeChunk[];
}

export interface CodebaseSearchHit {
  relPath: string;
  startLine: number;
  endLine: number;
  symbolName: string;
  signature: string;
  score: number;
  preview: string;
}

/**
 * Code-aware semantic tokenizer: splits camelCase, PascalCase, snake_case, kebab-case,
 * and path segments so natural-language queries match code identifiers accurately.
 */
export function tokenizeCode(text: string): string[] {
  const expanded = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[_\-/.:\\()[\]{}<>,;:'"`~!@#$%^&*+=?|]+/g, " ")
    .toLowerCase();
  const raw = expanded.split(/\s+/);
  const out: string[] = [];
  for (const tok of raw) {
    if (tok.length < 2 || tok.length > 48) continue;
    if (CODE_STOP_WORDS.has(tok)) continue;
    out.push(tok);
  }
  return out;
}

function buildChunksForFile(
  relPath: string,
  text: string,
  symbols: FileSymbolEntry["symbols"],
): CodeChunk[] {
  const lines = text.split(/\r?\n/);
  const pathTokens = new Set(tokenizeCode(relPath));
  const chunks: CodeChunk[] = [];

  const makeChunk = (startIdx: number, endIdx: number, symbolName: string, signature: string) => {
    const slice = lines.slice(startIdx, endIdx + 1);
    const body = slice.join("\n");
    const tokens = tokenizeCode(`${relPath} ${symbolName} ${body}`);
    const termFreqs = new Map<string, number>();
    for (const t of tokens) {
      termFreqs.set(t, (termFreqs.get(t) ?? 0) + 1);
    }
    const previewLines = slice.slice(0, 12).map((l, idx) => `  ${startIdx + idx + 1}: ${l.slice(0, 140)}`);
    chunks.push({
      relPath,
      startLine: startIdx + 1,
      endLine: endIdx + 1,
      symbolName,
      signature: signature || slice[0]?.trim().slice(0, 100) || relPath,
      preview: previewLines.join("\n"),
      termFreqs,
      tokenCount: Math.max(1, tokens.length),
      pathTokens,
      symbolTokens: new Set(tokenizeCode(symbolName)),
    });
  };

  if (symbols.length > 0) {
    for (let i = 0; i < symbols.length; i++) {
      const sym = symbols[i];
      const startIdx = Math.max(0, sym.line - 1);
      const nextLine = i + 1 < symbols.length ? symbols[i + 1].line - 2 : lines.length - 1;
      const endIdx = Math.min(lines.length - 1, Math.max(startIdx, Math.min(nextLine, startIdx + 55)));
      makeChunk(startIdx, endIdx, sym.name, sym.signature);
    }
  } else {
    const step = 45;
    for (let startIdx = 0; startIdx < lines.length; startIdx += step) {
      const endIdx = Math.min(lines.length - 1, startIdx + step - 1);
      makeChunk(startIdx, endIdx, path.basename(relPath), lines[startIdx]?.trim().slice(0, 100) ?? relPath);
    }
  }
  return chunks;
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
 * Incremental local semantic codebase index (code-aware BM25 + symbol chunking)
 * and reference-ranked structural RepoMap (inspired by Aider / Cursor).
 */
export class RepoMapEngine {
  private fileCache = new Map<string, CachedIndexedFile>();
  private diskLoaded = false;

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
      if (raw?.version !== 1 || !Array.isArray(raw.files)) return;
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
          chunks,
        });
      }
    } catch {
      // Ignore corrupt cache; will rebuild cleanly
    }
  }

  private saveDiskCache(): void {
    const dotDir = path.join(this.workspaceRoot, ".dancoder");
    // Only persist when workspace is a real medium/large repo or already has .dancoder/
    if (this.fileCache.size < 25 && !fs.existsSync(dotDir)) return;
    try {
      fs.mkdirSync(dotDir, { recursive: true });
      const files = [...this.fileCache.values()].map((f) => ({
        relPath: f.relPath,
        mtimeMs: f.mtimeMs,
        size: f.size,
        symbols: f.symbols,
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
      fs.writeFileSync(tmpPath, JSON.stringify({ version: 1, files }), "utf8");
      fs.renameSync(tmpPath, cachePath);
    } catch {
      // Best-effort cache write
    }
  }

  private collectCodeFiles(dirAbs: string, limit = 1500): string[] {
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

  private refreshIndex(dirAbs: string): CachedIndexedFile[] {
    this.loadDiskCache();
    const files = this.collectCodeFiles(dirAbs);
    const liveSet = new Set(files);
    let dirty = false;
    // Prune deleted files only when indexing full workspace
    if (path.resolve(dirAbs) === path.resolve(this.workspaceRoot)) {
      for (const key of this.fileCache.keys()) {
        if (!liveSet.has(key)) {
          this.fileCache.delete(key);
          dirty = true;
        }
      }
    }

    const indexed: CachedIndexedFile[] = [];
    for (const abs of files) {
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
        const symbols = extractSymbols(text, path.extname(abs).toLowerCase());
        const chunks = buildChunksForFile(relPath, text, symbols);
        const rec: CachedIndexedFile = {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          relPath,
          text,
          symbols,
          chunks,
        };
        this.fileCache.set(abs, rec);
        indexed.push(rec);
        dirty = true;
      } catch {
        // skip unreadable file
      }
    }
    if (dirty && path.resolve(dirAbs) === path.resolve(this.workspaceRoot)) {
      this.saveDiskCache();
    }
    return indexed;
  }

  /**
   * Semantic code search over symbol-aware chunks using Okapi BM25 + symbol/path boosting.
   */
  searchCodebase(query: string, topK = 8, subDir?: string): CodebaseSearchHit[] {
    const rootAbs = subDir
      ? resolveSafePath(this.workspaceRoot, subDir)
      : path.resolve(this.workspaceRoot);
    const indexedFiles = this.refreshIndex(rootAbs);
    const queryTokens = [...new Set(tokenizeCode(query))];
    if (queryTokens.length === 0 || indexedFiles.length === 0) return [];

    const allChunks: CodeChunk[] = [];
    for (const f of indexedFiles) {
      for (const c of f.chunks) allChunks.push(c);
    }
    if (allChunks.length === 0) return [];

    const N = allChunks.length;
    const avgDocLen = allChunks.reduce((s, c) => s + c.tokenCount, 0) / N;
    const docFreq = new Map<string, number>();
    for (const q of queryTokens) {
      let df = 0;
      for (const c of allChunks) {
        if (c.termFreqs.has(q)) df += 1;
      }
      docFreq.set(q, df);
    }

    const k1 = 1.5;
    const b = 0.75;
    const scored: CodebaseSearchHit[] = [];

    for (const c of allChunks) {
      let score = 0;
      let matchedTerms = 0;
      for (const q of queryTokens) {
        const tf = c.termFreqs.get(q) ?? 0;
        const df = docFreq.get(q) ?? 0;
        if (tf > 0) {
          matchedTerms += 1;
          const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
          const bm25 = idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * c.tokenCount) / avgDocLen)));
          score += bm25;
        }
        if (c.symbolTokens.has(q)) score += 3.0;
        if (c.pathTokens.has(q)) score += 2.2;
      }
      if (score <= 0) continue;
      // Reward multi-term query coverage
      const coverageBoost = 1 + (matchedTerms / queryTokens.length) * 0.6;
      scored.push({
        relPath: c.relPath,
        startLine: c.startLine,
        endLine: c.endLine,
        symbolName: c.symbolName,
        signature: c.signature,
        score: Math.round(score * coverageBoost * 100) / 100,
        preview: c.preview,
      });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
  }

  /**
   * Compact 1-line-per-module architectural hint for large repositories (>45 files)
   * where the flat 2-level file tree is truncated.
   */
  buildCompactArchitectureHint(maxModules = 12): string {
    const indexedFiles = this.refreshIndex(path.resolve(this.workspaceRoot));
    if (indexedFiles.length <= 20) return "";
    const allText = indexedFiles
      .map((f) => f.text || f.chunks.map((c) => c.preview).join("\n"))
      .join("\n");
    const ranked = indexedFiles.map((f) => {
      const base = path.basename(f.relPath, path.extname(f.relPath));
      let score = f.symbols.length;
      if (base.length > 2) {
        const matches = allText.match(new RegExp(`\\b${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"));
        score += Math.min(30, matches?.length ?? 0);
      }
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
    return `Key Codebase Modules (${indexedFiles.length} code files indexed; use codebase_search for semantic lookup):\n${lines.join("\n")}`;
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

    return [codebaseSearchTool, repoMapTool, findSymbolTool];
  }
}
