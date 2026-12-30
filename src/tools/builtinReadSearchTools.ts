import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import { getTrustedReadOnlyRoots, resolveSafePath, resolveSafeReadPath } from "./sandbox.js";
import type { FileStateTracker } from "./fileStateTracker.js";
import { normalizeReadFileRange } from "../core/toolCallAdapter.js";
import { fastGlobFiles, fastGrepFiles } from "./fastSearch.js";
import { detectMediaMimeFromPath, readMediaAttachmentFromFile } from "../core/mediaHelper.js";

const MAX_READ_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB hard guard against OOM on huge logs/bundles

const BLOCKED_DEVICE_PATHS = new Set([
  "/dev/zero", "/dev/random", "/dev/urandom", "/dev/full", "/dev/stdin",
  "/dev/tty", "/dev/console", "/dev/stdout", "/dev/stderr",
  "/dev/fd/0", "/dev/fd/1", "/dev/fd/2",
]);

const BINARY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".tiff", ".psd",
  ".pdf", ".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar",
  ".exe", ".dll", ".so", ".dylib", ".bin", ".o", ".obj", ".a", ".lib", ".wasm",
  ".mp3", ".wav", ".ogg", ".flac", ".mp4", ".mov", ".avi", ".mkv", ".webm",
  ".ttf", ".otf", ".woff", ".woff2", ".eot",
  ".sqlite", ".sqlite3", ".db", ".class", ".jar", ".pyc", ".pyd", ".node",
]);

const WIN_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9]|LPT[1-9])(?:\.|$)/i;

function isBlockedDevicePath(rawPath: string): boolean {
  const normalized = rawPath.replace(/\\/g, "/");
  if (BLOCKED_DEVICE_PATHS.has(normalized)) return true;
  if (normalized.startsWith("/proc/") && /\/fd\/[012]$/.test(normalized)) return true;
  return WIN_RESERVED_DEVICE_RE.test(normalized.split("/").pop() ?? "");
}

function hasBinaryNullBytes(buf: Buffer): boolean {
  if (buf.length >= 2) {
    if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) {
      return false;
    }
  }
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function suggestSimilarFileInDir(absPath: string, workspaceRoot: string): string | null {
  const dir = path.dirname(absPath);
  const targetName = path.basename(absPath);
  const targetLower = targetName.toLowerCase();
  const targetStem = path.parse(targetName).name.toLowerCase();
  if (!fs.existsSync(dir)) return null;
  let entries: string[];
  try {
    entries = fs.readdirSync(dir).slice(0, 200);
  } catch {
    return null;
  }
  for (const name of entries) {
    const lower = name.toLowerCase();
    if (lower === targetLower || (targetStem.length >= 2 && path.parse(name).name.toLowerCase() === targetStem)) {
      const rel = path.relative(workspaceRoot, path.join(dir, name)).replace(/\\/g, "/");
      return rel || name;
    }
  }
  if (targetStem.length >= 3) {
    for (const name of entries) {
      const lower = name.toLowerCase();
      if (lower.includes(targetStem) || targetLower.includes(path.parse(name).name.toLowerCase())) {
        if (path.parse(name).name.length >= 3) {
          const rel = path.relative(workspaceRoot, path.join(dir, name)).replace(/\\/g, "/");
          return rel || name;
        }
      }
    }
  }
  return null;
}

const OUTLINE_CODE_EXTS = new Set([
  ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".go", ".rs", ".java", ".cs", ".cpp", ".c", ".h", ".rb", ".php",
]);

function buildRemainingOutline(absPath: string, lines: string[], endLine: number): string {
  if (endLine >= lines.length) return "";
  const ext = path.extname(absPath).toLowerCase();
  if (!OUTLINE_CODE_EXTS.has(ext)) return "";

  const hits: string[] = [];
  const isPy = ext === ".py";
  const isGo = ext === ".go";
  const isRs = ext === ".rs";

  for (let i = endLine; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("*")) {
      continue;
    }
    let matched = false;
    if (isPy) {
      matched = /^(?:async\s+)?def\s+[A-Za-z_]\w*\s*\(|^class\s+[A-Za-z_]\w*/.test(trimmed);
    } else if (isGo) {
      matched = /^func\s+|^type\s+[A-Za-z_]\w*\s+(?:struct|interface)\b/.test(trimmed);
    } else if (isRs) {
      matched = /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait|impl)\s+/.test(trimmed);
    } else {
      matched =
        /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function|class|interface|type|enum)\s+[A-Za-z_$][\w$]*/.test(
          trimmed,
        ) ||
        /^(?:export\s+)?const\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(
          trimmed,
        ) ||
        /^(?:public|private|protected|static|readonly|override)?\s*(?:async\s+)?[A-Za-z_$][\w$]*\s*\([^)]*\)\s*(?::\s*[^{]+)?\{/.test(
          trimmed,
        );
    }
    if (matched) {
      const indent = raw.length - raw.trimStart().length;
      const prefix = indent >= 2 ? "  " : "";
      hits.push(`  L${i + 1}: ${prefix}${trimmed.slice(0, 96)}`);
      if (hits.length >= 40) break;
    }
  }
  if (hits.length === 0) return "";
  const suffix = hits.length >= 40 ? "\n  ... (more symbols omitted)" : "";
  return `\n\n[Outline of remaining lines (${endLine + 1}-${lines.length}) — jump directly with start_line/end_line]:\n${hits.join("\n")}${suffix}`;
}

