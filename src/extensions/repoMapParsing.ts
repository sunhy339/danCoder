import path from "node:path";

export const IGNORED_DIRS = new Set([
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

export const CODE_EXTS = new Set([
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

export interface CachedIndexedFile {
  mtimeMs: number;
  size: number;
  relPath: string;
  text: string;
  symbols: SymbolInfo[];
  imports: string[];
  chunks: CodeChunk[];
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

export function findEnclosingSymbol(symbols: SymbolInfo[], lineNum: number): string | undefined {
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

export function resolveImportToRelPath(fromRelPath: string, spec: string, allRelPaths: Set<string>): string | null {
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

  const slashPath = clean.replace(/::|\./g, "/");
  for (const candidate of allRelPaths) {
    const noExt = candidate.replace(/\.[^/.]+$/, "");
    if (noExt === slashPath || noExt.endsWith(`/${slashPath}`)) {
      return candidate;
    }
  }
  return null;
}
