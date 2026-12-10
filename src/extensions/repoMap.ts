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
  ".gd",
  ".go",
  ".rs",
  ".java",
  ".cs",
  ".kt",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
  ".rb",
  ".php",
  ".swift",
  ".vue",
  ".svelte",
]);

const JS_TS_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte"]);
const METHOD_CONTROL_KEYWORDS = new Set([
  "if", "else", "for", "while", "switch", "catch", "return", "throw", "new", "typeof", "await", "super", "constructor",
]);

const CODE_STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "when", "where",
  "what", "how", "are", "was", "were", "have", "has", "been", "not", "but", "can",
  "return", "const", "let", "var", "import", "export", "default", "true", "false",
  "null", "undefined", "void", "async", "await", "function", "class", "def", "self",
]);

export interface SymbolInfo {
  line: number;
  kind: string;
  name: string;
  signature: string;
  parent?: string;
}

export interface FileSymbolEntry {
  relPath: string;
  symbols: SymbolInfo[];
  imports: string[];
  refScore: number;
}

const BILINGUAL_CODE_CONCEPTS: ReadonlyArray<[RegExp, readonly string[]]> = [
  [/鉴权|认证|登录|令牌|授权|密钥/, ["auth", "authenticate", "login", "token", "oauth", "jwt", "credential", "session"]],
  [/限流|熔断|降级|重试|并发|超时/, ["rate", "limit", "breaker", "circuit", "throttle", "retry", "fallback", "concurrency", "timeout"]],
  [/压缩|上下文|窗口|摘要|预算|费用/, ["compact", "context", "window", "summary", "budget", "cost", "token", "estimate"]],
  [/权限|审批|拦截|安全|沙箱|隔离/, ["permission", "approval", "gate", "guard", "policy", "sandbox", "docker", "worktree", "deny"]],
  [/连接器|插件|技能|记忆|知识|进化/, ["connector", "plugin", "bundle", "skill", "memory", "telemetry", "evolve", "dream"]],
  [/终端|命令行|进程|后台|守护/, ["terminal", "pty", "shell", "spawn", "process", "background", "daemon", "task"]],
  [/浏览器|网页|截图|窗口|视觉|桌面/, ["browser", "playwright", "web", "fetch", "screenshot", "window", "capture", "desktop"]],
  [/审查|复核|验证|测试|基准|回归/, ["review", "adversarial", "verifier", "verify", "test", "eval", "harness", "baseline"]],
  [/编排|工作流|流水线|节点|子代理|协作/, ["workflow", "pipeline", "dag", "node", "subagent", "agent", "acp", "coordinator"]],
  [/符号|依赖|图谱|跳转|重命名|诊断/, ["symbol", "graph", "import", "lsp", "definition", "reference", "rename", "diagnostic"]],
  [/路由|接口|服务|流式|推送|事件/, ["route", "api", "bridge", "server", "stream", "sse", "websocket", "event"]],
  [/文件|编辑|差异|补丁|回滚|检查点/, ["file", "edit", "write", "diff", "patch", "rewind", "checkpoint", "rollback"]],
  [/数据库|缓存|索引|搜索|检索|向量/, ["database", "sql", "cache", "index", "search", "query", "vector", "bm25"]],
  [/配置|设置|模型|代理|标题|会话/, ["config", "settings", "model", "provider", "proxy", "title", "session"]],
];

const ENGLISH_CODE_SYNONYMS: Record<string, readonly string[]> = {
  auth: ["authentication", "authorize", "oauth", "token", "login"],
  db: ["database", "sql", "sqlite", "postgres"],
  cfg: ["config", "configuration", "settings"],
  ws: ["websocket", "socket"],
  err: ["error", "exception", "failure"],
  perm: ["permission", "approval", "policy"],
  ctx: ["context", "session"],
  sub: ["subagent", "delegate"],
  mem: ["memory", "memories"],
};

const HASH_VEC_DIM = 128;

