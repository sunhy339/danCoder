import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { z } from "zod";
import type { ToolDefinition } from "../contracts/types.js";
import { resolveSafePath } from "./sandbox.js";
import type { FileStateTracker } from "./fileStateTracker.js";

export interface BuiltinToolsOptions {
  /** Optional session-scoped file state & write-lock guard (read-before-edit, mtime/sha1 staleness, path locks). */
  fileStateTracker?: FileStateTracker;
}

const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", ".arch", ".dancoder"]);

function walkFiles(dir: string, root: string, results: string[] = [], limit = 2000): string[] {
  if (results.length >= limit) return results;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const ent of entries) {
    if (results.length >= limit) break;
    if (ent.isDirectory()) {
      if (IGNORED_DIRS.has(ent.name)) continue;
      walkFiles(path.join(dir, ent.name), root, results, limit);
    } else if (ent.isFile()) {
      results.push(path.relative(root, path.join(dir, ent.name)).replace(/\\/g, "/"));
    }
  }
  return results;
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, "/");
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

function buildSimpleDiff(filePath: string, oldStr: string, newStr: string): string {
  const oldLines = oldStr.split(/\r?\n/).map((l) => `- ${l}`);
  const newLines = newStr.split(/\r?\n/).map((l) => `+ ${l}`);
  return [`--- ${filePath}`, `+++ ${filePath}`, ...oldLines, ...newLines].join("\n");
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
      // JS / TS / Java / C# / C++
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
 * Node: tool_pipeline_core
 * 6 atomic cross-platform coding tools with strict workspace path guards.
 */
export function createBuiltinTools(options?: BuiltinToolsOptions): ToolDefinition<any>[] {
  const fileStateTracker = options?.fileStateTracker;
  const readFileTool: ToolDefinition<{
    path: string;
    start_line?: number;
    end_line?: number;
  }> = {
    name: "read_file",
    description:
      "Read a text file inside the workspace with optional 1-based line range (start_line, end_line).",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({
      path: z.string().min(1),
      start_line: z.number().int().positive().optional(),
      end_line: z.number().int().positive().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative or workspace file path" },
        start_line: { type: "integer", description: "Optional 1-based start line" },
        end_line: { type: "integer", description: "Optional 1-based end line (inclusive)" },
      },
      required: ["path"],
    },
    async execute(args, ctx) {
      const abs = resolveSafePath(ctx.workspaceRoot, args.path);
      if (!fs.existsSync(abs)) {
        return { output: `File not found: ${args.path}`, isError: true };
      }
      const stat = fs.statSync(abs);
      if (stat.isDirectory()) {
        return { output: `Path is a directory, not a file: ${args.path}`, isError: true };
      }
      const rawText = fs.readFileSync(abs, "utf8");
      const lines = rawText.split(/\r?\n/);
      const start = Math.max(1, args.start_line ?? 1);
      const end = Math.min(lines.length, args.end_line ?? Math.min(lines.length, start + 299));
      const isPartial = start > 1 || end < lines.length;
      fileStateTracker?.recordRead(abs, rawText, stat.mtimeMs, isPartial);
      const slice = lines.slice(start - 1, end).map((line, i) => `${start + i}: ${line}`);
      const header = `File: ${args.path} (lines ${start}-${end} of ${lines.length})`;
      const outline = buildRemainingOutline(abs, lines, end);
      return { output: `${header}\n${slice.join("\n")}${outline}` };
    },
  };

  const globTool: ToolDefinition<{ pattern: string; dir?: string }> = {
    name: "glob",
    description:
      "Find files in the workspace matching a glob pattern (e.g. '**/*.ts', 'src/*.json').",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({
      pattern: z.string().min(1),
      dir: z.string().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Glob pattern like '**/*.ts'" },
        dir: { type: "string", description: "Optional subdirectory to search within" },
      },
      required: ["pattern"],
    },
    async execute(args, ctx) {
      const searchRoot = args.dir
        ? resolveSafePath(ctx.workspaceRoot, args.dir)
        : path.resolve(ctx.workspaceRoot);
      const files = walkFiles(searchRoot, searchRoot);
      const regex = globToRegExp(args.pattern);
      const matched = files.filter((f) => regex.test(f));
      if (matched.length === 0) {
        return { output: `No files matched pattern "${args.pattern}".` };
      }
      return { output: matched.slice(0, 200).join("\n") };
    },
  };

  const grepTool: ToolDefinition<{ pattern: string; dir?: string; file_pattern?: string }> = {
    name: "grep",
    description: "Search workspace files for a regular expression pattern and return matching lines.",
    readOnly: true,
    riskLevel: "safe",
    schema: z.object({
      pattern: z.string().min(1),
      dir: z.string().optional(),
      file_pattern: z.string().optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regular expression to search for" },
        dir: { type: "string", description: "Optional subdirectory" },
        file_pattern: { type: "string", description: "Optional glob filter like '*.ts'" },
      },
      required: ["pattern"],
    },
    async execute(args, ctx) {
      let regex: RegExp;
      try {
        regex = new RegExp(args.pattern, "i");
      } catch (e) {
        return { output: `Invalid regex "${args.pattern}": ${(e as Error).message}`, isError: true };
      }
      const searchRoot = args.dir
        ? resolveSafePath(ctx.workspaceRoot, args.dir)
        : path.resolve(ctx.workspaceRoot);
      const files = walkFiles(searchRoot, searchRoot);
      const fileRegex = args.file_pattern ? globToRegExp(args.file_pattern) : null;
      const hits: string[] = [];

      for (const rel of files) {
        if (fileRegex && !fileRegex.test(rel)) continue;
        const abs = path.join(searchRoot, rel);
        try {
          const stat = fs.statSync(abs);
          if (stat.size > 512 * 1024) continue; // skip huge/binary files
          const lines = fs.readFileSync(abs, "utf8").split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (regex.test(lines[i])) {
              hits.push(`${rel}:${i + 1}: ${lines[i].trim()}`);
              if (hits.length >= 100) break;
            }
          }
        } catch {
          // ignore unreadable files
        }
        if (hits.length >= 100) break;
      }

      if (hits.length === 0) return { output: `No matches for /${args.pattern}/.` };
      return { output: hits.join("\n") };
    },
  };

function quickSyntaxCheck(absPath: string, content: string): string | null {
  const ext = path.extname(absPath).toLowerCase();
  if (ext === ".json") {
    try {
      JSON.parse(content);
      return null;
    } catch (err) {
      return `JSON syntax error: ${(err as Error).message}`;
    }
  }
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    try {
      execFileSync(process.execPath, ["--check", absPath], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "pipe"],
      });
      return null;
    } catch (err: unknown) {
      const e = err as { stderr?: string; message?: string };
      const msg = (e.stderr || e.message || "syntax error").trim().split(/\r?\n/).slice(0, 5).join("\n");
      return `JS syntax error:\n${msg}`;
    }
  }
  if (ext === ".py") {
    for (const pyBin of process.platform === "win32" ? ["python", "python3"] : ["python3", "python"]) {
      try {
        execFileSync(pyBin, ["-m", "py_compile", absPath], {
          encoding: "utf8",
          timeout: 3000,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
        return null;
      } catch (err: unknown) {
        const e = err as { code?: string; stderr?: string; message?: string };
        if (e.code === "ENOENT") continue;
        const msg = (e.stderr || e.message || "syntax error").trim().split(/\r?\n/).slice(0, 6).join("\n");
        return `Python syntax error:\n${msg}`;
      }
    }
  }
  return null;
}

  const writeFileTool: ToolDefinition<{ path: string; content: string }> = {
    name: "write_file",
    description: "Create or overwrite a file inside the workspace.",
    readOnly: false,
    riskLevel: "moderate",
    schema: z.object({
      path: z.string().min(1),
      content: z.string(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative path inside workspace" },
        content: { type: "string", description: "Full file content" },
      },
      required: ["path", "content"],
    },
    async execute(args, ctx) {
      const abs = resolveSafePath(ctx.workspaceRoot, args.path);
      const run = () => {
        if (fileStateTracker) {
          const guard = fileStateTracker.assertSafeToMutate(abs, args.path, "overwrite");
          if (!guard.ok) {
            return { output: guard.reason || `Cannot overwrite ${args.path} before reading it.`, isError: true };
          }
        }
        const existed = fs.existsSync(abs);
        let prevContent = "";
        if (existed) {
          try {
            const stat = fs.statSync(abs);
            if (stat.size <= 120_000) prevContent = fs.readFileSync(abs, "utf8");
          } catch {
            prevContent = "";
          }
        }
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, args.content, "utf8");
        fileStateTracker?.recordWrite(abs, args.content);
        const lines = args.content.split(/\r?\n/).length;
        const diff =
          args.content.length <= 120_000
            ? buildSimpleDiff(args.path, prevContent, args.content)
            : undefined;
        const syntaxErr = quickSyntaxCheck(abs, args.content);
        const syntaxNote = syntaxErr
          ? `\n\n[SYNTAX ERROR detected by post-edit check — fix immediately]:\n${syntaxErr}`
          : "";
        return {
          output: `Wrote ${args.path} (${lines} lines, ${Buffer.byteLength(args.content)} bytes).${syntaxNote}`,
          diff,
        };
      };
      return fileStateTracker ? fileStateTracker.withPathLock(abs, run) : run();
    },
  };

  const editFileTool: ToolDefinition<{
    path: string;
    old_str?: string;
    new_str?: string;
    edits?: Array<{ old_str: string; new_str: string }>;
  }> = {
    name: "edit_file",
    description:
      "Replace one or more unique substrings in a workspace file atomically (provide either old_str+new_str OR edits[]) with CRLF/indentation tolerance and transactional syntax rollback. When editing multiple independent files, emit multiple edit_file calls in parallel in the same turn.",
    readOnly: false,
    riskLevel: "moderate",
    schema: z
      .object({
        path: z.string().min(1),
        old_str: z.string().min(1).optional(),
        new_str: z.string().optional(),
        edits: z
          .array(
            z.object({
              old_str: z.string().min(1),
              new_str: z.string(),
            }),
          )
          .min(1)
          .optional(),
      })
      .refine((v) => Boolean(v.edits?.length) || (v.old_str !== undefined && v.new_str !== undefined), {
        message: "Provide either (old_str and new_str) or edits[]",
      }),
    jsonSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path to edit" },
        old_str: { type: "string", description: "Exact existing text to replace (single edit)" },
        new_str: { type: "string", description: "Replacement text (single edit)" },
        edits: {
          type: "array",
          description: "Atomic list of {old_str, new_str} replacements to apply together",
          items: {
            type: "object",
            properties: {
              old_str: { type: "string" },
              new_str: { type: "string" },
            },
            required: ["old_str", "new_str"],
          },
        },
      },
      required: ["path"],
    },
    async execute(args, ctx) {
      const abs = resolveSafePath(ctx.workspaceRoot, args.path);
      const run = () => {
        if (!fs.existsSync(abs)) {
          return { output: `File not found: ${args.path}`, isError: true };
        }
        if (fileStateTracker) {
          const guard = fileStateTracker.assertSafeToMutate(abs, args.path, "edit");
          if (!guard.ok) {
            return { output: guard.reason || `Cannot edit ${args.path} before reading it.`, isError: true };
          }
        }
        const original = fs.readFileSync(abs, "utf8");
      const batch =
        args.edits && args.edits.length > 0
          ? args.edits
          : [{ old_str: args.old_str!, new_str: args.new_str! }];

      // 1. Validate all edits atomically against the original file (unique + non-overlapping)
      //    Supports exact match first, with CRLF / trailing-whitespace-tolerant line fallback on Windows.
      const locateUnique = (
        haystack: string,
        needle: string,
      ): { status: "ok"; start: number; end: number; matchCrlf: boolean } | { status: "not_found" } | { status: "multiple" } => {
        const firstIdx = haystack.indexOf(needle);
        if (firstIdx !== -1) {
          if (haystack.indexOf(needle, firstIdx + 1) !== -1) return { status: "multiple" };
          return { status: "ok", start: firstIdx, end: firstIdx + needle.length, matchCrlf: false };
        }
        // Fallback: line-by-line match ignoring CRLF vs LF and trailing horizontal whitespace
        const hayLines: Array<{ start: number; end: number; trimmed: string }> = [];
        let pos = 0;
        const reLine = /[^\n]*(\n|$)/g;
        let m: RegExpExecArray | null;
        while ((m = reLine.exec(haystack)) !== null) {
          if (m[0].length === 0) break;
          const rawLine = m[0];
          const noNl = rawLine.replace(/\r?\n$/, "");
          hayLines.push({
            start: pos,
            end: pos + noNl.length,
            trimmed: noNl.replace(/[ \t]+$/, ""),
          });
          pos += rawLine.length;
        }
        const needleLines = needle.replace(/\r\n/g, "\n").split("\n").map((l) => l.replace(/[ \t]+$/, ""));
        if (needleLines.length === 0) return { status: "not_found" };

        const hits: Array<{ start: number; end: number }> = [];
        for (let i = 0; i <= hayLines.length - needleLines.length; i++) {
          let ok = true;
          for (let j = 0; j < needleLines.length; j++) {
            if (hayLines[i + j]!.trimmed !== needleLines[j]) {
              ok = false;
              break;
            }
          }
          if (ok) {
            hits.push({
              start: hayLines[i]!.start,
              end: hayLines[i + needleLines.length - 1]!.end,
            });
            if (hits.length > 1) return { status: "multiple" };
          }
        }
        if (hits.length === 1) {
          return {
            status: "ok",
            start: hits[0]!.start,
            end: hits[0]!.end,
            matchCrlf: haystack.includes("\r\n"),
          };
        }

        // Tier-3 Fallback: indentation-insensitive unique block match (trims both leading & trailing whitespace)
        const needleBothTrimmed = needleLines.map((l) => l.trim());
        if (needleBothTrimmed.some((l) => l.length > 0)) {
          const fuzzyHits: Array<{ start: number; end: number }> = [];
          for (let i = 0; i <= hayLines.length - needleBothTrimmed.length; i++) {
            let ok = true;
            for (let j = 0; j < needleBothTrimmed.length; j++) {
              if (hayLines[i + j]!.trimmed.trim() !== needleBothTrimmed[j]) {
                ok = false;
                break;
              }
            }
            if (ok) {
              fuzzyHits.push({
                start: hayLines[i]!.start,
                end: hayLines[i + needleBothTrimmed.length - 1]!.end,
              });
              if (fuzzyHits.length > 1) return { status: "multiple" };
            }
          }
          if (fuzzyHits.length === 1) {
            return {
              status: "ok",
              start: fuzzyHits[0]!.start,
              end: fuzzyHits[0]!.end,
              matchCrlf: haystack.includes("\r\n"),
            };
          }
        }
        return { status: "not_found" };
      };

      const findNearestSnippet = (haystack: string, needle: string): string => {
        const firstNonEmpty = needle
          .replace(/\r\n/g, "\n")
          .split("\n")
          .map((l) => l.trim())
          .find((l) => l.length >= 4);
        if (!firstNonEmpty) return "";
        const lines = haystack.replace(/\r\n/g, "\n").split("\n");
        const probe = firstNonEmpty.slice(0, 48).toLowerCase();
        const hitIdx = lines.findIndex((l) => l.trim().toLowerCase().includes(probe));
        if (hitIdx === -1) return "";
        const from = Math.max(0, hitIdx - 2);
        const to = Math.min(lines.length - 1, hitIdx + 4);
        const snippet = lines
          .slice(from, to + 1)
          .map((l, i) => `  ${from + i + 1}: ${l}`)
          .join("\n");
        return `\n  Nearest match around line ${hitIdx + 1}:\n${snippet}`;
      };

      const located: Array<{ start: number; end: number; old_str: string; new_str: string }> = [];
      const errors: string[] = [];

      batch.forEach((ed, idx) => {
        const res = locateUnique(original, ed.old_str);
        if (res.status === "not_found") {
          const hint = findNearestSnippet(original, ed.old_str);
          errors.push(
            `Edit #${idx + 1}: old_str not found in ${args.path}. Re-read the target lines and match whitespace exactly.${hint}`,
          );
          return;
        }
        if (res.status === "multiple") {
          errors.push(
            `Edit #${idx + 1}: old_str matched multiple locations; add surrounding context to make it unique.`,
          );
          return;
        }
        const normalizedReplacement =
          res.matchCrlf && !ed.new_str.includes("\r\n")
            ? ed.new_str.replace(/\n/g, "\r\n")
            : ed.new_str;
        located.push({
          start: res.start,
          end: res.end,
          old_str: ed.old_str,
          new_str: normalizedReplacement,
        });
      });

      if (errors.length > 0) {
        return {
          output: `Atomic edit aborted (file unchanged):\n${errors.join("\n")}`,
          isError: true,
        };
      }

      // Check for overlapping ranges
      located.sort((a, b) => a.start - b.start);
      for (let i = 1; i < located.length; i++) {
        if (located[i].start < located[i - 1].end) {
          return {
            output: `Atomic edit aborted: edits overlap in ${args.path}. Combine neighboring changes into one edit.`,
            isError: true,
          };
        }
      }

      // 2. Apply from end to start so indices remain exact
      let updated = original;
      for (let i = located.length - 1; i >= 0; i--) {
        const h = located[i];
        updated = updated.slice(0, h.start) + h.new_str + updated.slice(h.end);
      }

      fs.writeFileSync(abs, updated, "utf8");
      const syntaxErr = quickSyntaxCheck(abs, updated);
      if (syntaxErr) {
        // Transactional rollback: never leave broken syntax on disk
        fs.writeFileSync(abs, original, "utf8");
        fileStateTracker?.recordWrite(abs, original);
        return {
          output: `Transactional rollback — ${args.path} restored to previous valid state because the edit introduced a syntax error:\n${syntaxErr}`,
          isError: true,
        };
      }
      fileStateTracker?.recordWrite(abs, updated);
      const diff = located
        .map((h) => buildSimpleDiff(args.path, h.old_str, h.new_str))
        .join("\n");
      return {
        output: `Edited ${args.path} successfully (${located.length} edit${located.length > 1 ? "s" : ""}).\n${diff}`,
        diff,
      };
      };
      return fileStateTracker ? fileStateTracker.withPathLock(abs, run) : run();
    },
  };

  const runShellTool: ToolDefinition<{ command: string; timeout_ms?: number }> = {
    name: "run_shell",
    description:
      "Execute a short-lived shell command inside the configured SandboxBackend (PowerShell on Windows local mode, sh in Docker mode). NEVER run long-running blocking dev servers (e.g. mvn spring-boot:run, npm run dev, vite, uvicorn) directly here—use start_background_task for background daemons.",
    readOnly: false,
    riskLevel: "high",
    schema: z.object({
      command: z.string().min(1),
      timeout_ms: z.number().int().positive().max(120000).optional(),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to run" },
        timeout_ms: { type: "integer", description: "Optional timeout in ms (max 120000)" },
      },
      required: ["command"],
    },
    async execute(args, ctx) {
      const res = await ctx.sandbox.exec(args.command, {
        cwd: ctx.workspaceRoot,
        timeoutMs: args.timeout_ms ?? 30000,
        abortSignal: ctx.abortSignal,
        onOutput: ctx.onOutput,
      });
      const combined = [
        res.stdout ? `STDOUT:\n${res.stdout.trimEnd()}` : "",
        res.stderr ? `STDERR:\n${res.stderr.trimEnd()}` : "",
        `EXIT_CODE: ${res.exitCode}`,
      ]
        .filter(Boolean)
        .join("\n\n");
      return {
        output: combined,
        exitCode: res.exitCode,
        isError: res.exitCode !== 0 || res.timedOut,
      };
    },
  };

  return [readFileTool, globTool, grepTool, writeFileTool, editFileTool, runShellTool];
}