/**
 * Builds the 3 read-only workspace inspection tools: read_file, glob, and grep.
 */
export function createReadSearchBuiltinTools(fileStateTracker?: FileStateTracker): ToolDefinition<any>[] {
  const readFileTool: ToolDefinition<{
    path: string;
    start_line?: number;
    end_line?: number;
    limit?: number;
  }> = {
    name: "read_file",
    description:
      "Read a text file inside the workspace with optional 1-based line range (start_line + end_line, OR start_line + limit line count), or directly inspect multimodal files (images .png/.jpg/.webp/.gif, .pdf documents, .mp3/.wav/.ogg/.m4a/.flac audio, and .mp4/.webm video).",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({
      path: z.string().min(1),
      start_line: z.number().int().positive().optional(),
      end_line: z.number().int().positive().optional(),
      limit: z.number().int().positive().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative or workspace file path" },
        start_line: { type: "integer", description: "Optional 1-based start line (default 1)" },
        end_line: { type: "integer", description: "Optional 1-based absolute inclusive end line (>= start_line; NOT a line count—use limit for a line count)" },
        limit: { type: "integer", description: "Optional positive number of lines to read starting from start_line (ignored if end_line is also provided)" },
      },
      required: ["path"],
    },
    async execute(args, ctx) {
      if (isBlockedDevicePath(args.path)) {
        return { output: `Cannot read "${args.path}": device file would block or produce infinite output.`, isError: true };
      }
      const abs = resolveSafeReadPath(ctx.workspaceRoot, args.path, [
        ...getTrustedReadOnlyRoots(),
        ...(ctx.additionalDirs ?? []),
      ]);
      if (isBlockedDevicePath(abs)) {
        return { output: `Cannot read "${args.path}": device file would block or produce infinite output.`, isError: true };
      }
      if (!fs.existsSync(abs)) {
        const suggestion = suggestSimilarFileInDir(abs, ctx.workspaceRoot);
        const hint = suggestion ? ` Did you mean "${suggestion}"?` : "";
        return { output: `File not found: ${args.path}.${hint}`, isError: true };
      }
      const stat = fs.statSync(abs);
      if (stat.isDirectory()) {
        return { output: `Path is a directory, not a file: ${args.path}`, isError: true };
      }
      const ext = path.extname(abs).toLowerCase();
      if (detectMediaMimeFromPath(abs)) {
        const media = readMediaAttachmentFromFile(abs, args.path);
        if (!media.ok) return { output: media.error, isError: true };
        const kb = Math.max(1, Math.round(media.sizeBytes / 1024));
        return {
          output: `Loaded ${media.kind} file "${args.path}" (${media.attachment.mimeType}, ${kb} KB). Attached directly for multimodal inspection.`,
          images: [media.attachment],
        };
      }
      if (BINARY_EXTENSIONS.has(ext)) {
        return { output: `Cannot read binary file "${args.path}" (${ext}). Use appropriate inspection tools instead.`, isError: true };
      }
      if (stat.size > MAX_READ_FILE_BYTES) {
        const mb = (stat.size / (1024 * 1024)).toFixed(1);
        return { output: `File "${args.path}" is too large (${mb} MB, limit 10 MB) to read directly. Use grep or run_shell to inspect targeted slices.`, isError: true };
      }
      const range = normalizeReadFileRange(args as Record<string, unknown>);
      if (range.error) {
        return { output: `Invalid line range for "${args.path}": ${range.error}`, isError: true };
      }
      const preHit = fileStateTracker?.matchUnchangedReadPreStat(abs, range.startLine, range.endLine, stat.mtimeMs);
      if (preHit) {
        return { output: `File: ${args.path} (lines ${preHit.startLine}-${preHit.endLine} of ${preHit.totalLines}) — unchanged since your earlier read_file (or <preflight-files>) in this session. Refer to the existing content above instead of re-reading.` };
      }

      const rawBuf = fs.readFileSync(abs);
      const afterStat = fs.statSync(abs);
      if (afterStat.mtimeMs !== stat.mtimeMs || afterStat.size !== stat.size) {
        return { output: `File "${args.path}" changed on disk while being read. Please call read_file again.`, isError: true };
      }
      if (rawBuf.length > 0 && hasBinaryNullBytes(rawBuf)) {
        return { output: `Cannot read binary file "${args.path}" (contains NUL bytes).`, isError: true };
      }

      const rawText = rawBuf.toString("utf8");
      if (rawText.length === 0) {
        fileStateTracker?.recordRead(abs, rawText, afterStat.mtimeMs, false, { startLine: 1, endLine: 0 });
        const nestedRules = fileStateTracker?.consumeNestedRuleNotices(ctx.workspaceRoot, abs) ?? "";
        return { output: `File: ${args.path} (empty file)\n<system-reminder>Warning: the file exists but the contents are empty.</system-reminder>${nestedRules}` };
      }

      const lines = rawText.split(/\r?\n/);
      const start = range.startLine;
      if (start > lines.length) {
        return { output: `File: ${args.path} (${lines.length} lines total)\n<system-reminder>Warning: the file exists but is shorter than start_line (${start}). The file has ${lines.length} lines.</system-reminder>` };
      }
      const end = Math.min(lines.length, range.endLine ?? Math.min(lines.length, start + 299));
      if (end < start) {
        return { output: `Invalid line range for "${args.path}": end_line (${end}) is less than start_line (${start}).`, isError: true };
      }

      const isPartial = start > 1 || end < lines.length;
      fileStateTracker?.recordRead(abs, rawText, afterStat.mtimeMs, isPartial, { startLine: start, endLine: end }, lines.length);
      const slice = lines.slice(start - 1, end).map((line, i) => `${start + i}: ${line}`);
      const rangeWarn = range.warning ? `\n[note] ${range.warning}` : "";
      const header = `File: ${args.path} (lines ${start}-${end} of ${lines.length})${rangeWarn}`;
      const outline = buildRemainingOutline(abs, lines, end);
      const nestedRules = fileStateTracker?.consumeNestedRuleNotices(ctx.workspaceRoot, abs) ?? "";
      return { output: `${header}\n${slice.join("\n")}${outline}${nestedRules}` };
    },
  };

  const globTool: ToolDefinition<{ pattern: string; dir?: string }> = {
    name: "glob",
    description: "Find files in the workspace matching a glob pattern (e.g. '**/*.ts', 'src/*.json'), respecting .gitignore.",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({ pattern: z.string().min(1), dir: z.string().optional() }),
    jsonSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Glob pattern like '**/*.ts'" },
        dir: { type: "string", description: "Optional subdirectory to search within" },
      },
      required: ["pattern"],
    },
    async execute(args, ctx) {
      const searchRoot = args.dir ? resolveSafePath(ctx.workspaceRoot, args.dir) : path.resolve(ctx.workspaceRoot);
      const res = await fastGlobFiles({ searchRoot, pattern: args.pattern, maxResults: 200, abortSignal: ctx.abortSignal });
      if (res.aborted) return { output: "glob cancelled by user.", isError: true };
      if (res.files.length === 0) return { output: `No files matched pattern "${args.pattern}".` };
      return { output: res.files.join("\n") };
    },
  };

  const grepTool: ToolDefinition<{
    pattern: string;
    dir?: string;
    file_pattern?: string;
    files_only?: boolean;
    context_lines?: number;
    case_sensitive?: boolean;
  }> = {
    name: "grep",
    description:
      "Fast ripgrep-powered regex search across workspace files (respects .gitignore). Use files_only=true to save tokens when locating files, or context_lines=2 for surrounding lines.",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({
      pattern: z.string().min(1),
      dir: z.string().optional(),
      file_pattern: z.string().optional(),
      files_only: z.boolean().optional(),
      context_lines: z.number().int().min(0).max(5).optional(),
      case_sensitive: z.boolean().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regular expression to search for" },
        dir: { type: "string", description: "Optional subdirectory" },
        file_pattern: { type: "string", description: "Optional glob filter like '*.ts'" },
        files_only: { type: "boolean", description: "Return only matching file paths (saves tokens)" },
        context_lines: { type: "integer", description: "Include N surrounding context lines (0-5)" },
        case_sensitive: { type: "boolean", description: "Case-sensitive search (default false)" },
      },
      required: ["pattern"],
    },
    async execute(args, ctx) {
      const searchRoot = args.dir ? resolveSafePath(ctx.workspaceRoot, args.dir) : path.resolve(ctx.workspaceRoot);
      const res = await fastGrepFiles({
        searchRoot,
        pattern: args.pattern,
        filePattern: args.file_pattern,
        filesOnly: Boolean(args.files_only),
        contextLines: args.context_lines,
        caseSensitive: Boolean(args.case_sensitive),
        maxMatches: 100,
        abortSignal: ctx.abortSignal,
      });
      if (res.aborted) return { output: "grep cancelled by user.", isError: true };
      const header = res.fellBackToLiteral ? `(Note: "${args.pattern}" was not a valid regex; fell back to literal substring search.)\n` : "";
      if (res.hits.length === 0) return { output: `${header}No matches for /${args.pattern}/.` };
      return { output: `${header}${res.hits.join("\n")}` };
    },
  };

  return [readFileTool, globTool, grepTool];
}