function fnv1a32(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Lightweight zero-dependency 128-dim character 3-gram + token feature-hashing vector (L2-normalized).
 * Captures substring/abbreviation/morphological similarity (e.g. `auth` <-> `authenticateUser`).
 */
export function computeHashedVector(tokens: readonly string[]): Float32Array {
  const vec = new Float32Array(HASH_VEC_DIM);
  for (const raw of tokens) {
    const tok = raw.toLowerCase();
    if (!tok) continue;
    // Whole-token feature
    const hTok = fnv1a32(tok);
    vec[hTok % HASH_VEC_DIM] += 1.5;
    // Character 3-grams for fuzzy/abbreviation matching
    if (tok.length >= 3) {
      const padded = `^${tok}$`;
      for (let i = 0; i <= padded.length - 3; i++) {
        const gram = padded.slice(i, i + 3);
        const h = fnv1a32(gram);
        vec[h % HASH_VEC_DIM] += 0.6;
      }
    }
  }
  let normSq = 0;
  for (let i = 0; i < HASH_VEC_DIM; i++) normSq += vec[i] * vec[i];
  if (normSq > 0) {
    const inv = 1 / Math.sqrt(normSq);
    for (let i = 0; i < HASH_VEC_DIM; i++) vec[i] *= inv;
  }
  return vec;
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < HASH_VEC_DIM; i++) dot += a[i] * b[i];
  return dot;
}

/**
 * Expands a natural-language (Chinese or English) query into primary code tokens
 * plus bilingual engineering intent / synonym tokens.
 */
export function expandBilingualQueryTokens(query: string): {
  primary: string[];
  expanded: string[];
} {
  const primary = [...new Set(tokenizeCode(query))];
  const primarySet = new Set(primary);
  const expandedSet = new Set<string>();

  for (const [re, concepts] of BILINGUAL_CODE_CONCEPTS) {
    if (re.test(query)) {
      for (const c of concepts) {
        if (!primarySet.has(c)) expandedSet.add(c);
      }
    }
  }
  for (const tok of primary) {
    const syns = ENGLISH_CODE_SYNONYMS[tok];
    if (syns) {
      for (const s of syns) {
        if (!primarySet.has(s)) expandedSet.add(s);
      }
    }
  }

  return { primary, expanded: [...expandedSet] };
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
  /** Lazily populated 128-dim feature-hashing vector for hybrid RRF semantic search. */
  vec?: Float32Array;
}

interface CachedIndexedFile {
  mtimeMs: number;
  size: number;
  relPath: string;
  text: string;
  symbols: SymbolInfo[];
  imports: string[];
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

export function extractSymbols(content: string, ext: string): SymbolInfo[] {
  const lines = content.split(/\r?\n/);
  const out: SymbolInfo[] = [];
  let currentClass: string | undefined;
  let currentClassIndent = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("*")) continue;
    const indent = line.length - line.trimStart().length;

    if (JS_TS_EXTS.has(ext)) {
      if (indent === 0 && trimmed === "}") {
        currentClass = undefined;
        currentClassIndent = -1;
      }
      const m =
        /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(class|interface|type|enum|function|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(
          line,
        );
      if (m) {
        if (m[1] === "const" && !trimmed.startsWith("export ")) continue;
        if (m[1] === "class") {
          currentClass = m[2];
          currentClassIndent = indent;
        }
        out.push({ line: i + 1, kind: m[1], name: m[2], signature: trimmed.slice(0, 100) });
        continue;
      }
      if (currentClass && indent > currentClassIndent) {
        const meth =
          /^\s*(?:public\s+|private\s+|protected\s+|static\s+|readonly\s+|override\s+|async\s+)*([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]+>)?\s*\([^)]*\)\s*(?::\s*[^{=]+)?\s*\{/.exec(
            line,
          );
        if (meth && !METHOD_CONTROL_KEYWORDS.has(meth[1])) {
          out.push({
            line: i + 1,
            kind: "method",
            name: meth[1],
            parent: currentClass,
            signature: trimmed.slice(0, 100),
          });
        }
      }
    } else if (ext === ".py") {
      if (indent <= currentClassIndent) {
        currentClass = undefined;
        currentClassIndent = -1;
      }
      const m = /^\s*(?:async\s+)?(class|def)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (m && (!m[2].startsWith("__") || m[2] === "__init__")) {
        if (m[1] === "class") {
          currentClass = m[2];
          currentClassIndent = indent;
          out.push({ line: i + 1, kind: "class", name: m[2], signature: trimmed.slice(0, 100) });
        } else {
          out.push({
            line: i + 1,
            kind: currentClass && indent > currentClassIndent ? "method" : "def",
            name: m[2],
            parent: currentClass && indent > currentClassIndent ? currentClass : undefined,
            signature: trimmed.slice(0, 100),
          });
        }
      }
    } else if (ext === ".gd") {
      if (indent <= currentClassIndent) {
        currentClass = undefined;
        currentClassIndent = -1;
      }
      const clsName = /^\s*class_name\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (clsName) {
        currentClass = clsName[1];
        currentClassIndent = -1;
        out.push({ line: i + 1, kind: "class", name: clsName[1], signature: trimmed.slice(0, 100) });
        continue;
      }
      const m = /^\s*(?:static\s+)?(class|func|signal|enum|const)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (m) {
        if (m[1] === "class") {
          currentClass = m[2];
          currentClassIndent = indent;
        }
        out.push({
          line: i + 1,
          kind: m[1],
          name: m[2],
          parent: m[1] === "func" && currentClass ? currentClass : undefined,
          signature: trimmed.slice(0, 100),
        });
      }
    } else if (ext === ".go") {
      const fnM = /^func\s+(?:\(\s*[A-Za-z_][A-Za-z0-9_]*\s+\*?([A-Za-z_][A-Za-z0-9_]*)\s*\)\s+)?([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (fnM) {
        out.push({
          line: i + 1,
          kind: fnM[1] ? "method" : "func",
          name: fnM[2],
          parent: fnM[1] || undefined,
          signature: trimmed.slice(0, 100),
        });
        continue;
      }
      const typeM = /^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface|\S+)/.exec(line);
      if (typeM) {
        out.push({ line: i + 1, kind: typeM[2] === "struct" || typeM[2] === "interface" ? typeM[2] : "type", name: typeM[1], signature: trimmed.slice(0, 100) });
      }
    } else if (ext === ".rs") {
      const implM = /^\s*impl(?:<[^>]+>)?\s+(?:[A-Za-z0-9_:<>]+\s+for\s+)?([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (implM) {
        currentClass = implM[1];
        currentClassIndent = indent;
        out.push({ line: i + 1, kind: "impl", name: implM[1], signature: trimmed.slice(0, 100) });
        continue;
      }
      const m = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(fn|struct|enum|trait|mod|type)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
        line,
      );
      if (m) {
        out.push({
          line: i + 1,
          kind: m[1],
          name: m[2],
          parent: m[1] === "fn" && currentClass && indent > currentClassIndent ? currentClass : undefined,
          signature: trimmed.slice(0, 100),
        });
      }
    } else if (ext === ".java" || ext === ".cs" || ext === ".kt") {
      const typeM =
        /^\s*(?:public|private|protected|internal|open|data|sealed|abstract|final|static|partial|\s)*(class|interface|enum|record|struct|object)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
          line,
        );
      if (typeM) {
        currentClass = typeM[2];
        currentClassIndent = indent;
        out.push({ line: i + 1, kind: typeM[1], name: typeM[2], signature: trimmed.slice(0, 100) });
        continue;
      }
      if (ext === ".kt") {
        const ktFn = /^\s*(?:public|private|protected|internal|override|suspend|inline|\s)*fun\s+(?:<[^>]+>\s*)?(?:[A-Za-z0-9_.]+\.)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(line);
        if (ktFn) {
          out.push({
            line: i + 1,
            kind: currentClass ? "method" : "fun",
            name: ktFn[1],
            parent: currentClass,
            signature: trimmed.slice(0, 100),
          });
        }
      } else if (currentClass && indent > currentClassIndent) {
        const jMeth =
          /^\s*(?:public|private|protected|internal|static|final|virtual|override|async|synchronized|\s)+(?:<[^>]+>\s+)?[A-Za-z_][A-Za-z0-9_<>,[\]?.\s]*\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^;]*$/.exec(
            line,
          );
        if (jMeth && !METHOD_CONTROL_KEYWORDS.has(jMeth[1])) {
          out.push({
            line: i + 1,
            kind: "method",
            name: jMeth[1],
            parent: currentClass,
            signature: trimmed.slice(0, 100),
          });
        }
      }
    } else if (ext === ".c" || ext === ".cc" || ext === ".cpp" || ext === ".h" || ext === ".hpp") {
      const typeM = /^\s*(?:template\s*<[^>]+>\s*)?(class|struct|enum|namespace)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (typeM) {
        currentClass = typeM[2];
        currentClassIndent = indent;
        out.push({ line: i + 1, kind: typeM[1], name: typeM[2], signature: trimmed.slice(0, 100) });
        continue;
      }
      const fnM = /^\s*(?:static\s+|inline\s+|virtual\s+|extern\s+|const\s+)*[A-Za-z_][A-Za-z0-9_:<>~*& ]+\s+(?:([A-Za-z_][A-Za-z0-9_]*)::)?([A-Za-z_~][A-Za-z0-9_]*)\s*\([^;]*\{\s*$/.exec(line);
      if (fnM && !METHOD_CONTROL_KEYWORDS.has(fnM[2])) {
        out.push({
          line: i + 1,
          kind: fnM[1] ? "method" : "function",
          name: fnM[2],
          parent: fnM[1] || (currentClass && indent > currentClassIndent ? currentClass : undefined),
          signature: trimmed.slice(0, 100),
        });
      }
    } else if (ext === ".rb" || ext === ".php" || ext === ".swift") {
      const m =
        /^\s*(?:public\s+|private\s+|protected\s+|internal\s+|final\s+|static\s+|abstract\s+)*(class|module|struct|protocol|enum|interface|def|func|function)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
          line,
        );
      if (m) {
        if (m[1] === "class" || m[1] === "module" || m[1] === "struct" || m[1] === "protocol") {
          currentClass = m[2];
          currentClassIndent = indent;
        }
        out.push({
          line: i + 1,
          kind: m[1],
          name: m[2],
          parent: (m[1] === "def" || m[1] === "func" || m[1] === "function") && currentClass ? currentClass : undefined,
          signature: trimmed.slice(0, 100),
        });
      }
    }
  }
  return out;
}

export function extractImports(content: string, ext: string): string[] {
  const imports = new Set<string>();
  const lines = content.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (JS_TS_EXTS.has(ext)) {
      const fromM = /(?:import|export)\s+(?:[^'"]+\s+from\s+)?["']([^"']+)["']/.exec(trimmed);
      if (fromM?.[1]) imports.add(fromM[1]);
      const reqM = /require\(\s*["']([^"']+)["']\s*\)/.exec(trimmed);
      if (reqM?.[1]) imports.add(reqM[1]);
    } else if (ext === ".py") {
      const fromM = /^from\s+([A-Za-z0-9_.]+)\s+import\b/.exec(trimmed);
      if (fromM?.[1]) imports.add(fromM[1]);
      const impM = /^import\s+([A-Za-z0-9_.,\s]+)/.exec(trimmed);
      if (impM?.[1]) {
        for (const part of impM[1].split(",")) {
          const mod = part.trim().split(/\s+as\s+/)[0]?.trim();
          if (mod) imports.add(mod);
        }
      }
    } else if (ext === ".gd") {
      const resRe = /(?:preload|load)\(\s*["'](res:\/\/[^"']+)["']\s*\)|^extends\s+["'](res:\/\/[^"']+)["']/g;
      let m: RegExpExecArray | null;
      while ((m = resRe.exec(trimmed)) !== null) {
        const spec = m[1] || m[2];
        if (spec) imports.add(spec);
      }
    } else if (ext === ".go") {
      const m = /^(?:import\s+)?(?:[A-Za-z_][A-Za-z0-9_]*\s+)?"([^"]+)"/.exec(trimmed);
      if (m?.[1] && !trimmed.startsWith("package ")) imports.add(m[1]);
    } else if (ext === ".rs") {
      const useM = /^use\s+([A-Za-z0-9_:]+)/.exec(trimmed);
      if (useM?.[1]) imports.add(useM[1]);
      const modM = /^(?:pub\s+)?mod\s+([A-Za-z0-9_]+)\s*;/.exec(trimmed);
      if (modM?.[1]) imports.add(modM[1]);
    } else if (ext === ".java" || ext === ".kt" || ext === ".cs") {
      const m = /^(?:import|using)\s+(?:static\s+)?([A-Za-z0-9_.]+)/.exec(trimmed);
      if (m?.[1]) imports.add(m[1]);
    } else if (ext === ".c" || ext === ".cc" || ext === ".cpp" || ext === ".h" || ext === ".hpp") {
      const m = /^#include\s+"([^"]+)"/.exec(trimmed);
      if (m?.[1]) imports.add(m[1]);
    }
  }
  return [...imports];
}

function findEnclosingSymbol(symbols: SymbolInfo[], lineNum: number): string | undefined {
  let enclosing: SymbolInfo | undefined;
  for (const s of symbols) {
    if (s.line <= lineNum) {
      enclosing = s;
    } else {
      break;
    }
  }
  if (!enclosing) return undefined;
  return enclosing.parent ? `${enclosing.parent}.${enclosing.name}` : enclosing.name;
}

function resolveImportToRelPath(fromRelPath: string, spec: string, allRelPaths: Set<string>): string | null {
  const clean = spec.replace(/^res:\/\//, "").replace(/\\/g, "/");
  if (allRelPaths.has(clean)) return clean;

  if (clean.startsWith(".")) {
    const dir = path.posix.dirname(fromRelPath);
    const joined = path.posix.normalize(path.posix.join(dir, clean));
    if (allRelPaths.has(joined)) return joined;
    const withoutJs = joined.replace(/\.(mjs|cjs|jsx?|ts|tsx)$/, "");
    for (const ext of [".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".py", ".gd"]) {
      if (allRelPaths.has(withoutJs + ext)) return withoutJs + ext;
      if (allRelPaths.has(`${withoutJs}/index${ext}`)) return `${withoutJs}/index${ext}`;
    }
    return null;
  }

  // Dotted module path (Python/Java/Rust) or bare basename
  const slashPath = clean.replace(/::|\./g, "/");
  for (const candidate of allRelPaths) {
    const noExt = candidate.replace(/\.[^/.]+$/, "");
    if (noExt === slashPath || noExt.endsWith(`/${slashPath}`)) {
      return candidate;
    }
  }
  return null;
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
    // Only persist when workspace is a real medium/large repo or already has .dancoder/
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

  private cachedArchHint: string | null = null;
  private cachedArchHintAt = 0;

  private refreshIndex(dirAbs: string, deadlineMs?: number): CachedIndexedFile[] {
    this.loadDiskCache();
    const { files, truncated } = this.collectCodeFiles(dirAbs, 1500, deadlineMs);
    const liveSet = new Set(files);
    let dirty = false;
    let timedOut = truncated;
    // Prune deleted files only when indexing full workspace and scan was not truncated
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
   * Hybrid semantic code search over symbol-aware chunks:
   * Combines Okapi BM25 (with bilingual CN->EN intent expansion & symbol/path boosting)
   * and 128-dim char 3-gram sparse vector cosine similarity via Reciprocal Rank Fusion (RRF).
   */
  searchCodebase(query: string, topK = 8, subDir?: string): CodebaseSearchHit[] {
    const rootAbs = subDir
      ? resolveSafePath(this.workspaceRoot, subDir)
      : path.resolve(this.workspaceRoot);
    const indexedFiles = this.refreshIndex(rootAbs);
    const { primary, expanded } = expandBilingualQueryTokens(query);
    const allQueryTokens = [...primary, ...expanded];
    if (allQueryTokens.length === 0 || indexedFiles.length === 0) return [];

    const allChunks: CodeChunk[] = [];
    for (const f of indexedFiles) {
      for (const c of f.chunks) allChunks.push(c);
    }
    if (allChunks.length === 0) return [];

    const N = allChunks.length;
    const avgDocLen = allChunks.reduce((s, c) => s + c.tokenCount, 0) / N;
    const docFreq = new Map<string, number>();
    for (const q of allQueryTokens) {
      let df = 0;
      for (const c of allChunks) {
        if (c.termFreqs.has(q)) df += 1;
      }
      docFreq.set(q, df);
    }

    const k1 = 1.5;
    const b = 0.75;
    const bm25Scores = new Map<number, number>();
    const primarySet = new Set(primary);

    for (let idx = 0; idx < allChunks.length; idx++) {
      const c = allChunks[idx];
      let score = 0;
      let matchedPrimary = 0;
      let matchedAny = 0;

      for (const q of allQueryTokens) {
        const isPrimary = primarySet.has(q);
        const weight = isPrimary ? 1.0 : 0.65;
        const tf = c.termFreqs.get(q) ?? 0;
        const df = docFreq.get(q) ?? 0;
        if (tf > 0) {
          matchedAny += 1;
          if (isPrimary) matchedPrimary += 1;
          const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
          const bm25 = idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * c.tokenCount) / avgDocLen)));
          score += bm25 * weight;
        }
        if (c.symbolTokens.has(q)) score += 3.0 * weight;
        if (c.pathTokens.has(q)) score += 2.2 * weight;
      }
      if (score <= 0) continue;
      const denom = primary.length > 0 ? primary.length : allQueryTokens.length;
      const cov = (primary.length > 0 ? matchedPrimary : matchedAny) / denom;
      bm25Scores.set(idx, score * (1 + cov * 0.6));
    }

    // 2. Char 3-gram + token sparse vector similarity (captures abbreviations & morphological variants)
    const queryVec = computeHashedVector(allQueryTokens);
    const vecScores = new Map<number, number>();
    for (let idx = 0; idx < allChunks.length; idx++) {
      const c = allChunks[idx];
      if (!c.vec) {
        c.vec = computeHashedVector([
          ...c.symbolTokens,
          ...c.pathTokens,
          ...c.termFreqs.keys(),
        ]);
      }
      const sim = cosineSimilarity(queryVec, c.vec);
      if (sim >= 0.14) {
        vecScores.set(idx, sim);
      }
    }

    // 3. Reciprocal Rank Fusion (RRF) combining BM25 ranking + Vector semantic ranking
    const bm25Order = [...bm25Scores.entries()].sort((a, b) => b[1] - a[1]);
    const vecOrder = [...vecScores.entries()].sort((a, b) => b[1] - a[1]);
    const bm25Rank = new Map<number, number>();
    const vecRank = new Map<number, number>();
    bm25Order.forEach(([idx], r) => bm25Rank.set(idx, r));
    vecOrder.forEach(([idx], r) => vecRank.set(idx, r));

    const candidateIndices = new Set<number>([
      ...bm25Order.slice(0, 60).map(([i]) => i),
      ...vecOrder.slice(0, 40).map(([i]) => i),
    ]);

    const RRF_K = 40;
    const scored: CodebaseSearchHit[] = [];
    for (const idx of candidateIndices) {
      const rB = bm25Rank.get(idx);
      const rV = vecRank.get(idx);
      const rrf =
        (rB !== undefined ? 1 / (RRF_K + rB) : 0) +
        (rV !== undefined ? 0.75 / (RRF_K + rV) : 0);
      if (rrf <= 0) continue;
      // Blend RRF with scaled BM25 bonus so exact symbol hits remain clearly separated
      const bm25Bonus = (bm25Scores.get(idx) ?? 0) * 0.05;
      const finalScore = Math.round((rrf * 100 + bm25Bonus) * 100) / 100;
      const c = allChunks[idx];
      scored.push({
        relPath: c.relPath,
        startLine: c.startLine,
        endLine: c.endLine,
        symbolName: c.symbolName,
        signature: c.signature,
        score: finalScore,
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
    // O(N) import-reference ranking instead of O(N^2) full-text regex scanning (prevents Electron UI freezes on large folders)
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

    // Score files by real import in-degree + symbol count + basename reference frequency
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

  /**
   * Build a focused polyglot dependency & call graph for a workspace file or symbol
   * (zero external LSP required; works across TS/JS, Python, GDScript, Go, Rust, Java, C#, Kotlin, C/C++, etc.).
   */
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
